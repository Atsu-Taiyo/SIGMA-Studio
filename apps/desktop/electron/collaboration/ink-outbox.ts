import { promises as fs } from "node:fs";
import path from "node:path";
import type { InkPin, InkStroke } from "../../src/features/document";
import {
  afterInkCommit, inkIntentOf, prepareInkCommit, readSharedNotebook, reapplyInkCommit, type InkCommitAccepted, type InkCommitRequest,
  type InkCommitResponse, type PendingInkCommit, type SharedNotebook,
} from "../../src/features/collaboration/model/ink-commit";
import { inkMovesByPage, type InkMoves } from "../../src/features/collaboration/model/ink-pages";
import { rehomeRefusedStrokes, type InkChunkChoice } from "../../src/lib/notebook-ink";
import { durableWrite } from "./journal";

/**
 * 送る前の手書きのまとめた書き込み (ink/commit) と控え。共有教材の記録のフォルダの `ink/` に、書き込みごとに 1 つの
 * ファイルで残す (docs/sigmadoc-21-server-changes.md「3」)。アプリを閉じても、同じ `operationId` で送り直す。
 *
 * - 順番: `after` は、この書き込みを作ったときに本文の記録で最後に送信待ちだった更新の operationId。本文の更新と
 *   まとめた書き込みは、作った順に送る (まとめた書き込みの本文の更新は、その前の本文の更新の上に作られている)。
 * - 控え (`stash.json`): 当て直しても教材に戻せなかった自分の線。利用者が「新しいページに入れる」か「捨てる」を選ぶか、
 *   置き場所のページが戻るまで残す。
 * - 送った線の記録 (`sent-<ページの ID>.json`): この端末から送った線の ID。相手がページを消したのとすれ違った線を、送った端末
 *   だけが教材から外して控えに入れるため (`InkSession.settlePages`)。
 */
export interface StoredInkCommit extends PendingInkCommit {
  /** Never posted. Build its bytes only when the preceding edits have landed. */
  deferred?: true;
  /** The strokes of the stash that this write puts back into the material. */
  returned?: string[];
  /** 作った順。ファイル名の頭に付ける。 */
  sequence: number;
  /** 作ったときに本文の記録で最後に送信待ちだった更新 (無ければ null)。それが受け付けられるまで送らない。 */
  after: string | null;
}

/** `moves`: which strokes the request brings to a page, or takes from it. Without a request yet there are none. */
type InkWrite = PendingInkCommit & Pick<StoredInkCommit, "deferred" | "returned"> & { moves?: InkMoves };

const PENDING = /^(\d{12})-([0-9a-f-]{36})\.json$/i;
const STASH = "stash.json";
const SENT = /^sent-([A-Za-z0-9_-]{1,120})\.json$/;
const sentFile = (page: string) => `sent-${page}.json`;

export class InkOutbox {
  private writes: Promise<unknown> = Promise.resolve();

  private constructor(
    readonly directory: string,
    private readonly items: StoredInkCommit[],
    private strokes: InkStroke[],
    /** The strokes sent from this device, by their page. Undefined until they are read. */
    private readonly sent: Map<string, Promise<Set<string>> | undefined>,
  ) {}

  /** `directory` (共有教材の記録のフォルダの `ink/`) を開く。書きかけで読めないファイルは読まない。 */
  static async open(directory: string): Promise<InkOutbox> {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const items: StoredInkCommit[] = [];
    const sent = new Map<string, undefined>();
    for (const name of (await fs.readdir(directory)).sort()) {
      const page = SENT.exec(name)?.[1];
      if (page) sent.set(page, undefined);
      if (!PENDING.test(name)) continue;
      const value = parseStored(await fs.readFile(path.join(directory, name), "utf8").catch(() => ""));
      if (value) items.push(value);
    }
    const stash = await readList<InkStroke>(path.join(directory, STASH));
    // The app stopped when the write that puts them back was kept, and before they left the stash.
    const returned = new Set(items.flatMap((item) => item.returned ?? []));
    const outbox = new InkOutbox(directory, items, stash.filter(({ id }) => !returned.has(id)), sent);
    if (outbox.strokes.length < stash.length) await outbox.keepStash();
    return outbox;
  }

  /** 送る順の送信待ち。 */
  list(): StoredInkCommit[] {
    return this.items.map((item) => structuredClone(item));
  }

  /** 送信待ちに足す。 */
  async add({ moves, ...pending }: InkWrite, after: string | null): Promise<StoredInkCommit> {
    const sequence = (this.items.at(-1)?.sequence ?? 0) + 1;
    const item: StoredInkCommit = { ...structuredClone(pending), sequence, after };
    await this.write(item, moves);
    this.items.push(item);
    return structuredClone(item);
  }

  /** 当て直した書き込みに入れ替える (同じ順のまま、新しい operationId)。 */
  async replace(operationId: string, { moves, ...pending }: InkWrite): Promise<StoredInkCommit> {
    const index = this.items.findIndex((item) => item.request.operationId === operationId);
    if (index < 0) throw new Error("INK_COMMIT_UNKNOWN");
    const old = this.items[index];
    const item: StoredInkCommit = { ...structuredClone(pending), sequence: old.sequence, after: old.after };
    await this.write(item, moves);
    if (item.request.operationId !== old.request.operationId) await fs.rm(this.file(old), { force: true });
    this.items[index] = item;
    return structuredClone(item);
  }

  /** 受け付けられた (または送るものが無くなった) 書き込みを外す。 */
  async remove(operationId: string): Promise<void> {
    const index = this.items.findIndex((item) => item.request.operationId === operationId);
    if (index < 0) return;
    await fs.rm(this.file(this.items[index]), { force: true });
    this.items.splice(index, 1);
  }

  stash(): InkStroke[] {
    return structuredClone(this.strokes);
  }

  /** What the strokes of the stash were on. */
  stashPins(): InkPin[] {
    return this.strokes.map(({ pin }) => pin);
  }

  async addStash(strokes: readonly InkStroke[]): Promise<void> {
    if (!strokes.length) return;
    const known = new Set(this.strokes.map(stroke => stroke.id));
    const added = strokes.filter(stroke => !known.has(stroke.id));
    if (!added.length) return;
    const ids = new Set(added.map(({ id }) => id));
    this.strokes = [...this.strokes, ...structuredClone(added)];
    await this.keepStash().catch((error) => {
      this.strokes = this.strokes.filter(({ id }) => !ids.has(id));
      throw error;
    });
  }

  /** 控えを空にして、空にする前の控えを返す (新しいページに入れた、または捨てた)。 */
  async takeStash(): Promise<InkStroke[]> {
    const taken = this.strokes;
    await this.leaveStash(taken, () => this.keepStash());
    return taken;
  }

  /** Strokes of the stash go back into the material with `write`, which names them (`returned`). */
  async returnStash(strokes: readonly InkStroke[], write: () => Promise<unknown>): Promise<void> {
    await this.leaveStash(strokes, write);
    await this.keepStash();
  }

  /** Out of the stash at once, so that nothing else takes them too, and in it again if `kept` fails. */
  private async leaveStash(strokes: readonly InkStroke[], kept: () => Promise<unknown>): Promise<void> {
    const ids = new Set(strokes.map(({ id }) => id));
    const leaving = this.strokes.filter(({ id }) => ids.has(id));
    this.strokes = this.strokes.filter(({ id }) => !ids.has(id));
    await kept().catch((error) => {
      this.strokes = [...leaving, ...this.strokes];
      throw error;
    });
  }

  private keepStash(): Promise<void> {
    return this.keep(STASH, () => this.strokes);
  }

  /** One after the other, and each time all there is then: strokes are set aside, or sent, while others are. */
  private keep(name: string, all: () => readonly unknown[]): Promise<void> {
    const file = path.join(this.directory, name);
    const kept = this.writes.then(() => all().length ? durableWrite(file, JSON.stringify(all())) : fs.rm(file, { force: true }));
    this.writes = kept.catch(() => {});
    return kept;
  }

  /** The pages with strokes that were sent from this device. */
  sentPages(): string[] {
    return [...this.sent.keys()];
  }

  /** The strokes sent from this device to a page. */
  sentTo(page: string): Promise<ReadonlySet<string>> {
    return this.sentIds(page);
  }

  private sentIds(page: string): Promise<Set<string>> {
    const ids = this.sent.get(page) ?? readList<string>(path.join(this.directory, sentFile(page))).then((list) => new Set(list));
    this.sent.set(page, ids);
    return ids;
  }

  private async noteSent(moves: InkMoves, kind: "added" | "removed"): Promise<void> {
    for (const [page, move] of moves) {
      if (!move[kind].length || !SENT.test(sentFile(page)) || (kind === "removed" && !this.sent.has(page))) continue;
      const ids = await this.sentIds(page), before = ids.size;
      for (const id of move[kind]) if (kind === "added") ids.add(id); else ids.delete(id);
      if (ids.size !== before) await this.keep(sentFile(page), () => [...ids]);
    }
  }

  async forgetSent(page: string): Promise<void> {
    this.sent.delete(page);
    await this.keep(sentFile(page), () => []);
  }

  /** Kept, a request can be with the service at any time, even if no answer comes back. What it brings is noted before that. */
  private async write(item: StoredInkCommit, moves: InkMoves = new Map()): Promise<void> {
    await this.noteSent(moves, "added");
    await durableWrite(this.file(item), JSON.stringify(item));
    // This only keeps the record short.
    await this.noteSent(moves, "removed").catch(() => {});
  }

  private file(item: StoredInkCommit): string {
    return path.join(this.directory, `${String(item.sequence).padStart(12, "0")}-${item.request.operationId}.json`);
  }
}

async function readList<T>(file: string): Promise<T[]> {
  const value = await fs.readFile(file, "utf8").then((raw) => JSON.parse(raw) as unknown).catch(() => []);
  return Array.isArray(value) ? value as T[] : [];
}

function parseStored(raw: string): StoredInkCommit | undefined {
  try {
    const value = JSON.parse(raw) as Partial<StoredInkCommit>;
    if (value.version !== 1 || !Number.isInteger(value.sequence) || !value.request || !value.intent) return undefined;
    if (typeof value.request.operationId !== "string" || !(value.after === null || typeof value.after === "string")) return undefined;
    return value as StoredInkCommit;
  } catch {
    return undefined;
  }
}

/** 送っていない手書きがあるか (`ink/` を開かずに見る)。書きかけで終わったものも数える。フォルダが読めなければ投げる。 */
export async function hasUnsentInk(directory: string): Promise<boolean> {
  const names = await fs.readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return names.some((name) => /^\d{12}-/.test(name));
}

/** The strokes set aside are the person's, not the record's: the record in `to` gets just the ones of the record in `from`. */
export async function carryInkStash(from: string, to: string): Promise<void> {
  const strokes = await readList<InkStroke>(path.join(from, STASH));
  if (!strokes.length) return fs.rm(path.join(to, STASH), { force: true });
  await fs.mkdir(to, { recursive: true, mode: 0o700 });
  await durableWrite(path.join(to, STASH), JSON.stringify(strokes));
}

/** 送る先と、最新の取り直し。 */
export interface InkCommitTransport {
  post(request: InkCommitRequest): Promise<InkCommitResponse>;
  /** 最新の本文とまとまりと、見た revision。 */
  latest(): Promise<SharedNotebook>;
  /** 最新に新しい線を入れるときのまとまりの選び方 (`sharedInkChoice`)。 */
  choice?(shared: SharedNotebook): InkChunkChoice;
  /** Asks for an exchange with the service in so many milliseconds (`InkSession.settlePages`). */
  wake?(after: number): void;
}

export type InkSendResult =
  | { status: "accepted"; accepted: InkCommitAccepted; request: InkCommitRequest; reapplied: boolean }
  | { status: "nothing"; reapplied: true }
  | { status: "lost" }
  | { status: "reload" }
  | { status: "stopped"; error: string; operationId: string };

/** 断られて当て直す回数の上限。超えたら止めて理由を出す。 */
const REAPPLY_ATTEMPTS = 3;

/**
 * 送信待ちの先頭の書き込みを送る。断られたら決まりどおりやり直す (`afterInkCommit`)。
 * - 受け付けられたら送信待ちから外す。`reapplied` なら、手元の共有の文書は送ったものと違う (取り直して作り直す)。
 * - 応答が届かなければ、送信待ちに残したまま `lost` (後で同じ要求を送る)。
 * - 当て直しても教材に戻せなかった線は控えに入れる。
 */
export async function sendFirstInkCommit(outbox: InkOutbox, transport: InkCommitTransport): Promise<InkSendResult | undefined> {
  let item = outbox.list()[0];
  if (!item) return undefined;
  let reapplied = false;
  for (let attempt = 0; ; attempt++) {
    let response: InkCommitResponse;
    try {
      response = await transport.post(item.request);
    } catch {
      response = { status: "lost" };
    }
    const action = afterInkCommit(response);
    if (action === "accepted" && response.status === "ok") {
      await outbox.remove(item.request.operationId);
      return { status: "accepted", accepted: response.accepted, request: item.request, reapplied };
    }
    if (action === "resend") return { status: "lost" };
    if (action === "reload") return { status: "reload" };
    const error = response.status === "refused" ? response.error : action;
    if ((action !== "reapply" && action !== "rehome") || attempt >= REAPPLY_ATTEMPTS) return { status: "stopped", error, operationId: item.request.operationId };
    const latest = await transport.latest();
    const choice = transport.choice?.(latest);
    // Nothing is awaited until the request is made: a peer's stroke that came in between would be missing from it, and be erased.
    const again = reapplyInkCommit(latest, item, choice);
    // Reapplying an unplacement removes the whole layer, including strokes this editor never saw.
    // Save those before advancing the seen revision. A repeated refusal must not duplicate them.
    let unseen: InkStroke[] = [];
    if (error === "INK_CHUNK_CHANGED" && again.unplace.length) {
      const removing = new Set(again.unplace);
      const seen = new Set(item.intent.removed.map(entry => entry.stroke.id));
      unseen = readSharedNotebook(latest).ink?.chunks.flatMap(chunk =>
        removing.has(chunk.id) ? chunk.strokes.filter(stroke => !seen.has(stroke.id)) : []) ?? [];
    }
    let next = again.next;
    if (action === "rehome" && response.status === "refused")
      for (const chunkId of response.chunkIds ?? []) next = rehomeRefusedStrokes(again.read, next, chunkId, choice);
    const prepared = prepareInkCommit(latest, again.read, next, { unplace: again.unplace, bodyFrom: again.bodyFrom, kind: item.request.kind });
    prepared.body.destroy();
    for (const unit of prepared.units.values()) unit.destroy();
    again.bodyFrom.destroy();
    await outbox.addStash([...unseen, ...again.stash]);
    reapplied = true;
    if (!prepared.request.body && !prepared.request.chunks.length && !prepared.request.unplace?.length) {
      await outbox.remove(item.request.operationId);
      return { status: "nothing", reapplied: true };
    }
    item = await outbox.replace(item.request.operationId, {
      version: 1, request: prepared.request, intent: inkIntentOf(again.read, next, again.unplace), moves: inkMovesByPage(again.read, next),
    });
  }
}

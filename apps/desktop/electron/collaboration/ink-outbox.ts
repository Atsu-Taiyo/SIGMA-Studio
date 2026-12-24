import { promises as fs } from "node:fs";
import path from "node:path";
import type { InkStroke } from "../../src/features/document";
import {
  afterInkCommit, inkIntentOf, prepareInkCommit, readSharedNotebook, reapplyInkCommit, type InkCommitAccepted, type InkCommitRequest,
  type InkCommitResponse, type PendingInkCommit, type SharedNotebook,
} from "../../src/features/collaboration/model/ink-commit";
import { rehomeRefusedStrokes, type InkChunkChoice } from "../../src/lib/notebook-ink";
import { durableWrite } from "./journal";

/**
 * 送る前の手書きのまとめた書き込み (ink/commit) と控え。共有教材の記録のフォルダの `ink/` に、書き込みごとに 1 つの
 * ファイルで残す (docs/sigmadoc-21-server-changes.md「3」)。アプリを閉じても、同じ `operationId` で送り直す。
 *
 * - 順番: `after` は、この書き込みを作ったときに本文の記録で最後に送信待ちだった更新の operationId。本文の更新と
 *   まとめた書き込みは、作った順に送る (まとめた書き込みの本文の更新は、その前の本文の更新の上に作られている)。
 * - 控え (`stash.json`): 当て直しても教材に戻せなかった自分の線。利用者が「新しいページに入れる」か「捨てる」を選ぶまで残す。
 */
export interface StoredInkCommit extends PendingInkCommit {
  /** Never posted. Build its bytes only when the preceding edits have landed. */
  deferred?: true;
  /** 作った順。ファイル名の頭に付ける。 */
  sequence: number;
  /** 作ったときに本文の記録で最後に送信待ちだった更新 (無ければ null)。それが受け付けられるまで送らない。 */
  after: string | null;
}

const PENDING = /^(\d{12})-([0-9a-f-]{36})\.json$/i;
const STASH = "stash.json";

export class InkOutbox {
  private constructor(
    readonly directory: string,
    private readonly items: StoredInkCommit[],
    private strokes: InkStroke[],
  ) {}

  /** `directory` (共有教材の記録のフォルダの `ink/`) を開く。書きかけで読めないファイルは読まない。 */
  static async open(directory: string): Promise<InkOutbox> {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const items: StoredInkCommit[] = [];
    for (const name of (await fs.readdir(directory)).sort()) {
      if (!PENDING.test(name)) continue;
      const value = parseStored(await fs.readFile(path.join(directory, name), "utf8").catch(() => ""));
      if (value) items.push(value);
    }
    const stash = await fs.readFile(path.join(directory, STASH), "utf8").then((raw) => JSON.parse(raw) as unknown).catch(() => []);
    return new InkOutbox(directory, items, Array.isArray(stash) ? stash as InkStroke[] : []);
  }

  /** 送る順の送信待ち。 */
  list(): StoredInkCommit[] {
    return this.items.map((item) => structuredClone(item));
  }

  /** 送信待ちに足す。 */
  async add(pending: PendingInkCommit & { deferred?: true }, after: string | null): Promise<StoredInkCommit> {
    const sequence = (this.items.at(-1)?.sequence ?? 0) + 1;
    const item: StoredInkCommit = { ...structuredClone(pending), sequence, after };
    await durableWrite(this.file(item), JSON.stringify(item));
    this.items.push(item);
    return structuredClone(item);
  }

  /** 当て直した書き込みに入れ替える (同じ順のまま、新しい operationId)。 */
  async replace(operationId: string, pending: PendingInkCommit): Promise<StoredInkCommit> {
    const index = this.items.findIndex((item) => item.request.operationId === operationId);
    if (index < 0) throw new Error("INK_COMMIT_UNKNOWN");
    const old = this.items[index];
    const item: StoredInkCommit = { ...structuredClone(pending), sequence: old.sequence, after: old.after };
    await durableWrite(this.file(item), JSON.stringify(item));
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

  async addStash(strokes: readonly InkStroke[]): Promise<void> {
    if (!strokes.length) return;
    const known = new Set(this.strokes.map(stroke => stroke.id));
    const added = strokes.filter(stroke => !known.has(stroke.id));
    if (!added.length) return;
    const next = [...this.strokes, ...structuredClone(added)];
    await durableWrite(path.join(this.directory, STASH), JSON.stringify(next));
    this.strokes = next;
  }

  /** 控えを空にして、空にする前の控えを返す (新しいページに入れた、または捨てた)。 */
  async takeStash(): Promise<InkStroke[]> {
    const taken = this.strokes;
    await fs.rm(path.join(this.directory, STASH), { force: true });
    this.strokes = [];
    return taken;
  }

  private file(item: StoredInkCommit): string {
    return path.join(this.directory, `${String(item.sequence).padStart(12, "0")}-${item.request.operationId}.json`);
  }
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

/** 送る先と、最新の取り直し。 */
export interface InkCommitTransport {
  post(request: InkCommitRequest): Promise<InkCommitResponse>;
  /** 最新の本文とまとまりと、見た revision。 */
  latest(): Promise<SharedNotebook>;
  /** 最新に新しい線を入れるときのまとまりの選び方 (`sharedInkChoice`)。 */
  choice?(shared: SharedNotebook): InkChunkChoice;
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
    item = await outbox.replace(item.request.operationId, { version: 1, request: prepared.request, intent: inkIntentOf(again.read, next, again.unplace) });
  }
}

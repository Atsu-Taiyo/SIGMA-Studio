import type { InkStroke, SigmaDocument } from "@/features/document";
import {
  acceptInkRequest, applyInkIntent, applyInkIntents, inkIntentBase, inverseInkIntent, isEmptyInkIntent, landingIn, prepareInkCommit, seenInkRevisions,
  sharedChunkOf, withMissingChunks,
  type InkCommitRequest, type InkIntent, type SharedNotebook,
} from "../model/ink-commit";
import { MAX_UPDATE_BYTES, fromBase64 } from "../model/protocol";
import { untilChanged } from "../model/read-cache";
import type { SharedDocument } from "../model/shared-document";
import { settleMergedNotebook, settleNotebookEdit } from "@/lib/notebook";
import type { InkChunkChoice } from "@/lib/notebook-ink";
import { INK_CHUNK_SWITCH_BYTES, placedChunkIds } from "../model/ink-units";
import { InkOutbox, sendFirstInkCommit, type InkCommitTransport, type StoredInkCommit } from "./ink-outbox";
import { applyInkUpdate, readInkChanges, type HeldNotebook, type InkChangesRequest } from "./ink-sync";
import type { InkStore } from "./ink-store";

/**
 * 共有の 2.1 の教材の手書きを送る側 (docs/sigmadoc-21-server-changes.md「3」)。PC は main が、iPad は `BrowserSharedClient` が使う。
 *
 * - `accepted`: サーバーが受け付けた状態の写し (本文とまとまり)。自分の `/updates` は受け取りが済んでから、相手の更新は
 *   届いたときに、まとめた書き込みは受け付けられたときに当てる。送っていない本文の更新は入らない。
 * - 手書きの変更 (`InkIntent`) は、受け取ったときに `accepted` から要求を作って端末に残す (`InkOutbox`)。要求の本文は
 *   受け付けられた状態だけから作るので、送っていない本文の更新に依らない。
 * - 送る順は作った順: 手書きの変更は、その前に作った本文の更新 (`after`) が受け付けられてから送る。本文の更新は、
 *   送信待ちの最初の手書きの変更の `after` までを送り、その先は手書きの変更が受け付けられるまで待つ (`bodyLimit`)。
 * - ページの削除: 層を外す変更と、それと組の本文の更新 (`pairs`)。本文が断られたら、逆の変更で層を戻す (`bodyRefused`)。
 */
export type InkFlushResult =
  | { status: "idle" }
  | { status: "waiting"; for: string }
  | { status: "lost" }
  | { status: "reload" }
  | { status: "stopped"; error: string; operationId: string };

const PAIRS = "pairs.json";

export class InkSession {
  private constructor(
    private readonly outbox: InkOutbox,
    public accepted: SharedNotebook,
    private readonly transport: InkCommitTransport,
    private pairs: Record<string, InkIntent>,
  ) {}

  /** `store` (端末のこの共有教材の置き場所) を開く。`accepted` は、サーバーから取った今の状態。 */
  static async open(store: InkStore, accepted: SharedNotebook, transport: InkCommitTransport): Promise<InkSession> {
    const outbox = await InkOutbox.open(store);
    const pairs = await store.read(PAIRS).then((raw) => JSON.parse(raw ?? "{}") as Record<string, InkIntent>).catch(() => ({}));
    return new InkSession(outbox, accepted, transport, pairs);
  }

  /** 送信待ちの手書きの変更 (作った順)。画面はこれを `accepted` に重ねて出す (`applyInkIntents`)。 */
  pending(): InkIntent[] {
    return this.outbox.list().map((item) => item.intent);
  }

  /** 送信待ちの要求 (作った順)。 */
  list(): StoredInkCommit[] {
    return this.outbox.list();
  }

  /** 戻せなかった線の控え。 */
  stash(): InkStroke[] {
    return this.outbox.stash();
  }

  takeStash(): Promise<InkStroke[]> {
    return this.outbox.takeStash();
  }

  /**
   * 手書きの変更を送信待ちにする。`after` は、その前に作った本文の更新の最後 (無ければ null)。`pairedBody` は、
   * この変更と組の本文の更新 (ページの削除)。変更が何も無ければ何もしない。
   */
  async queue(intent: InkIntent, after: string | null, options: { kind?: InkCommitRequest["kind"]; pairedBody?: string } = {}): Promise<StoredInkCommit | undefined> {
    if (isEmptyInkIntent(intent)) return undefined;
    // An erase can target a still-unsent stroke, and an addition a still-unsent page.
    // Persist the intent now. Only a request built after those edits can name their Yjs items.
    // Nor can a request be built while a chunk that someone just placed is on its way, or from the copy of an earlier visit which
    // does not have the page yet.
    const pending = after || this.outbox.list().length || !this.whole() || !this.lands(intent)
      ? { version: 1 as const, deferred: true as const, intent, request: {
        protocol: 1 as const, epoch: this.accepted.epoch, operationId: crypto.randomUUID(), kind: options.kind ?? "manual" as const, chunks: [],
      } }
      : await this.prepare(intent, options.kind);
    if (!pending) return;
    const stored = await this.outbox.add(pending, after);
    if (options.pairedBody) await this.writePairs({ ...this.pairs, [options.pairedBody]: intent });
    return stored;
  }

  /** 送信待ちまで重ねた教材。`partial` でなければ、まだ届いていないまとまりがあると止まる。 */
  project(body: SharedDocument, partial = false) {
    const shared = { body, units: this.accepted.units };
    return settleMergedNotebook(applyInkIntents(inkIntentBase(partial ? withMissingChunks(shared) : shared), this.pending()).document);
  }

  private async prepare(intent: InkIntent, kind?: InkCommitRequest["kind"], operationId?: string) {
    // 読むところから要求を作るところまで、間に何も待たない。待つ間に届いた相手の線は `next` に無く、消したことになる。
    const base = inkIntentBase(this.accepted);
    const applied = applyInkIntent(base, intent, this.transport.choice?.(this.accepted));
    const read = settleMergedNotebook(base.document);
    const next = settleNotebookEdit(applied.document, read);
    const prepared = prepareInkCommit(this.accepted, read, next, { unplace: applied.unplace, seen: seenInkRevisions(intent), kind, operationId });
    prepared.body.destroy();
    for (const unit of prepared.units.values()) unit.destroy();
    await this.outbox.addStash(applied.stash);
    if (!prepared.request.body && !prepared.request.chunks.length && !prepared.request.unplace?.length) return undefined;
    return { version: 1 as const, request: prepared.request, intent };
  }

  /** 受け付けられた状態をサーバーから取り直す (知らないまとまりの更新が来た、つなぎ直した)。 */
  async refresh(): Promise<SharedNotebook> {
    // A layer placed while this is read can come without its chunk.
    for (let read = 0; read < 3; read++) {
      this.take(await this.transport.latest());
      if (this.whole()) break;
    }
    return this.accepted;
  }

  /** 本文が置いているまとまりが、全部ある。相手が新しく置いた層は、本文が先に、まとまりが後から届く。 */
  private whole(): boolean {
    const { body, units } = this.accepted;
    return placedIn(body).every((id) => units.has(id));
  }

  /** 受け付けられた状態を、持っているものとの差だけで新しくする。本文は先に `/sync` で新しくしておく。 */
  catchUp(request: InkChangesRequest): Promise<void> {
    return readInkChanges(this.accepted as HeldNotebook, request);
  }

  /**
   * サーバーから取った状態を写しにする。取っている間に届いた更新や受け付けられた書き込みは答えに無いことがあるので、
   * 今の写しと合わせる (同じ世代の中で、共有の文書は減らない)。層の無いまとまりは、サーバーと同じく手放す。
   */
  private take(latest: SharedNotebook): void {
    const { body, units, revisions } = this.accepted;
    latest.body.applyUpdate(body.snapshot());
    body.destroy();
    const placed = new Set(placedIn(latest.body));
    const [merged, seen] = [new Map(latest.units), new Map(latest.revisions)];
    for (const [id, unit] of units) {
      const read = merged.get(id);
      if (read && !sameBytes(read.snapshot(), unit.snapshot())) read.applyUpdate(unit.snapshot());
      else if (read || placed.has(id)) {
        read?.destroy();
        merged.set(id, unit);
      }
      if (merged.has(id)) seen.set(id, Math.max(seen.get(id) ?? 0, revisions.get(id) ?? 0));
      if (merged.get(id) !== unit) unit.destroy();
    }
    this.accepted = { ...latest, units: merged, revisions: seen };
  }

  /**
   * 一度送ろうとして届かなかった書き込みの線の置き場所 (ページや段落) が、その間に消えた。同じ要求のまま送ると、線は残った
   * ページに紛れるので、作り直して控えに入れる。受け付けられていて応答だけが届かなかったものは、線が写しにあるので作り直さない。
   */
  private outOfPlace({ intent }: StoredInkCommit): boolean {
    if (this.lands(intent)) return false;
    const mine = new Set(intent.added.map(({ stroke }) => stroke.id));
    return ![...this.accepted.units.values()].some((unit) => sharedChunkOf(unit).strokes.some(({ id }) => mine.has(id)));
  }

  /** 足した線の置き場所が、受け付けられた本文にある。 */
  private lands({ added }: InkIntent): boolean {
    return added.every(({ stroke }) => landing(this.accepted.body)(stroke.pin));
  }

  /** 本文の更新をここまで送ってよい: 送信待ちの最初の手書きの変更の `after`。手書きの送信待ちが無ければ undefined (制限なし)。 */
  bodyLimit(): string | null | undefined {
    const first = this.outbox.list()[0];
    return first ? first.after : undefined;
  }

  /** 受け付けられた本文の更新 (自分の `/updates` の受け取り、相手の更新) を写しに当てる。 */
  applyBody(update: Uint8Array): void {
    this.accepted.body.applyUpdate(update);
  }

  /** socket の `inkUpdate` を写しに当てる。知らないまとまりなら false (呼び出し側が取り直す)。 */
  applyChunk(message: { chunkId: string; update: string; seq: number }): boolean {
    return applyInkUpdate(this.accepted as HeldNotebook, message);
  }

  paired(operationId: string) {
    return Object.hasOwn(this.pairs, operationId);
  }

  /** 組の本文の更新が受け付けられた。 */
  async bodyAccepted(operationId: string): Promise<void> {
    if (!(operationId in this.pairs)) return;
    const { [operationId]: _done, ...rest } = this.pairs;
    void _done;
    await this.writePairs(rest);
  }

  /**
   * 本文の更新が断られた。組の手書きの変更 (層を外した) が受け付けられていれば、逆の変更で層と線を戻す。まだ送って
   * いなければ、送信待ちから外す (層は外れないまま)。戻したら true (利用者に知らせる)。
   */
  async bodyRefused(operationId: string, lastBody: string | null): Promise<boolean> {
    const intent = this.pairs[operationId];
    if (!intent) return false;
    await this.bodyAccepted(operationId);
    const waiting = this.outbox.list().find((item) => JSON.stringify(item.intent) === JSON.stringify(intent));
    if (waiting) {
      await this.outbox.remove(waiting.request.operationId);
      return true;
    }
    await this.queue(inverseInkIntent(intent), lastBody, { kind: "undo" });
    return true;
  }

  /**
   * 送れる手書きの変更を順に送る。`bodyPending(operationId)` は、その本文の更新がまだ受け付けられていないか。
   * 断られたら最新を取り直して当て直す (`sendFirstInkCommit`)。受け付けられたら写しに当てる。
   */
  async flush(bodyPending: (operationId: string) => boolean, onBody?: (request: InkCommitRequest) => Promise<void>): Promise<InkFlushResult> {
    for (;;) {
      const first = this.outbox.list()[0];
      if (!first) return { status: "idle" };
      if (first.after && bodyPending(first.after)) return { status: "waiting", for: first.after };
      if (!this.whole()) await this.refresh();
      if (first.deferred || this.outOfPlace(first)) {
        const prepared = await this.prepare(first.intent, first.request.kind, first.deferred && first.request.operationId);
        if (!prepared) {
          await this.outbox.remove(first.request.operationId);
          continue;
        }
        await this.outbox.replace(first.request.operationId, prepared);
      }
      const result = await sendFirstInkCommit(this.outbox, {
        post: (request) => this.transport.post(request),
        latest: () => this.refresh(),
        choice: this.transport.choice?.bind(this.transport),
      });
      if (!result) return { status: "idle" };
      if (result.status === "accepted") {
        this.accepted = acceptInkRequest(this.accepted, result.request, result.accepted);
        if (result.request.body) await onBody?.(result.request);
        continue;
      }
      if (result.status === "nothing") continue;
      if (result.status === "stopped") return { status: "stopped", error: result.error, operationId: first.request.operationId };
      return result;
    }
  }

  private async writePairs(pairs: Record<string, InkIntent>): Promise<void> {
    await this.outbox.store.write(PAIRS, JSON.stringify(pairs));
    this.pairs = pairs;
  }
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);
}

/** 本文の更新 (base64) を写しに当てるための復号。 */
export function bodyUpdateBytes(update: string): Uint8Array {
  return fromBase64(update, MAX_UPDATE_BYTES);
}

/**
 * 最新に新しい線を入れるときのまとまりの選び方: 状態が切り替えの大きさを超えたまとまりには入れず、層のある空の
 * まとまりは使い直す (`sharedInkChoice` と同じ決まりを、今の状態の大きさで)。
 */
export function inkChoiceOf({ body, units }: SharedNotebook): InkChunkChoice {
  const placed = placedIn(body);
  const full = new Set([...units].filter(([, unit]) => stateBytes(unit) > INK_CHUNK_SWITCH_BYTES).map(([id]) => id));
  const reuse = placed.filter((id) => !full.has(id) && units.has(id) && sharedChunkOf(units.get(id)!).strokes.length === 0);
  return { full, reuse, renewMoved: true };
}
const stateBytes = untilChanged((unit) => unit.snapshot().byteLength);
const placedIn = untilChanged((body) => placedChunkIds(body.project() as unknown as SigmaDocument));
const landing = untilChanged((body) => landingIn(body.project() as unknown as SigmaDocument));

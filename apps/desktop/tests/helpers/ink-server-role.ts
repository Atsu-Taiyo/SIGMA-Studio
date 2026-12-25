import assert from "node:assert/strict";
import { ZodError } from "zod";

import type { SigmaDocument } from "../../src/features/document";
import { readSharedNotebook, type InkCommitAccepted, type InkCommitRequest, type InkCommitResponse, type SharedNotebook } from "../../src/features/collaboration/model/ink-commit";
import { inkChunkSharedId, placedChunkIds, splitInkForSharing, type SharedInkChunk } from "../../src/features/collaboration/model/ink-units";
import { fromBase64, MAX_DOCUMENT_BYTES, toBase64 } from "../../src/features/collaboration/model/protocol";
import { SharedDocument } from "../../src/features/collaboration/model/shared-document";
import type { ObjectValue } from "../../src/features/collaboration/model/value";
import { allInkStrokes } from "../../src/lib/notebook-ink";
import { parseSigmaDocument } from "../../src/lib/sigma-doc-schema";

/**
 * 共有サーバーの手書きのまとめた書き込み (ink/commit、Internal #107) の役。端末の試験に要る決まりだけを持つ:
 * 本文とまとまりを 1 度に確定するか何も書かない、新しいまとまりは層を足す本文と一緒、層を外すのは `unplace` の
 * revision が最新のときだけ、線の ID は作られたまとまりから動かない、再送には同じ答え。
 */

const json = <T>(value: T): ObjectValue => JSON.parse(JSON.stringify(value)) as ObjectValue;

type Refusal = { error: string; chunkIds?: string[] };

/** サーバー役。受理した線と、消された理由を記録して、不変条件 (a) を確かめる。 */
export class InkServer {
  readonly id: string;
  epoch = 1;
  body = new SharedDocument();
  bodySeq = 0;
  units = new Map<string, { doc: SharedDocument; seq: number }>();
  owner = new Map<string, string>();
  receipts = new Map<string, { request: string; response: InkCommitResponse }>();
  /** 受理した線: どのまとまりの、どの seq で入ったか。 */
  accepted = new Map<string, { chunk: string; seq: number }>();
  /** はっきり消された線 (その線を見た端末が消した)。 */
  erased = new Set<string>();
  bodyUpdates: string[] = [];
  /** 本文の更新、まとめた書き込みを、この理由で断る (中身の検査で断られた場合の代わり)。 */
  refuseUpdates?: string;
  refuseCommits?: string;

  constructor(document: SigmaDocument, id = "shared") {
    this.id = id;
    this.body.initialize(json(splitInkForSharing(document).document), { sharedDocumentId: this.id, epoch: this.epoch });
    // 層の無い本文で始め、まとまりはまとめた書き込みで足す (共有の開始)。
    const { units } = splitInkForSharing(document);
    if (units.length) throw new Error("start without ink");
  }

  fetch(): SharedNotebook {
    return {
      sharedDocumentId: this.id, epoch: this.epoch, body: new SharedDocument(this.body.snapshot()),
      units: new Map([...this.units].map(([id, unit]) => [id, new SharedDocument(unit.doc.snapshot())])),
      revisions: new Map([...this.units].map(([id, unit]) => [id, unit.seq])),
    };
  }

  /**
   * `POST chunks` の組の形 ({ set: "latest", body: true, after, maxBytes })。置かれたまとまりを ID の順に、`maxBytes` ずつ。
   * 本文の状態は最初のページだけに付く。
   */
  chunks(input: { set: "latest"; body?: boolean; after?: string; maxBytes?: number }) {
    const placed = this.placed().sort();
    const from = input.after ? placed.findIndex((id) => id > input.after!) : 0;
    const page: { id: string; revision: number; strokes: number; state: string }[] = [];
    let size = 0;
    let index = from < 0 ? placed.length : from;
    for (; index < placed.length; index++) {
      const unit = this.units.get(placed[index])!;
      const state = toBase64(unit.doc.snapshot());
      if (page.length && size + state.length > (input.maxBytes ?? 8 * 1024 * 1024)) break;
      size += state.length;
      page.push({ id: placed[index], revision: unit.seq, strokes: this.strokesOf(placed[index]).length, state });
    }
    return {
      protocol: 1, epoch: this.epoch, role: "editor",
      set: { revision: this.bodySeq, body: { revision: this.bodySeq }, chunks: placed.map((id) => ({ id, revision: this.units.get(id)!.seq })) },
      ...(input.body && !input.after ? { body: toBase64(this.body.snapshot()) } : {}),
      chunks: page,
      ...(index < placed.length ? { next: page.at(-1)!.id } : {}),
    };
  }

  /** `POST chunks` の、持っているまとまりとの差の形 ({ have })。層の無いものも含む、今のすべてのまとまり。 */
  changes({ have, after = "", maxBytes = 8 * 1024 * 1024 }: { have: { id: string; vector?: string }[]; after?: string; maxBytes?: number }) {
    const held = new Map(have.map(({ id, vector }) => [id, vector]));
    const chunks: { id: string; revision: number; strokes: number; state?: string; update?: string }[] = [];
    let size = 0;
    let next: string | undefined;
    for (const [id, { doc, seq }] of [...this.units].sort(([a], [b]) => a < b ? -1 : 1)) {
      if (id <= after) continue;
      if (size >= maxBytes && chunks.length) { next = chunks.at(-1)!.id; break; }
      const vector = held.get(id);
      const data = toBase64(vector ? doc.difference(fromBase64(vector)) : doc.snapshot());
      size += data.length;
      chunks.push({ id, revision: seq, strokes: this.strokesOf(id).length, [vector ? "update" : "state"]: data });
    }
    return { protocol: 1, epoch: this.epoch, revision: this.bodySeq, chunks, unchanged: [], ...(next ? { next } : {}) };
  }

  placed(): string[] {
    return placedChunkIds(this.body.project() as unknown as SigmaDocument);
  }

  /** `POST updates` (本文だけ): 層を足せない。線のあるまとまりの層は外せない。読めない本文になる更新は断る。 */
  updates(update: Uint8Array): Refusal | undefined {
    if (this.refuseUpdates) return { error: this.refuseUpdates };
    const candidate = new SharedDocument(this.body.snapshot());
    candidate.applyUpdate(update);
    if (missesEarlier(candidate)) return { error: MISSING_EARLIER };
    if (this.body.changesOverlayContainer(update)) return { error: "OVERLAY_CONTAINER_CHANGED" };
    const unreadable = whyUnreadable(candidate);
    if (unreadable) return { error: unreadable };
    const before = new Set(this.placed());
    const after = placedChunkIds(candidate.project() as unknown as SigmaDocument);
    if (after.some((id) => !before.has(id))) return { error: "INK_CHUNK_REQUIRED" };
    const gone = [...before].filter((id) => !after.includes(id) && this.strokesOf(id).length > 0);
    if (gone.length) return { error: "INK_LAYER_HAS_STROKES" };
    this.body.applyUpdate(update);
    this.bodySeq++;
    return undefined;
  }

  commit(request: InkCommitRequest): InkCommitResponse {
    const text = JSON.stringify(request);
    const receipt = this.receipts.get(request.operationId);
    if (receipt) {
      if (receipt.request !== text) return { status: "refused", error: "OPERATION_REUSED" };
      return receipt.response.status === "ok" ? { status: "ok", accepted: { ...receipt.response.accepted, replayed: true } } : receipt.response;
    }
    const response = this.decide(request);
    this.receipts.set(request.operationId, { request: text, response });
    return response;
  }

  /**
   * `POST upgrade` of a 2.1 material: it is 2.2 in a new epoch, and otherwise as it was. The body and the chunks keep their Yjs
   * history, and only their headers change, so an update of the new epoch fits the old documents and takes their epoch away.
   */
  upgrade(): void {
    this.epoch++;
    this.body.doc.transact(() => {
      this.body.doc.getMap("header").set("epoch", this.epoch);
      this.body.doc.getMap("document").set("version", "2.2");
    });
    for (const { doc } of this.units.values()) doc.doc.getMap("header").set("epoch", this.epoch);
    this.receipts.clear();
  }

  /** What the service keeps as a version: the body as it is, and the material with its ink in it. */
  version() {
    return { state: this.body.snapshot(), document: this.check() };
  }

  /** `POST restore`: in a new epoch, the body is the version's with its Yjs history, and its ink is shared again as new chunks. */
  restore({ state, document }: ReturnType<InkServer["version"]>): void {
    this.epoch++;
    this.body = new SharedDocument(state);
    this.body.doc.getMap("header").set("epoch", this.epoch);
    const { units } = splitInkForSharing(document);
    this.units = new Map(units.map((unit) => {
      const doc = new SharedDocument();
      doc.initialize(json(unit), { sharedDocumentId: inkChunkSharedId(this.id, unit.id), epoch: this.epoch });
      return [unit.id, { doc, seq: 1 }];
    }));
    this.owner = new Map(units.flatMap(({ id, strokes }) => strokes.map((stroke) => [stroke.id, id] as const)));
    this.accepted = new Map([...this.owner].map(([stroke, chunk]) => [stroke, { chunk, seq: 1 }]));
    this.receipts.clear();
  }

  strokesOf(id: string): string[] {
    const unit = this.units.get(id);
    return unit ? (unit.doc.project() as unknown as SharedInkChunk).strokes.map((stroke) => stroke.id) : [];
  }

  private decide(request: InkCommitRequest): InkCommitResponse {
    const refuse = (error: string, chunkIds?: string[]): InkCommitResponse => ({ status: "refused", error, chunkIds });
    if (request.epoch !== this.epoch) return refuse("EPOCH_CHANGED");
    if (this.refuseCommits) return refuse(this.refuseCommits);
    if (request.chunks.length > 64) return refuse("INK_COMMIT_LIMIT");
    const body = new SharedDocument(this.body.snapshot());
    if (request.body) body.applyUpdate(fromBase64(request.body, MAX_DOCUMENT_BYTES));
    if (missesEarlier(body)) return refuse(MISSING_EARLIER);
    if (request.body && this.body.changesOverlayContainer(fromBase64(request.body, MAX_DOCUMENT_BYTES))) return refuse("OVERLAY_CONTAINER_CHANGED");
    const unreadable = whyUnreadable(body);
    if (unreadable) return refuse(unreadable);
    const before = new Set(this.placed());
    const after = placedChunkIds(body.project() as unknown as SigmaDocument);
    if (new Set(after).size !== after.length) return refuse("INK_LAYER_DUPLICATE");
    const removed = [...before].filter((id) => !after.includes(id));
    const unplace = request.unplace ?? [];
    if (removed.length !== unplace.length || removed.some((id) => !unplace.some((entry) => entry.id === id))) return refuse("INK_UNPLACE_MISMATCH");
    const changed = unplace.filter((entry) => (this.units.get(entry.id)?.seq ?? 0) > entry.revision).map((entry) => entry.id);
    if (changed.length) return refuse("INK_CHUNK_CHANGED", changed);
    const touched = new Map<string, SharedDocument>();
    for (const chunk of request.chunks) {
      const old = this.units.get(chunk.id);
      if (!after.includes(chunk.id) && !removed.includes(chunk.id)) return refuse("INK_CHUNK_UNPLACED", [chunk.id]);
      const doc = old ? new SharedDocument(old.doc.snapshot()) : new SharedDocument();
      doc.applyUpdate(fromBase64(chunk.update, MAX_DOCUMENT_BYTES));
      if (!old && doc.identity().sharedDocumentId !== inkChunkSharedId(this.id, chunk.id)) return refuse("INVALID_REQUEST");
      if (doc.snapshot().byteLength > 4 * 1024 * 1024) return refuse("INK_CHUNK_LIMIT", [chunk.id]);
      touched.set(chunk.id, doc);
    }
    for (const id of after) if (!this.units.has(id) && !touched.has(id)) return refuse("INK_CHUNK_REQUIRED", [id]);
    for (const [id, doc] of touched) {
      for (const stroke of (doc.project() as unknown as SharedInkChunk).strokes) {
        const owner = this.owner.get(stroke.id);
        if (owner && owner !== id) return refuse("INK_STROKE_ID_TAKEN", [id, owner]);
      }
    }
    // 確定する。
    const accepted: InkCommitAccepted = { chunks: [] };
    if (request.body) {
      this.body = body;
      accepted.body = ++this.bodySeq;
    }
    for (const [id, doc] of touched) {
      const previous = this.units.get(id)?.seq ?? 0;
      const had = new Set(this.strokesOf(id));
      const seq = previous + 1;
      this.units.set(id, { doc, seq });
      const now = new Set(this.strokesOf(id));
      for (const stroke of now) if (!had.has(stroke)) {
        this.owner.set(stroke, id);
        this.accepted.set(stroke, { chunk: id, seq });
      }
      for (const stroke of had) if (!now.has(stroke)) this.erased.add(stroke);
      accepted.chunks.push({ id, seq, previous });
    }
    // 外したまとまりの線は、外した端末が見ていたもの (revision で確かめた)。
    for (const entry of unplace) for (const stroke of this.strokesOf(entry.id)) this.erased.add(stroke);
    return { status: "ok", accepted };
  }

  /** 不変条件 (a): 受理した線は今の教材にあるか、その線を見た端末がはっきり消した。(b): 線の ID は 1 回だけ。 */
  check(): SigmaDocument {
    const document = readSharedNotebook(this.fetch());
    const present = allInkStrokes(document).map((stroke) => stroke.id);
    assert.equal(new Set(present).size, present.length);
    for (const id of this.accepted.keys()) assert(present.includes(id) || this.erased.has(id), `受理した線 ${id}`);
    return document;
  }
}

/**
 * 前の差分が届いていない更新。サーバーは 409 で受け付けない (#107)。
 */
export const MISSING_EARLIER = "EARLIER_UPDATE_MISSING";

/** 読めない本文を断る理由。サーバーと同じく、最初の 3 つの検査の名前と場所 (`#` は並びの中のどれか) だけを言う。 */
function whyUnreadable(document: SharedDocument): string | undefined {
  try {
    parseSigmaDocument(document.project());
    return undefined;
  } catch (error) {
    if (!(error instanceof ZodError)) return (error as Error).message;
    return error.issues.slice(0, 3).map(({ code, path }) => `${code}@${path.map((key) => typeof key === "number" ? "#" : key).join(".")}`).join(" ");
  }
}

function missesEarlier(document: SharedDocument): boolean {
  return document.doc.store.pendingStructs !== null || document.doc.store.pendingDs !== null;
}

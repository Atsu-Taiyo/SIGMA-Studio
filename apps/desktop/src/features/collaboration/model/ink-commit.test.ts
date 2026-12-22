import { describe, expect, it } from "vitest";

import type { InkStroke, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { addInkStrokes, allInkStrokes, createInkStroke, mapInkStrokes } from "@/lib/notebook-ink";
import { appendSheet, removeSheet, settleMergedNotebook as settleInk, settleNotebookEdit } from "@/lib/notebook";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import {
  acceptInkCommit, afterInkCommit, emptiedInkChunks, inkIntentOf, INK_COMMIT_MAX_CHUNKS, nextStartInkCommit, prepareInkCommit, readSharedNotebook, reapplyInkCommit,
  type InkCommitAccepted, type InkCommitRequest, type PendingInkCommit, type InkCommitResponse, type SharedNotebook,
} from "./ink-commit";
import { inkChunkSharedId, placedChunkIds, splitInkForSharing, type SharedInkChunk } from "./ink-units";
import { fromBase64, MAX_DOCUMENT_BYTES } from "./protocol";
import { SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";

/**
 * まとめた書き込み (ink/commit) を、サーバー役と端末で確かめる。サーバー役は、共有サーバーの決まり (#107) を
 * 端末の試験に要る分だけ持つ: 本文とまとまりを 1 度に確定するか何も書かない、新しいまとまりは層を足す本文と一緒、
 * 層を外すのは `unplace` の revision が最新のときだけ、線の ID は作られたまとまりから動かない、再送には同じ答え。
 */

const json = <T>(value: T): ObjectValue => JSON.parse(JSON.stringify(value)) as ObjectValue;
const p = (id: string, text = id) => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const S = (id: string) => ({ type: "pageSection", id });
const note = (content: unknown[]): SigmaDocument =>
  parseSigmaDocument({ ...createBlankDocument("手書き"), docId: "doc_ink_commit", version: "2.1", content });
const at = (id: string, section: string, dx: number): InkStroke => ({
  ...createInkStroke(Array.from({ length: 8 }, (_, k) => ({ x: k * 2, y: k, pressure: 0.5, time: k * 8 })), "pen", "#222222", 2,
    { type: "sheet", sectionId: section, leaf: 0, dx, dy: 40 }), id,
});
const ids = (document: SigmaDocument) => allInkStrokes(document).map((stroke) => stroke.id).sort();

type Refusal = { error: string; chunkIds?: string[] };

/** サーバー役。受理した線と、消された理由を記録して、不変条件 (a) を確かめる。 */
class InkServer {
  readonly id = "shared";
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

  constructor(document: SigmaDocument) {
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

  placed(): string[] {
    return placedChunkIds(this.body.project() as unknown as SigmaDocument);
  }

  /** `POST updates` (本文だけ): 層を足せない。線のあるまとまりの層は外せない。 */
  updates(update: Uint8Array): Refusal | undefined {
    const candidate = new SharedDocument(this.body.snapshot());
    candidate.applyUpdate(update);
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

  strokesOf(id: string): string[] {
    const unit = this.units.get(id);
    return unit ? (unit.doc.project() as unknown as SharedInkChunk).strokes.map((stroke) => stroke.id) : [];
  }

  private decide(request: InkCommitRequest): InkCommitResponse {
    const refuse = (error: string, chunkIds?: string[]): InkCommitResponse => ({ status: "refused", error, chunkIds });
    if (request.epoch !== this.epoch) return refuse("EPOCH_CHANGED");
    if (request.chunks.length > 64) return refuse("INK_COMMIT_LIMIT");
    const body = new SharedDocument(this.body.snapshot());
    if (request.body) body.applyUpdate(fromBase64(request.body, MAX_DOCUMENT_BYTES));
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
    expect(new Set(present).size).toBe(present.length);
    for (const id of this.accepted.keys()) expect(present.includes(id) || this.erased.has(id), `受理した線 ${id}`).toBe(true);
    return document;
  }
}

/** 端末。最後に取った共有の状態に書き、断られたら決まりどおりやり直す。 */
class Device {
  shared: SharedNotebook;
  stash: InkStroke[] = [];
  log: string[] = [];
  /** 当て直しても受け付けられなかった書き込みの理由。 */
  failed: string[] = [];

  constructor(readonly server: InkServer) {
    this.shared = server.fetch();
  }

  read(): SigmaDocument {
    return settleInk(readSharedNotebook(this.shared));
  }

  /** 取り直す。 */
  pull(): void {
    this.shared = this.server.fetch();
  }

  /** 編集して送る。`explicit` は利用者がページや層を消した書き込み (空になったまとまりの層を外す)。 */
  edit(change: (document: SigmaDocument) => SigmaDocument, options: { explicit?: boolean; send?: boolean } = {}) {
    const read = this.read();
    const next = settleNotebookEdit(change(read), read);
    const unplace = options.explicit ? emptiedInkChunks(read, next) : [];
    const prepared = prepareInkCommit(this.shared, read, next, { unplace });
    return { read, next, unplace, prepared };
  }

  /** 送り、断られたら取り直して当て直す (3 回まで)。 */
  send(pending: ReturnType<Device["edit"]>): InkCommitResponse {
    let { read, next, unplace, prepared } = pending;
    for (let attempt = 0; ; attempt++) {
      const response = this.server.commit(prepared.request);
      const action = afterInkCommit(response);
      this.log.push(response.status === "refused" ? response.error : action);
      if (action === "accepted" && response.status === "ok") {
        this.shared = acceptInkCommit(this.shared, prepared, response.accepted);
        return response;
      }
      if (action !== "reapply" || attempt >= 3) {
        this.failed.push(response.status === "refused" ? response.error : action);
        return response;
      }
      this.pull();
      const again = reapplyInkCommit(this.shared, { request: prepared.request, intent: inkIntentOf(read, next, unplace) });
      this.stash.push(...again.stash);
      ({ read, next, unplace } = again);
      prepared = prepareInkCommit(this.shared, read, next, { unplace, bodyFrom: again.bodyFrom });
    }
  }

  write(change: (document: SigmaDocument) => SigmaDocument, options: { explicit?: boolean } = {}): InkCommitResponse {
    return this.send(this.edit(change, options));
  }
}

const start = () => note([S("s0"), p("a"), S("s1"), p("b")]);
const draw = (...strokes: InkStroke[]) => (document: SigmaDocument) => addInkStrokes(document, strokes);
const erase = (...gone: string[]) => (document: SigmaDocument) => mapInkStrokes(document, (stroke) => (gone.includes(stroke.id) ? null : stroke));

describe("the combined ink write (ink/commit)", () => {
  it("creates a new chunk together with the body that places its layer, in one request", () => {
    const server = new InkServer(start());
    const device = new Device(server);
    const { prepared } = device.edit(draw(at("k1", "s0", 0)));
    expect(prepared.request.body).toBeTruthy();
    expect(prepared.request.chunks).toHaveLength(1);
    expect(prepared.request.kind).toBe("manual");
    expect(prepared.request.unplace).toBeUndefined();
    // 層だけの本文を本文の経路で送ると断られる (まとまりはまとめた書き込みでしか作れない)。
    expect(server.updates(fromBase64(prepared.request.body!, MAX_DOCUMENT_BYTES))).toEqual({ error: "INK_CHUNK_REQUIRED" });
    expect(device.send({ ...device.edit(draw(at("k1", "s0", 0))) }).status).toBe("ok");
    expect(ids(server.check())).toEqual(["k1"]);
    // 新しいまとまりは状態全体で、素性は <共有の ID>:<まとまりの ID> と今の世代。
    const [chunkId] = server.placed();
    expect(server.units.get(chunkId)!.doc.identity()).toMatchObject({ sharedDocumentId: `shared:${chunkId}`, epoch: 1 });
  });

  it("answers a resent request with the same answer, and refuses the same operation ID with other contents", () => {
    const server = new InkServer(start());
    const device = new Device(server);
    const pending = device.edit(draw(at("k1", "s0", 0)));
    // 送った要求は JSON のまま残し、応答が届かなければ同じものを送る。
    const saved = JSON.parse(JSON.stringify(pending.prepared.request)) as InkCommitRequest;
    const first = server.commit(pending.prepared.request);
    expect(afterInkCommit({ status: "lost" })).toBe("resend");
    const again = server.commit(saved);
    expect(again).toEqual(first.status === "ok" ? { status: "ok", accepted: { ...first.accepted, replayed: true } } : first);
    expect(server.units.size).toBe(1);
    expect(server.commit({ ...saved, chunks: [] })).toMatchObject({ status: "refused", error: "OPERATION_REUSED" });
  });

  it("sends a write kept on the device again with the same operation ID after a restart, and reapplies it from what it kept", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    a.write(draw(at("k1", "s1", 0)));
    // 送る前に残した書き込み (応答の前にアプリが閉じた)。
    const pending = a.edit(draw(at("a1", "s1", 10)));
    const kept = JSON.stringify({ version: 1, request: pending.prepared.request, intent: inkIntentOf(pending.read, pending.next) } satisfies PendingInkCommit);
    const first = server.commit(pending.prepared.request);
    expect(first.status).toBe("ok");
    // 起動し直して、残した要求をそのまま送る。受け付け済みなので同じ答え。
    const restored = JSON.parse(kept) as PendingInkCommit;
    expect(server.commit(restored.request)).toMatchObject({ status: "ok", accepted: { replayed: true } });
    expect(ids(server.check())).toEqual(["a1", "k1"]);

    // 届く前に、ほかの端末がページごと消した場合: 残した変更を最新に当て直し、ページの無い線は控えに残す。
    const b = new Device(server);
    const later = a.edit(draw(at("a2", "s1", 20), at("a3", "s0", 0)));
    const saved = JSON.parse(JSON.stringify({ version: 1, request: later.prepared.request, intent: inkIntentOf(later.read, later.next) })) as PendingInkCommit;
    b.write((document) => removeSheet(document, "s1"), { explicit: true });
    expect(afterInkCommit(server.commit(saved.request))).toBe("reapply");
    const fresh = new Device(server);
    const again = reapplyInkCommit(fresh.shared, saved);
    expect(again.stash.map((stroke) => stroke.id)).toEqual(["a2"]);
    expect(server.commit(prepareInkCommit(fresh.shared, again.read, again.next, { bodyFrom: again.bodyFrom }).request).status).toBe("ok");
    expect(ids(server.check())).toEqual(["a3"]);
  });

  it("moves its revision forward only when nobody wrote between (previous)", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    a.write(draw(at("k1", "s0", 0)));
    const [chunkId] = server.placed();
    expect(a.shared.revisions.get(chunkId)).toBe(1);
    const b = new Device(server);
    b.write(draw(at("k2", "s0", 20)));
    // a はまだ k2 を見ていない。a の次の書き込みの seq は 3 だが、previous が 2 で手元 (1) と違うので進めない。
    const response = a.write(draw(at("k3", "s0", 40)));
    expect(response.status).toBe("ok");
    expect(server.units.get(chunkId)!.seq).toBe(3);
    expect(a.shared.revisions.get(chunkId)).toBe(1);
  });

  it("keeps the layer of a chunk it emptied, so a stroke written there meanwhile stays shown (the order #107 found)", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    a.write(draw(at("k1", "s0", 0)));
    a.write(erase("k1"));
    const [x] = server.placed();
    expect(ids(a.read())).toEqual([]);
    const b = new Device(server);
    // b は空のまとまり X に書く (使い回し)。a は X を空と読んだまま、ほかの編集をする。
    b.write((document) => addInkStrokes(document, [at("b1", "s0", 10)], { choice: { reuse: [x] } }));
    expect(server.strokesOf(x)).toEqual(["b1"]);
    a.write(draw(at("a1", "s1", 0)));
    expect(server.placed()).toContain(x);
    expect(ids(server.check())).toEqual(["a1", "b1"]);
  });

  it("removes a page with its layer, and sends it again with the new revision when someone wrote there meanwhile", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    a.write(draw(at("k1", "s1", 0)));
    const [x] = server.placed();
    const b = new Device(server);
    b.write(draw(at("b1", "s1", 30)));
    expect(server.strokesOf(x)).toEqual(["k1", "b1"]);
    // a は b1 を見ずにページ s1 を消す。外す X の revision が古いので断られ、取り直して新しい revision で送り直す。
    const response = a.write((document) => removeSheet(document, "s1"), { explicit: true });
    expect(a.log).toEqual(["accepted", "INK_CHUNK_CHANGED", "accepted"]);
    expect(response.status).toBe("ok");
    expect(server.placed()).not.toContain(x);
    const document = server.check();
    expect(ids(document)).toEqual([]);
    expect(document.content.some((block) => block.id === "s1")).toBe(false);
  });

  it("does not take a layer off as a side effect of another edit, even when the edit empties it", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    a.write(draw(at("k1", "s0", 0)));
    const [x] = server.placed();
    const { prepared } = a.edit(erase("k1"));
    expect(prepared.request.unplace).toBeUndefined();
    a.send({ ...a.edit(erase("k1")) });
    expect(server.placed()).toEqual([x]);
  });

  it("puts its strokes into a new chunk when someone took the layer off, and keeps them aside when the page is gone", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    a.write(draw(at("k1", "s0", 0), at("k2", "s1", 0)));
    const b = new Device(server);
    // a は手元で 2 本足す (未送信)。その間に b が両方のページの線を消し、層を外す。s1 はページごと消す。
    const pending = a.edit(draw(at("a1", "s0", 10), at("a2", "s1", 10)));
    b.write((document) => removeSheet(erase("k1")(document), "s1"), { explicit: true });
    expect(server.placed()).toEqual([]);
    const response = a.send(pending);
    expect(response.status).toBe("ok");
    expect(a.log).toEqual(["accepted", "INK_CHUNK_UNPLACED", "accepted"]);
    expect(ids(server.check())).toEqual(["a1"]);
    // s1 はもう無いので、a2 は教材に戻さず控えに残す。
    expect(a.stash.map((stroke) => stroke.id)).toEqual(["a2"]);
    expect(server.placed()).toHaveLength(1);
  });

  it("gives a moved stroke a new ID, and the server refuses a stroke ID that another chunk holds", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    a.write(draw(at("k1", "s0", 0)));
    const [x] = server.placed();
    // 線を別のまとまりへ移すのに ID を替え忘れた要求は断られる。
    const read = a.read();
    const wrong = addInkStrokes(erase("k1")(read), [at("k1", "s1", 0)], { choice: { full: new Set([x]) } });
    const request = prepareInkCommit(a.shared, read, wrong).request;
    const refused = server.commit(request);
    expect(refused).toMatchObject({ status: "refused", error: "INK_STROKE_ID_TAKEN" });
    expect(afterInkCommit(refused)).toBe("reapply");
    // 当て直すと、元を消して新しい ID で足す。
    a.pull();
    const again = reapplyInkCommit(a.shared, { request, intent: inkIntentOf(read, wrong) });
    const response = server.commit(prepareInkCommit(a.shared, again.read, again.next, { bodyFrom: again.bodyFrom }).request);
    expect(response.status).toBe("ok");
    const strokes = allInkStrokes(server.check());
    expect(strokes).toHaveLength(1);
    expect(strokes[0].id).not.toBe("k1");
    expect(strokes[0].pin).toMatchObject({ sectionId: "s1" });
  });

  it("restores a removed layer with the kept chunk by putting the layer back (undo)", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    a.write(draw(at("k1", "s1", 0)));
    const before = a.read();
    a.write((document) => removeSheet(document, "s1"), { explicit: true });
    expect(server.placed()).toEqual([]);
    // 取り消し: ページと層を戻す本文。まとまりはサーバーに残してあるので、層を戻せばそのまま戻る。
    const read = a.read();
    const prepared = prepareInkCommit(a.shared, read, before, { kind: "undo" });
    expect(prepared.request.chunks).toEqual([]);
    const response = server.commit(prepared.request);
    expect(response.status).toBe("ok");
    expect(ids(server.check())).toEqual(["k1"]);
  });

  it("starts sharing with a body without layers, then adds the chunks in requests within the limits", { timeout: 60_000 }, () => {
    const pages = Array.from({ length: 30 }, (_, i) => [S(`s${i}`), p(`a${i}`)]).flat();
    let material = note(pages);
    // ページごとに 5 つのまとまり (150 個)。
    for (let i = 0; i < 30; i++)
      for (let k = 0; k < 5; k++)
        material = addInkStrokes(material, [at(`p${i}_${k}`, `s${i}`, k * 20)], { choice: { full: new Set(placedChunkIds(material)) } });
    expect(material.ink!.chunks).toHaveLength(150);
    const server = new InkServer(note(pages));
    const device = new Device(server);
    const sizes: number[] = [];
    for (let prepared = nextStartInkCommit(device.shared, material); prepared; prepared = nextStartInkCommit(device.shared, material)) {
      sizes.push(prepared.request.chunks.length);
      expect(prepared.request.chunks.length).toBeLessThanOrEqual(INK_COMMIT_MAX_CHUNKS);
      const response = server.commit(prepared.request);
      expect(response.status).toBe("ok");
      if (response.status === "ok") device.shared = acceptInkCommit(device.shared, prepared, response.accepted);
    }
    expect(sizes).toEqual([64, 64, 22]);
    // 全部送り終えると、共有の教材は元の教材と同じ線を同じ重なりの順で持つ。
    const shared = server.check();
    expect(placedChunkIds(shared)).toEqual(placedChunkIds(material));
    expect(allInkStrokes(shared)).toEqual(allInkStrokes(material));
  });

  it("maps every refusal to the step the rules name", () => {
    const refused = (error: string, chunkIds?: string[]): InkCommitResponse => ({ status: "refused", error, chunkIds });
    for (const error of ["INK_CHUNK_CHANGED", "INK_CHUNK_REQUIRED", "INK_CHUNK_UNPLACED", "INK_STROKE_ID_TAKEN", "INK_PIN_INVALID", "INK_UNPLACE_MISMATCH"])
      expect(afterInkCommit(refused(error, ["x"]))).toBe("reapply");
    expect(afterInkCommit(refused("INK_CHUNK_LIMIT", ["x"]))).toBe("rehome");
    expect(afterInkCommit(refused("INK_CHUNK_LIMIT"))).toBe("stop");
    expect(afterInkCommit(refused("INK_COMMIT_LIMIT"))).toBe("split");
    expect(afterInkCommit(refused("EPOCH_CHANGED"))).toBe("reload");
    expect(afterInkCommit(refused("READ_ONLY"))).toBe("stop");
  });

  it("keeps every accepted stroke for many writes, erasures and page removals by two devices in a fixed order", { timeout: 60_000 }, () => {
    let seed = 7;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const server = new InkServer(note([S("s0"), p("a"), S("s1"), p("b"), S("s2"), p("c")]));
    const devices = [new Device(server), new Device(server)];
    let count = 0;
    for (let step = 0; step < 300; step++) {
      const device = devices[Math.floor(random() * 2)];
      const choice = random();
      const sections = device.read().content.filter((block) => block.type === "pageSection").map((block) => block.id);
      if (choice < 0.1) device.pull();
      else if (choice < 0.2) device.write((document) => appendSheet(document));
      else if (choice < 0.6) {
        // 半分は新しいまとまりに入れる (ページごとに別のまとまりができ、ページを消すと層が外れる)。
        const stroke = at(`d${count++}`, sections[Math.floor(random() * sections.length)], random() * 200);
        const fresh = random() < 0.7;
        device.write((document) => addInkStrokes(document, [stroke], fresh ? { choice: { full: new Set(placedChunkIds(document)) } } : {}));
      }
      else if (choice < 0.85) {
        const present = allInkStrokes(device.read());
        if (present.length) device.write(erase(present[Math.floor(random() * present.length)].id));
      } else if (sections.length > 1) {
        device.write((document) => removeSheet(document, sections[Math.floor(random() * sections.length)]), { explicit: true });
      }
      server.check();
    }
    // どの書き込みも、断られても当て直して受け付けられた。層を外す書き込みは、ほかの端末の線と行き違って断られている。
    const log = devices.flatMap((device) => device.log);
    expect(devices.flatMap((device) => device.failed)).toEqual([]);
    expect(log).toContain("INK_CHUNK_CHANGED");
  });
});

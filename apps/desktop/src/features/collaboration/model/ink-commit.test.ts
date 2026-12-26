import { describe, expect, it } from "vitest";

import type { InkPin, InkStroke, OverlayShape, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { addInkStrokes, allInkStrokes, createInkStroke, mapInkStrokes } from "@/lib/notebook-ink";
import { appendSheet, removeSheet, settleMergedNotebook as settleInk, settleNotebookEdit } from "@/lib/notebook";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import {
  acceptInkCommit, afterInkCommit, applyInkIntent, applyInkIntents, emptiedInkChunks, inkIntentBase, inkIntentOf, inverseInkIntent, isEmptyInkIntent, parseInkIntent, seenInkRevisions, INK_COMMIT_MAX_CHUNKS, nextStartInkCommit, prepareInkCommit, readSharedNotebook, reapplyInkCommit, splitInkEdit,
  type InkCommitRequest, type InkIntent, type PendingInkCommit, type InkCommitResponse, type SharedNotebook,
} from "./ink-commit";
import { placedChunkIds, splitInkForSharing } from "./ink-units";
import { fromBase64, MAX_DOCUMENT_BYTES } from "./protocol";
import { SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";
import { InkServer, MISSING_EARLIER } from "../../../../tests/helpers/ink-server-role";

/** まとめた書き込み (ink/commit) を、サーバー役 (`tests/helpers/ink-server-role.ts`、#107 の決まり) と端末で確かめる。 */

const p = (id: string, text = id) => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const S = (id: string) => ({ type: "pageSection", id });
const note = (content: unknown[]): SigmaDocument =>
  parseSigmaDocument({ ...createBlankDocument("手書き"), docId: "doc_ink_commit", version: "2.1", content });
const at = (id: string, section: string, dx: number): InkStroke => ({
  ...createInkStroke(Array.from({ length: 8 }, (_, k) => ({ x: k * 2, y: k, pressure: 0.5, time: k * 8 })), "pen", "#222222", 2,
    { type: "sheet", sectionId: section, leaf: 0, dx, dy: 40 }), id,
});
const json = (value: unknown): ObjectValue => JSON.parse(JSON.stringify(value)) as ObjectValue;
const ids = (document: SigmaDocument) => allInkStrokes(document).map((stroke) => stroke.id).sort();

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

  /** 送信待ちの手書きの変更を、送る直前に受け付けられた状態から要求にして送る。 */
  sendIntent(intent: InkIntent): InkCommitResponse {
    const base = inkIntentBase(this.shared);
    const applied = applyInkIntent(base, intent);
    const read = settleInk(base.document);
    const next = settleNotebookEdit(applied.document, read);
    const prepared = prepareInkCommit(this.shared, read, next, { unplace: applied.unplace, seen: seenInkRevisions(intent) });
    return this.send({ read, next, unplace: applied.unplace, prepared });
  }

  /** 画面: 受け付けられた状態に送信待ちを重ねたもの。 */
  shown(intents: readonly InkIntent[]): SigmaDocument {
    return settleInk(applyInkIntents(inkIntentBase(this.shared), intents).document);
  }
}

const start = () => note([S("s0"), p("a"), S("s1"), p("b")]);
const draw = (...strokes: InkStroke[]) => (document: SigmaDocument) => addInkStrokes(document, strokes);
const dropLayer = (chunkId: string) => (document: SigmaDocument): SigmaDocument => {
  const overlay = document.pageLayout!.overlay!;
  const shapes = overlay.overlaySnapshot!.shapes.filter((shape) => shape.type !== "inkLayer" || (shape.props as { chunkId: string }).chunkId !== chunkId);
  const chunks = (document.ink?.chunks ?? []).filter((chunk) => chunk.id !== chunkId);
  return { ...document, pageLayout: { ...document.pageLayout!, overlay: { ...overlay, overlaySnapshot: { ...overlay.overlaySnapshot!, shapes } } }, ink: { chunks } };
};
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

  it("leaves the layer of a removed page when someone wrote on a page that stays meanwhile, and sets aside what the remover did not see", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    a.write(draw(at("k1", "s1", 0)));
    const [x] = server.placed();
    const b = new Device(server);
    b.write(draw(at("b1", "s0", 30)));
    b.write(draw(at("b2", "s1", 30)));
    expect(server.strokesOf(x)).toEqual(["k1", "b1", "b2"]);
    // a は b1 も b2 も見ずにページ s1 を消す。残るページの b1 は残り、消したページの b2 は a の控えに入る。
    const response = a.write((document) => removeSheet(document, "s1"), { explicit: true });
    expect(a.log).toEqual(["accepted", "INK_CHUNK_CHANGED", "accepted"]);
    expect(response.status).toBe("ok");
    expect(server.placed()).toEqual([x]);
    const document = server.check();
    expect(ids(document)).toEqual(["b1"]);
    expect(document.content.some((block) => block.id === "s1")).toBe(false);
    expect(a.stash.map(({ id }) => id)).toEqual(["b2"]);
  });

  it("leaves a stroke on a page whose body has not come yet when the layer's page is removed", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    a.write(draw(at("k1", "s1", 0)));
    const [x] = server.placed();
    const read = a.read();
    const removal = inkIntentOf(read, settleNotebookEdit(removeSheet(read, "s1"), read), { unplace: [x], revisions: a.shared.revisions });
    const b = new Device(server);
    const added = appendSheet(b.read()).content.at(-1)!.id;
    b.write((document) => ({ ...document, content: [...document.content, S(added) as SigmaDocument["content"][number]] }));
    b.write(draw(at("b1", added, 30)));
    // 線のまとまりだけが、足したページの本文より先に a に届いた。
    const latest = server.fetch();
    const applied = applyInkIntent(inkIntentBase({ body: a.shared.body, units: latest.units }), removal);
    expect(ids(applied.document)).toEqual(["b1"]);
    expect([applied.unplace, applied.stash]).toEqual([[], []]);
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

  it("keeps a stroke where its paragraph or figure still is, also without page starts, and sets it aside when that is gone", () => {
    const photo = { id: "photo", type: "image", x: 10, y: 10, props: { w: 40, h: 30, src: "data:image/png;base64,AA==" } } as unknown as OverlayShape;
    const pinned = (id: string, pin: InkPin) => ({ chunkId: "c", stroke: { ...at(id, "s0", 0), pin } });
    const text = (blockId: string): InkPin => ({ type: "text", blockId, offset: 0, dx: 0, dy: 0 });
    const figure = (shapeId: string): InkPin => ({ type: "figure", shapeId, rx: 0, ry: 0 });
    const added = [pinned("on_text", text("a")), pinned("on_photo", figure("photo")), pinned("on_paper", { type: "free" }),
      pinned("text_gone", text("b")), pinned("figure_gone", figure("other"))];
    for (const content of [[p("a")], [S("s0"), p("a")]]) {
      const plain = note(content), document = { ...plain, pageLayout: { ...plain.pageLayout, overlay: { overlaySnapshot: { shapes: [photo] } } } } as SigmaDocument;
      const applied = applyInkIntent({ document, placed: new Set() }, { added, changed: [], removed: [], placed: [], unplace: [] });
      expect(ids(applied.document)).toEqual(["on_paper", "on_photo", "on_text"]);
      expect(applied.stash.map((stroke) => stroke.id)).toEqual(["text_gone", "figure_gone"]);
    }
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

  it("builds the body of a combined write only from accepted state, so unsent typing before and after it still goes through", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    // 手元の本文 (画面のもと): 送っていない入力が載る。受け付けられた状態 (a.shared) とは別の文書。
    const local = new SharedDocument(a.shared.body.snapshot());
    const sent = local.vector();
    const typed = (text: string, shape?: unknown) => {
      const value = local.project() as unknown as SigmaDocument;
      const overlay = value.pageLayout!.overlay!;
      const snapshot = overlay.overlaySnapshot!;
      local.change(local.project(), json({
        ...value, content: value.content.map((block) => (block.id === "a" ? p("a", text) : block)),
        pageLayout: { ...value.pageLayout!, overlay: { ...overlay, overlaySnapshot: { ...snapshot, shapes: [...snapshot.shapes, ...(shape ? [shape] : [])] } } },
      }));
    };
    // 送っていない編集で図形を足し、その上に手書きの層を置く (層の位置が送っていない図形に依る)。
    typed("a 1", { id: "square", type: "geo", x: 10, y: 10, rotation: 0, props: { w: 40, h: 20, geo: "rectangle", fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "s" } });
    const first = local.difference(sent);
    const read = settleInk(readSharedNotebook({ ...a.shared, body: local }));
    const drawn = inkIntentOf(read, draw(at("k1", "s0", 0))(read));
    expect(drawn.placed.map(({ below }) => below)).toEqual(["square"]);
    const between = local.vector();
    typed("a 1 2");
    const second = local.difference(between);
    // 対照: 送っていない入力の載った本文から作ると、前の差分が届いていないので断られる。
    const fromLocal = { ...a.shared, body: local };
    const wrong = prepareInkCommit(fromLocal, read, settleNotebookEdit(applyInkIntent(inkIntentBase(fromLocal), drawn).document, read));
    expect(server.commit(wrong.request)).toMatchObject({ status: "refused", error: MISSING_EARLIER });
    // 送信を止めていた後で再開: まとめた書き込みを先に送っても、本文の更新はあとから届いて残らず当たる。
    expect(a.sendIntent(drawn).status).toBe("ok");
    expect(server.updates(first)).toBeUndefined();
    expect(server.updates(second)).toBeUndefined();
    expect(server.body.doc.store.pendingStructs).toBeNull();
    const document = server.check();
    expect(ids(document)).toEqual(["k1"]);
    expect(document.content.find((block) => block.id === "a")).toMatchObject({ children: [{ text: "a 1 2" }] });
    expect(document.pageLayout?.overlay?.overlaySnapshot?.shapes.map((shape) => shape.type).sort()).toEqual(["geo", "inkLayer"]);
  });

  it("takes the layer off before the page goes, and puts it back with its strokes when the page removal is refused", () => {
    for (const refused of [false, true]) {
      const server = new InkServer(start());
      const a = new Device(server);
      a.write(draw(at("k1", "s1", 0), at("k2", "s0", 0)));
      a.write((document) => addInkStrokes(document, [at("k3", "s1", 20)], { choice: { full: new Set(placedChunkIds(document)) } }));
      const order = server.placed();
      const read = a.read();
      const next = settleNotebookEdit(removeSheet(read, "s1"), read);
      const unplace = emptiedInkChunks(read, next);
      expect(unplace).toEqual([order[1]]);
      const { intent, body } = splitInkEdit(read, next, { unplace, revisions: a.shared.revisions });
      // 本文の側は層と線に触れない。ページだけが消える。
      expect(placedChunkIds(body)).toEqual(order);
      expect(body.content.some((block) => block.id === "s1")).toBe(false);
      const local = new SharedDocument(a.shared.body.snapshot());
      const sent = local.vector();
      local.change(local.project(), json(splitInkForSharing(body).document));
      const pageRemoval = local.difference(sent);
      // 層を外すのを先に受け付けてもらう。
      expect(a.sendIntent(intent).status).toBe("ok");
      expect(server.placed()).toEqual([order[0]]);
      server.refuseUpdates = refused ? "SHARED_DOCUMENT_INVALID" : undefined;
      const answer = server.updates(pageRemoval);
      if (!refused) {
        expect(answer).toBeUndefined();
        const document = server.check();
        expect(document.content.some((block) => block.id === "s1")).toBe(false);
        expect(ids(document)).toEqual(["k2"]);
        continue;
      }
      // 本文が断られた: ページは残るので、線を隠したままにせず、層を元の位置に戻す (まとまりはサーバーに残してある)。
      expect(answer).toEqual({ error: "SHARED_DOCUMENT_INVALID" });
      a.pull();
      const undo = inverseInkIntent(intent);
      expect(a.sendIntent(undo).status).toBe("ok");
      expect(server.placed()).toEqual(order);
      const document = server.check();
      expect(document.content.some((block) => block.id === "s1")).toBe(true);
      // 消した線を同じまとまりに戻すと、共有の文書は消した ID を使い直さないので新しい ID になる (中身と置き場所は同じ)。
      const strokes = allInkStrokes(document);
      expect(strokes).toHaveLength(3);
      const restored = strokes.find((stroke) => stroke.id.startsWith("k1"))!;
      expect({ ...restored, id: "k1" }).toEqual(allInkStrokes(read).find((stroke) => stroke.id === "k1"));
      expect(ids(a.read())).toEqual(ids(document));
    }
  });

  it("checks an intent a window sends before main takes it", () => {
    const read = start();
    const intent = inkIntentOf(read, draw(at("k1", "s0", 0))(read));
    expect(parseInkIntent(JSON.parse(JSON.stringify(intent)))).toEqual(intent);
    for (const broken of [
      null, {}, { ...intent, added: "k1" },
      { ...intent, added: [{ chunkId: "x y", stroke: intent.added[0].stroke }] },
      { ...intent, added: [{ chunkId: "ink_chunk_a", stroke: { ...intent.added[0].stroke, data: 3 } }] },
      { ...intent, placed: [{ ...intent.placed[0], layer: { ...intent.placed[0].layer, type: "geo" } }] },
    ]) expect(() => parseInkIntent(broken)).toThrow("INVALID_INK_INTENT");
  });

  it("shows pending ink over the accepted state, and an undo while pending leaves nothing to send", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    a.write(draw(at("k1", "s0", 0)));
    const read = a.read();
    const drawn = inkIntentOf(read, draw(at("k2", "s0", 20))(read));
    const erased = inkIntentOf(read, erase("k1")(read));
    expect(ids(a.shown([drawn]))).toEqual(["k1", "k2"]);
    expect(ids(a.shown([drawn, erased]))).toEqual(["k2"]);
    // 取り消し・やり直し: 逆の変更を重ねる。受け付けられた状態 (a.shared) は送るまで変わらない。
    expect(ids(a.shown([drawn, erased, inverseInkIntent(erased)]))).toEqual(["k1", "k2"]);
    expect(ids(a.shown([drawn, erased, inverseInkIntent(erased), inverseInkIntent(drawn)]))).toEqual(["k1"]);
    expect(ids(a.read())).toEqual(["k1"]);
    // 送るときも同じ順に当てる: 取り消した変更は、合わせると何も無い。
    const base = inkIntentBase(a.shared);
    const net = applyInkIntents(base, [drawn, inverseInkIntent(drawn)]).document;
    expect(isEmptyInkIntent(inkIntentOf(base.document, net))).toBe(true);
    // やり直した線は、受け付けられると画面と同じになる。
    const shown = a.shown([drawn, inverseInkIntent(drawn), inverseInkIntent(inverseInkIntent(drawn))]);
    expect(a.sendIntent(drawn).status).toBe("ok");
    expect(ids(server.check())).toEqual(ids(shown));
  });

  it("keeps the screen and the accepted state the same when someone else took off the layer a pending write uses", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    a.write(draw(at("k1", "s0", 0), at("k2", "s0", 20)));
    const [x] = server.placed();
    const read = a.read();
    // a は X の k1 を消し、X に a1 を足す (送信待ち)。その間に b が層 X を外す。
    const pending = inkIntentOf(read, draw(at("a1", "s0", 40))(erase("k1")(read)));
    expect(pending.added.map(({ chunkId }) => chunkId)).toEqual([x]);
    const b = new Device(server);
    b.write(dropLayer(x), { explicit: true });
    expect(server.placed()).toEqual([]);
    a.pull();
    const shown = a.shown([pending]);
    expect(ids(shown)).toEqual(["a1"]);
    expect(a.sendIntent(pending).status).toBe("ok");
    expect(server.placed()).not.toContain(x);
    expect(ids(server.check())).toEqual(ids(shown));
    expect(ids(a.read())).toEqual(ids(shown));
  });

  it("does not send a layer removal when someone else already took the same layer off", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    a.write(draw(at("k1", "s0", 0)));
    const [x] = server.placed();
    const read = a.read();
    const pending = inkIntentOf(read, dropLayer(x)(read), { unplace: [x], revisions: new Map([[x, a.shared.revisions.get(x)!]]) });
    expect(pending.unplace.map(({ chunkId, revision }) => [chunkId, revision])).toEqual([[x, 1]]);
    const b = new Device(server);
    b.write(dropLayer(x), { explicit: true });
    a.pull();
    expect(ids(a.shown([pending]))).toEqual([]);
    const response = a.sendIntent(pending);
    expect(response.status).toBe("ok");
    expect(a.log.at(-1)).toBe("accepted");
    expect(server.placed()).toEqual([]);
  });

  it("puts a layer back where it was when the removal is undone", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    a.write(draw(at("k1", "s0", 0)));
    a.write((document) => addInkStrokes(document, [at("k2", "s0", 20)], { choice: { full: new Set(placedChunkIds(document)) } }));
    a.write((document) => addInkStrokes(document, [at("k3", "s0", 40)], { choice: { full: new Set(placedChunkIds(document)) } }));
    const order = server.placed();
    expect(order).toHaveLength(3);
    const middle = order[1];
    const read = a.read();
    const removal = inkIntentOf(read, dropLayer(middle)(read), { unplace: [middle], revisions: a.shared.revisions });
    expect(removal.unplace[0].below).not.toBeNull();
    expect(a.sendIntent(removal).status).toBe("ok");
    expect(server.placed()).toEqual([order[0], order[2]]);
    // 取り消し: 外した層を同じ位置に戻す。まとまりはサーバーに残してあるので線ごと戻る。
    const undo = inverseInkIntent(removal);
    expect(placedChunkIds(a.shown([undo]))).toEqual(order);
    expect(a.sendIntent(undo).status).toBe("ok");
    expect(server.placed()).toEqual(order);
    expect(ids(server.check())).toEqual(["k1", "k2", "k3"]);
  });

  it("sends the layer removal with the revision the user saw, and again with the new one when someone wrote there", () => {
    const server = new InkServer(start());
    const a = new Device(server);
    a.write(draw(at("k1", "s0", 0)));
    const [x] = server.placed();
    const read = a.read();
    const removal = inkIntentOf(read, dropLayer(x)(read), { unplace: [x], revisions: a.shared.revisions });
    const b = new Device(server);
    b.write(draw(at("b1", "s0", 30)));
    // a は b1 を取り込んでから送るが、外すのは見ていた revision (1) で。サーバーは変わったと断り、取り直して送り直す。
    a.pull();
    expect(a.shared.revisions.get(x)).toBe(2);
    expect(a.sendIntent(removal).status).toBe("ok");
    expect(a.log).toEqual(["accepted", "INK_CHUNK_CHANGED", "accepted"]);
    expect(server.placed()).toEqual([]);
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

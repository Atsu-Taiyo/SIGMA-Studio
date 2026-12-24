import { afterEach, describe, expect, it, vi } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { addInkStrokes, allInkStrokes, createInkStroke } from "@/lib/notebook-ink";
import { removeSheet, settleNotebookEdit } from "@/lib/notebook";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { InkStroke, SigmaDocument } from "@/features/document";
import type { CollaborationBridge, SharedInkState } from "../model/bridge";
import { inkIntentOf, prepareInkCommit, type InkIntent } from "../model/ink-commit";
import { fromBase64, toBase64 } from "../model/protocol";
import { InkServer } from "../../../../tests/helpers/ink-server-role";
import { RendererDocumentSession } from "./session";

const clean: (() => void)[] = [];
afterEach(() => clean.splice(0).forEach((close) => close()));
const line = (id: string): InkStroke => ({
  ...createInkStroke([{ x: 0, y: 0, pressure: 0.5, time: 0 }, { x: 3, y: 5, pressure: 0.5, time: 9 }],
    "pen", "#222222", 2, { type: "sheet", sectionId: "s1", leaf: 0, dx: 20, dy: 40 }), id,
});
const ids = (value: SigmaDocument) => allInkStrokes(value).map(s => s.id);
const base = () => parseSigmaDocument({ ...createBlankDocument(), version: "2.1", content: [
  { type: "pageSection", id: "s0" }, { type: "paragraph", id: "a", children: [{ type: "text", text: "初" }] },
  { type: "pageSection", id: "s1" }, { type: "paragraph", id: "b", children: [{ type: "text", text: "次" }] },
] });
async function open(ink = false) {
  const initial = base();
  const server = new InkServer(initial);
  if (ink) {
    const made = prepareInkCommit(server.fetch(), initial, addInkStrokes(initial, [line("a1")]));
    expect(server.commit(made.request).status).toBe("ok");
  }
  const state: SharedInkState = {
    chunks: [...server.units].map(([id, unit]) => ({ id, state: toBase64(unit.doc.snapshot()), revision: unit.seq })),
    pending: [], stash: [],
  };
  const calls: string[] = [];
  const update = vi.fn(async (_file: string, data: string, id: string) => {
    calls.push("body");
    server.body.applyUpdate(fromBase64(data));
    return void id;
  });
  const queueInk = vi.fn(async (_file: string, intent: InkIntent, options: { kind: string; pairedBody?: string }) => {
    calls.push(options.kind);
    state.pending.push(intent);
  });
  const takeInkStash = vi.fn(async () => state.stash.splice(0));
  const session = new RendererDocumentSession({
    binding: { protocol: 1, epoch: 1, sharedDocumentId: server.id, docId: initial.docId, localFileId: "f" },
    state: toBase64(server.body.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {},
  }, { inkState: async () => structuredClone(state), queueInk, update, takeInkStash } as unknown as CollaborationBridge);
  clean.push(() => session.destroy());
  const refresh = async () => {
    session.receive({ type: "ink", fileId: "f", pending: state.pending.length, stash: state.stash.length });
    await new Promise(resolve => setTimeout(resolve, 0));
  };
  await refresh();
  return { session, update, queueInk, takeInkStash, calls, state, refresh, server };
}

describe("shared notebook in the editor", () => {
  it("shows accepted, pending and still-saving lines without writing strokes to the body", async () => {
    const { session, state, refresh, queueInk, update } = await open(true);
    const read = session.project();
    expect(ids(read)).toEqual(["a1"]);
    state.pending.push(inkIntentOf(read, addInkStrokes(read, [line("p")])));
    await refresh();
    expect(ids(session.project())).toEqual(["a1", "p"]);
    const waiting = Promise.withResolvers<void>();
    queueInk.mockImplementationOnce(async (_file, intent) => { await waiting.promise; state.pending.push(intent); });
    const before = session.project();
    session.change(before, addInkStrokes(before, [line("local")]));
    await refresh();
    expect(ids(session.project())).toEqual(["a1", "p", "local"]);
    waiting.resolve();
    expect(await session.writesSaved()).toBe(true);
    expect(update).not.toHaveBeenCalled();
    expect(session.shared.project().ink).toBeUndefined();
    expect(ids(session.project())).toEqual(["a1", "p", "local"]);
  });

  it("keeps the last whole view while the ink of a new layer is on its way, and shows what is edited here meanwhile", async () => {
    const { session, state, refresh, server, update } = await open(true);
    const read = session.project();
    const theirs = server.fetch();
    const made = prepareInkCommit(theirs, read, addInkStrokes(read, [line("b1")], { choice: { full: new Set([state.chunks[0].id]) } }));
    expect(server.commit(made.request).status).toBe("ok");
    session.receive({ type: "update", fileId: "f", epoch: 1, update: made.request.body!, identity: { operationId: "peer", actorId: "peer", kind: "manual" } });
    expect(session.project()).toBe(read);
    // An edit of this window is seen at once, with the ink that is here.
    const drawn = session.change(read, addInkStrokes(read, [line("local")]));
    expect(ids(drawn)).toEqual(["a1", "local"]);
    const typed = structuredClone(drawn);
    Object.assign(typed.content[1], { children: [{ type: "text", text: "typed" }] });
    expect(session.change(drawn, typed).content[1]).toMatchObject({ children: [{ text: "typed" }] });
    expect(await session.writesSaved()).toBe(true);
    expect(update).toHaveBeenCalledOnce();
    expect(ids(session.project())).toEqual(["a1", "local"]);
    state.chunks = [...server.units].map(([id, unit]) => ({ id, state: toBase64(unit.doc.snapshot()), revision: unit.seq }));
    await refresh();
    expect(ids(session.project()).sort()).toEqual(["a1", "b1", "local"]);
    expect(session.project().content[1]).toMatchObject({ children: [{ text: "typed" }] });
  });

  it("defers ink while composing or drawing and retains the caret and typed text", async () => {
    const { session, state, refresh } = await open();
    const read = session.project();
    session.composition(true);
    session.drawing(true);
    state.pending.push(inkIntentOf(read, addInkStrokes(read, [line("p")])));
    await refresh();
    expect(ids(session.project())).toEqual([]);
    session.composition(false);
    expect(ids(session.project())).toEqual([]);
    const next = structuredClone(read);
    Object.assign(next.content[1], { children: [{ type: "text", text: "入力中" }] });
    session.change(read, next);
    const point = { blockId: "a", offset: 2 };
    session.setSelection({ anchor: point, head: point });
    session.drawing(false);
    await vi.waitFor(() => expect(ids(session.project())).toEqual(["p"]));
    expect(session.getSelection()).toMatchObject({ anchor: point, head: point });
    expect(session.project().content[1]).toMatchObject({ children: [{ text: "入力中" }] });
  });

  it("pairs a removed page with its seen revision and restores both parts in one step", async () => {
    const { session, update, queueInk, calls, state } = await open(true);
    const read = session.project();
    session.change(read, settleNotebookEdit(removeSheet(read, "s1"), read));
    await session.writesSaved();
    expect(calls).toEqual(["body", "manual"]);
    expect(queueInk.mock.calls[0][2].pairedBody).toBe(update.mock.calls[0][2]);
    expect(queueInk.mock.calls[0][1].unplace).toMatchObject([{ revision: state.chunks[0].revision }]);
    const restored = session.restore("undo")!;
    expect(restored.content.some(block => block.id === "s1")).toBe(true);
    expect(allInkStrokes(restored)).toHaveLength(1);
    expect(ids(session.restore("redo")!)).toEqual([]);
    await session.writesSaved();
    expect(calls).toEqual(["body", "manual", "body", "undo", "body", "redo"]);
  });

  it("removes a page with its ink again after a change that followed the undo by itself", async () => {
    const { session, update, queueInk } = await open(true);
    const read = session.project();
    session.change(read, settleNotebookEdit(removeSheet(read, "s1"), read));
    const restored = session.restore("undo")!;
    const followed = structuredClone(restored);
    followed.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [
      { id: "box", type: "geo", x: 10, y: 10, rotation: 0, props: { w: 40, h: 20, geo: "rectangle", fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "s" } },
    ] } };
    session.change(restored, followed, { coalesce: true });
    const redone = session.restore("redo")!;
    expect(redone.content.some(block => block.id === "s1")).toBe(false);
    expect(ids(redone)).toEqual([]);
    expect(redone.pageLayout?.overlay?.overlaySnapshot?.shapes).toMatchObject([{ id: "box" }]);
    await session.writesSaved();
    expect(queueInk.mock.calls.map(call => call[2].kind)).toEqual(["manual", "undo", "redo"]);
    expect(queueInk.mock.calls[2][2].pairedBody).toBe(update.mock.calls[3][2]);
  });

  it("undoes a line separately from the preceding text and uses a fresh id for redo", async () => {
    const { session, queueInk } = await open();
    const read = session.project();
    const typed = structuredClone(read);
    Object.assign(typed.content[1], { children: [{ type: "text", text: "typed" }] });
    const before = session.change(read, typed);
    session.change(before, addInkStrokes(before, [line("old")]));
    const undone = session.restore("undo")!;
    expect(ids(undone)).toEqual([]);
    expect(undone.content[1]).toMatchObject({ children: [{ text: "typed" }] });
    const redone = session.restore("redo")!;
    expect(ids(redone)).toHaveLength(1);
    expect(ids(redone)[0]).not.toBe("old");
    expect(ids(session.restore("undo")!)).toEqual([]);
    await session.writesSaved();
    expect(queueInk.mock.calls.map(call => call[2].kind)).toEqual(["manual", "undo", "redo", "undo"]);
  });

  it.each([true, false])("takes the stash once, place = %s", async place => {
    const { session, takeInkStash, state, refresh, calls } = await open();
    state.stash.push(line("kept"));
    await refresh();
    expect(session.stashCount).toBe(1);
    await session.resolveStash(place);
    await session.writesSaved();
    expect(takeInkStash).toHaveBeenCalledOnce();
    expect(session.stashCount).toBe(0);
    expect(calls).toEqual(place ? ["body", "manual"] : []);
    expect(ids(session.project())).toHaveLength(place ? 1 : 0);
    if (place) {
      expect(ids(session.project())[0]).not.toBe("kept");
      expect(allInkStrokes(session.project())[0].pin).toMatchObject({ type: "sheet", dx: 20, dy: 40 });
    }
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { addInkStrokes, allInkStrokes, createInkStroke } from "@/lib/notebook-ink";
import { removeSheet, settleNotebookEdit } from "@/lib/notebook";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { InkStroke, SigmaDocument } from "@/features/document";
import type { CollaborationBridge, SharedInkState } from "../model/bridge";
import { inkIntentOf, prepareInkCommit, type InkIntent } from "../model/ink-commit";
import { fromBase64, toBase64, type MemberRole, type SaveState } from "../model/protocol";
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

/** What the steps of an order have left: each its own mark, as the color of a line or as a word. */
const mark = (step: number) => `#00000${step}`;
const marksIn = (value: SigmaDocument) => [...allInkStrokes(value).map(stroke => stroke.color), ...JSON.stringify(value.content).match(/#00000\d/g) ?? []].sort();
/** The document with this word at the end of a paragraph, or with none of those words there. */
function withWord<Body extends { content: unknown }>(value: Body, block: number, word?: string): Body {
  const next = structuredClone(value), { children } = (next.content as { children: object[] }[])[block];
  if (word) children.push({ type: "text", text: word, marks: ["bold"] });
  else children.splice(1);
  return next;
}
/** A word of the AI, approved here, comes from the server. */
function approve({ session, server }: Awaited<ReturnType<typeof open>>, word: string) {
  const body = server.body.project(), vector = server.body.vector();
  server.body.change(body, withWord(body as { content: unknown }, 3, word) as typeof body);
  session.receive({ type: "update", fileId: "f", epoch: 1, update: toBase64(server.body.difference(vector)),
    identity: { actorId: "self", operationId: word, kind: "ai" }, approvalIds: [word] });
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

  // MISS.md R44: the material goes on to another version, and this device opens it by itself.
  it("shows the record it takes the place of until its own strokes are read, and says that input stops for a moment only", async () => {
    const { session: previous } = await open(true);
    const heard = vi.fn();
    previous.subscribe(heard);
    const input = (session: RendererDocumentSession) => session.writable ? "open" : session.replacing ? "stopped for a moment" : "closed";
    const hear = (status: SaveState, role: MemberRole = "editor", held?: boolean) => {
      heard.mockClear();
      previous.receive({ type: "status", fileId: "f", status, role, detail: { pendingOperations: 0, pendingAssets: 0, ...(held && { held }) } });
      return [input(previous), heard.mock.calls.length];
    };
    expect(hear("epoch-error")).toEqual(["stopped for a moment", 1]);
    // The person has to choose first: nothing more goes on by itself.
    expect(hear("epoch-error", "editor", true)).toEqual(["closed", 1]);
    expect(hear("saved")).toEqual(["open", 1]);
    expect(hear("epoch-error", "viewer")).toEqual(["closed", 1]);
    expect(hear("permission-error")).toEqual(["closed", 0]);
    expect(hear("saved")).toEqual(["open", 1]);
    previous.setInputPaused(true);
    expect(input(previous)).toBe("stopped for a moment");

    const now = base(), server = new InkServer(now);
    expect(server.commit(prepareInkCommit(server.fetch(), now, addInkStrokes(now, [line("n1")])).request).status).toBe("ok");
    const read: ((state: SharedInkState) => void)[] = [];
    const bridge = { inkState: () => new Promise<SharedInkState>(resolve => { read.push(resolve); }), queueInk: vi.fn() } as unknown as CollaborationBridge;
    const record = (before?: SigmaDocument) => {
      const session = new RendererDocumentSession({ ...previous.info, state: toBase64(server.body.snapshot()) }, bridge, undefined, before);
      clean.push(() => session.destroy());
      return session;
    };
    // No editor has taken the view with the strokes yet.
    expect(previous.shown).toBeUndefined();
    const view = previous.project();
    expect(previous.shown).toBe(view);
    // A material that is being opened has not been written to: it is not held for its strokes.
    const opened = record(), next = record(view);
    expect([input(opened), ids(opened.project())]).toEqual(["closed", []]);
    expect([input(next), ids(next.project())]).toEqual(["stopped for a moment", ["a1"]]);
    const chunks = [...server.units].map(([id, unit]) => ({ id, state: toBase64(unit.doc.snapshot()), revision: unit.seq }));
    read.splice(0).forEach(answer => answer({ chunks, pending: [], stash: [] }));
    await new Promise(resolve => setTimeout(resolve, 0));
    for (const session of [opened, next]) expect([input(session), ids(session.project())]).toEqual(["open", ["n1"]]);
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

  const kinds = ["type", "draw", "approve"] as const;
  const orders = kinds.flatMap(one => kinds.flatMap(two => kinds.map(three => [one, two, three])));
  it.each(orders.filter(order => order.includes("draw") && order.includes("approve")))("keeps lines in their order when a proposal is taken back: %s, %s, %s", async (...order) => {
    const proposals = [...order.keys()].filter(step => order[step] === "approve");
    for (const proposal of proposals) for (let undone = 0; undone < order.length - proposal; undone++) {
      const note = await open(), { session } = note;
      for (const [step, kind] of order.entries()) {
        const read = session.project();
        if (kind === "type") session.change(read, withWord(read, 1, mark(step)), { historyGroup: mark(step) });
        if (kind === "draw") session.change(read, addInkStrokes(read, [{ ...line(`line${step}`), color: mark(step) }]));
        await session.writesSaved();
        if (kind === "approve") approve(note, mark(step));
      }
      // What is there, and what can be redone. The last of each is the next.
      const there = [...order.keys()], gone: number[] = [];
      const seen = () => expect(marksIn(session.project()), `${undone} undone, then ${mark(proposal)} taken back`).toEqual(there.map(mark).sort());
      const undo = () => { gone.push(there.pop()!); session.restore("undo"); seen(); };
      const redo = () => { there.push(gone.pop()!); session.restore("redo"); seen(); };
      for (let i = 0; i < undone; i++) undo();
      expect(await session.restoreOperations([mark(proposal)])).toBe(true);
      gone.push(...there.splice(there.indexOf(proposal), 1));
      seen();
      for (let round = 0; round < 2; round++) {
        while (there.length) undo();
        expect(session.restore("undo")).toBeNull();
        while (gone.length) redo();
        expect(session.restore("redo")).toBeNull();
      }
    }
  });

  it("redoes a line after a proposal was taken back of which nothing was left", async () => {
    const note = await open(), { session } = note;
    approve(note, mark(0));
    const read = session.project();
    const erased = session.change(read, withWord(read, 3));
    expect(marksIn(erased)).toEqual([]);
    session.change(erased, addInkStrokes(erased, [{ ...line("line"), color: mark(1) }]));
    session.restore("undo");
    expect(await session.restoreOperations([mark(0)])).toBe(true);
    expect(marksIn(session.restore("redo")!)).toEqual([mark(1)]);
  });

  it("does not redo a line which was undone before a proposal was approved", async () => {
    const note = await open(), { session } = note;
    const read = session.project();
    session.change(read, addInkStrokes(read, [{ ...line("line"), color: mark(0) }]));
    session.restore("undo");
    await session.writesSaved();
    approve(note, mark(1));
    expect(session.restore("redo")).toBeNull();
    expect(marksIn(session.restore("undo")!)).toEqual([]);
    expect(marksIn(session.restore("redo")!)).toEqual([mark(1)]);
    expect(session.restore("redo")).toBeNull();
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

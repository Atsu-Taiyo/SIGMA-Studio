import { afterEach, describe, expect, it, vi } from "vitest";
import type { InkPin, OverlayShape, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { notebookSections, removeSheet, settleNotebookEdit, splitSheet } from "@/lib/notebook";
import { addInkStrokes, allInkStrokes, createInkStroke, withBodyShapes } from "@/lib/notebook-ink";
import { addSheet, carryFigures, duplicateSheets } from "@/lib/notebook-pages";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { CollaborationBridge } from "../model/bridge";
import { applyInkIntent, inkIntentBase, prepareInkCommit, type InkIntent } from "../model/ink-commit";
import { fromBase64, toBase64 } from "../model/protocol";
import type { ObjectValue } from "../model/value";
import { InkServer } from "../../../../tests/helpers/ink-server-role";
import { RendererDocumentSession } from "./session";

const clean: (() => void)[] = [];
afterEach(() => clean.splice(0).forEach(close => close()));

type Write = (doc: SigmaDocument) => SigmaDocument;
const line = (id: string, text = "") => ({ type: "paragraph" as const, id, children: text ? [{ type: "text" as const, text }] : [] });
const note = (content: unknown[] = [line("a", "はじめ")]) => parseSigmaDocument({ ...createBlankDocument("共有"), version: "2.1", content: [{ type: "pageSection", id: "s" }, ...content] });
const stroke = (pin: InkPin) => createInkStroke([{ x: 0, y: 0 }, { x: 30, y: 9 }], "pen", "#222222", 2, pin);
const square = (id: string, more: object = {}) => ({
  id, type: "geo", x: 10, y: 10, rotation: 0,
  props: { w: 40, h: 20, geo: "rectangle", fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "s" }, ...more,
}) as OverlayShape;
const shapesOf = (doc: SigmaDocument) => doc.pageLayout?.overlay?.overlaySnapshot?.shapes.filter(({ type }) => type !== "inkLayer") ?? [];

const lastPage = (doc: SigmaDocument) => notebookSections(doc).at(-1)!.id;
const typed = (id: (doc: SigmaDocument) => string, text: string): Write => doc => ({ ...doc, content: doc.content.map(block => block.id === id(doc) ? line(block.id, text) : block) });
const drawn: Write = doc => addInkStrokes(doc, [stroke({ type: "sheet", sectionId: lastPage(doc), leaf: 0, dx: 20, dy: 40 })]);
const withFigure = (shape: OverlayShape): Write => doc => withBodyShapes(doc, [...doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [], shape]);
const lastLine = (doc: SigmaDocument) => doc.content.at(-1)!.id;
/** The texts of the note, with a bar where a page begins. */
const read = (doc: SigmaDocument) => doc.content.map(block => block.type !== "paragraph" ? "|" : block.children.map(child => child.type === "text" ? child.text : "").join("")).join(" ");

/** Two people in one shared note, over a server which checks what they send. `hasInk`: the Web knows no strokes. */
async function open(initial = note(), hasInk = true) {
  const server = new InkServer(initial);
  const sessions: RendererDocumentSession[] = [];
  const hear = (from: number, update: string, operationId: string) => sessions.forEach((session, i) => {
    if (i !== from) session.receive({ type: "update", fileId: "f", epoch: 1, update, identity: { actorId: `person${from}`, operationId, kind: "manual" } });
  });
  const inkState = async () => ({
    chunks: [...server.units].filter(([id]) => server.placed().includes(id)).map(([id, unit]) => ({ id, state: toBase64(unit.doc.snapshot()), revision: unit.seq })), pending: [], stash: [],
  });
  type Kind = "manual" | "undo" | "redo";
  const commit = (intent: InkIntent, kind: Kind) => {
    const shared = server.fetch(), base = inkIntentBase(shared), { document, unplace } = applyInkIntent(base, intent);
    const { request } = prepareInkCommit(shared, base.document, document, { kind, unplace });
    expect(server.commit(request)).toMatchObject({ status: "ok" });
    if (request.body) hear(-1, request.body, request.operationId);
    for (const session of sessions) session.receive({ type: "ink", fileId: "f", pending: 0, stash: 0 });
  };
  for (const i of [0, 1]) {
    const staged = new Set<string>();
    const update = async (_file: string, data: string, id: string, kind: Kind, _epoch: number, _journal?: string, paired?: InkIntent) => {
      // The layers that go with a body go before it.
      if (paired) {
        expect(paired.unplace).not.toHaveLength(0);
        staged.add(id);
        commit(paired, kind);
      }
      expect(server.updates(fromBase64(data))).toBeUndefined();
      hear(i, data, id);
    };
    const queueInk = async (_file: string, intent: InkIntent, { kind, pairedBody }: { kind: Kind; pairedBody?: string }) => {
      if (!pairedBody || !staged.has(pairedBody)) commit(intent, kind);
    };
    const session = new RendererDocumentSession({
      binding: { protocol: 1, epoch: 1, sharedDocumentId: server.id, docId: initial.docId, localFileId: "f" },
      state: toBase64(server.body.snapshot()), role: "editor", status: "saved", actorId: `person${i}`, assets: {},
    }, { ...(hasInk && { inkState, queueInk }), update } as unknown as CollaborationBridge);
    sessions.push(session);
    clean.push(() => session.destroy());
  }
  const [mine, theirs] = sessions;
  const kept = vi.fn();
  mine.subscribeKeptPages(kept);
  /** What both see, which the server has too. */
  const settled = async () => {
    for (const session of sessions) await session.writesSaved();
    await new Promise(resolve => setTimeout(resolve, 0));
    const [seen, other] = sessions.map(session => session.project());
    expect(other).toEqual(seen);
    expect(allInkStrokes(server.check())).toEqual(allInkStrokes(seen));
    expect(read(server.check())).toBe(read(seen));
    return seen;
  };
  const write = async (session: RendererDocumentSession, change: Write) => {
    // Edits within half a second would be one step.
    session["undo"].stopCapturing();
    const before = session.project();
    session.change(before, settleNotebookEdit(change(before), before));
    return settled();
  };
  const restore = async (direction: "undo" | "redo") => { mine.restore(direction); return settled(); };
  let approvals = 0;
  /** A proposal of the AI that the first of them approves. */
  const approve = async (change: Write) => {
    const { body } = server.fetch(), vector = body.vector(), before = body.project(), id = `proposal ${++approvals}`;
    body.change(before, JSON.parse(JSON.stringify(change(before as unknown as SigmaDocument))) as ObjectValue);
    const update = toBase64(body.difference(vector));
    expect(server.updates(fromBase64(update))).toBeUndefined();
    const event = { type: "update" as const, fileId: "f", epoch: 1, update, identity: { actorId: "person0", operationId: id, kind: "ai" as const } };
    mine.receive({ ...event, approvalIds: [id] });
    theirs.receive(event);
    return settled();
  };
  await settled();
  return { mine, theirs, kept, write, restore, approve, settled };
}

describe("undo of a page that someone else has written on", () => {
  it.each<[string, Write]>([
    ["a stroke", drawn],
    ["text in its empty line", typed(lastLine, "ほかの人の文")],
    ["a stroke on its empty line", doc => addInkStrokes(doc, [stroke({ type: "text", blockId: lastLine(doc), offset: 0, dx: 5, dy: 5 })])],
    ["a figure under its empty line", doc => withFigure(square("theirs", { anchor: { type: "block", blockId: lastLine(doc), dy: 4 } }))(doc)],
    ["a comment on its empty line", doc => ({ ...doc, comments: [{ id: "c", anchor: { type: "block", blockId: lastLine(doc) }, messages: [{ id: "m", body: [{ type: "text", text: "ここは?" }], createdAt: "2026-12-25T00:00:00.000Z" }], createdAt: "2026-12-25T00:00:00.000Z" }] })],
  ])("keeps the page with %s, and the next undo takes the step before", async (_what, change) => {
    const { mine, theirs, kept, write, restore } = await open();
    await write(mine, typed(() => "a", "はじめに"));
    await write(mine, addSheet);
    const written = await write(theirs, change);
    expect(await restore("undo")).toEqual(written);
    expect(kept).toHaveBeenCalledOnce();
    const next = await restore("undo");
    expect(read(next)).toBe(read(written).replace("はじめに", "はじめ"));
    expect(allInkStrokes(next)).toEqual(allInkStrokes(written));
    expect(kept).toHaveBeenCalledOnce();
    expect(await restore("redo")).toEqual(written);
  });

  it("takes back its empty line when their own text is there, and a redo returns the line", async () => {
    const { mine, theirs, kept, write, restore } = await open();
    await write(mine, addSheet);
    const written = await write(theirs, doc => ({ ...doc, content: [...doc.content, line("theirs", "ほかの人の文")] }));
    expect(read(written)).toBe("| はじめ |  ほかの人の文");
    expect(read(await restore("undo"))).toBe("| はじめ | ほかの人の文");
    expect(kept).toHaveBeenCalledOnce();
    expect(read(await restore("redo"))).toBe(read(written));
    expect(read(await restore("undo"))).toBe("| はじめ | ほかの人の文");
  });

  it("takes back the stroke that came with the page and leaves theirs in the same layer", async () => {
    const { mine, theirs, kept, write, restore } = await open();
    const [own] = allInkStrokes(await write(mine, doc => drawn(addSheet(doc))));
    const written = await write(theirs, drawn);
    expect(written.ink?.chunks).toHaveLength(1);
    const left = await restore("undo");
    expect(left.content).toEqual(written.content);
    expect(allInkStrokes(left)).toEqual(allInkStrokes(written).filter(({ id }) => id !== own.id));
    expect(kept).toHaveBeenCalledOnce();
    const again = await restore("redo");
    expect(again.content).toEqual(written.content);
    expect(allInkStrokes(again).map(({ pin }) => pin)).toEqual(allInkStrokes(written).map(({ pin }) => pin));
    // Only the stroke is in that step now.
    expect(allInkStrokes(await restore("undo"))).toEqual(allInkStrokes(left));
  });

  it.each([["before", true], ["while", false]])("leaves a stroke that they drew in its layer %s it is taken back", async (_when, seen) => {
    const { mine, theirs, write, restore } = await open();
    const [own] = allInkStrokes(await write(mine, doc => drawn(addSheet(doc))));
    await write(theirs, doc => ({ ...doc, content: [...doc.content, line("theirs", "ほかの人の文")] }));
    const drawing = write(theirs, drawn);
    if (seen) await drawing;
    const left = await restore("undo");
    expect(read(left)).toBe("| はじめ | ほかの人の文");
    expect(allInkStrokes(left)).toHaveLength(1);
    expect(allInkStrokes(left)[0].id).not.toBe(own.id);
  });

  it("leaves a stroke that they drew in the layer of a step without a page", async () => {
    const { mine, theirs, kept, write, restore } = await open();
    const [own] = allInkStrokes(await write(mine, doc => drawn({ ...doc, content: [...doc.content, line("mine", "自分の文")] })));
    const written = await write(theirs, drawn);
    const left = await restore("undo");
    expect(read(left)).toBe("| はじめ");
    expect(allInkStrokes(left)).toEqual(allInkStrokes(written).filter(({ id }) => id !== own.id));
    expect(kept).not.toHaveBeenCalled();
    const again = await restore("redo");
    expect(read(again)).toBe("| はじめ 自分の文");
    expect(allInkStrokes(again)).toHaveLength(2);
  });

  it("still redoes what came after the page", async () => {
    const { mine, theirs, write, restore } = await open();
    await write(mine, addSheet);
    await write(mine, typed(lastLine, "自分の文"));
    await write(mine, drawn);
    await restore("undo");
    await restore("undo");
    const written = await write(theirs, drawn);
    expect(await restore("undo")).toEqual(written);
    expect(read(await restore("redo"))).toBe("| はじめ | 自分の文");
    expect(allInkStrokes(await restore("redo"))).toHaveLength(2);
    expect(allInkStrokes(await restore("undo"))).toEqual(allInkStrokes(written));
    expect(await restore("undo")).toEqual(written);
  });

  it("takes the page back while nobody has written on it, also when they wrote on another", async () => {
    const { mine, theirs, kept, write, restore } = await open();
    await write(mine, addSheet);
    const written = await write(theirs, typed(() => "a", "ほかの人の文"));
    expect(read(await restore("undo"))).toBe("| ほかの人の文");
    expect(await restore("redo")).toEqual(written);
    await write(theirs, drawn);
    await write(theirs, doc => ({ ...doc, ink: undefined }));
    expect(read(await restore("undo"))).toBe("| ほかの人の文");
    expect(kept).not.toHaveBeenCalled();
    // The page that a redo brought back is made anew.
    await restore("redo");
    const again = await write(theirs, drawn);
    expect(await restore("undo")).toEqual(again);
    expect(kept).toHaveBeenCalledOnce();
  });

  it("leaves the later pages where they went to make room for it", async () => {
    const stride = 1000, start = note([line("a", "はじめ"), { type: "pageSection", id: "s2" }, line("b", "おわり")]);
    const figured = withFigure(square("fixed", { y: stride + 50, anchor: { type: "page" } }))(start);
    const header = { enabled: true, heightMm: 10, offsetMm: 5, showOnFirstPage: true, hiddenPages: [2], blocks: [] };
    const { mine, theirs, write, restore } = await open(parseSigmaDocument({ ...figured, pageLayout: { ...figured.pageLayout, header } }));
    const add: Write = doc => carryFigures(addSheet(doc, "s"), doc, { pages: new Map([["s", 0], ["s2", 1]]), count: 2, stride });
    const added = await write(mine, add);
    expect(read(added)).toBe("| はじめ |  | おわり");
    expect(shapesOf(added)).toMatchObject([{ id: "fixed", y: 2 * stride + 50 }]);
    expect(added.pageLayout?.header?.hiddenPages).toEqual([3]);
    const without = await restore("undo");
    expect(shapesOf(without)).toMatchObject([{ id: "fixed", y: stride + 50 }]);
    expect(without.pageLayout?.header?.hiddenPages).toEqual([2]);
    await restore("redo");
    const page = notebookSections(added)[1].id;
    const written = await write(theirs, doc => addInkStrokes(doc, [stroke({ type: "sheet", sectionId: page, leaf: 0, dx: 20, dy: 40 })]));
    expect(await restore("undo")).toEqual(written);
  });

  it("takes back the copies on it, except the ones they went on with", async () => {
    const start = [line("a", "一"), line("b", "二"), line("c", "三")];
    const { mine, theirs, write, restore } = await open(withFigure(square("f", { anchor: { type: "block", blockId: "c", dy: 4 } }))(note(start)));
    const copied = await write(mine, doc => duplicateSheets(doc, new Set(["s"])));
    const copyOfB = copied.content.at(-2)!.id, copyOfF = shapesOf(copied).at(-1)!.id;
    expect(read(copied)).toBe("| 一 二 三 | 一 二 三");
    await write(theirs, typed(() => copyOfB, "二の続き"));
    const left = await restore("undo");
    expect(read(left)).toBe("| 一 二 三 | 二の続き");
    expect(shapesOf(left).map(({ id }) => id)).toEqual(["f"]);
    const again = await restore("redo");
    expect(read(again)).toBe("| 一 二 三 | 一 二の続き 三");
    expect(shapesOf(again).map(({ id }) => id)).toEqual(["f", copyOfF]);
  });

  it("takes back a copied text that was only changed and returned by its own writer", async () => {
    const { mine, kept, write, restore } = await open();
    const copied = await write(mine, doc => duplicateSheets(doc, new Set(["s"])));
    await write(mine, typed(lastLine, "は"));
    expect(await restore("undo")).toEqual(copied);
    expect(read(await restore("undo"))).toBe("| はじめ");
    expect(kept).not.toHaveBeenCalled();
  });

  it("keeps a copied figure that they drew on, with the text it hangs on", async () => {
    const start = [line("a", "一"), line("b", "二"), line("c", "三")];
    const { mine, theirs, write, restore } = await open(withFigure(square("f", { anchor: { type: "block", blockId: "b", dy: 4 } }))(note(start)));
    const copy = shapesOf(await write(mine, doc => duplicateSheets(doc, new Set(["s"])))).at(-1)!.id;
    const written = await write(theirs, doc => addInkStrokes(doc, [stroke({ type: "figure", shapeId: copy, rx: .5, ry: .5 })]));
    const left = await restore("undo");
    expect(read(left)).toBe("| 一 二 三 | 二");
    expect(shapesOf(left)).toEqual(shapesOf(written));
    expect(allInkStrokes(left)).toEqual(allInkStrokes(written));
  });

  it("joins a split page again unless someone has added to it since", async () => {
    const { mine, theirs, kept, write, restore } = await open(note([line("a", "一"), line("b", "二")]));
    const before = await write(theirs, doc => addInkStrokes(doc, [
      stroke({ type: "text", blockId: "b", offset: 0, dx: 5, dy: 5 }), stroke({ type: "sheet", sectionId: "s", leaf: 1, dx: 5, dy: 5 }),
    ]));
    const split = await write(mine, doc => splitSheet(doc, "b", 0));
    expect(allInkStrokes(split)[1].pin).toMatchObject({ sectionId: lastPage(split) });
    // What was there before the split goes back, also when someone goes on with it.
    await write(theirs, typed(() => "b", "二の続き"));
    const joined = await restore("undo");
    expect(read(joined)).toBe("| 一 二の続き");
    expect(allInkStrokes(joined)).toEqual(allInkStrokes(before));
    expect(kept).not.toHaveBeenCalled();
    await restore("redo");
    await write(mine, typed(() => "a", "一の続き"));
    await restore("undo");
    const written = await write(theirs, doc => ({ ...doc, content: [...doc.content, line("theirs", "三")] }));
    expect(await restore("undo")).toEqual(written);
    expect(kept).toHaveBeenCalledOnce();
    // Nothing of the split is left to do again.
    expect(read(await restore("redo"))).toBe("| 一の続き | 二の続き 三");
  });

  it("takes back an approved proposal that added a page, but for what they went on with", async () => {
    const start = withFigure(square("f", { anchor: { type: "block", blockId: "a", dy: 4 } }))(note([line("a", "一"), line("b", "二")]));
    const { mine, theirs, kept, write, approve, settled } = await open(start);
    const before = await settled();
    const proposal: Write = doc => {
      const [section, first, second] = doc.content, [figure] = shapesOf(doc);
      const content = [section, { ...first, ...line("a", "AIの直し") }, { type: "pageSection", id: "page" }, second, line("ai", "AIの文"), line("ai-2", "AIの文")] as SigmaDocument["content"];
      return withBodyShapes({ ...doc, content }, [{ ...figure, anchor: { type: "block", blockId: "ai", dy: 4 } }]);
    };
    expect(read(await approve(proposal))).toBe("| AIの直し | 二 AIの文 AIの文");
    // It moved a text and a figure of the note to the page. Nobody has written there by that.
    await mine.restoreOperations(["proposal 1"]);
    expect(await settled()).toEqual(before);
    expect(kept).not.toHaveBeenCalled();
    await approve(proposal);
    await write(theirs, typed(() => "ai-2", "AIの文の続き"));
    await mine.restoreOperations(["proposal 2"]);
    // The text behind the beginning of a page that stays is on that page.
    expect(read(await settled())).toBe("| 一 | 二 AIの文の続き");
    expect(kept).toHaveBeenCalledOnce();
  });
});

// MISS.md R43: with the text before the first page, nobody could read the note, and the window took no more edits.
describe("undo of text whose page someone else has removed", () => {
  const two = () => note([line("a", "はじめ"), line("x", "あと"), { type: "pageSection", id: "s1" }, line("b", "つぎ")]);
  const without = (id: string): Write => doc => ({ ...doc, content: doc.content.filter(block => block.id !== id) });

  it.each([["the app", true], ["the Web", false]])("puts it back on a page of its own, which goes with it again: %s", async (_where, hasInk) => {
    const { mine, theirs, write, restore } = await open(two(), hasInk);
    await write(mine, without("x"));
    expect(read(await write(theirs, doc => removeSheet(doc, "s")))).toBe("| つぎ");
    for (let i = 0; i < 2; i++) {
      expect(read(await restore("undo"))).toBe("| あと | つぎ");
      expect(read(await restore("redo"))).toBe("| つぎ");
    }
    expect(mine.writable).toBe(true);
  });
});

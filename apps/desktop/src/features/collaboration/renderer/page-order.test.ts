import { afterEach, describe, expect, it, vi } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { notebookSections, settleNotebookEdit } from "@/lib/notebook";
import { addInkStrokes, allInkStrokes, createInkStroke, inkSectionOf, inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { carryFigures, moveSheets, ownSheetInk } from "@/lib/notebook-pages";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { CollaborationBridge } from "../model/bridge";
import { prepareInkCommit } from "../model/ink-commit";
import { fromBase64, toBase64 } from "../model/protocol";
import { InkServer } from "../../../../tests/helpers/ink-server-role";
import { RendererDocumentSession } from "./session";

/** Pages put in another order on one device (docs/sigma-doc-schema.md, 並べ替え), as the other one gets them. */
const STRIDE = 1000, PAGES = 5;
const clean: (() => void)[] = [];
afterEach(() => clean.splice(0).forEach(close => close()));

function written() {
  const paragraph = (id: string, text: string) => ({ type: "paragraph", id, children: [{ type: "text", text }] });
  const note = parseSigmaDocument({ ...createBlankDocument("並べ替え"), version: "2.1",
    content: Array.from({ length: PAGES }, (_, i) => [{ type: "pageSection", id: "s" + i, ...(i === 1 && { background: "grid" }) }, paragraph("p" + i, "紙" + i)]).flat() });
  const header = { enabled: true, heightMm: 10, offsetMm: 5, showOnFirstPage: true, blocks: [paragraph("h", "全体")], pageContents: [2, 4].map(page => ({ page, blocks: [paragraph("h" + page, "ここだけ" + page)] })) };
  const figure = (id: string, y: number) => ({ id, type: "geo", x: 90, y, anchor: { type: "page" }, props: { w: 20, h: 20, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" } });
  return withInkShapes({ ...note, pageLayout: { ...note.pageLayout, header } } as SigmaDocument, [figure("f1", STRIDE + 50), figure("f3", 3 * STRIDE + 50)] as never);
}
const strokes = Array.from({ length: PAGES * 3 }, (_, i) => ({ id: "stroke_" + i, ...createInkStroke([{ x: 0, y: 0 }, { x: 30, y: 9 }], "pen", "#222222", 2,
  { type: "sheet", sectionId: "s" + Math.floor(i / 3), leaf: 0, dx: 20, dy: 40 + i }) }));

/** The devices of one shared note. What one of them writes reaches the server and, from there, the others. */
async function devices(count: number) {
  const initial = written(), server = new InkServer(initial);
  expect(server.commit(prepareInkCommit(server.fetch(), initial, addInkStrokes(initial, strokes)).request).status).toBe("ok");
  const chunks = [...server.units].map(([id, unit]) => ({ id, state: toBase64(unit.doc.snapshot()), revision: unit.seq }));
  const sessions: RendererDocumentSession[] = [], sent = { body: 0, ink: vi.fn(async () => {}) };
  for (let i = 0; i < count; i++) {
    const update = async (_file: string, data: string, id: string) => {
      expect(server.updates(fromBase64(data))).toBeUndefined();
      sent.body++;
      for (const other of sessions) if (other !== sessions[i]) other.receive({ type: "update", fileId: "f", epoch: 1, update: data, identity: { operationId: id } as never });
    };
    const session = new RendererDocumentSession({
      binding: { protocol: 1, epoch: 1, sharedDocumentId: server.id, docId: initial.docId, localFileId: "f" },
      state: toBase64(server.body.snapshot()), role: "editor", status: "saved", actorId: "person" + i, assets: {},
    }, { inkState: async () => ({ chunks, pending: [], stash: [] }), queueInk: sent.ink, update } as unknown as CollaborationBridge);
    sessions.push(session);
    clean.push(() => session.destroy());
    session.receive({ type: "ink", fileId: "f", pending: 0, stash: 0 });
    await vi.waitFor(() => expect(allInkStrokes(session.project())).toHaveLength(strokes.length));
  }
  return { sessions, sent, server };
}
/** As the tools of the notebook change it. */
function move(session: RendererDocumentSession, ids: string[], before?: string) {
  const read = session.project(), sections = notebookSections(read);
  const places = { pages: new Map(sections.map((s, i) => [s.id, i])), count: sections.length, stride: STRIDE };
  session.change(read, settleNotebookEdit(carryFigures(moveSheets(ownSheetInk(read, places), new Set(ids), before), read, places), read));
}
const order = (doc: SigmaDocument) => doc.content.map(block => block.id).join(" ");
/** What is on each page: its text, its paper, its figures and strokes, and a header of its own. */
const pages = (doc: SigmaDocument) => notebookSections(doc).map((s, i) => [s.firstBlockId, s.background,
  inkShapes(doc).filter(shape => shape.type === "geo" && Math.floor(shape.y / STRIDE) === i).map(shape => shape.id).join(),
  allInkStrokes(doc).filter(stroke => inkSectionOf(stroke, doc) === s.id).map(stroke => stroke.id).join(),
  JSON.stringify(doc.pageLayout?.header?.pageContents?.find(content => content.page === i + 1)?.blocks ?? null)]);

describe("the order of pages in a shared note", () => {
  it("changes on both devices with all that is on the pages, without sending a stroke, and comes back in one step", async () => {
    const { sessions: [mine, theirs], sent, server } = await devices(2);
    const before = pages(mine.project()), [, , , , headerOf1] = before[1];
    expect(headerOf1).toContain("ここだけ2");
    move(mine, ["s1", "s3"], "s0");
    await mine.writesSaved();
    const after = [1, 3, 0, 2, 4].map(i => before[i]);
    for (const doc of [mine.project(), theirs.project(), server.body.project() as unknown as SigmaDocument]) expect(order(doc)).toBe("s1 p1 s3 p3 s0 p0 s2 p2 s4 p4");
    for (const session of [mine, theirs]) expect(pages(session.project())).toEqual(after);
    expect(sent.ink).not.toHaveBeenCalled();
    expect(sent.body).toBe(1);

    mine.restore("undo");
    await mine.writesSaved();
    for (const session of [mine, theirs]) expect(pages(session.project())).toEqual(before);
    expect(sent.ink).not.toHaveBeenCalled();
  });
  it("keeps what the other device writes on a page while it is moved", async () => {
    const { sessions: [mine, theirs] } = await devices(2);
    const read = theirs.project(), typed = structuredClone(read);
    typed.content.splice(4, 0, { type: "paragraph", id: "new", children: [{ type: "text", text: "同時に書いた" }] });
    // While a word is being typed there, the new order waits.
    theirs.composition(true);
    move(mine, ["s1"]);
    await mine.writesSaved();
    theirs.change(read, typed);
    theirs.composition(false);
    await theirs.writesSaved();
    for (const session of [mine, theirs]) expect(order(session.project())).toBe("s0 p0 s2 p2 s3 p3 s4 p4 s1 p1 new");
  });
});

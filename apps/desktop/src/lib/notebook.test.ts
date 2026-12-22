import { describe, expect, it } from "vitest";
import { lassoHits } from "@/components/editor/notebook/lasso";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { inkShapes, isInk, resolveInk } from "@/features/drawing";
import { createInkStroke, eraseInk, forTapeExport, withInkShapes } from "@/lib/notebook-ink";
import { createBlankDocument } from "./blank-document";
import { parseSigmaDocument } from "./sigma-doc-schema";
import { tiptapNodesToInlineNodes } from "./tiptap-adapter";
import { ensurePageLayout } from "@/features/document";
import { insertInk, appendSheet, carryFigures, duplicateSheet, editSelectedPages, mergeSheet, moveSheet, notebookSections, ownSheetInk, removeSheet, settleNotebookEdit, splitSheet } from "./notebook";

const path = [{ x: 19, y: 60, pressure: .2 }, { x: 219, y: 66, pressure: .7 }];
const note = () => parseSigmaDocument({
  ...createBlankDocument("ノート"), content: [
    { type: "paragraph", id: "a", children: [{ type: "text", text: "微分を考える" }, { type: "mathInline", id: "m", display: "inline", tex: "x^2" }] },
    { type: "paragraph", id: "b", children: [{ type: "text", text: "次の問題" }] },
  ],
});
const tape = () => createInkStroke(path, "tape", "#47a098", 16, { type: "formula", blockId: "a", mathInlineId: "m", rx: .4, ry: .5 });
const reopen = (doc: unknown) => parseSigmaDocument(JSON.parse(JSON.stringify(doc)));

describe("SigmaDoc notebook", () => {
  it("round-trips 100 independent strokes without touching the original body or pagination", () => {
    const doc = note();
    const strokes = Array.from({ length: 100 }, (_, i) => i%2 ? tape() : createInkStroke(path, "highlighter", "#ffdd00", 12));
    const result = withInkShapes(doc, strokes);
    expect(result.content).toBe(doc.content);
    expect(reopen(doc).version).toBe("2.0");
    const saved = reopen(result);
    expect(saved.version).toBe("2.1");
    expect(saved.content).toEqual(doc.content);
    expect(inkShapes(saved)).toEqual(strokes);
    expect(inkShapes(forTapeExport(saved, "omit"))).toHaveLength(50);
    expect(inkShapes(forTapeExport(saved, "cover"))).toHaveLength(100);
    const shared = new SharedDocument();
    shared.initialize(JSON.parse(JSON.stringify(saved)), { sharedDocumentId: "notebook", epoch: 1 });
    const projected = reopen(new SharedDocument(shared.snapshot()).project());
    expect(projected.content).toEqual(saved.content);
    expect(inkShapes(projected)).toEqual(strokes);
  });
  it("keeps the path rigid through a line wrap and a page turn", () => {
    const shape = createInkStroke(path, "highlighter", "#ffde2e", 8, { type: "text", blockId: "a", offset: 1, dx: 2, dy: -4 });
    const moved = resolveInk(shape, { text: () => ({ x: 40, y: 1540 }), formula: () => undefined, sheet: () => undefined, figure: () => undefined });
    expect(moved).toMatchObject({ id: shape.id, x: 42, y: 1536 });
    expect(moved.props).toBe(shape.props);
  });
  it("keeps the formula comment and tape on a moved formula", () => {
    const doc = withInkShapes(note(), [tape()]);
    const moved = structuredClone(doc);
    const [a, b] = moved.content;
    if (a.type !== "paragraph" || b.type !== "paragraph") throw Error();
    b.children.push(a.children.pop()!);
    const settled = settleNotebookEdit(moved, doc);
    expect(inkShapes(settled)[0]).toMatchObject({ props: { ink: { pin: { blockId: "b", mathInlineId: "m" } } } });
  });
  it("splits, appends, copies with local references, moves and joins independent sections", () => {
    const split = splitSheet(withInkShapes(note(), [tape()]), "b");
    const [s1, s2] = notebookSections(split);
    const added = reopen(appendSheet(split, s1.id));
    expect(added.content[1].pagination?.break).toBe(true);
    expect(added.content[2].id).toBe("b");
    const copy = reopen(duplicateSheet(added, s1.id));
    const stroke = inkShapes(copy)[1];
    const paragraph = copy.content[1];
    if (!isInk(stroke) || paragraph.type !== "paragraph" || paragraph.children[1].type !== "mathInline") throw Error();
    expect(stroke.props.ink.pin).toMatchObject({ blockId: paragraph.id, mathInlineId: paragraph.children[1].id });
    expect(paragraph.children[1].id).not.toBe("m");
    const moved = moveSheet(copy, s2.id, -1);
    expect(moved.content[2].id).toBe("b");
    expect(reopen(mergeSheet(moved, s2.id, 1)).content[2].pagination?.break).toBeUndefined();
  });
  it("gives a new sheet the paper of the sheet before it, and keeps it through saving", () => {
    const first = appendSheet(note());
    expect(notebookSections(first)[1]).not.toHaveProperty("background");
    const [s1, s2] = notebookSections(first);
    const ruled = { ...first, pageLayout: { ...first.pageLayout!, sections: [s1, { ...s2, background: "lines" as const }] } };
    expect(notebookSections(reopen(appendSheet(ruled))).map(s => s.background)).toEqual([undefined, "lines", "lines"]);
    expect(notebookSections(appendSheet(ruled, s1.id)).map(s => s.background)).toEqual([undefined, undefined, "lines"]);
  });
  it("removes a sheet with what is on it and leaves the others alone", () => {
    const split = splitSheet(note(), "b");
    const [s1, s2] = notebookSections(split);
    const line = (pin?: Parameters<typeof createInkStroke>[4]) => createInkStroke(path, "pen", "#111111", 2, pin);
    const onFirst = [tape(), line({ type: "sheet", sectionId: s1.id, leaf: 0, dx: 0, dy: 0 })];
    const onSecond = [line({ type: "text", blockId: "b", offset: 1, dx: 0, dy: 0 }), line({ type: "sheet", sectionId: s2.id, leaf: 0, dx: 0, dy: 0 })];
    const loose = line();
    const doc = withInkShapes(split, [...onFirst, ...onSecond, loose]);
    const rest = reopen(removeSheet(doc, s1.id));
    expect(rest.content.map(b => b.id)).toEqual(["b"]);
    expect(rest.content[0].pagination?.break).toBeUndefined();
    expect(inkShapes(rest)).toEqual([...onSecond, loose]);
    expect(inkShapes(removeSheet(doc, s2.id, new Set([loose.id])))).toEqual(onFirst);
    // A note never becomes a file without a page.
    const blank = reopen(removeSheet(rest, s2.id));
    expect(blank.content).toMatchObject([{ type: "paragraph", children: [] }]);
    expect(notebookSections(blank)).toHaveLength(1);
    expect(inkShapes(blank)).toEqual([loose]);
  });
  it("does not reuse the index of a missing formula ID in two different paragraphs", () => {
    const formula = () => tiptapNodesToInlineNodes([{ type: "mathInline", attrs: { tex: "a" } }])[0];
    expect(formula()).not.toEqual(formula());
  });
  it("splits a sparse line at the eraser and preserves interpolated pencil samples", () => {
    const stroke = tape();
    const pieces = eraseInk(stroke, { x: 119, y: 63 }, 8, false);
    expect(pieces).toHaveLength(2);
    expect(pieces[0].id).not.toBe(pieces[1].id);
    // The eraser is 16 wide, and so is the gap: a broad marker does not lose more of its length than it touches.
    expect(pieces[1].props.points[0].x - pieces[0].props.points.at(-1)!.x).toBeCloseTo(16, 0);
    expect(inkShapes(reopen(withInkShapes(note(), pieces)))).toEqual(pieces);
    expect(eraseInk(stroke, { x: 119, y: 63 }, 8, true)).toEqual([]);
  });
  it("leaves a gap as wide as the eraser between the round ends of a pen", () => {
    const pen = createInkStroke([{ x: 0, y: 0 }, { x: 100, y: 0 }], "pen", "#111111", 6);
    const [left, right] = eraseInk(pen, { x: 50, y: 0 }, 5, false).map(s => s.props.points);
    expect(left.at(-1)!.x + 3).toBeCloseTo(45);
    expect(right[0].x - 3).toBeCloseTo(55);
    // Beside the line only the rim of the eraser touches it, and only that is taken away.
    const [near, far] = eraseInk(pen, { x: 50, y: 7 }, 5, false).map(s => s.props.points);
    expect(far[0].x - near.at(-1)!.x).toBeCloseTo(12);
    expect(eraseInk(pen, { x: 50, y: 8.1 }, 5, false)).toEqual([pen]);
  });
});

describe("ink as independent figures",()=>{
  it("selects a straight stroke crossing the lasso with both endpoints outside", () => {
    const area=[{x:85,y:10},{x:155,y:10},{x:155,y:118},{x:85,y:118}];
    expect(lassoHits(area,tape())).toBe(true);
    expect(lassoHits(area,{...tape(),y:200})).toBe(false);
  });
  it("keeps paper ink visible on the last leaf of the preceding section after merging",()=>{
    const doc=appendSheet(note());
    const [a,b]=notebookSections(doc);
    const pen=createInkStroke(path,"pen","#000000",2,{type:"sheet",sectionId:b.id,leaf:0,dx:19,dy:60});
    const merged=reopen(mergeSheet(withInkShapes(doc,[pen]),b.id,1));
    expect(inkShapes(merged)[0]).toMatchObject({props:{ink:{pin:{sectionId:a.id,leaf:0}}}});
  });
  it("moves a single unmodified stroke with its leading glyph and leaves it on the line if that glyph is removed",()=>{
    const highlighter=createInkStroke(path,"highlighter","#ffce33",21,{type:"text",blockId:"a",offset:1,dx:0,dy:4});
    const before=withInkShapes(note(),[highlighter]);
    const edited=structuredClone(before);
    const head=edited.content[0];
    if (head.type!=="paragraph" || head.children[0].type!=="text") throw Error();
    head.children[0].text="ここで微分を考える";
    const updated=settleNotebookEdit(edited,before);
    expect(inkShapes(updated)[0]).toMatchObject({id:highlighter.id,props:{points:highlighter.props.points,ink:{pin:{offset:4}}}});
    const after=structuredClone(updated);
    after.content.shift();
    const [preserved]=inkShapes(settleNotebookEdit(after,updated));
    expect(preserved.id).toBe(highlighter.id);
    expect(isInk(preserved) && preserved.props.ink.pin).toEqual({type:"text",blockId:"b",offset:0,dx:19,dy:4,edge:true});
  });
  it("follows the text into the new paragraph, back again, and through saving",()=>{
    const mark=(offset:number)=>createInkStroke(path,"highlighter","#ffce33",21,{type:"text",blockId:"a",offset,dx:3,dy:4});
    const [first,second]=[mark(1),mark(4)];
    const before=withInkShapes(note(),[first,second]);
    const split=structuredClone(before);
    const a=split.content[0];
    if (a.type!=="paragraph") throw Error();
    const tail={type:"paragraph" as const,id:"new",children:[{type:"text" as const,text:"考える"},a.children[1]]};
    a.children=[{type:"text",text:"微分を"}];
    split.content.splice(1,0,tail);
    const pins=(doc:unknown)=>inkShapes(reopen(doc)).map(s=>isInk(s) ? s.props.ink.pin : undefined);
    const settled=settleNotebookEdit(split,before);
    expect(pins(settled)).toMatchObject([{blockId:"a",offset:1,dx:3},{blockId:"new",offset:1,dx:3}]);
    const joined=settleNotebookEdit({...settled,content:before.content},settled);
    expect(pins(joined)).toMatchObject([{blockId:"a",offset:1},{blockId:"a",offset:4}]);
  });
  it("allocates space only for an explicit insert",()=>{
    const shape=tape(),d=withInkShapes(note(),[shape]);
    const inserted=reopen(insertInk(d,new Set([shape.id]),"a",440));
    expect(inserted.content).toHaveLength(d.content.length+1);
    expect(inserted.content[0]).toEqual(d.content[0]);
    expect(inserted.content[2]).toEqual(d.content[1]);
    expect(inserted.content[1].spaceAfterPx).toBeGreaterThan(20);
    expect(inkShapes(inserted)[0].anchor).toMatchObject({type:"block",blockId:inserted.content[1].id});
  });
});

describe("the break at the start of a sheet", () => {
  const sheet = (sectionId: string, leaf = 0) => createInkStroke(path, "pen", "#111111", 2, { type: "sheet", sectionId, leaf, dx: 19, dy: 60 });
  const pins = (doc: ReturnType<typeof note>) => inkShapes(doc).map(s => isInk(s) ? s.props.ink.pin : undefined);

  it("joins the two sheets when it is taken away in the text, and keeps what is written on them", () => {
    const split = splitSheet(note(), "b"), [a, b] = notebookSections(split);
    const doc = withInkShapes(split, [sheet(a.id), sheet(b.id, 1)]);
    const edited = { ...doc, content: doc.content.map(block => block.id === "b" ? { ...block, pagination: undefined } : block) };
    // Three pages before the break: the second page after it is the fourth page of the joined sheet.
    const joined = reopen(settleNotebookEdit(edited, doc, () => new Map([[a.id, 3], [b.id, 2]])));
    expect(notebookSections(joined).map(s => s.id)).toEqual([a.id]);
    expect(joined.content[1].pagination?.break).toBeUndefined();
    expect(pins(joined)).toMatchObject([{ sectionId: a.id, leaf: 0 }, { sectionId: a.id, leaf: 3 }]);
  });
  it("moves on to the text which was put in front and took the break over", () => {
    const doc = splitSheet(note(), "b"), [, b] = notebookSections(doc);
    const content = [doc.content[0], { type: "paragraph" as const, id: "pasted", children: [], pagination: { break: true } }, { ...doc.content[1], pagination: undefined }];
    const settled = settleNotebookEdit({ ...doc, content }, doc);
    expect(notebookSections(settled)[1]).toEqual({ ...b, startBlockId: "pasted" });
    expect(settled.content.map(block => !!block.pagination?.break)).toEqual([false, true, false]);
  });
  it("comes back when another kind of block takes the place of the first one", () => {
    const doc = splitSheet(note(), "b");
    const content = [doc.content[0], { type: "heading" as const, id: "b", level: 2 as const, children: [] }];
    const settled = settleNotebookEdit({ ...doc, content }, doc);
    expect(notebookSections(settled)).toHaveLength(2);
    expect(settled.content[1].pagination?.break).toBe(true);
  });
});

describe("what is fixed to the paper", () => {
  const figure = (id: string, y: number, more: object = {}) => ({ id, type: "geo", x: 100, y, props: { w: 20, h: 20, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" }, ...more });
  const STRIDE = 1000;
  /** Three sheets of one, two and one pages, each with a figure of its own, and one figure tied to the text. */
  const three = () => {
    const base = note();
    const long = { ...base, content: [...base.content, { type: "paragraph" as const, id: "c", children: [{ type: "text" as const, text: "三枚目" }] }] };
    const doc = splitSheet(splitSheet(long, "b"), "c"), [a, b, c] = notebookSections(doc);
    const shapes = [figure("on-a", 10), figure("on-b", 2 * STRIDE + 20), figure("on-c", 3 * STRIDE + 30, { anchor: { type: "page" } }), figure("tied", 40, { anchor: { type: "block", blockId: "c", dy: 0 } })];
    return { doc: parseSigmaDocument(withInkShapes(doc, shapes as never)), a, b, c, places: { pages: new Map([[a.id, 0], [b.id, 1], [c.id, 3]]), count: 4, stride: STRIDE } };
  };
  const at = (doc: ReturnType<typeof note>) => Object.fromEntries(inkShapes(doc).map(s => [s.id, s.y]));

  it("duplicates and removes separate papers together, preserving their pins and the paper that follows", () => {
    const base = appendSheet(appendSheet(splitSheet(note(), "b")));
    const sections = notebookSections(base);
    const places = { pages: new Map(sections.map((s,i) => [s.id,i])), count: 4, stride: STRIDE };
    const selected = new Set([sections[2].id, sections[0].id]);
    const pin = createInkStroke(path, "pen", "#111111", 2, { type: "figure", shapeId: "third", rx: .3, ry: .5 });
    const doc = reopen(withInkShapes(base, [figure("first", 10), tape(), pin, figure("third", 2030), figure("last", 3040)] as never));
    const copied = reopen(editSelectedPages(doc, places, selected, "duplicate"));
    const [, , , firstCopy, thirdCopy, last] = notebookSections(copied);
    expect(last).toEqual(sections[3]);
    expect(thirdCopy.id).not.toBe(sections[2].id);
    const [firstFigure, formula, linked, thirdFigure] = inkShapes(copied).slice(5);
    expect(firstFigure.y).toBe(3010);
    expect(thirdFigure.y).toBe(4030);
    expect(at(copied).last).toBe(5040);
    expect(isInk(formula) && formula.props.ink.pin).toMatchObject({ blockId:firstCopy.startBlockId, mathInlineId:expect.not.stringMatching(/^m$/) });
    expect(isInk(linked) && linked.props.ink.pin).toMatchObject({ shapeId:thirdFigure.id });
    expect(thirdFigure.id).not.toBe("third");
    const removed = reopen(editSelectedPages(doc, places, selected, "remove"));
    expect(notebookSections(removed)).toEqual([sections[1],sections[3]]);
    expect(at(removed)).toEqual({ last:1040 });
    expect(editSelectedPages(doc, places, new Set([...selected, "stale"]), "remove")).toBe(doc);
    expect(editSelectedPages(doc, { ...places, count:5 }, selected, "duplicate")).toBe(doc);
  });

  it("goes with its sheet when the sheets change places", () => {
    const { doc, c, places } = three();
    expect(at(carryFigures(moveSheet(doc, c.id, -1), doc, places))).toEqual({ "on-a": 10, "on-b": 3 * STRIDE + 20, "on-c": STRIDE + 30, tied: 40 });
  });
  it("makes room for a sheet which is added between", () => {
    const { doc, a, places } = three();
    expect(at(carryFigures(appendSheet(doc, a.id), doc, places))).toMatchObject({ "on-a": 10, "on-b": 3 * STRIDE + 20, "on-c": 4 * STRIDE + 30 });
    expect(at(carryFigures(appendSheet(doc), doc, places))).toEqual(at(doc));
  });
  it("closes the gap of a removed sheet", () => {
    const { doc, b, places } = three();
    expect(at(carryFigures(removeSheet(doc, b.id, new Set(["on-b"])), doc, places))).toEqual({ "on-a": 10, "on-c": STRIDE + 30, tied: 40 });
  });
  it("stays on the last page of the sheet before when two sheets are joined", () => {
    const { doc, a, b, places } = three();
    expect(at(carryFigures(mergeSheet(doc, b.id, 1), doc, places, { joined: b.id }))).toMatchObject({ "on-a": 10, "on-b": STRIDE + 20, "on-c": 2 * STRIDE + 30 });
    expect(at(carryFigures(mergeSheet(doc, a.id, 1), doc, places, { joined: a.id }))).toEqual(at(doc));
  });
  it("is copied with its sheet", () => {
    const { doc, b, places } = three();
    const copied = carryFigures(duplicateSheet(doc, b.id, new Set(["on-b"]), 2 * STRIDE), doc, places, { added: 2 });
    expect(at(copied)).toMatchObject({ "on-b": 2 * STRIDE + 20, "on-c": 5 * STRIDE + 30 });
    expect(inkShapes(copied).map(s => s.y)).toContain(4 * STRIDE + 20);
  });
  it("keeps the picture of a page on its paper when that page becomes the first one, or no longer is", () => {
    const { doc, a, b, c } = three();
    // The first page starts its text two pixels lower, so its picture hangs two pixels higher.
    const picture = (id: string, blockId: string, dy: number) => figure(id, 0, { locked: true, stackLayer: "background", anchor: { type: "block", blockId, dx: -2, dy } });
    const pictured = parseSigmaDocument(withInkShapes(doc, [picture("pdf-1", a.startBlockId, -2), picture("pdf-2", b.startBlockId, 0),
      figure("note", 40, { anchor: { type: "block", blockId: b.startBlockId, dy: 12 } })] as never));
    const hangs = (next: ReturnType<typeof note>) => inkShapes(next).map(s => s.anchor?.type === "block" && s.anchor.dy);
    expect(hangs(moveSheet(pictured, a.id, 1))).toEqual([0, -2, 12]);
    expect(hangs(moveSheet(moveSheet(pictured, a.id, 1), a.id, -1))).toEqual([-2, 0, 12]);
    expect(hangs(moveSheet(pictured, c.id, -1))).toEqual([-2, 0, 12]);
    expect(hangs(removeSheet(pictured, a.id))).toEqual([-2, 12]);
    expect(hangs(duplicateSheet(pictured, a.id))).toEqual([-2, 0, 12, 0]);
    expect(hangs(duplicateSheet(pictured, b.id))).toEqual([-2, 0, 12, 0, 12]);
  });
  it("gives ink to the sheet it lies on before the sheets change", () => {
    const { doc, a, b, c, places } = three();
    const ink = (sectionId: string, leaf: number) => createInkStroke(path, "pen", "#111111", 2, { type: "sheet", sectionId, leaf, dx: 19, dy: 60 });
    const written = withInkShapes(doc, [ink(a.id, 0), ink(a.id, 2), ink(a.id, 3), ink(b.id, 1)]);
    expect(inkShapes(ownSheetInk(written, places)).map(s => isInk(s) && s.props.ink.pin)).toMatchObject([
      { sectionId: a.id, leaf: 0 }, { sectionId: b.id, leaf: 1 }, { sectionId: c.id, leaf: 0 }, { sectionId: b.id, leaf: 1 }]);
    expect(ownSheetInk(doc, places)).toBe(doc);
  });
});

describe("a material of version 2.0", () => {
  it("stays 2.0 without sections when it is read, laid out, edited and saved", () => {
    const [first, second] = note().content;
    const material = reopen({ ...note(), content: [first, { ...second, pagination: { break: true } }] });
    const open = ensurePageLayout(material);
    const edited = settleNotebookEdit({ ...open, content: open.content.slice(0, 1) }, open);
    for (const doc of [material, open, edited, reopen(edited)]) {
      expect(doc.version).toBe("2.0");
      expect(doc.pageLayout ?? {}).not.toHaveProperty("sections");
    }
  });
});

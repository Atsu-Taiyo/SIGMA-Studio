import { describe, expect, it } from "vitest";
import { lassoHits } from "@/components/editor/notebook/lasso";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { inkShapes, isInk, resolveInk } from "@/features/drawing";
import { createInkStroke, eraseInk, forTapeExport, withInkShapes } from "@/lib/notebook-ink";
import { createBlankDocument } from "./blank-document";
import { parseSigmaDocument } from "./sigma-doc-schema";
import { tiptapNodesToInlineNodes } from "./tiptap-adapter";
import { insertInk, appendSheet, duplicateSheet, mergeSheet, moveSheet, notebookSections, removeSheet, settleNotebookEdit, splitSheet } from "./notebook";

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
    expect(pieces[0].props.points.at(-1)?.x).toBeLessThan(90);
    expect(pieces[1].props.points[0].x).toBeGreaterThan(110);
    expect(inkShapes(reopen(withInkShapes(note(), pieces)))).toEqual(pieces);
    expect(eraseInk(stroke, { x: 119, y: 63 }, 8, true)).toEqual([]);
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

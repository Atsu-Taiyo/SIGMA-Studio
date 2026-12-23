import { describe, expect, it } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { notebookSections } from "@/lib/notebook";
import { allInkStrokes, inkShapes, inkStrokePoints } from "@/lib/notebook-ink";
import { parseSigmaDocument, recoverSigmaDocument } from "@/lib/sigma-doc-schema";
import { newDocument, storedChoices } from "../../new-note";
import { opened } from "../../sections";
import { fromTrial } from "../../trial-notes";

// Run from apps/desktop: pnpm exec vitest run --root ../ipad --config vitest.config.ts tests/unit
type Json = Record<string, unknown>;
const text = (id: string, value: string, more: object = {}) => ({ type: "paragraph", id, children: [{ type: "text", text: value }], ...more });
const broken = { pagination: { break: true } };
/** A stroke as 1.0 (1) to 1.0 (12) kept it: a line which says how it was drawn. */
const stroke = (id: string, pin?: object, { ink, props, ...more }: { ink?: object; props?: object; [key: string]: unknown } = {}) => ({
  id, type: "line", x: 20, y: 30, stackLayer: "foreground", ...more, props: {
    kind: "freehand", closed: false, color: "#1f4e9e", dash: "solid", size: "xl", strokeScale: .5, strokeOpacity: 1,
    points: [{ x: 0, y: 0 }, { x: 5, y: 6 }], ...props,
    ink: { brush: "pen", width: 2.5, samples: [.4, 1, .5, 0, .8, 1, .5, 12], ...(pin && { pin }), ...ink },
  },
});
const rect = (id: string, more: object = {}) => ({ id, type: "geo", x: 1, y: 2, props: { geo: "rectangle", w: 40, h: 30, fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" }, ...more });
function trial({ content = [text("a", "はじめ"), text("b", "続き")], sections, shapes = [], ...more }: { content?: object[]; sections?: object[]; shapes?: object[]; [key: string]: unknown } = {}): Json {
  const { pageLayout, ...base } = newDocument("前のノート", { ...storedChoices(), kind: "note", paper: "lines" });
  return JSON.parse(JSON.stringify({ ...base, docId: "doc_old", content, ...more,
    pageLayout: { ...pageLayout, ...(sections && { sections }), ...more.pageLayout as object, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes, ...more.snapshot as object } } }, snapshot: undefined }));
}
const read = (file: unknown) => parseSigmaDocument(fromTrial(file));
const pins = (doc: SigmaDocument) => Object.fromEntries(allInkStrokes(doc).map(s => [s.id, s.pin]));

describe("前の版の iPad で書いたノート", () => {
  it("そのままでは main もこの版も断る。読み替えると、同じ線と紙のまま 2.1 の決まった形になる", () => {
    const file = trial({ sections: [{ id: "s1", startBlockId: "a" }], shapes: [stroke("one", { type: "sheet", sectionId: "s1", leaf: 0, dx: 20, dy: 30 })] });
    expect(recoverSigmaDocument(file)).toMatchObject({ ok: false, failures: [{ code: "trial_format" }] });
    const doc = read(file);
    expect(doc.version).toBe("2.1");
    expect(doc.content.map(block => [block.type, block.id])).toEqual([["pageSection", "s1"], ["paragraph", "a"], ["paragraph", "b"]]);
    const [line] = allInkStrokes(doc);
    expect(line).toMatchObject({ id: "one", brush: "pen", color: "#1f4e9e", width: 2.5, pin: { type: "sheet", sectionId: "s1", leaf: 0, dx: 20, dy: 30 } });
    expect(inkStrokePoints(line).map(({ x, y, time }) => ({ x, y, time }))).toEqual([{ x: 20, y: 30, time: 0 }, { x: 25, y: 36, time: 12 }]);
    expect(inkStrokePoints(line)[1].pressure).toBeCloseTo(.8, 2);
    expect(recoverSigmaDocument(JSON.parse(JSON.stringify(doc)))).toMatchObject({ ok: true, issues: [] });
  });

  it("読むたびに同じになり、もう一度通しても変わらない。元の値には触らない", () => {
    const file = trial({ sections: [{ id: "s1", startBlockId: "a" }], shapes: [stroke("one"), rect("r"), stroke("two")] }), before = JSON.stringify(file);
    const once = fromTrial(file);
    expect(fromTrial(file)).toEqual(once);
    expect(fromTrial(once)).toBe(once);
    expect(JSON.stringify(file)).toBe(before);
  });

  it("何千本も書いたノートも、書いた順のまま、読むたびに同じになる", () => {
    const many = (from: number, count: number) => Array.from({ length: count }, (_, i) => stroke(`s${from + i}`, undefined, { x: 20 + i % 40 * 10, y: 30 + Math.floor(i / 40) * 10 }));
    const shapes = [...many(0, 1_300), rect("r"), ...many(1_300, 1_100)], file = trial({ shapes }), doc = read(file);
    expect(inkShapes(doc).map(shape => shape.id)).toEqual(shapes.map(shape => shape.id));
    expect(doc.ink!.chunks.map(chunk => chunk.strokes.length)).toEqual([1_000, 300, 1_000, 100]);
    expect(fromTrial(file)).toEqual(fromTrial(file));
  });

  it("区間も線も持たないノートと、教材でないものはそのまま返す", () => {
    for (const file of [trial(), trial({ version: "2.0" }), null, 3, [], {}, { pageLayout: {} }]) expect(fromTrial(file)).toBe(file);
    // An empty list says nothing.
    const plain = trial();
    expect(fromTrial({ ...plain, pageLayout: { ...(plain as unknown as SigmaDocument).pageLayout, sections: [] } })).toEqual(plain);
  });

  it("紙の始まりを本文に置き、始まりの印だった改ページは外す。ほかの改ページと用紙は残す", () => {
    const doc = read(trial({
      content: [text("a", "1枚目"), text("b", "手で入れた改ページ", broken), text("c", "2枚目", { pagination: { break: true, keepWithNext: true } }), text("d", "3枚目", broken)],
      sections: [{ id: "s1", startBlockId: "a" }, { id: "s2", startBlockId: "c", background: "dots" }, { id: "s3", startBlockId: "d", background: "cornell" }],
    }));
    expect(doc.content.map(block => block.id)).toEqual(["s1", "a", "b", "s2", "c", "s3", "d"]);
    expect(notebookSections(doc).map(s => s.background)).toEqual([undefined, "dots", "cornell"]);
    expect(doc.version).toBe("2.2");
    const breaks = Object.fromEntries(doc.content.map(block => [block.id, (block as { pagination?: { break?: boolean } }).pagination?.break]));
    expect(breaks).toMatchObject({ b: true, c: undefined, d: undefined });
  });

  it("2枚目からの紙に敷いた PDF のページと取り込んだ箱は、本文の始まりが下がっても紙の上で動かない", () => {
    const held = (id: string, blockId: string, dy: number, more: object = {}) => rect(id, { anchor: { type: "block", blockId, dx: -2, dy, reserveSpace: false, ...more } });
    const file = trial({ content: [text("a", ""), text("b", "", broken), text("c", "続き")], sections: [{ id: "s1", startBlockId: "a" }, { id: "s2", startBlockId: "b" }],
      shapes: [held("page-1", "a", -2), held("page-2", "b", 0), held("box", "b", 60), held("text", "b", 12, { reserveSpace: undefined }), held("below", "c", 5)] });
    const hangs = (doc: SigmaDocument) => Object.fromEntries(inkShapes(doc).map(s => [s.id, s.anchor?.type === "block" && s.anchor.dy]));
    const settled = { "page-1": -2, "page-2": -2, box: 58, text: 12, below: 5 };
    expect(hangs(read(file))).toEqual(settled);
    expect(hangs(read(read(file)))).toEqual(settled);
  });

  it("始まりのブロックが無くなった紙は前の紙に続け、そこに固定した線は書いた場所に残す", () => {
    const sheet = (sectionId: string) => ({ type: "sheet", sectionId, leaf: 1, dx: 1, dy: 2 });
    const doc = read(trial({ sections: [{ id: "s1", startBlockId: "gone" }, { id: "s2", startBlockId: "lost" }, { id: "s3", startBlockId: "b" }, { id: "s4", startBlockId: "b" }],
      shapes: [stroke("kept", sheet("s1")), stroke("freed", sheet("s2")), stroke("last", sheet("s4"))] }));
    // Of two sheets which begin at one block, the later one was drawn.
    expect(notebookSections(doc).map(s => s.id)).toEqual(["s1", "s4"]);
    expect(pins(doc)).toEqual({ kept: sheet("s1"), freed: { type: "free" }, last: sheet("s4") });
    expect(inkShapes(doc).find(s => s.id === "freed")).toMatchObject({ x: 20, y: 30 });
  });

  it("ページを触っていないノートの線は、1枚目から数えた紙に固定したまま、改ページでも分けない", () => {
    const pin = { type: "sheet", sectionId: "page_section_doc_old", leaf: 1, dx: 5, dy: 6 };
    const doc = opened(read(trial({ content: [text("a", "1枚目"), text("b", "2枚目", broken)], shapes: [stroke("one", pin)] })));
    expect(notebookSections(doc)).toEqual([{ id: "page_section_doc_old", firstBlockId: "a" }]);
    expect(pins(doc)).toEqual({ one: pin });
    // Nothing on it counts pages: the breaks begin sheets, as in every other note.
    expect(notebookSections(opened(read(trial({ content: [text("a", "1枚目"), text("b", "2枚目", broken)], shapes: [stroke("one")] }))))).toHaveLength(2);
  });

  it("参照先が指す紙の名前を変えない", () => {
    const place = { kind: "place", order: 1, owner: "shape:r", sectionId: "page_section_doc_old" };
    const doc = read(trial({ shapes: [rect("r"), stroke("one")], snapshot: { extensions: { "sigma.references": { ref_1: place }, "sigma.ink-groups": { ink_1: { strokes: { one: true } } }, "sigma.video": { r: { url: "https://example.com/v" } } } } }));
    expect(notebookSections(doc).map(s => s.id)).toEqual(["page_section_doc_old"]);
    expect(doc.pageLayout!.overlay!.overlaySnapshot!.extensions).toEqual({ "sigma.references": { ref_1: place }, "sigma.ink-groups": { ink_1: { strokes: { one: true } } }, "sigma.video": { r: { url: "https://example.com/v" } } });
  });

  it("文字・数式・図形に固定した線はそのまま、読めない固定と、グループへの固定は書いた場所に残す", () => {
    const doc = read(trial({ shapes: [
      rect("r"), { id: "g", type: "group", x: 0, y: 0, props: { w: 50, h: 50 } }, rect("in", { parentId: "g" }),
      stroke("text", { type: "text", blockId: "a", offset: 2, dx: -3, dy: 4 }), stroke("edge", { type: "text", blockId: "b", offset: 0, dx: 9, dy: 4, edge: true }),
      stroke("formula", { type: "formula", blockId: "a", mathInlineId: "m", rx: .5, ry: 1.2 }), stroke("figure", { type: "figure", shapeId: "r", rx: 0, ry: .5 }),
      stroke("group", { type: "figure", shapeId: "g", rx: 0, ry: .5 }), stroke("half", { type: "text", blockId: "a", offset: 1.5, dx: 0, dy: 0 }), stroke("other", { type: "page" }),
    ] }));
    expect(pins(doc)).toEqual({
      text: { type: "text", blockId: "a", offset: 2, dx: -3, dy: 4 }, edge: { type: "text", blockId: "b", offset: 0, dx: 9, dy: 4, edge: true },
      formula: { type: "formula", mathInlineId: "m", rx: .5, ry: 1.2 }, figure: { type: "figure", shapeId: "r", rx: 0, ry: .5 },
      group: { type: "free" }, half: { type: "free" }, other: { type: "free" },
    });
  });

  it("重なりの順・グループ・ロック・前後を変えない", () => {
    const doc = read(trial({ shapes: [
      stroke("under", undefined, { stackLayer: "background" }), rect("r"), stroke("one"), stroke("two"), stroke("locked", undefined, { locked: true }),
      { id: "g", type: "group", x: 0, y: 0, props: { w: 50, h: 50 } }, stroke("grouped", undefined, { parentId: "g" }), rect("beside", { parentId: "g" }), rect("last"),
    ] }));
    expect(inkShapes(doc).map(s => s.id)).toEqual(["under", "r", "one", "two", "locked", "g", "grouped", "beside", "last"]);
    expect(inkShapes(doc)).toMatchObject([{ stackLayer: "background" }, {}, { stackLayer: "foreground" }, {}, { locked: true }, {}, { parentId: "g" }, { parentId: "g" }, {}]);
  });

  it("手書きの形に入らない線は、消さずに普通の線にする", () => {
    const doc = read(trial({
      shapes: [
        stroke("inserted", undefined, { anchor: { type: "block", blockId: "a", dx: 1, dy: 2, reserveSpace: false } }),
        stroke("arrow", undefined, { props: { arrowheadEnd: "arrow" } }), stroke("rough", undefined, { props: { roughness: 1 } }), stroke("closed", undefined, { props: { closed: true } }),
        stroke("far", undefined, { x: 1e9 }), stroke("none", undefined, { ink: { width: 300 } }),
        stroke("ink", { type: "text", blockId: "a", offset: 0, dx: 0, dy: 0 }, { anchor: { type: "block", blockId: "a", dx: 1, dy: 2, reserveSpace: false } }),
      ],
      pageLayout: { header: { enabled: true, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [stroke("head")] } } } },
    }));
    expect(allInkStrokes(doc).map(s => s.id)).toEqual(["ink"]);
    const lines = [...inkShapes(doc), ...doc.pageLayout!.header!.overlay!.overlaySnapshot!.shapes].filter(s => s.type === "line" && !s.props.ink);
    expect(lines.map(s => s.id)).toEqual(["inserted", "arrow", "rough", "closed", "far", "none", "head"]);
    expect(lines[0]).toMatchObject({ x: 20, y: 30, anchor: { type: "block", blockId: "a", dx: 1, dy: 2 }, props: { kind: "freehand", color: "#1f4e9e", points: [{ x: 0, y: 0 }, { x: 5, y: 6 }] } });
  });

  it("色は #rrggbb に、取り込んだ線の薄さは層に移す", () => {
    const doc = read(trial({ shapes: [
      stroke("short", undefined, { props: { color: "#abc" } }), stroke("word", undefined, { props: { color: "black" } }),
      stroke("pale", undefined, { props: { strokeOpacity: .5 } }), stroke("marker", undefined, { ink: { brush: "highlighter" }, props: { strokeOpacity: .37 } }),
      stroke("strong", undefined, { ink: { brush: "highlighter" }, props: { strokeOpacity: 1 } }),
    ] }));
    expect(allInkStrokes(doc).map(s => s.color)).toEqual(["#aabbcc", "#000000", "#1f4e9e", "#1f4e9e", "#1f4e9e"]);
    expect(inkShapes(doc).map(s => s.opacity)).toEqual([undefined, undefined, .5, undefined, undefined]);
  });

  it("同じ名前の線が2本あっても、両方残す", () => {
    const doc = read(trial({ shapes: [stroke("one"), stroke("one", undefined, { x: 90 })] }));
    expect(allInkStrokes(doc)).toHaveLength(2);
    expect(new Set(allInkStrokes(doc).map(s => s.id)).size).toBe(2);
  });

  it("ホワイトボードには紙を作らず、図形に固定した線だけを固定したままにする", () => {
    const board = newDocument("板", { ...storedChoices(), kind: "board" });
    const shapes = [rect("r"), stroke("one", { type: "figure", shapeId: "r", rx: 0, ry: 0 }), stroke("two", { type: "sheet", sectionId: "page_section_doc_old", leaf: 0, dx: 0, dy: 0 })];
    const doc = read(JSON.parse(JSON.stringify({ ...board, docId: "doc_old", pageLayout: { ...board.pageLayout, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } } } })));
    expect(doc).toMatchObject({ version: "2.1", content: [] });
    expect(pins(doc)).toEqual({ one: { type: "figure", shapeId: "r", rx: 0, ry: 0 }, two: { type: "free" } });
  });
});

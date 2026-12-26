import { describe, expect, it } from "vitest";
import type { OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { moveShape } from "@/features/drawing";
import { createTranslator } from "@/lib/i18n";
import { cropGraphSpecToSvgBox } from "@/lib/graph2d";
import { createInkLine, eraseInkLine, inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { addBookmark } from "@/lib/page-bookmarks";
import { setGraphAxisLabelVisible } from "../overlay-canvas/graph-shape-edits";
import { createGraphShapeFromPlotBounds, getGraphRenderLayout } from "../overlay-canvas/shapes/graph";
import type { OverlayGraphShape } from "../overlay-canvas/types";
import { drawFigure } from "./figure-tools";
import { cropGraph } from "./graph-crop";
import { newFormula } from "./insert-items";
import { stepBetween, stepName, stepOfInk, type Step } from "./next-step";

const t = createTranslator("ja", "editor");
const PEN = { color: "#1e263b", size: "m", dash: "solid" } as const;
const box = (id: string, x = 0): OverlayShape => ({ ...drawFigure("rectangle", { x, y: 0 }, { x: x + 40, y: 30 }, PEN)!, id });
const stroke = (id: string, x = 0, brush: "pen" | "tape" = "pen") =>
  ({ ...createInkLine([{ x, y: 0 }, { x: x + 20, y: 10 }, { x: x + 60, y: 10 }], brush, "#000000", 3), id });
const letters = (id: string, text: string) => ({ type: "paragraph", id, children: text ? [{ type: "text", text }] : [] }) as SigmaBlock;
const sheet = (id: string, background?: object) => ({ type: "pageSection", id, ...(background && { background }) }) as SigmaBlock;
const paper: SigmaDocument = { version: "2.1", docId: "d", content: [sheet("s1"), letters("p1", "はじめ"), sheet("s2"), letters("p2", "")] } as unknown as SigmaDocument;
const put = (doc: SigmaDocument, ...shapes: OverlayShape[]) => withInkShapes(doc, [...inkShapes(doc), ...shapes]);
const change = (doc: SigmaDocument, act: (shape: OverlayShape) => OverlayShape | OverlayShape[]) => withInkShapes(doc, inkShapes(doc).flatMap(act));
const body = (doc: SigmaDocument, ...content: SigmaBlock[]) => ({ ...doc, content });
const said = (before: SigmaDocument, after: SigmaDocument) => {
  const step = stepBetween(before, after);
  return [stepName(t, "undo", step), stepName(t, "redo", step)];
};

const full = put(paper, stroke("a"), stroke("b", 100), box("r"), box("q", 200));
const bookmarked = addBookmark(full, { key: "s1", blocks: ["p1"] });
const only = (id: string, act: (shape: OverlayShape) => OverlayShape | OverlayShape[]) => (shape: OverlayShape) => shape.id === id ? act(shape) : shape;
const props = (more: object) => (shape: OverlayShape) => ({ ...shape, props: { ...shape.props, ...more } }) as OverlayShape;

describe("the names of the arrows of undo and redo", () => {
  it.each<[string, SigmaDocument, SigmaDocument, string, string]>([
    ["the first stroke of a note", paper, put(paper, stroke("a")), "書いた線を戻す", "線の書き込みをやり直す"],
    ["one more stroke", full, put(full, stroke("c", 300)), "書いた線を戻す", "線の書き込みをやり直す"],
    ["a tape", full, put(full, stroke("c", 300, "tape")), "貼ったテープを戻す", "テープの貼り付けをやり直す"],
    ["a whole stroke rubbed out", full, change(full, only("a", () => [])), "消した線を戻す", "線の削除をやり直す"],
    ["a part of a stroke rubbed out", full, change(full, only("a", s => eraseInkLine(s as never, { x: 40, y: 10 }, 4, false))), "消した線を戻す", "線の削除をやり直す"],
    ["the end of a stroke rubbed out", full, change(full, only("a", s => eraseInkLine(s as never, { x: 0, y: 0 }, 24, false))), "消した線を戻す", "線の削除をやり直す"],
    ["a stroke put elsewhere", full, change(full, only("a", s => moveShape(s, 30, 40))), "動かした線を戻す", "線の移動をやり直す"],
    ["a figure", full, put(full, box("n", 400)), "足した図形を戻す", "図形の追加をやり直す"],
    ["a figure put elsewhere", full, change(full, only("r", s => moveShape(s, 5, 0))), "動かした図形を戻す", "図形の移動をやり直す"],
    ["a figure made larger", full, change(full, only("r", props({ w: 90 }))), "図形の大きさを戻す", "図形の大きさの変更をやり直す"],
    ["another color", full, change(full, only("r", props({ color: "#c40000" }))), "図形の変更を戻す", "図形の変更をやり直す"],
    ["a figure thrown away", full, change(full, only("r", () => [])), "消した図形を戻す", "図形の削除をやり直す"],
    ["figures in another order", full, withInkShapes(full, inkShapes(full).toReversed()), "図形の変更を戻す", "図形の変更をやり直す"],
    ["writing and figures together", full, change(full, s => moveShape(s, 9, 9)), "動かした手書きと図形を戻す", "手書きと図形の移動をやり直す"],
    ["a stroke which became a figure", full, put(change(full, only("a", () => [])), box("n")), "線の変更を戻す", "線の変更をやり直す"],
    ["strokes which became a formula", full, put(change(full, s => s.id === "a" || s.id === "b" ? [] : s), newFormula("n", "x^2")), "数式にした手書きを戻す", "数式への変換をやり直す"],
    ["letters", paper, body(paper, paper.content[0], letters("p1", "はじめに"), ...paper.content.slice(2)), "入力した文字を戻す", "文字の入力をやり直す"],
    ["letters taken away", paper, body(paper, paper.content[0], letters("p1", "は"), ...paper.content.slice(2)), "消した文字を戻す", "文字の削除をやり直す"],
    ["another sheet", paper, body(paper, ...paper.content, sheet("s3"), letters("p3", "")), "足したページを戻す", "ページの追加をやり直す"],
    ["a sheet less", paper, body(paper, ...paper.content.slice(0, 2)), "消したページを戻す", "ページの削除をやり直す"],
    ["sheets in another order", paper, body(paper, ...paper.content.slice(2), ...paper.content.slice(0, 2)), "動かしたページを戻す", "ページの移動をやり直す"],
    ["other lines on a sheet", paper, body(paper, sheet("s1", { type: "grid" }), ...paper.content.slice(1)), "ページの変更を戻す", "ページの変更をやり直す"],
    ["a bookmark", full, bookmarked, "足したしおりを戻す", "しおりの追加をやり直す"],
    ["a bookmark taken off", bookmarked, full, "消したしおりを戻す", "しおりの削除をやり直す"],
    ["a sheet with a bookmark", full, addBookmark(body(full, ...full.content, sheet("s3")), { key: "s3", blocks: [] }), "足したページを戻す", "ページの追加をやり直す"],
    ["nothing it knows", paper, { ...paper, title: "名前" } as SigmaDocument, "直前の操作を戻す", "戻した操作をやり直す"],
  ])("says what comes back after %s", (_what, before, after, undo, redo) => expect(said(before, after)).toEqual([undo, redo]));

  it("names a graph alone when the names of its axes and the writing on it go with it", () => {
    const graph = setGraphAxisLabelVisible([createGraphShapeFromPlotBounds("g", { x: 0, y: 0, w: 320, h: 240 }, "sine")], "g", "y", true);
    const written = { ...stroke("a"), props: { ...stroke("a").props, ink: { ...stroke("a").props.ink, pin: { type: "figure" as const, shapeId: "g", rx: .5, ry: .5 } } } };
    const before = put(paper, ...graph, written), { spec, plotBox } = getGraphRenderLayout(graph[0] as OverlayGraphShape);
    const box = { left: plotBox.left, top: plotBox.top, width: 160, height: 240 };
    const after = withInkShapes(before, cropGraph(inkShapes(before), { id: "g", start: inkShapes(before), box, spec: cropGraphSpecToSvgBox(spec, box, { resizeToCrop: true })! }));
    expect(said(before, after)).toEqual(["グラフの大きさを戻す", "グラフの大きさの変更をやり直す"]);
    expect(said(paper, put(paper, ...graph))[0]).toBe("足したグラフを戻す");
  });
  it("names a photo, a table and a graph as what they are, and several kinds as figures", () => {
    const added = (...types: string[]) => said(full, put(full, ...types.map((type, i) => ({ ...box(`n${i}`), type }) as OverlayShape)))[0];
    expect([added("image"), added("tableShape", "tableShape"), added("graph3dShape"), added("chartShape"), added("image", "tableShape")])
      .toEqual(["足した写真を戻す", "足した表を戻す", "足したグラフを戻す", "足したグラフを戻す", "足した図形を戻す"]);
  });
  it("calls typing in a text box typing", () => {
    const written = put(full, { ...box("n"), type: "text", props: { w: 80, h: 20, blocks: [letters("t", "あ")] } } as unknown as OverlayShape);
    expect(said(full, written)[0]).toBe("入力した文字を戻す");
    expect(said(written, change(written, only("n", props({ h: 40, blocks: [letters("t", "あい")] }))))[0]).toBe("入力した文字を戻す");
  });
  it("tells the handwriting of a shared note from both sides of a step", () => {
    const [a, b] = full.ink!.chunks.flatMap(chunk => chunk.strokes), name = (direction: "undo" | "redo", step: Step | undefined) => stepName(t, direction, step);
    expect(name("undo", stepOfInk({ added: [a], removed: [], changed: [] }, "undo"))).toBe("書いた線を戻す");
    // What was undone is kept as what the undo did.
    expect(name("redo", stepOfInk({ added: [], removed: [a, b], changed: [] }, "redo"))).toBe("線の書き込みをやり直す");
    expect(name("undo", stepOfInk({ added: [], removed: [], changed: [] }, "undo"))).toBe("直前の操作を戻す");
  });
});

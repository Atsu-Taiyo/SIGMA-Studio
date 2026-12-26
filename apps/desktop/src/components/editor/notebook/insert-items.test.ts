import { describe, expect, it } from "vitest";
import { iconName } from "@/components/ui/icons";
import type { OverlayShape } from "@/features/document";
import { inkShapes } from "@/lib/notebook-ink";
import { createBlankDocument } from "@/lib/blank-document";
import { addShapes } from "@/lib/notebook-pages";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { OverlayGraph3DShape } from "@/features/document";
import { START_TEXT_BOX_WIDTH } from "@/features/drawing";
import { changeGraphSpec, graphSettingsView, setGraphAxisLabel } from "../overlay-canvas/graph-shape-edits";
import { graph3DCopyShape, placeBesideGraph3D, setGraph3DCamera, setGraph3DObjectTransform } from "../overlay-canvas/graph3d-shape-edits";
import { shapesFromInsertDrag } from "../overlay-canvas/insert-from-drag";
import { buildInsertShape } from "../overlay-canvas/shapes/create-shape";
import { createTableShapeProps } from "../overlay-canvas/shapes/table";
import type { OverlayGraphShape } from "../overlay-canvas/types";
import { INSERT_ITEMS, newFormula, underText, withoutBlankFormula, type InsertContext } from "./insert-items";
import type { PlacedPart } from "./tool-state";
import { placementTool } from "./use-placement";

const CANVAS = { width: 794, height: 1123 };
/** The box of a formula in which this was written, there on the paper. */
const formulaBox = (id: string, tex: string, x = 0, y = 0) => {
  const box = newFormula(id), [paragraph] = box.props.blocks;
  if (paragraph.type !== "paragraph" || paragraph.children[0].type !== "mathInline") throw new Error("Expected a formula");
  paragraph.children[0].tex = tex;
  return { ...box, x, y };
};
/** The part as it lies on the paper after its area was pulled from one corner to the other. */
const pulled = (part: PlacedPart, id: string, w: number, h: number) => ({ ...shapesFromInsertDrag(placementTool(part), { x: 0, y: 0 }, { x: w, y: h }, { canvas: CANVAS })![0], id });

describe("the list of 挿入 on the iPad", () => {
  it("names its entries with the words of the menu 挿入 of the editor of the material", () => {
    expect(INSERT_ITEMS.map(({ icon }) => iconName(icon, "ja")))
      .toEqual(["写真から選ぶ", "写真を撮る", "書類をスキャン", "数式", "化学反応式", "グラフ", "3D教材", "実験装置", "構造式", "表", "増減表", "図形", "素材", "動画"]);
  });
  it("asks for the area of a graph, a 3D figure and the tables, as the tools of the editor of the material do", () => {
    const asked: PlacedPart[] = [], put: OverlayShape[][] = [];
    const context = { pull: part => { asked.push(part); }, place: shapes => { put.push(shapes); } } as Partial<InsertContext> as InsertContext;
    for (const icon of ["graph", "graph3d", "table", "variationTable"]) INSERT_ITEMS.find(item => item.icon === icon)!.run(context);
    expect(asked).toEqual(["graph", "graph3d", "table", "variation"]);
    // Nothing lies on the paper before its place is known.
    expect(put).toEqual([]);
  });
  it("starts with the desktop click grid and the desktop variation template", () => {
    const plain = pulled("table", "table", 0, 0), variation = pulled("variation", "variation", 0, 0);
    if (plain.type !== "tableShape" || variation.type !== "tableShape") throw new Error("Expected tables");
    expect(plain.props).toMatchObject({ w: 128, h: 72 });
    expect(plain.props.table.cells).toHaveLength(4);
    expect(variation.props).toMatchObject({ w: 260, h: 124, table: { kind: "variation" } });
    expect(variation.props.w).toBe(createTableShapeProps("variation").w);
    expect(variation.props.table.cells).toHaveLength(12);
    expect(variation.props.table.cells[9].content[0]).toMatchObject({ children: [{ type: "mathInline", tex: "\\nearrow" }] });
    const parts = [plain, variation, newFormula()];
    const read = parseSigmaDocument(JSON.parse(JSON.stringify(addShapes(createBlankDocument(), parts, {}))));
    expect(inkShapes(read)).toEqual(parts);
  });
  it("makes a graph of the area, which a note keeps and the Mac reads", () => {
    const graph = pulled("graph", "graph_a", 300, 200) as OverlayGraphShape;
    expect(graph).toMatchObject({ type: "graph2dShape", x: 0, y: 0, props: { w: 300, h: 200, spec: { curves: [] } } });
    const read = parseSigmaDocument(JSON.parse(JSON.stringify(addShapes(createBlankDocument(), [graph], {}))));
    expect(inkShapes(read).find(s => s.id === "graph_a")).toMatchObject({ type: "graph2dShape", props: { w: 300, h: 200 } });
  });
  it("changes the graph and the labels it owns in the same way on both", () => {
    const graph = pulled("graph", "graph_a", 300, 200) as OverlayGraphShape;
    let shapes: OverlayShape[] = [graph];
    const spec = { ...graph.props.spec, curves: [{ id: "curve_a", expr: "x^2", exprTex: "x^2", label: "y = x^2", color: "#0d0d0d", mode: "yOfX" as const, dash: "solid" as const, strokeWidth: 2.4 }] };
    shapes = changeGraphSpec(shapes, "graph_a", spec);
    shapes = setGraphAxisLabel(shapes, "graph_a", "x", "t");
    const view = graphSettingsView(shapes[0] as OverlayGraphShape, shapes);
    expect(view.spec.curves.map(c => c.expr)).toEqual(["x^2"]);
    expect(view.axisLabelTextsByKey.x).toBe("t");
    expect(shapes.filter(s => s.type === "text")).toHaveLength(1);
    // Nothing changes, nothing new is made.
    expect(changeGraphSpec(shapes, "missing", spec)).toBe(shapes);
  });
  it("makes a 3D figure as the tool of the editor of the material makes one, which a note keeps and the Mac reads", () => {
    const figure = pulled("graph3d", "figure_a", 360, 280) as OverlayGraph3DShape;
    expect(figure).toEqual(buildInsertShape({ kind: "insert", command: "graph3d" }, { x: 0, y: 0 }, { x: 360, y: 280 }, "figure_a"));
    expect([figure.props.w, figure.props.h]).toEqual([360, 280]);
    const read = parseSigmaDocument(JSON.parse(JSON.stringify(addShapes(createBlankDocument(), [figure], {}))));
    expect(inkShapes(read).find(s => s.id === "figure_a")).toEqual(figure);
  });
  it("turns a 3D figure, and puts a copy beside it, in the same way on both", () => {
    const figure = { ...pulled("graph3d", "figure_a", 360, 280), x: 40, y: 60 } as OverlayGraph3DShape;
    const shapes: OverlayShape[] = [figure];
    const camera = { ...figure.props.spec.camera, position: { x: 4, y: 3, z: 2 } };
    const turned = setGraph3DCamera(shapes, "figure_a", camera);
    expect((turned[0] as OverlayGraph3DShape).props.spec.camera).toEqual(camera);
    expect(setGraph3DCamera(shapes, "missing", camera)).toBe(shapes);
    const object = figure.props.spec.objects[0];
    const moved = setGraph3DObjectTransform(shapes, "figure_a", object.id, { scale: { x: "2", y: "2", z: "2" } });
    expect((moved[0] as OverlayGraph3DShape).props.spec.objects[0]).toMatchObject({ id: object.id, scale: { x: "2", y: "2", z: "2" } });
    const copy = graph3DCopyShape(figure, figure.props.spec);
    // Beside it where the page is wide enough, and under it where it is not.
    expect(placeBesideGraph3D(figure, copy, { width: 1000, height: 1000 }, 16)).toMatchObject({ x: 416, y: 60 });
    expect(placeBesideGraph3D(figure, copy, { width: 600, height: 1000 }, 16)).toMatchObject({ x: 40, y: 356 });
  });
});

describe("the box of a formula", () => {
  it("begins as narrow as a new box of the text tool, for it is as wide as the formula", () => {
    expect(newFormula().props.w).toBe(START_TEXT_BOX_WIDTH);
  });
  it("goes away when nothing was written in it, and nothing else does", () => {
    const note = addShapes(createBlankDocument(), [formulaBox("blank", " "), formulaBox("written", "x+1")], {});
    expect(inkShapes(withoutBlankFormula(note, "blank")).map(shape => shape.id)).toEqual(["written"]);
    expect(withoutBlankFormula(note, "written")).toBe(note);
    // An undo may have taken it away already.
    expect(withoutBlankFormula(note, "gone")).toBe(note);
  });
  it("begins where it was to be, or right under the text which is there, such as the formula before", () => {
    const here = { x: 380, y: 500, w: 32, h: 16 }, lying = (y: number, x = here.x) => formulaBox(`${x}-${y}`, "x", x, y);
    expect(underText([], here)).toBe(500);
    expect(underText([lying(500)], here)).toBe(524);
    // One under the other, however they came there.
    expect(underText([lying(524), lying(500), lying(548), lying(700)], here)).toBe(572);
    expect(underText([lying(500, 100), lying(400), pulled("graph", "graph", 794, 1123)], here)).toBe(500);
  });
});

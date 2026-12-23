import { describe, expect, it } from "vitest";
import type { OverlayShape } from "@/features/document";
import { inkShapes } from "@/lib/notebook-ink";
import { createTranslator } from "@/lib/i18n";
import { createBlankDocument } from "@/lib/blank-document";
import { addShapes } from "@/lib/notebook-pages";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { OverlayGraph3DShape } from "@/features/document";
import { changeGraphSpec, graphSettingsView, setGraphAxisLabel } from "../overlay-canvas/graph-shape-edits";
import { graph3DCopyShape, placeBesideGraph3D, setGraph3DCamera, setGraph3DObjectTransform } from "../overlay-canvas/graph3d-shape-edits";
import { buildInsertShape } from "../overlay-canvas/shapes/create-shape";
import { createGraphShapeProps } from "../overlay-canvas/shapes/graph";
import type { OverlayGraphShape } from "../overlay-canvas/types";
import { GRAPH3D_SIZE, INSERT_ITEMS, newGraph, newGraph3D, newTable, newFormula } from "./insert-items";

describe("the list of 挿入 on the iPad", () => {
  it("names its entries with the words of the menu 挿入 of the editor of the material", () => {
    const t = createTranslator("ja", "chrome"), own = createTranslator("ja", "editor");
    expect(INSERT_ITEMS.map(item => item.label(t as (key: string) => string, own as (key: string) => string)))
      .toEqual(["写真から選ぶ", "写真を撮る", "書類をスキャン", "数式", "グラフ", "3D教材", "実験装置", "構造式", "表", "増減表", "図形", "素材", "動画"]);
  });
  it("starts with the desktop click grid and the desktop variation template", () => {
    const origin = { x: 0, y: 0 };
    const pc = buildInsertShape({ kind: "insert", command: "table", tableCellSize: { w: 64, h: 36 } }, origin, origin, "table");
    const plain = newTable(false, "table"), variation = newTable(true);
    // Row, column and paragraph IDs belong to one insertion only.
    const grid = (s: unknown) => JSON.parse(JSON.stringify(s, (k, v) => ["id", "rowId", "columnId"].includes(k) ? undefined : v));
    expect(grid(plain)).toEqual(grid(pc));
    expect(plain.props).toMatchObject({ w: 128, h: 72 });
    expect(plain.props.table.cells).toHaveLength(4);
    expect(variation.props).toMatchObject({ w: 260, h: 124, table: { kind: "variation" } });
    expect(variation.props.table.cells).toHaveLength(12);
    expect(variation.props.table.cells[9].content[0]).toMatchObject({ children: [{ type: "mathInline", tex: "\\nearrow" }] });
    const parts = [plain, variation, newFormula()];
    const read = parseSigmaDocument(JSON.parse(JSON.stringify(addShapes(createBlankDocument(), parts, {}))));
    expect(inkShapes(read)).toEqual(parts);
  });
  it("makes a graph as the editor of the material makes one, which a note keeps and the Mac reads", () => {
    const graph = newGraph("graph_a") as OverlayGraphShape;
    const own = createGraphShapeProps("blank");
    expect(graph.type).toBe("graph2dShape");
    expect([graph.props.w, graph.props.h]).toEqual([own.w, own.h]);
    expect(graph.props.spec.curves).toEqual([]);
    const read = parseSigmaDocument(JSON.parse(JSON.stringify(addShapes(createBlankDocument(), [graph], {}))));
    expect(inkShapes(read).find(s => s.id === "graph_a")).toMatchObject({ type: "graph2dShape", props: { w: own.w, h: own.h } });
  });
  it("changes the graph and the labels it owns in the same way on both", () => {
    const graph = newGraph("graph_a") as OverlayGraphShape;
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
    const figure = newGraph3D("figure_a") as OverlayGraph3DShape;
    const own = buildInsertShape({ kind: "insert", command: "graph3d" } as Parameters<typeof buildInsertShape>[0],
      { x: 0, y: 0 }, { x: GRAPH3D_SIZE.w, y: GRAPH3D_SIZE.h }, "figure_a");
    expect(figure).toEqual(own);
    expect([figure.props.w, figure.props.h]).toEqual([360, 280]);
    const read = parseSigmaDocument(JSON.parse(JSON.stringify(addShapes(createBlankDocument(), [figure], {}))));
    expect(inkShapes(read).find(s => s.id === "figure_a")).toEqual(figure);
  });
  it("turns a 3D figure, and puts a copy beside it, in the same way on both", () => {
    const figure = { ...newGraph3D("figure_a"), x: 40, y: 60 } as OverlayGraph3DShape;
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

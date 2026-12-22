import { describe, expect, it } from "vitest";
import type { OverlayShape } from "@/features/document";
import { inkShapes } from "@/features/drawing";
import { createBlankDocument } from "@/lib/blank-document";
import { addShapes } from "@/lib/notebook";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { changeGraphSpec, graphSettingsView, setGraphAxisLabel } from "../overlay-canvas/graph-shape-edits";
import { createGraphShapeProps } from "../overlay-canvas/shapes/graph";
import type { OverlayGraphShape } from "../overlay-canvas/types";
import { INSERT_ITEMS, newGraph } from "./insert-items";

describe("the list of 挿入 on the iPad", () => {
  it("names its entries with the words of the menu 挿入 of the editor of the material", () => {
    const words: Record<string, string> = { "appMenu.insert.graph": "グラフ" };
    expect(INSERT_ITEMS.map(item => item.label(key => words[key] ?? key))).toEqual(["グラフ"]);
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
});

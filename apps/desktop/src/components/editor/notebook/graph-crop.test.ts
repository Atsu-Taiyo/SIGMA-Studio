import { describe, expect, it } from "vitest";
import type { OverlayGraphAxisLabelKey, OverlayPoint, OverlayShape } from "@/features/document";
import { getShapeBounds, isInk, resolveShapeAnchorPositions, shapePointTransform } from "@/features/drawing";
import { cropGraphSpecToSvgBox, getGraphNumericRange, mapGraphPoint } from "@/lib/graph2d";
import { createInkLine } from "@/lib/notebook-ink";
import { setGraphAxisLabelVisible } from "../overlay-canvas/graph-shape-edits";
import { buildInsertShape } from "../overlay-canvas/shapes/create-shape";
import { createGraphShapeFromPlotBounds, getGraphRenderLayout } from "../overlay-canvas/shapes/graph";
import type { OverlayGraphShape } from "../overlay-canvas/types";
import { shareOf } from "./cut-figure";
import { actOnFigures } from "./figure-actions";
import { isGraph, type GraphCrop } from "./graph-crop";

const KEYS: OverlayGraphAxisLabelKey[] = ["x", "y", "origin"];
const X = 100, Y = 200, W = 320, H = 240;
/** A graph with the names of its axes, a stroke written on it, and a box which hangs on it. */
function sheet(turn = 0) {
  const made = createGraphShapeFromPlotBounds("graph", { x: X, y: Y, w: W, h: H }, "quadratic");
  const graph = { ...made, rotation: turn, props: { ...made.props, spec: { ...made.props.spec, viewBox: { xMin: "-4", xMax: "4", yMin: "-3", yMax: "3" } } } };
  const named = KEYS.reduce((shapes, key) => setGraphAxisLabelVisible(shapes, "graph", key, true), [graph] as OverlayShape[]);
  const at = { x: 180, y: 260 }, line = createInkLine([at, { x: 200, y: 270 }], "pen", "#000000", 3);
  const ink = { ...line, id: "ink", props: { ...line.props, ink: { ...line.props.ink, pin: { type: "figure", shapeId: "graph", ...shareOf(graph, line) } } } } as OverlayShape;
  const box = { ...buildInsertShape({ kind: "insert", command: "rectangle" }, { x: 150, y: 300 }, { x: 190, y: 330 }, "box")!, anchor: { type: "shape", shapeId: "graph", dx: 50, dy: 100 } } as OverlayShape;
  return [...named, ink, box, { ...box, id: "other", x: 600, anchor: undefined } as OverlayShape];
}
const graphOf = (shapes: readonly OverlayShape[]) => shapes.find(isGraph)!;
const nameOf = (shapes: readonly OverlayShape[], key: OverlayGraphAxisLabelKey) => shapes.find(s => s.id === graphOf(shapes).props.axisLabelTextShapeIds?.[key])!;
const range = (shapes: readonly OverlayShape[]) => getGraphNumericRange(graphOf(shapes).props.spec);
const round = ({ x, y }: OverlayPoint) => [x, y].map(v => Math.round(v * 100) / 100 + 0);

/** All as the page draws it: labels and figures follow what they hang on, and ink lies in the box of its figure. */
function drawn(shapes: OverlayShape[]): OverlayShape[] {
  const placed = resolveShapeAnchorPositions(shapes);
  return placed.map(s => {
    const pin = isInk(s) ? s.props.ink.pin : undefined;
    if (pin?.type !== "figure") return s;
    const on = placed.find(other => other.id === pin.shapeId)!, { x, y, w, h } = getShapeBounds(on), turn = shapePointTransform(on);
    const corners = [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }].map(turn);
    const left = Math.min(...corners.map(p => p.x)), top = Math.min(...corners.map(p => p.y));
    return { ...s, x: left + pin.rx * (Math.max(...corners.map(p => p.x)) - left), y: top + pin.ry * (Math.max(...corners.map(p => p.y)) - top) };
  });
}
const places = (shapes: OverlayShape[]) => Object.fromEntries(drawn(shapes).filter(s => !isGraph(s)).map(s => [s.id, round(s)]));
/** Where a point of the graph is seen on the page. */
function seen(shapes: readonly OverlayShape[], x: number, y: number) {
  const graph = graphOf(shapes), { spec, plotBox, renderBounds, scaleX, scaleY } = getGraphRenderLayout(graph);
  const at = mapGraphPoint(x, y, getGraphNumericRange(spec), spec, plotBox);
  return round(shapePointTransform(graph)({ x: renderBounds.x + at.x * scaleX, y: renderBounds.y + at.y * scaleY }));
}

/** The graph and what hangs on it, where it is drawn: what the frame is opened with. */
const opened = (shapes: OverlayShape[]) => drawn(shapes).filter(s => s.id !== "other");
/** What the frame writes when its edges are let go, as shares of the graph which was there when it was opened. */
function pull(start: readonly OverlayShape[], left: number, top: number, right: number, bottom: number): GraphCrop {
  const { spec, plotBox } = getGraphRenderLayout(graphOf(start) as OverlayGraphShape);
  const w = spec.width - plotBox.left - plotBox.right, h = spec.height - plotBox.top - plotBox.bottom;
  const box = { left: plotBox.left + w * left, top: plotBox.top + h * top, width: w * (right - left), height: h * (bottom - top) };
  return { id: "graph", start, box, spec: cropGraphSpecToSvgBox(spec, box, { resizeToCrop: true })! };
}
const crop = (shapes: OverlayShape[], change: GraphCrop, ids = ["graph"]) => actOnFigures(shapes, new Set(ids), { type: "graphCrop", group: "one", ...change }).shapes;

describe("a graph cropped with the frame of the editor of the material", () => {
  it("keeps the left half in its place, with all that lies on it or beside it", () => {
    const before = sheet(), start = opened(before), after = crop(before, pull(start, 0, 0, .5, 1)), graph = graphOf(after);
    expect([graph.x, graph.y, graph.props.w, graph.props.h].map(Math.round)).toEqual([X, Y, W / 2, H]);
    const [was, is] = [range(before), range(after)];
    expect(is.xMin).toBeCloseTo(was.xMin); expect(is.xMax).toBeCloseTo((was.xMin + was.xMax) / 2);
    expect([is.yMin, is.yMax]).toEqual([was.yMin, was.yMax].map(v => expect.closeTo(v)));
    expect(places(after)).toEqual(places(before));
    // What is not on the graph is left alone.
    expect(after.find(s => s.id === "other")).toBe(before.find(s => s.id === "other"));
  });

  it("moves the corner of the graph when the left and the top are cut away", () => {
    const before = sheet(), after = crop(before, pull(opened(before), .25, .5, 1, 1)), graph = graphOf(after);
    expect([graph.x, graph.y, graph.props.w, graph.props.h].map(Math.round)).toEqual([X + W / 4, Y + H / 2, W * 3 / 4, H / 2]);
    expect(seen(after, 1, 1)).toEqual(seen(before, 1, 1));
    expect(places(after)).toEqual(places(before));
  });

  it("shows more than was seen before", () => {
    const before = sheet(), after = crop(before, pull(opened(before), 0, -.5, 1.25, 1)), graph = graphOf(after);
    expect([graph.x, graph.y, graph.props.w, graph.props.h].map(Math.round)).toEqual([X, Y - H / 2, W * 5 / 4, H * 3 / 2]);
    expect(range(after).xMax).toBeGreaterThan(range(before).xMax);
    expect(seen(after, 1, 1)).toEqual(seen(before, 1, 1));
    expect(places(after)).toEqual(places(before));
  });

  it("hides the names of an axis which is cut away, and brings them back where they were put by hand", () => {
    const made = sheet(), name = nameOf(made, "x").id;
    const before = made.map(s => s.id === name && s.anchor?.type === "shape" ? { ...s, anchor: { ...s.anchor, dx: s.anchor.dx - 12, dy: s.anchor.dy + 30 } } as OverlayShape : s);
    const start = opened(before), first = crop(before, pull(start, 0, 0, 1, .4)), second = crop(first, pull(start, 0, 0, 1, .9));
    const hidden = (shapes: OverlayShape[]) => shapes.filter(s => s.hidden).map(s => s.id);
    // The axis of y is still seen there.
    expect(hidden(first)).toEqual([nameOf(before, "x").id, nameOf(before, "origin").id]);
    expect(hidden(second)).toEqual([]);
    expect(places(second)).toEqual(places(before));
    // Nothing is lost on the way: the whole graph can be had back.
    expect(graphOf(crop(first, pull(start, 0, 0, 1, 1))).props).toMatchObject({ w: expect.closeTo(W), h: expect.closeTo(H) });
  });

  it("keeps what is left of a turned graph in its place", () => {
    const before = sheet(Math.PI / 6), after = crop(before, pull(opened(before), .25, 0, .75, .5));
    for (const [x, y] of [[0, 0], [1, 1], [-1, 2]]) expect(seen(after, x, y)).toEqual(seen(before, x, y));
    expect(places(after).ink).toEqual(places(before).ink);
  });

  it("does nothing to a locked graph, or when something else is chosen", () => {
    const shapes = sheet(), change = pull(opened(shapes), 0, 0, .5, 1), locked = shapes.map(s => isGraph(s) ? { ...s, locked: true } as OverlayShape : s);
    expect(crop(locked, change)).toBe(locked);
    expect(crop(shapes, change, ["box"])).toBe(shapes);
    expect(crop(shapes, change, ["graph", "box"])).toBe(shapes);
  });
});

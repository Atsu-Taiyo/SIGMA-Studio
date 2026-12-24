import { describe, expect, it } from "vitest";
import type { OverlayShape } from "@/features/document";
import { getShapeBounds, isInk } from "@/features/drawing";
import { createBlankDocument } from "@/lib/blank-document";
import { createInkLine, inkShapes, withBodyShapes, withInkShapes } from "@/lib/notebook-ink";
import { buildInsertShape } from "../overlay-canvas/shapes/create-shape";
import { colored, coversText, figureArea, figureLines, foldFigureLayer, isDrawn, isFigure, lassoTakes, lined, reshaped, scaleFigure, shiftFigure, withGroups, withoutShapes } from "./figures";

const make = (command: Parameters<typeof buildInsertShape>[0]["command"], from = [100, 100], to = [300, 220], id: string = command) =>
  buildInsertShape({ kind: "insert", command } as Parameters<typeof buildInsertShape>[0], { x: from[0], y: from[1] }, { x: to[0], y: to[1] }, id)!;
const box = (left: number, top: number, right: number, bottom: number) =>
  [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];

describe("the figures which the pencil takes", () => {
  it.each(["line", "arrow", "rectangle", "circle", "triangle", "graph", "arc", "sector", "sphere", "pyramid4", "prism6", "diamond", "octagon", "blockArrow"] as const)(
    "takes a %s which the lasso goes around, and not one beside it", command => {
      const shape = make(command), { left, top, width, height } = figureArea(shape);
      expect(lassoTakes(box(left - 10, top - 10, left + width + 10, top + height + 10), shape)).toBe(true);
      expect(lassoTakes(box(left + width + 20, top, left + width + 80, top + height), shape)).toBe(false);
    });
  it("leaves a box alone when only the writing in it is taken", () => {
    const rectangle = make("rectangle", [100, 100], [500, 400]);
    const word = createInkLine([{ x: 200, y: 200 }, { x: 240, y: 230 }], "pen", "#000000", 2);
    const lasso = box(180, 180, 260, 250);
    expect(lassoTakes(lasso, word)).toBe(true);
    expect(lassoTakes(lasso, rectangle)).toBe(false);
    expect(lassoTakes(box(80, 180, 260, 250), rectangle)).toBe(true);
  });
  it("does not take the page of a PDF under the notes", () => {
    const page = { ...make("rectangle"), locked: true } as OverlayShape;
    expect(isFigure(page)).toBe(false);
    expect(lassoTakes(box(0, 0, 900, 900), page)).toBe(false);
  });
  it("is a figure of lines for the eraser, or it stays: a graph, a table and a text are taken by choosing them", () => {
    expect((["line", "arrow", "rectangle", "circle", "arc", "sphere", "blockArrow"] as const).filter(command => !isDrawn(make(command)))).toEqual([]);
    expect((["graph", "graph3d", "table", "text"] as const).filter(command => isDrawn(make(command)))).toEqual([]);
    expect(isDrawn({ ...make("rectangle"), locked: true } as OverlayShape)).toBe(false);
  });
  it("covers the letters under it only with a surface in front of them", () => {
    const over = (more: object, props: object = {}) => {
      const shape = make("circle");
      return coversText({ ...shape, ...more, props: { ...shape.props, ...props } } as OverlayShape, { x: 200, y: 160 });
    };
    expect(over({}, { fill: "solid" })).toBe(true);
    expect(over({}, { fill: "none" })).toBe(false);
    expect(over({}, { fill: "solid", fillOpacity: .4 })).toBe(false);
    expect(over({ stackLayer: "background" }, { fill: "solid" })).toBe(false);
    // Beside the round edge the letters are seen.
    const circle = make("circle"), { left, top } = figureArea(circle);
    expect(coversText({ ...circle, props: { ...circle.props, fill: "solid" } } as OverlayShape, { x: left + 4, y: top + 4 })).toBe(false);
  });
  it("takes a group as one", () => {
    const shapes = [{ ...make("rectangle", undefined, undefined, "group"), type: "group", props: { w: 1, h: 1 } } as OverlayShape,
      { ...make("line"), parentId: "group" }, { ...make("circle"), parentId: "group" }, make("triangle")] as OverlayShape[];
    expect(new Set(withGroups(shapes, ["line"]))).toEqual(new Set(["group", "line", "circle"]));
    expect(withGroups(shapes, ["triangle"])).toEqual(["triangle"]);
  });
});

describe("changing a figure", () => {
  it("moves the place on the paper and the distance from the text together", () => {
    const free = shiftFigure(make("rectangle"), 10, 20);
    expect([free.x, free.y, free.anchor]).toEqual([110, 120, undefined]);
    const held = shiftFigure({ ...make("rectangle"), anchor: { type: "block", blockId: "p", dx: 5, dy: 6 } } as OverlayShape, 10, 20);
    expect(held).toMatchObject({ x: 110, y: 120, anchor: { blockId: "p", dx: 15, dy: 26 } });
  });
  it("does not move a label twice when its figure moves as well", () => {
    const label = { ...make("rectangle", undefined, undefined, "label"), anchor: { type: "shape", shapeId: "graph", dx: 1, dy: 2 } } as OverlayShape;
    expect(shiftFigure(label, 10, 20, new Set(["graph", "label"])).anchor).toMatchObject({ dx: 1, dy: 2 });
    expect(shiftFigure(label, 10, 20, new Set(["label"])).anchor).toMatchObject({ dx: 11, dy: 22 });
  });
  it.each(["line", "arrow", "rectangle", "circle", "triangle", "graph", "arc", "pyramid4"] as const)("makes a %s twice as large from one corner", command => {
    const shape = make(command), origin = { x: 40, y: 50 }, larger = scaleFigure(shape, 2, origin);
    const points = (s: OverlayShape) => figureLines(s)?.flat() ?? (b => [{ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y + b.h }])(getShapeBounds(s));
    points(shape).forEach((p, i) => {
      expect(points(larger)[i].x).toBeCloseTo(origin.x + (p.x - origin.x) * 2, 3);
      expect(points(larger)[i].y).toBeCloseTo(origin.y + (p.y - origin.y) * 2, 3);
    });
  });
  it("keeps what a figure hangs on when its box changes", () => {
    const before = { ...make("rectangle"), anchor: { type: "block", blockId: "p", dx: 5, dy: 6 } } as OverlayShape;
    expect(reshaped(before, { ...before, x: 90, y: 95 } as OverlayShape).anchor).toMatchObject({ dx: -5, dy: 1 });
  });
  it("changes the color and the width of the lines, and leaves a surface as it is", () => {
    const shape = lined(colored(make("circle"), "#255fd7"), "l");
    expect(shape.props).toMatchObject({ color: "#255fd7", labelColor: "#255fd7", size: "l" });
    const graph = make("graph");
    expect(lined(graph, "l")).toBe(graph);
    expect(lined(make("pyramid4"), "xl").props).toMatchObject({ size: "xl" });
    expect(lined({ ...make("line"), props: { ...make("line").props, strokeScale: 3 } } as OverlayShape, "s").props).not.toHaveProperty("strokeScale");
  });
  it("takes away the labels of a figure with it", () => {
    const label = { ...make("line", undefined, undefined, "label"), anchor: { type: "shape", shapeId: "graph", dx: 1, dy: 2 } } as OverlayShape;
    const doc = withInkShapes(createBlankDocument("図形"), [make("graph"), label, make("circle")]);
    expect(inkShapes(withoutShapes(doc, ["graph"])).map(s => s.id)).toEqual(["circle"]);
  });
  it("leaves the handwriting in its chunks when the figure layer writes, and drops only the lines it took away", () => {
    const word = (x: number) => createInkLine([{ x, y: 20 }, { x: x + 20, y: 30 }], "pen", "#000000", 2);
    const doc = withInkShapes(createBlankDocument("図形"), [word(10), make("circle"), word(60), word(90)]);
    const write = (change: (shapes: OverlayShape[]) => OverlayShape[]) => foldFigureLayer(withBodyShapes(doc, change(inkShapes(doc))), doc);
    const layers = (note: typeof doc) => note.pageLayout!.overlay!.overlaySnapshot!.shapes.filter(s => s.type === "inkLayer");
    expect(doc.ink!.chunks).toHaveLength(2);
    const moved = write(shapes => shapes.map(s => isInk(s) ? s : shiftFigure(s as never, 5, 5)));
    expect(moved.ink!.chunks.map((chunk, i) => chunk === doc.ink!.chunks[i])).toEqual([true, true]);
    expect(layers(moved)).toEqual(layers(doc));
    const erased = write(shapes => shapes.slice(0, -1));
    expect(erased.ink!.chunks.map(chunk => [chunk.id, chunk.strokes.length])).toEqual(doc.ink!.chunks.map(chunk => [chunk.id, 1]));
    // A writer which left the layers where they are writes the same note.
    expect(foldFigureLayer(doc, doc).ink).toEqual(doc.ink);
  });
});

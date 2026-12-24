import { describe, expect, it } from "vitest";
import { getShapeBounds } from "@/features/drawing";
import { createBlankDocument } from "@/lib/blank-document";
import { createTranslator } from "@/lib/i18n";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { buildShapeTypeChangeSections } from "../overlay-canvas/shape-gallery";
import { drawFigure, figureSections, figuresOf, FIRST_FIGURES, firstFigures, isFigureCommand, isPlaced, tidyEnd } from "./figure-tools";

const style = { color: "#255fd7", size: "m", dash: "solid" } as const;
const t = createTranslator("ja", "shape"), sections = figureSections(t, "グラフ"), figures = figuresOf(sections), all = figures.map(figure => figure.command);
const from = { x: 100, y: 100 }, to = { x: 260, y: 190 };

describe("the figures of the notebook", () => {
  it("offers each figure of the editor once, and none which another tool makes", () => {
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(expect.arrayContaining(["polyline", "curve", "arc", "sector", "sphere", "pyramid4", "prism6", "hexagon", "diamond", "blockArrow"]));
    for (const other of ["text", "table", "freehand"]) { expect(all).not.toContain(other); expect(isFigureCommand(other)).toBe(false); }
    expect(all.every(isFigureCommand)).toBe(true);
    expect(figures.every(figure => figure.label)).toBe(true);
    expect(firstFigures(figures).map(figure => figure.command)).toEqual(FIRST_FIGURES);
  });
  it("has the groups, the order, the names and the pictures of the editor, where the kind of a figure is changed", () => {
    const there = buildShapeTypeChangeSections(t), only = (command?: string) => command === "threePointArc" || command === "graph";
    expect(sections.map(({ id, label }) => [id, label])).toEqual(there.map(({ id, label }) => [id, label]));
    expect(sections.map(({ items }) => items.filter(({ command }) => !only(command)))).toEqual(there.map(({ items }) => items.filter(({ command }) => command !== "freehand")));
    // What the editor has a button of its own for, and an arc which is no kind to change to.
    expect(figures.filter(({ command }) => only(command)).map(({ label }) => label)).toEqual(["3点円弧", "グラフ"]);
  });
  it.each(all.filter(c => !isPlaced(c)))("draws a %s with one line of the pencil, in the form which is kept", command => {
    const shape = drawFigure(command, from, to, style)!;
    // It is read back as it was written.
    const doc = JSON.parse(JSON.stringify(withInkShapes(createBlankDocument("図形"), [shape])));
    expect(inkShapes(parseSigmaDocument(doc))).toEqual(JSON.parse(JSON.stringify([shape])));
    expect(getShapeBounds(shape).w).toBeGreaterThan(40);
    // The bubble of a callout is black in the editor of the material as well.
    if (command !== "graph" && command !== "callout") expect(shape.props).toMatchObject({ color: "#255fd7", size: "m" });
  });
  it("leaves nothing after a tap", () => {
    expect(drawFigure("rectangle", from, { x: 103, y: 102 }, style)).toBeUndefined();
  });
  it("makes what is nearly level, upright or even so", () => {
    expect(tidyEnd("line", from, { x: 300, y: 106 })).toEqual({ x: 300, y: 100 });
    expect(tidyEnd("arrow", from, { x: 96, y: 300 })).toEqual({ x: 100, y: 300 });
    expect(tidyEnd("line", from, { x: 300, y: 150 })).toEqual({ x: 300, y: 150 });
    expect(tidyEnd("rectangle", from, { x: 200, y: 195 })).toEqual({ x: 200, y: 200 });
    expect(tidyEnd("rectangle", from, { x: 200, y: 160 })).toEqual({ x: 200, y: 160 });
    const circle = drawFigure("circle", from, { x: 150, y: 148 }, style)!;
    expect(circle.props).toMatchObject({ w: 100, h: 100 });
  });
  it("leaves an end where a figure holds it, and keeps what it is joined to", () => {
    const connection = { shapeId: "box", rx: 0, ry: 0.5 }, near = { x: 300, y: 106 };
    // On its own the line would be made level.
    expect(drawFigure("line", from, near, style)!.props).toMatchObject({ points: [{ x: 0, y: 0 }, { x: 200, y: 0 }] });
    for (const command of ["line", "arrow"] as const) {
      const shape = drawFigure(command, { ...from, connection }, near, style, { held: true })!;
      expect(shape.props).toMatchObject({ startConnection: connection, ...(command === "line" ? { points: [{ x: 0, y: 0 }, { x: 200, y: 6 }] } : { end: { x: 200, y: 6 } }) });
      expect(shape.props).not.toHaveProperty("endConnection");
      expect(drawFigure(command, from, { ...near, connection }, style, { held: true })!.props).toMatchObject({ endConnection: connection });
    }
    // A figure which is no line is joined to nothing.
    expect(drawFigure("rectangle", { ...from, connection }, to, style)!.props).not.toHaveProperty("startConnection");
  });
  it("draws through the points which are placed one by one", () => {
    const points = [from, { x: 200, y: 60 }, to];
    expect(drawFigure("polyline", from, to, style, { points, closed: true })!.props).toMatchObject({ closed: true, points: [{ x: 0, y: 0 }, { x: 100, y: -40 }, { x: 160, y: 90 }] });
    expect(drawFigure("threePointArc", from, to, style, { points })!.type).toBe("arc");
  });
});

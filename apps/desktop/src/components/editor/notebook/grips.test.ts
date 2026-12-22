import { describe, expect, it } from "vitest";
import type { OverlayShape } from "@/features/document";
import { getShapeBounds } from "@/features/drawing";
import { createInkStroke } from "@/lib/notebook-ink";
import { figureArea, joinAreas } from "./figures";
import { drawFigure } from "./figure-tools";
import { applyReshaping, gripsOf } from "./grips";

const style = { color: "#1e263b", size: "m", dash: "solid" } as const;
const draw = (command: Parameters<typeof drawFigure>[0]) => drawFigure(command, { x: 100, y: 100 }, { x: 300, y: 260 }, style)!;
const grips = (shapes: OverlayShape[], scale = 1) => gripsOf(shapes, joinAreas(shapes.map(figureArea))!, scale);
const pull = (shape: OverlayShape, id: string, x: number, y: number) => {
  const grip = grips([shape]).find(g => g.id === id)!;
  return applyReshaping(shape, grip.drag({ x: grip.at.x + x, y: grip.at.y + y }), new Set([shape.id]));
};

describe("the grips of what is chosen", () => {
  it("moves one end of a line and leaves the other", () => {
    expect(grips([draw("line")]).map(g => g.kind)).toEqual(["point", "point"]);
    expect(pull(draw("line"), "point-1", 40, -20)).toMatchObject({ x: 100, y: 100, props: { points: [{ x: 0, y: 0 }, { x: 240, y: 140 }] } });
    expect(pull(draw("arrow"), "point-0", 10, 10).props).toMatchObject({ start: { x: 10, y: 10 }, end: { x: 200, y: 160 } });
  });
  it.each(["rectangle", "graph", "sphere", "hexagon"] as const)("makes a %s wider from its side, and larger from its corner", command => {
    const before = getShapeBounds(draw(command));
    expect(getShapeBounds(pull(draw(command), "e", 50, 999))).toMatchObject({ x: before.x, y: before.y, w: before.w + 50, h: before.h });
    expect(getShapeBounds(pull(draw(command), "nw", -30, -20))).toMatchObject({ x: before.x - 30, y: before.y - 20, w: before.w + 30, h: before.h + 20 });
  });
  it("moves the tip of a triangle along its top", () => {
    expect(pull(draw("triangle"), "point-0", -100, 0).props).toMatchObject({ apexX: 0, w: 200, h: getShapeBounds(draw("triangle")).h });
  });
  it("makes writing and figures larger together from a corner, in proportion", () => {
    const pen = createInkStroke([{ x: 120, y: 120 }, { x: 220, y: 180 }], "pen", "#000000", 2), all = [pen, draw("rectangle")];
    const grip = grips(all).find(g => g.id === "se")!, area = joinAreas(all.map(figureArea))!;
    const change = grip.drag({ x: area.left + area.width * 2, y: area.top + area.height * 2 });
    const [ink, box] = all.map(s => applyReshaping(s, change, new Set(all.map(one => one.id))));
    expect(getShapeBounds(box).w).toBeCloseTo(400, 0);
    expect(ink.props).toMatchObject({ ink: { width: 4 } });
    expect(ink.x - area.left).toBeCloseTo((120 - area.left) * 2, 5);
  });
  it("leaves room to take hold of a small selection", () => {
    expect(grips([draw("rectangle")], .2).map(g => g.id)).toEqual(["se"]);
    expect(grips([draw("rectangle")], 1)).toHaveLength(8);
  });
});

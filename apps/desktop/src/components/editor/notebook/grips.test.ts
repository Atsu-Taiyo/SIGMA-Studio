import { describe, expect, it } from "vitest";
import type { OverlayShape } from "@/features/document";
import { getShapeBounds } from "@/features/drawing";
import { createInkLine } from "@/lib/notebook-ink";
import { figureArea, joinAreas } from "./figures";
import { drawFigure } from "./figure-tools";
import { applyReshaping, FINGER_PX, gripRoom, gripsOf, layGrips, type LaidGrip } from "./grips";

const style = { color: "#1e263b", size: "m", dash: "solid" } as const;
const draw = (command: Parameters<typeof drawFigure>[0]) => drawFigure(command, { x: 100, y: 100 }, { x: 300, y: 260 }, style)!;
const grips = (shapes: OverlayShape[], scale = 1) => gripsOf(shapes, joinAreas(shapes.map(figureArea))!, scale);
const sized = (command: Parameters<typeof drawFigure>[0], w: number, h: number) => drawFigure(command, { x: 100, y: 100 }, { x: 100 + w, y: 100 + h }, style)!;
/** The rooms of the grips on the screen, and the dots in them. */
const rooms = (laid: readonly LaidGrip[], scale: number) => laid.map(({ id, dot, room }) => ({ id, dot: { x: dot.x * scale, y: dot.y * scale },
  left: dot.x * scale + room.x - FINGER_PX / 2, top: dot.y * scale + room.y - FINGER_PX / 2 }));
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
    const pen = createInkLine([{ x: 120, y: 120 }, { x: 220, y: 180 }], "pen", "#000000", 2), all = [pen, draw("rectangle")];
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

describe("the rooms in which a finger takes hold of the grips", () => {
  const all = (["rectangle", "triangle", "arrow", "line", "graph"] as const).flatMap(command =>
    [[8, 8], [12, 12], [20, 60], [44, 44], [60, 24], [90, 90], [130, 40], [240, 180]].flatMap(([w, h]) => [.5, 1, 2.5].map(scale => [command, w, h, scale] as const)));
  it.each(all)("share no place around a %s of %d by %d at %d, and leave its middle free", (command, w, h, scale) => {
    const figure = sized(command, w, h), area = figureArea(figure), laid = layGrips(gripsOf([figure], area, scale), area, scale), taken = rooms(laid, scale);
    expect(taken.length).toBeGreaterThan(0);
    for (const [i, a] of taken.entries()) {
      for (const b of taken.slice(i + 1)) expect(Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top)), a.id + " " + b.id).toBeGreaterThanOrEqual(FINGER_PX - .02);
      // The dot shows where the room is.
      expect(Math.min(a.dot.x - a.left, a.left + FINGER_PX - a.dot.x, a.dot.y - a.top, a.top + FINGER_PX - a.dot.y), a.id).toBeGreaterThanOrEqual(0);
      const x = (area.left + area.width / 2) * scale, y = (area.top + area.height / 2) * scale;
      expect(Math.abs(x - a.left - FINGER_PX / 2) < FINGER_PX / 2 - .01 && Math.abs(y - a.top - FINGER_PX / 2) < FINGER_PX / 2 - .01, a.id).toBe(false);
    }
    // What lies beside it stays clear of all of them.
    const around = gripRoom(laid, area, scale);
    for (const { left, top } of taken) {
      expect(left / scale).toBeGreaterThanOrEqual(around.left - .01); expect((left + FINGER_PX) / scale).toBeLessThanOrEqual(around.left + around.width + .01);
      expect(top / scale).toBeGreaterThanOrEqual(around.top - .01); expect((top + FINGER_PX) / scale).toBeLessThanOrEqual(around.top + around.height + .01);
    }
  });
  it("lie on the corners of a large figure, and further out beside a small one", () => {
    const [large, small] = [sized("rectangle", 300, 200), sized("rectangle", 20, 20)].map(figure => {
      const area = figureArea(figure);
      return { area, se: layGrips(gripsOf([figure], area, 1), area, 1).find(g => g.id === "se")! };
    });
    expect(large.se).toMatchObject({ dot: { x: large.area.left + large.area.width, y: large.area.top + large.area.height }, room: { x: 0, y: 0 } });
    const middle = small.area.left + small.area.width / 2;
    expect(small.se.dot.x - middle).toBeCloseTo(FINGER_PX / 2); expect(small.se.dot.x + small.se.room.x - middle).toBeGreaterThanOrEqual(FINGER_PX / 2);
  });
  it("stay on the edges of a photo which is cropped", () => {
    const photo = sized("rectangle", 30, 30), area = figureArea(photo), laid = layGrips(gripsOf([photo], area, 1, { free: true }), area, 1, { fixed: true });
    expect(laid.length).toBeGreaterThan(0);
    for (const { at, dot } of laid) { expect(dot.x).toBeCloseTo(at.x); expect(dot.y).toBeCloseTo(at.y); }
  });
  it("are all there until the drag which began with them is over", () => {
    const before = sized("rectangle", 240, 180), ids = grips([before]).map(g => g.id), after = sized("rectangle", 8, 6), area = figureArea(after);
    expect(ids).toHaveLength(8);
    expect(layGrips(gripsOf([after], area, 1, { kept: ids }), area, 1, { all: true }).map(g => g.id).toSorted()).toEqual(ids.toSorted());
    // A figure which was small has no more of them while it grows.
    expect(gripsOf([before], figureArea(before), 1, { kept: ["se"] }).map(g => g.id)).toEqual(["se"]);
  });
});

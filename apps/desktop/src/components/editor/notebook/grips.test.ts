import { describe, expect, it } from "vitest";
import type { OverlayShape } from "@/features/document";
import { flipShapesAround, getSelectionRotationPivot, getShapeBounds, getShapeRotationPivot, rotateShapesAround, shapePointTransform } from "@/features/drawing";
import { createInkLine } from "@/lib/notebook-ink";
import { figureArea, joinAreas } from "./figures";
import { drawFigure } from "./figure-tools";
import { applyReshaping, canTurn, FINGER_PX, gripRoom, gripsOf, laidGrips, layGrips, nearestGrip, turnGrip, type LaidGrip } from "./grips";

const style = { color: "#1e263b", size: "m", dash: "solid" } as const;
const draw = (command: Parameters<typeof drawFigure>[0]) => drawFigure(command, { x: 100, y: 100 }, { x: 300, y: 260 }, style)!;
const areaOf = (shapes: OverlayShape[]) => joinAreas(shapes.map(figureArea))!;
const grips = (shapes: OverlayShape[], scale = 1, all = false) => gripsOf(shapes, areaOf(shapes), scale, { all });
const sized = (command: Parameters<typeof drawFigure>[0], w: number, h: number) => drawFigure(command, { x: 100, y: 100 }, { x: 100 + w, y: 100 + h }, style)!;
/** The rooms of the grips on the screen, and the dots in them. */
const rooms = (laid: readonly LaidGrip[], scale: number) => laid.map(({ id, dot, room }) => ({ id, dot: { x: dot.x * scale, y: dot.y * scale },
  left: dot.x * scale + room.x - FINGER_PX / 2, top: dot.y * scale + room.y - FINGER_PX / 2 }));
const pull = (shape: OverlayShape, id: string, x: number, y: number, all = false) => {
  const grip = grips([shape], 1, all).find(g => g.id === id)!;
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
  it("pulls a turned figure in its own direction, and what lies opposite stays", () => {
    const angle = Math.PI / 6, [turned] = rotateShapesAround([draw("rectangle")], getShapeRotationPivot(draw("rectangle")), angle);
    const wide = pull(turned, "e", 50 * Math.cos(angle), 50 * Math.sin(angle));
    expect(wide).toMatchObject({ rotation: turned.rotation, props: { h: 160 } });
    expect((wide.props as { w: number }).w).toBeCloseTo(250, 6);
    const left = (shape: OverlayShape) => shapePointTransform(shape)({ x: shape.x, y: shape.y + 80 });
    expect(left(wide).x).toBeCloseTo(left(turned).x, 6); expect(left(wide).y).toBeCloseTo(left(turned).y, 6);
  });
  it("moves the point of a turned and of a mirrored figure to where the tip is", () => {
    const pivot = getShapeRotationPivot(draw("arrow"));
    for (const shape of [rotateShapesAround([draw("arrow")], pivot, 1)[0], flipShapesAround([draw("arrow")], pivot, "horizontal")[0]]) {
      const ends = (s: OverlayShape) => { const { start, end } = (s as Extract<OverlayShape, { type: "arrow" }>).props; return [start, end].map(p => shapePointTransform(s)({ x: s.x + p.x, y: s.y + p.y })); };
      const [from, to] = [ends(shape), ends(pull(shape, "point-1", 30, -10))];
      expect(to[1].x).toBeCloseTo(from[1].x + 30, 6); expect(to[1].y).toBeCloseTo(from[1].y - 10, 6);
      expect(to[0].x).toBeCloseTo(from[0].x, 6); expect(to[0].y).toBeCloseTo(from[0].y, 6);
    }
  });
  it("lets the end of a line go from the figure it was joined to", () => {
    const arrow = draw("arrow"), joined = { ...arrow, props: { ...arrow.props, startConnection: { shapeId: "a", rx: 1, ry: .5 }, endConnection: { shapeId: "b", rx: 0, ry: 0 } } } as OverlayShape;
    expect(pull(joined, "point-1", 40, 0).props).toEqual({ ...joined.props, end: { x: 240, y: 160 }, endConnection: undefined });
  });
  it("has the other points of a figure where all of them are asked for", () => {
    const points = (command: Parameters<typeof drawFigure>[0], all: boolean) => grips([draw(command)], 1, all).filter(g => g.kind === "point").length;
    expect((["callout", "blockArrow", "prism3", "pyramid4", "triangle", "rectangle"] as const).map(command => [points(command, false), points(command, true)]))
      .toEqual([[0, 4], [0, 2], [0, 6], [0, 5], [1, 1], [0, 0]]);
    const callout = draw("callout") as Extract<OverlayShape, { type: "callout" }>, moved = pull(callout, "point-3", 60, 40, true) as typeof callout;
    // Its tail points to another place, and its box is the same.
    expect(moved).toMatchObject({ x: callout.x, y: callout.y, props: { w: callout.props.w, h: callout.props.h } });
    expect(moved.props.tail).not.toEqual(callout.props.tail);
  });
});

describe("the grip which turns", () => {
  const around = (shapes: OverlayShape[], degrees: number, scale = 1) => {
    const grip = turnGrip(shapes, areaOf(shapes), scale)!, { middle } = grip.drag(grip.at);
    const by = degrees * Math.PI / 180, dx = grip.at.x - middle.x, dy = grip.at.y - middle.y;
    return grip.drag({ x: middle.x + dx * Math.cos(by) - dy * Math.sin(by), y: middle.y + dx * Math.sin(by) + dy * Math.cos(by) });
  };
  it("is there for what the editor of the material turns by hand", () => {
    const ink = createInkLine([{ x: 120, y: 120 }, { x: 220, y: 180 }], "pen", "#000000", 2);
    expect([[draw("rectangle")], [draw("rectangle"), ink], [draw("line"), draw("arrow")], [draw("callout")]].map(canTurn)).toEqual([true, true, true, true]);
    expect([[draw("line")], [ink], [draw("table")], [draw("rectangle"), draw("table")], []].map(canTurn)).toEqual([false, false, false, false, false]);
  });
  it("lies below the figure, as far on the screen at every zoom, and below a turned one too", () => {
    const box = draw("rectangle");
    expect(turnGrip([box], areaOf([box]), 1)!.at).toEqual({ x: 200, y: 296 });
    expect(turnGrip([box], areaOf([box]), 2)!.at).toEqual({ x: 200, y: 278 });
    for (const degrees of [30, 80, 135, 180, 270, 320]) {
      const [turned] = rotateShapesAround([box], getShapeRotationPivot(box), degrees * Math.PI / 180), { at } = turnGrip([turned], areaOf([turned]), 1)!;
      expect(at.y).toBeGreaterThan(getShapeRotationPivot(turned).y + 60);
    }
  });
  it("turns by whole degrees, and rests at every 15 of them", () => {
    const box = draw("rectangle");
    expect([10.4, 20.2, 43, 47.6, 88, -31].map(by => around([box], by).degrees)).toEqual([10, 20, 45, 45, 90, -30]);
    expect(around([box], 43).turn).toBeCloseTo(Math.PI / 4, 9);
    // A figure which lies turned already comes to the same steps, and shows how it lies.
    const [turned] = rotateShapesAround([box], getShapeRotationPivot(box), 20 * Math.PI / 180), more = around([turned], 24);
    expect(more.degrees).toBe(45); expect(more.turn).toBeCloseTo(25 * Math.PI / 180, 9);
  });
  it("turns several about the middle of all", () => {
    const both = [draw("rectangle"), { ...draw("ellipse"), id: "e", x: 400 }], { middle, degrees } = around(both, 30);
    expect(middle).toEqual(getSelectionRotationPivot(both, both)); expect(degrees).toBe(30);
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

describe("the rooms of the grips of a figure which turns", () => {
  const middleOf = ({ left, top, width, height }: ReturnType<typeof areaOf>) => ({ x: left + width / 2, y: top + height / 2 });

  it.each([.5, 1, 2])("keeps them apart, with the one which turns beyond them, at %f", scale => {
    for (const [w, h] of [[20, 20], [60, 30], [200, 12], [300, 200]]) for (const rotation of [0, .4, Math.PI / 2, 2.5]) {
      const shape = { ...sized("rectangle", w, h), rotation }, laid = laidGrips([shape], areaOf([shape]), scale, { all: true }), taken = rooms(laid.grips, scale);
      expect(taken.map(r => r.id)).toContain("turn");
      taken.forEach((a, i) => taken.slice(i + 1).forEach(b => {
        expect(Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top)), `${a.id} and ${b.id} of ${w}×${h}, turned ${rotation}`).toBeGreaterThanOrEqual(FINGER_PX - .1);
      }));
    }
  });

  it("turns by as much as the finger goes around the middle, also where the grip lies further out", () => {
    const shape = sized("rectangle", 20, 20), area = areaOf([shape]), middle = middleOf(area);
    const grip = laidGrips([shape], area, 1, { all: true }).grips.find(g => g.kind === "turn")!;
    expect(grip.at.y - middle.y).toBeGreaterThan(turnGrip([shape], area, 1)!.at.y - middle.y);
    expect(grip.drag({ x: middle.x - (grip.at.y - middle.y), y: middle.y + (grip.at.x - middle.x) })).toMatchObject({ degrees: 90 });
  });

  it("leaves the place of the turned frame and of the grip which turns to them", () => {
    const shape = { ...sized("rectangle", 200, 100), rotation: .4 }, area = areaOf([shape]), { grips, frame, lies } = laidGrips([shape], area, 1, { all: true });
    const taken = gripRoom(grips, frame, 1, lies), turner = grips.find(g => g.kind === "turn")!;
    expect(taken.top + taken.height).toBeGreaterThanOrEqual(turner.at.y + FINGER_PX / 2);
    expect(taken.left).toBeLessThanOrEqual(area.left);
  });

  it("offers every point of a callout, of which the nearest is meant", () => {
    const shape = sized("callout", 240, 120), { grips } = laidGrips([shape], areaOf([shape]), 1, { all: true }), points = grips.filter(g => g.kind === "point");
    expect(points).toHaveLength(4);
    for (const point of points) expect(nearestGrip(grips, point.dot, 1).id).toBe(point.id);
  });
});

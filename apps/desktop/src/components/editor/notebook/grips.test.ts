import { describe, expect, it } from "vitest";
import type { OverlayShape } from "@/features/document";
import {
  flipShapesAround, getSelectionResizeFrame, getSelectionRotationPivot, getShapeBounds, getShapeRotationPivot, resizeShapesToVisualBounds, rotateShapesAround, shapePointTransform, strokeBounds,
} from "@/features/drawing";
import { createInkLine } from "@/lib/notebook-ink";
import { figureArea, joinAreas } from "./figures";
import { drawFigure } from "./figure-tools";
import { applyReshaping, canTurn, FINGER_PX, gripRoom, gripsOf, inFrame, laidGrips, nearestGrip, turnedPoint, turnGrip, type Pull } from "./grips";

const style = { color: "#1e263b", size: "m", dash: "solid" } as const;
const draw = (command: Parameters<typeof drawFigure>[0]) => drawFigure(command, { x: 100, y: 100 }, { x: 300, y: 260 }, style)!;
const areaOf = (shapes: OverlayShape[]) => joinAreas(shapes.map(figureArea))!;
const grips = (shapes: OverlayShape[], scale = 1) => gripsOf(shapes, areaOf(shapes), scale);
const sized = (command: Parameters<typeof drawFigure>[0], w: number, h: number) => drawFigure(command, { x: 100, y: 100 }, { x: 100 + w, y: 100 + h }, style)!;
const pull = (shape: OverlayShape, id: string, x: number, y: number, keys: Pick<Pull, "shift" | "ctrl"> = {}) => pullAll([shape], id, x, y, keys)[0];
const pullAll = (shapes: OverlayShape[], id: string, x: number, y: number, keys: Pick<Pull, "shift" | "ctrl"> = {}) => {
  const grip = grips(shapes).find(g => g.id === id)!, change = grip.drag({ from: grip.at, to: { x: grip.at.x + x, y: grip.at.y + y }, ...keys });
  return shapes.map(s => applyReshaping(s, change, new Set(shapes.map(one => one.id))));
};

describe("the grips of what is chosen", () => {
  it("moves one end of a line and leaves the other, and pulls another point out between them", () => {
    expect(grips([draw("line")]).map(g => g.kind)).toEqual(["point", "point", "insert"]);
    expect(pull(draw("line"), "insert-1", 0, 30).props).toMatchObject({ points: [{ x: 0, y: 0 }, { x: 100, y: 110 }, { x: 200, y: 160 }] });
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
    const pen = createInkLine([{ x: 120, y: 120 }, { x: 220, y: 180 }], "pen", "#000000", 2), all = [pen, draw("rectangle")], area = areaOf(all);
    const [ink, box] = pullAll(all, "se", area.width, area.height);
    expect(getShapeBounds(box).w).toBeCloseTo(400, 0);
    expect(ink.props).toMatchObject({ ink: { width: 4 } });
    expect(ink.x - area.left).toBeCloseTo((120 - area.left) * 2, 5);
    // Shift lets them be stretched. The pen stays as wide as it was.
    const [wide, higher] = pullAll(all, "se", area.width, 0, { shift: true });
    expect(getShapeBounds(higher)).toMatchObject({ h: 160 }); expect(getShapeBounds(higher).w).toBeCloseTo(400, 0);
    expect(wide.props).toMatchObject({ ink: { width: 2 } });
  });
  it("pulls figures alone as wide and as high as the hand goes, and with Shift in proportion", () => {
    const all = [draw("rectangle"), { ...draw("ellipse"), id: "e", x: 400, y: 200 }], frame = (shapes: OverlayShape[]) => getSelectionResizeFrame(shapes, shapes)!.visual, { w, h } = frame(all);
    expect(frame(pullAll(all, "se", 100, 40))).toMatchObject({ w: w + 100, h: h + 40 });
    const even = frame(pullAll(all, "se", 100, 40, { shift: true }));
    expect(even.w / even.h).toBeCloseTo(w / h, 6); expect(even.w).toBeGreaterThan(w + 40);
  });
  it("leaves what is locked in a group, and changes its other members", () => {
    const [first, second] = [draw("rectangle"), { ...draw("ellipse"), id: "e", x: 400 }].map(s => ({ ...s, parentId: "g" })), locked = { ...second, locked: true };
    const group = { id: "g", type: "group", x: 100, y: 100, props: { w: 500, h: 160 } } as OverlayShape;
    for (const id of ["se", "e"]) {
      const [, box, still] = pullAll([group, first, locked], id, 60, 0);
      expect(still, id).toEqual(locked); expect(getShapeBounds(box).w, id).toBe(260);
    }
  });
  it("has as many of them as the editor of the material shows at this size", () => {
    expect(grips([draw("rectangle")], 1)).toHaveLength(8);
    expect(grips([draw("rectangle")], .2).map(g => g.id)).toEqual(["nw", "ne", "sw", "se"]);
    // There none is seen any more. One is still there, beside the figure.
    expect(grips([draw("rectangle")], .1)).toMatchObject([{ id: "se", hidden: true }]);
    expect(grips([draw("table")]).map(g => g.id)).toEqual(["nw", "ne", "sw", "se"]);
  });
  it("makes several wider or higher from a side, as the editor of the material does", () => {
    const all = [draw("rectangle"), { ...draw("ellipse"), id: "e", x: 400, y: 200 }], from = getSelectionResizeFrame(all, all)!;
    const there = resizeShapesToVisualBounds(all, from, { ...from.visual, w: from.visual.w + 100 }, "e");
    expect(pullAll(all, "e", 100, 999).map(getShapeBounds)).toEqual(there.map(getShapeBounds));
    expect(getShapeBounds(there[1]).w).toBeGreaterThan(getShapeBounds(all[1]).w);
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
  it("goes as far as the hand does, wherever it took hold of the handle", () => {
    for (const [command, id] of [["line", "point-1"], ["callout", "point-1"], ["rectangle", "se"], ["rectangle", "e"]] as const) {
      const shape = draw(command), grip = grips([shape]).find(g => g.id === id)!, from = { x: grip.at.x + 15, y: grip.at.y - 9 };
      const beside = applyReshaping(shape, grip.drag({ from, to: { x: from.x + 40, y: from.y + 25 } }), new Set([shape.id]));
      expect(beside, command + " " + id).toEqual(pull(shape, id, 40, 25));
    }
  });
  it("lets the end of a line go from the figure it was joined to", () => {
    const arrow = draw("arrow"), joined = { ...arrow, props: { ...arrow.props, startConnection: { shapeId: "a", rx: 1, ry: .5 }, endConnection: { shapeId: "b", rx: 0, ry: 0 } } } as OverlayShape;
    expect(pull(joined, "point-1", 40, 0).props).toEqual({ ...joined.props, end: { x: 240, y: 160 }, endConnection: undefined });
  });
  it("has every point of a figure which moves by itself", () => {
    const points = (command: Parameters<typeof drawFigure>[0]) => grips([draw(command)]).filter(g => g.kind === "point").length;
    expect((["callout", "blockArrow", "prism3", "pyramid4", "triangle", "rectangle"] as const).map(points)).toEqual([4, 2, 6, 5, 1, 0]);
    const callout = draw("callout") as Extract<OverlayShape, { type: "callout" }>, moved = pull(callout, "point-1", 60, 40) as typeof callout;
    // Its tail points to another place, and its box is the same.
    expect(moved).toMatchObject({ x: callout.x, y: callout.y, props: { w: callout.props.w, h: callout.props.h } });
    expect(moved.props.tail).not.toEqual(callout.props.tail);
  });
});

describe("the grip which turns", () => {
  const DEGREE = Math.PI / 180, pen = createInkLine([{ x: 120, y: 120 }, { x: 220, y: 180 }], "pen", "#000000", 2);
  const around = (shapes: OverlayShape[], degrees: number, shift = false, scale = 1) => {
    const grip = turnGrip(shapes, areaOf(shapes), scale)!, from = grip.at, { middle } = grip.drag({ from, to: from });
    return grip.drag({ from, to: turnedPoint(from, middle, degrees * DEGREE), shift });
  };
  it("is there for what the editor of the material turns by hand", () => {
    expect([[draw("rectangle")], [draw("line"), draw("arrow")], [draw("callout")]].map(canTurn)).toEqual([true, true, true]);
    expect([[draw("line")], [draw("table")], [draw("rectangle"), draw("table")], []].map(canTurn)).toEqual([false, false, false, false]);
  });
  it("is there for handwriting, alone and on a figure, and lies above all of it", () => {
    expect([[pen], [draw("rectangle"), pen], [draw("line"), pen], [draw("table"), pen]].map(canTurn)).toEqual([true, true, true, false]);
    const area = strokeBounds([pen]), middle = { x: area.left + area.width / 2, y: area.top + area.height / 2 };
    expect(turnGrip([pen], area, 1)!.at).toEqual({ x: middle.x, y: area.top - 23.5 });
    expect(around([pen], 40).middle.x).toBeCloseTo(middle.x, 9); expect(around([pen], 40).middle.y).toBeCloseTo(middle.y, 0);
  });
  it("lies above the figure, as far on the screen at every zoom, and turns with it", () => {
    const box = draw("rectangle");
    expect(turnGrip([box], areaOf([box]), 1)!.at).toEqual({ x: 200, y: 76.5 });
    expect(turnGrip([box], areaOf([box]), 2)!.at).toEqual({ x: 200, y: 88.25 });
    for (const degrees of [30, 80, 135, 180, 270, 320]) {
      const by = degrees * Math.PI / 180, middle = getShapeRotationPivot(box), [turned] = rotateShapesAround([box], middle, by), { at } = turnGrip([turned], areaOf([turned]), 1)!;
      expect(at.x).toBeCloseTo(middle.x + 103.5 * Math.sin(by), 6); expect(at.y).toBeCloseTo(middle.y - 103.5 * Math.cos(by), 6);
    }
  });
  it("turns as far as the hand goes, and shows how a single figure lies then", () => {
    const box = draw("rectangle"), [turned] = rotateShapesAround([box], getShapeRotationPivot(box), 20 * DEGREE);
    for (const by of [10.4, 43, 47.6, -31]) expect(around([box], by).turn / DEGREE, String(by)).toBeCloseTo(by, 9);
    expect([around([box], 43.4), around([turned], 24)].map(turning => turning.degrees)).toEqual([43, 44]);
  });
  it("keeps to every 15 degrees with Shift, a single figure to those of the page", () => {
    const box = draw("rectangle"), [turned] = rotateShapesAround([box], getShapeRotationPivot(box), 20 * DEGREE), both = [box, { ...draw("ellipse"), id: "e", x: 400 }];
    expect([10.4, 43, 88, -31].map(by => around([box], by, true).degrees)).toEqual([15, 45, 90, -30]);
    expect(around([turned], 24, true).turn / DEGREE).toBeCloseTo(25, 9); expect(around([turned, pen], 24, true).degrees).toBe(45);
    // Several of them have no angle of their own. Handwriting has none either.
    expect(around(both, 24, true).turn / DEGREE).toBeCloseTo(30, 9); expect(around([pen], 24, true).turn / DEGREE).toBeCloseTo(30, 9);
  });
  it("turns several about the middle of all", () => {
    const both = [draw("rectangle"), { ...draw("ellipse"), id: "e", x: 400 }], { middle, degrees } = around(both, 30);
    expect(middle).toEqual(getSelectionRotationPivot(both, both)); expect(degrees).toBe(30);
  });
});

describe("the rooms in which a finger takes hold of the grips", () => {
  const commands = ["rectangle", "triangle", "arrow", "line", "callout", "blockArrow", "prism3", "graph", "table"] as const, measures = [[12, 12], [20, 60], [44, 44], [60, 24], [90, 90], [130, 40], [240, 180]] as const;
  const all = commands.flatMap(command => measures.flatMap(([w, h]) => [.5, 1, 2.5].flatMap(scale => [0, .4, Math.PI / 2].map(angle => [command, w, h, scale, angle] as const))));
  const layAround = (figure: OverlayShape, scale: number) => laidGrips([figure], areaOf([figure]), scale);
  const holds = ({ left, top, width, height }: ReturnType<typeof areaOf>, { x, y }: { x: number; y: number }) => x >= left && x <= left + width && y >= top && y <= top + height;

  it.each(all)("around a %s of %d by %d at %d, turned by %d, hold the handle which is meant and leave the middle free", (command, w, h, scale, rotation) => {
    const { grips: laid } = layAround({ ...sized(command, w, h), ...(rotation && command !== "table" && { rotation }) }, scale), taken = laid.filter(g => g.room);
    expect(taken.length).toBeGreaterThan(0);
    // Where some of them share a place, it belongs to the handle which is nearest.
    for (const { dot, id } of laid) {
      const { id: found, dot: there } = nearestGrip(laid, dot);
      expect(Math.hypot(there.x - dot.x, there.y - dot.y), `${id} is ${found}`).toBeLessThan(laid.find(g => g.id === id)!.room ? 1e-6 : 44);
    }
    for (const { id, kind, room } of taken) {
      // Points lie as near to each other as the figure has them. All the others have the whole width of a finger.
      const least = kind === "point" && command !== "line" && command !== "arrow" ? 20 : FINGER_PX;
      expect(Math.min(room!.width, room!.height), id).toBeGreaterThanOrEqual(least - 1e-6);
    }
    // Every handle on the frame leaves the middle, to move the figure by.
    for (const { id, kind, room, handle } of taken) if (kind !== "point" && kind !== "insert") for (const at of [room!, handle]) expect(holds(at, { x: 0, y: 0 }), id).toBe(false);
  });
  it("lie on the corners of a large figure, and further out beside a small one", () => {
    const [large, small] = [sized("rectangle", 300, 200), sized("rectangle", 20, 20)].map(figure => layAround(figure, 1).grips.find(g => g.id === "se")!);
    expect(large).toMatchObject({ dot: { x: 150, y: 100 }, room: { left: 128, top: 78, width: FINGER_PX, height: FINGER_PX } });
    // The whole of the small one is under a finger, which moves it. What makes it larger begins beside its middle.
    expect(small.dot.x).toBeGreaterThan(10); expect(small.room!.left).toBeGreaterThanOrEqual(10); expect(small.room!.top).toBeGreaterThanOrEqual(10);
  });
  it("share no place where the figure is as large as two fingers", () => {
    for (const command of ["rectangle", "graph", "table"] as const) for (const [w, h] of [[88, 88], [90, 240], [300, 200]]) {
      // The one which turns lies close over the upper side, as in the editor of the material. The rest of it is its own.
      const laid = layAround(sized(command, w, h), 1).grips.filter(g => g.kind !== "turn");
      laid.forEach((a, i) => laid.slice(i + 1).forEach(b => expect(Math.max(Math.abs(a.room!.left - b.room!.left), Math.abs(a.room!.top - b.room!.top)), `${a.id} and ${b.id} of ${command} ${w}×${h}`)
        .toBeGreaterThanOrEqual(FINGER_PX - 1e-6)));
    }
  });
  it("turn with a figure, as its frame does", () => {
    const upright = sized("rectangle", 200, 100), turned = { ...upright, rotation: .4 }, [a, b] = [upright, turned].map(s => layAround(s, 1));
    b.grips.forEach(({ id, dot, room }, i) => {
      expect(id).toBe(a.grips[i].id); expect(dot.x).toBeCloseTo(a.grips[i].dot.x, 6); expect(dot.y).toBeCloseTo(a.grips[i].dot.y, 6);
      for (const side of ["left", "top", "width", "height"] as const) expect(room![side]).toBeCloseTo(a.grips[i].room![side], 6);
    });
    // Each of them is found where it lies on the page.
    for (const { id, at } of b.grips) expect(nearestGrip(b.grips, inFrame(at, b.frame, 1, b.lies)).id).toBe(id);
  });
  it("are on all sides of a photo which is cropped, however small it is", () => {
    const photo = sized("rectangle", 30, 30), laid = laidGrips([photo], areaOf([photo]), 1, { free: true }).grips;
    expect(laid.map(g => g.id).toSorted()).toEqual(["e", "n", "ne", "nw", "s", "se", "sw", "w"]);
    for (const { id, dot } of laid) expect(dot, id).toEqual({ x: id.includes("w") ? -15 : id.includes("e") ? 15 : 0, y: id.includes("n") ? -15 : id.includes("s") ? 15 : 0 });
  });
  it("leave a pencil and a mouse the handle which is seen", () => {
    const { grips: laid } = layAround(sized("rectangle", 300, 200), 1), se = laid.find(g => g.id === "se")!;
    expect(se.handle).toEqual({ left: 140, top: 90, width: 20, height: 20 });
    // The side of it is as long as its bar.
    expect(laid.find(g => g.id === "e")!.handle).toEqual({ left: 140, top: -24, width: 20, height: 48 });
    for (const { handle, room } of laid) expect(handle.width * handle.height).toBeLessThan(room!.width * room!.height);
  });
  it("have one for another point of a line only where a finger still finds the line itself", () => {
    const inserts = (length: number) => layAround(sized("line", length, 0), 1).grips.filter(g => g.kind === "insert").map(g => !!g.room);
    expect(inserts(100)).toEqual([false]); expect(inserts(240)).toEqual([true]);
  });
  it("are the place which nothing else may cover, with the size below the figure", () => {
    for (const shape of [sized("rectangle", 200, 100), { ...sized("rectangle", 200, 100), rotation: .4 }]) {
      const { grips: laid, frame, lies } = layAround(shape, 1), around = gripRoom(laid, frame, 1, lies), own = areaOf([shape]);
      expect(around.top + around.height).toBeGreaterThanOrEqual(own.top + own.height + 16);
      for (const { id, at } of laid) expect(holds(around, at), id).toBe(true);
      const inner = { left: around.left, top: around.top, right: around.left + around.width, bottom: around.top + around.height };
      if (!lies) for (const { id, room } of laid) {
        const left = frame.left + frame.width / 2 + room!.left, top = frame.top + frame.height / 2 + room!.top;
        expect(left >= inner.left && top >= inner.top && left + room!.width <= inner.right && top + room!.height <= inner.bottom, id).toBe(true);
      }
    }
  });
});

describe("the grip which turns, around a small figure", () => {
  it("turns by as much as the finger goes around the middle", () => {
    const shape = sized("rectangle", 20, 20), area = areaOf([shape]), middle = { x: area.left + area.width / 2, y: area.top + area.height / 2 };
    const grip = laidGrips([shape], area, 1).grips.find(g => g.kind === "turn")!;
    expect(grip.drag({ from: grip.at, to: turnedPoint(grip.at, middle, Math.PI / 2) })).toMatchObject({ degrees: 90 });
  });
});

import { describe, expect, it } from "vitest";
import type { OverlayShape } from "@/features/document";
import { getRotatedShapeVisualBounds, getShapeBounds, isConnector, moveShape, shapePointTransform } from "@/features/drawing";
import { createInkLine } from "@/lib/notebook-ink";
import { keepMoveWithinReach, resolveOverlayBleed } from "../page-canvas/overlay-bleed";
import { drawFigure } from "./figure-tools";
import { afterReshaping, gripsOf } from "./grips";
import { figureArea, joinAreas } from "./figures";
import { snapping, targetsOf, withLines } from "./snap";

const style = { color: "#1e263b", size: "m", dash: "solid" } as const;
const box = (id: string, x: number, y: number, w = 100, h = 80) => drawFigure("rectangle", { x, y }, { x: x + w, y: y + h }, style, { id })!;
/** A line from the right side of one figure to the left side of another. */
const joined = (id: string, from: string, to: string, all: OverlayShape[]) => {
  const [a, b] = [from, to].map(id => getShapeBounds(all.find(s => s.id === id)!));
  return drawFigure("line", { x: a.x + a.w, y: a.y + a.h / 2, connection: { shapeId: from, rx: 1, ry: .5 } }, { x: b.x, y: b.y + b.h / 2, connection: { shapeId: to, rx: 0, ry: .5 } }, style, { id, held: true })!;
};
const ends = (line: OverlayShape) => {
  if (!isConnector(line)) throw new Error("not a line");
  const points = line.type === "arrow" ? [line.props.start, line.props.end] : line.props.points;
  return [points[0], points[points.length - 1]].map(p => shapePointTransform(line)({ x: line.x + p.x, y: line.y + p.y })).map(({ x, y }) => [x, y]);
};
const drag = (all: OverlayShape[], ids: string[], options: Partial<Parameters<typeof snapping>[3]> = {}) =>
  snapping(all, all.filter(s => ids.includes(s.id)), new Set(ids), { scale: 1, ...options });

describe("what is dragged comes to lie on the other figures", () => {
  const all = [box("a", 0, 0), box("b", 300, 200)];
  it("on their edges and their middles", () => {
    expect(drag(all, ["b"]).slide({ x: -295, y: 40 })).toMatchObject({ at: { x: -300, y: 40 }, guides: [{ type: "line", axis: "x", value: 0 }] });
    // Its middle lies at 240, and that of the other one at 40.
    expect(drag(all, ["b"]).slide({ x: 50, y: -205 })).toMatchObject({ at: { x: 50, y: -200 }, guides: [{ type: "line", axis: "y" }] });
    expect(drag(all, ["b"]).slide({ x: 60, y: 60 })).toEqual({ at: { x: 60, y: 60 }, guides: [] });
  });
  it("as far away on the screen at every zoom", () => {
    expect(drag(all, ["b"], { scale: 2 }).slide({ x: -295, y: 40 }).at.x).toBe(-295);
    expect(drag(all, ["b"], { scale: .5 }).slide({ x: -286, y: 40 }).at.x).toBe(-300);
  });
  it("on the paper and its columns, which a board does not have", () => {
    const page = { width: 600, height: 800, columns: [40, 560] };
    expect(drag([all[1]], ["b"], { page }).slide({ x: -255, y: 40 }).at.x).toBe(-260);
    expect(drag([all[1]], ["b"], { page }).slide({ x: 195, y: 40 }).at.x).toBe(200);
    expect(drag([all[1]], ["b"]).slide({ x: -255, y: 40 }).at.x).toBe(-255);
  });
  it("no further off the paper than there is room for it, as in the editor of the material", () => {
    const page = { width: 600, height: 800, columns: [40, 560] }, seen = getRotatedShapeVisualBounds(all[1]);
    // `loose`: handwriting is among it.
    for (const loose of [false, true]) for (const by of [{ x: -5000, y: 0 }, { x: 5000, y: 0 }, { x: 0, y: -5000 }]) {
      const { at, guides } = drag([all[1]], ["b"], { page, loose }).slide(by);
      expect({ at, guides }).toEqual({ at: keepMoveWithinReach([seen], by, page.width), guides: [] });
      // The canvas is made larger for it there, so that it can be scrolled to.
      const room = resolveOverlayBleed([{ ...seen, x: seen.x + at.x, y: seen.y + at.y }], page.width);
      expect(room.x + room.top).toBeGreaterThan(0);
    }
    // Downwards the next sheets follow, and a board goes on everywhere.
    expect(drag([all[1]], ["b"], { page, loose: true }).slide({ x: 0, y: 5000 }).at).toEqual({ x: 0, y: 5000 });
    expect(drag([all[1]], ["b"]).slide({ x: -5000, y: -5000 }).at).toEqual({ x: -5000, y: -5000 });
  });
  it("with a side or a corner which is pulled", () => {
    const pull = (id: string, x: number, y: number, chosen = ["b"]) => {
      const own = all.filter(s => chosen.includes(s.id)), grip = gripsOf(own, joinAreas(own.map(figureArea))!, 1).find(g => g.id === id)!;
      const change = grip.drag({ from: grip.at, to: { x: grip.at.x + x, y: grip.at.y + y }, snap: drag(all, chosen) });
      return { box: getShapeBounds(afterReshaping(own, change)(own[0])), guides: change.guides };
    };
    expect(pull("w", -203, 0)).toMatchObject({ box: { x: 100, w: 300 }, guides: [{ axis: "x", value: 100 }] });
    expect(pull("nw", -204, -117)).toMatchObject({ box: { x: 100, y: 80, w: 300, h: 200 } });
    expect(pull("e", 60, 0)).toMatchObject({ box: { x: 300, w: 160 }, guides: [] });
  });
  it("with a corner of several, which stay in proportion where Shift asks for it", () => {
    const three = [box("a", 0, 0), box("b", 300, 200), box("c", 400, 280)], own = three.slice(1), snap = drag(three, ["b", "c"]);
    const area = joinAreas(own.map(figureArea))!, corner = gripsOf(own, area, 1).find(g => g.id === "nw")!;
    const pulled = (x: number, y: number, shift: boolean) => {
      const change = corner.drag({ from: corner.at, to: { x: corner.at.x + x, y: corner.at.y + y }, snap, shift });
      return { ...joinAreas(own.map(afterReshaping(own, change)).map(figureArea))!, guides: change.guides };
    };
    // Its left side lies on the right side of the other figure.
    expect(pulled(-197, -50, false)).toMatchObject({ left: 100, top: 150, guides: [{ axis: "x", value: 100 }] });
    const even = pulled(-197, -50, true);
    expect(even.left).toBeCloseTo(100, 5); expect(even.width / even.height).toBeCloseTo(area.width / area.height, 5); expect(even.guides).toHaveLength(1);
  });
  it("and what hangs on it is nothing to lie on", () => {
    const label = { ...box("label", 306, 100, 40, 20), anchor: { type: "shape" as const, shapeId: "b", dx: 6, dy: -100 } };
    expect(snapping([label, all[1]], [all[1]], new Set(["b", "label"]), { scale: 1 }).slide({ x: 4, y: 0 })).toEqual({ at: { x: 4, y: 0 }, guides: [] });
  });
});

describe("the end of a line", () => {
  const all = [box("a", 0, 0), box("b", 300, 200)], snap = snapping(all, [], new Set(), { scale: 1 });
  it("is joined to the figure it comes to lie on", () => {
    expect(snap.end({ x: 104, y: 44 })).toMatchObject({ at: { x: 100, y: 40, connection: { shapeId: "a", rx: 1, ry: .5 } }, guides: [{ type: "connection", active: { x: 100, y: 40 } }] });
    // Between two of its handles it lies on the edge itself.
    expect(snap.end({ x: 104, y: 60 }).at).toMatchObject({ x: 100, y: 60, connection: { shapeId: "a", rx: 1 } });
  });
  it("shows the figure a little before that", () => {
    const { at, guides } = snap.end({ x: 113, y: 40 });
    expect(at).toEqual({ x: 113, y: 40 });
    expect(guides).toMatchObject([{ type: "connection" }]);
    expect(guides[0]).not.toHaveProperty("active");
    expect(snap.end({ x: 150, y: 40 })).toEqual({ at: { x: 150, y: 40 }, guides: [] });
  });
  it("is joined when it is pulled there, and let go when it is pulled away", () => {
    const line = drawFigure("line", { x: 160, y: 60 }, { x: 260, y: 120 }, style, { id: "line" })!, with_ = [...all, line];
    const pull = (shape: OverlayShape, x: number, y: number) => {
      const grip = gripsOf([shape], figureArea(shape), 1).find(g => g.id === "point-0")!, change = grip.drag({ from: grip.at, to: { x, y }, snap: snapping(with_, [shape], new Set(["line"]), { scale: 1 }) });
      return afterReshaping([shape], change)(shape);
    };
    const there = pull(line, 103, 41);
    expect(targetsOf(there)).toEqual(["a"]);
    expect(ends(there)).toEqual([[100, 40], [260, 120]]);
    expect(targetsOf(pull(there, 200, 60))).toEqual([]);
  });
});

describe("the lines which are joined to what is dragged", () => {
  const boxes = [box("a", 0, 0), box("b", 300, 200), box("c", 0, 400)], all = [...boxes, joined("ab", "a", "b", boxes), joined("ac", "a", "c", boxes)];
  it("are known with all they are joined to", () => {
    expect([...withLines(all, new Set(["b"]))].sort()).toEqual(["a", "ab", "b"]);
    expect([...withLines(all, new Set(["ac"]))].sort()).toEqual(["a", "ac", "c"]);
    const alone = new Set(["c"]);
    expect(withLines(boxes, alone)).toBe(alone);
  });
  it("follow it, and only they", () => {
    const followed = drag(all, ["b"]).follow(s => moveShape(s, 50, 30));
    expect(followed.map(s => s.id)).toEqual(["ab"]);
    expect(ends(followed[0])).toEqual([[100, 40], [350, 270]]);
    expect(drag(boxes, ["b"]).follow(s => moveShape(s, 50, 30))).toEqual([]);
  });
  it("follow handwriting which goes along as well, though that lies on nothing", () => {
    const ink = createInkLine([{ x: 320, y: 220 }, { x: 360, y: 240 }], "pen", "#000000", 2), snap = drag([...all, ink], ["b", ink.id], { loose: true });
    expect(snap.slide({ x: -295, y: 40 })).toEqual({ at: { x: -295, y: 40 }, guides: [] });
    expect(ends(snap.follow(s => moveShape(s, -295, 40))[0])).toEqual([[100, 40], [5, 280]]);
  });
  it("are nothing to lie on", () => {
    // The line ends at the left side of `b`, and would hold it where it was.
    expect(drag(all.filter(s => s.id !== "c" && s.id !== "ac"), ["b"]).slide({ x: 4, y: 60 })).toEqual({ at: { x: 4, y: 60 }, guides: [] });
  });
});

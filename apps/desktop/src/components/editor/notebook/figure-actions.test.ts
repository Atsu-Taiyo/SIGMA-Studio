import { describe, expect, it } from "vitest";
import type { OverlayShape } from "@/features/document";
import { getShapeSelectionBounds, isInk } from "@/features/drawing";
import { createInkLine } from "@/lib/notebook-ink";
import { reorderShapes } from "../overlay-canvas/reorder-shapes";
import { buildInsertShape } from "../overlay-canvas/shapes/create-shape";
import { actOnFigures, chosenUnits, lockedFigures, type FigureRequest } from "./figure-actions";
import { drawFigure, type FigureStyle } from "./figure-tools";
import { shapesArea, withGroups } from "./figures";
import { turnedPoint, turnGrip } from "./grips";

const PEN: FigureStyle = { color: "#1e263b", size: "m", dash: "solid" };
const box = (id: string, x: number, y = 0, w = 40, h = 30): OverlayShape => ({ ...drawFigure("rectangle", { x, y }, { x: x + w, y: y + h }, PEN)!, id });
const drawText = (id: string) => buildInsertShape({ kind: "insert", command: "text" }, { x: 0, y: 0 }, { x: 100, y: 40 }, id)!;
const stroke = (id: string, x: number, y = 0) => ({ ...createInkLine([{ x, y }, { x: x + 20, y: y + 10 }], "pen", "#000000", 3), id });
const run = (text: string, more: object = {}) => ({ type: "text" as const, id: text, text, ...more });
const letters = (id: string, children: object[]): OverlayShape => ({ ...drawText(id), props: { ...drawText(id).props, blocks: [{ type: "paragraph", id: "p", children }] } } as OverlayShape);
const order = (shapes: OverlayShape[]) => shapes.map(s => s.id).join(" ");
const act = (shapes: OverlayShape[], ids: string[], request: FigureRequest) => actOnFigures(shapes, new Set(withGroups(shapes, ids)), request);
const at = (shapes: OverlayShape[], id: string) => { const { x, y } = shapes.find(s => s.id === id)!; return [x, y].map(v => Math.round(v * 100) / 100); };
/** What the frame around them asks for when its handle is turned by this much. */
const turnedBy = (shapes: OverlayShape[], ids: string[], by: number): FigureRequest => {
  const chosen = shapes.filter(s => ids.includes(s.id)), { at: from, drag } = turnGrip(chosen, shapesArea(chosen)!, 1)!, { middle } = drag({ from, to: from });
  const { turn } = drag({ from, to: turnedPoint(from, middle, by) });
  expect(turn).toBeCloseTo(by, 9);
  return { type: "turn", by: turn, middle };
};
/** Two boxes in a group, as the editor makes it, and the name of the group. */
const grouped = (...shapes: OverlayShape[]) => { const done = act(shapes, shapes.map(s => s.id), { type: "group" }); return { shapes: done.shapes, id: done.ids![0] }; };

describe("the settings of the editor of the material, on figures chosen with the pencil", () => {
  it("fills the figures, the members of a group among them, and never the handwriting", () => {
    const { shapes, id } = grouped(box("a", 0), box("b", 60)), ink = stroke("i", 0);
    const next = act([...shapes, ink, box("c", 200)], [id, "i"], { type: "style", style: { fill: "solid", fillColor: "#a5cf3a" } }).shapes;
    expect(next.filter(s => (s.props as { fillColor?: string }).fillColor === "#a5cf3a").map(s => s.id)).toEqual(["a", "b"]);
    expect(next.find(isInk)).toBe(ink);
  });
  it("gives a figure from outside the width which is chosen", () => {
    const thin = { ...box("a", 0), props: { ...box("a", 0).props, strokeScale: .2 } } as OverlayShape;
    expect(act([thin], ["a"], { type: "style", style: { color: "#c40000" } }).shapes[0].props).toMatchObject({ color: "#c40000", strokeScale: .2 });
    expect(act([thin], ["a"], { type: "style", style: { size: "xl" } }).shapes[0].props).not.toHaveProperty("strokeScale");
  });
  it("gives one edge of a solid another line, and the whole solid another color", () => {
    const cube = buildInsertShape({ kind: "insert", command: "prism4" }, { x: 0, y: 0 }, { x: 80, y: 80 }, "s")!, solid = { ...cube, props: { ...cube.props, strokeScale: .5 } } as OverlayShape, edge = { shapeId: "s", index: 1 };
    const style = (style: Extract<FigureRequest, { type: "style" }>["style"], of?: typeof edge) => actOnFigures([solid, box("a", 200)], new Set(["s"]), { type: "style", style }, of).shapes;
    const lines = (shapes: OverlayShape[]) => shapes[0].props as { dash: string; size: string; color: string; solidEdgeDash: string[]; solidEdgeSize?: string[]; strokeScale?: number };
    const before = lines([solid]), one = lines(style({ dash: "dotted", size: "xl" }, edge));
    expect(one).toMatchObject({ dash: before.dash, size: before.size, strokeScale: .5 });
    expect(one.solidEdgeDash).toEqual(before.solidEdgeDash.map((dash, i) => i === 1 ? "dotted" : dash));
    expect(one.solidEdgeSize).toEqual(before.solidEdgeDash.map((_, i) => i === 1 ? "xl" : before.size));
    const { dash, size, solidEdgeDash } = before;
    expect(lines(style({ color: "#c40000" }, edge))).toMatchObject({ dash, size, solidEdgeDash, color: "#c40000" });
    // Without an edge all of them get it.
    const all = lines(style({ size: "xl" }));
    expect(all.size).toBe("xl"); expect(all).not.toHaveProperty("solidEdgeSize"); expect(all).not.toHaveProperty("strokeScale");
  });
  it("gives all letters of a box what is chosen, and its formulas the color too", () => {
    const text = letters("t", [run("赤", { color: "#ff0000", fontSize: 18 }), { type: "mathInline", id: "m", tex: "x^2" }, run("普通")]);
    const inside = (shapes: OverlayShape[]) => shapes[0].props as { color: string; fontSize?: number; blocks: { align?: string; children: { color?: string; marks?: string[]; fontSize?: number }[] }[] };
    const colored = inside(act([text, box("a", 0)], ["t", "a"], { type: "text", command: "color", value: "#112233" }).shapes);
    expect([colored.color, ...colored.blocks[0].children.map(c => c.color)]).toEqual(["#112233", undefined, undefined, undefined]);
    expect(inside(act([text], ["t"], { type: "text", command: "bold" }).shapes).blocks[0].children.map(c => c.marks)).toEqual([["bold"], undefined, ["bold"]]);
    expect(inside(act([text], ["t"], { type: "text", command: "textAlign", value: "center" }).shapes).blocks[0].align).toBe("center");
    const larger = inside(act([{ ...text, props: { ...text.props, fontSize: 12 } } as OverlayShape], ["t"], { type: "text", command: "fontSizeStep", value: "1" }).shapes);
    expect([larger.fontSize, larger.blocks[0].children[0].fontSize]).toEqual([13, 19]);
    const locked = act([text], ["t"], { type: "toggleLock" }).shapes;
    expect(act(locked, ["t"], { type: "text", command: "bold" }).shapes).toEqual(locked);
  });
  it("makes another kind of figure in the same place, with the same look", () => {
    const colored = act([box("a", 10)], ["a"], { type: "style", style: { fill: "solid", fillColor: "#a5cf3a", color: "#c40000" } }).shapes;
    const [round] = act(colored, ["a"], { type: "kind", command: "ellipse" }).shapes;
    expect(round).toMatchObject({ id: "a", type: "geo", x: 10, y: 0, props: { geo: "ellipse", w: 40, h: 30, fill: "solid", fillColor: "#a5cf3a", color: "#c40000" } });
    // Only one at a time, and nothing which is locked.
    const two = [box("a", 0), box("b", 60)], locked = act([box("a", 0)], ["a"], { type: "toggleLock" }).shapes;
    expect(act(two, ["a", "b"], { type: "kind", command: "ellipse" }).shapes).toEqual(two);
    expect(act(locked, ["a"], { type: "kind", command: "ellipse" }).shapes).toEqual(locked);
  });
  it("puts figures where numbers put them: one in a new size, a group as one", () => {
    const shapes = [box("a", 0), box("b", 60)];
    expect(act(shapes, ["a"], { type: "place", shapes: [box("a", 5, 7, 80, 30)] }).shapes).toEqual([box("a", 5, 7, 80, 30), box("b", 60)]);
    const { shapes: all, id } = grouped(box("a", 100, 40), box("b", 150, 80)), group = all.find(s => s.id === id)!;
    const moved = act(all, [id], { type: "place", shapes: [{ ...group, x: group.x + 20, y: group.y - 10 }] }).shapes;
    expect([at(moved, id), at(moved, "a"), at(moved, "b")]).toEqual([[120, 30], [120, 30], [170, 70]]);
    // Numbers of other figures than those which are chosen change nothing, nor do they move what is locked.
    expect(act(shapes, ["a"], { type: "place", shapes: [box("b", 0)] }).shapes).toEqual(shapes);
    const locked = act(shapes, ["a"], { type: "toggleLock" }).shapes;
    expect(act(locked, ["a"], { type: "place", shapes: [box("a", 50)] }).shapes).toEqual(locked);
  });
  it("turns by hand as the quarter turn does, the handwriting on the figures with them", () => {
    const shapes = [box("a", 0), box("b", 100, 40), stroke("i", 10)];
    for (const ids of [["a", "b", "i"], ["a", "i"], ["a", "b"], ["b"]])
      expect(act(shapes, ids, turnedBy(shapes, ids, Math.PI / 2)).shapes, ids.join(" ")).toEqual(act(shapes, ids, { type: "transform", action: "rotateClockwise" }).shapes);
    const some = act(shapes, ["a", "i"], turnedBy(shapes, ["a", "i"], .5)).shapes;
    expect(some[0].rotation).toBeCloseTo(.5, 9); expect(some[1]).toEqual(shapes[1]); expect(some[2]).not.toEqual(shapes[2]);
    const locked = act(shapes, ["a"], { type: "toggleLock" }).shapes;
    expect(act(locked, ["a"], turnedBy(shapes, ["a"], .5)).shapes).toEqual(locked);
  });
  it("turns handwriting which is chosen without a figure, about its own middle, and back", () => {
    const shapes = [box("a", 0), stroke("1", 100), stroke("2", 140, 30)], ids = ["1", "2"], area = (all: OverlayShape[]) => shapesArea(all.filter(isInk))!;
    const middle = ({ left, top, width, height }: ReturnType<typeof area>) => [left + width / 2, top + height / 2];
    const half = act(shapes, ids, turnedBy(shapes, ids, Math.PI)).shapes;
    expect(half[0]).toBe(shapes[0]);
    middle(area(half)).forEach((at, i) => expect(at).toBeCloseTo(middle(area(shapes))[i], 6));
    const [first] = half.filter(isInk), [was] = shapes.filter(isInk), end = was.props.points.at(-1)!;
    expect(first.props.points.at(-1)!.x).toBeCloseTo(-end.x, 6); expect(first.props.points.at(-1)!.y).toBeCloseTo(-end.y, 6); expect(first.props.ink).toEqual(was.props.ink);
    // Nothing else which is asked for changes a stroke.
    expect(act(shapes, ids, { type: "transform", action: "rotateClockwise" }).shapes).toBe(shapes);
  });
  it("leaves a locked figure as it is, until it is unlocked", () => {
    const locked = act([box("a", 0), box("b", 60)], ["a"], { type: "toggleLock" }).shapes;
    expect(locked.map(s => !!s.locked)).toEqual([true, false]);
    for (const request of [{ type: "style", style: { fill: "solid" } }, { type: "arrange", action: "front" }, { type: "transform", action: "horizontal" }] as const)
      expect(act(locked, ["a"], request).shapes).toEqual(locked);
    expect(act(locked, ["a"], { type: "toggleLock" }).shapes[0].locked).toBe(false);
  });

  it("moves a figure past all that was written at once, and cuts nothing apart", () => {
    const shapes = [box("a", 0), stroke("1", 5), stroke("2", 10), stroke("3", 15), box("b", 20), stroke("4", 10)];
    expect(order(act(shapes, ["a"], { type: "arrange", action: "forward" }).shapes)).toBe("1 2 3 a b 4");
    expect(order(act(shapes, ["a"], { type: "arrange", action: "front" }).shapes)).toBe("1 2 3 b 4 a");
    expect(order(act(shapes, ["b"], { type: "arrange", action: "backward" }).shapes)).toBe("a b 1 2 3 4");
    const back = act(shapes, ["b"], { type: "arrange", action: "back" }).shapes;
    expect(order(back)).toBe("b a 1 2 3 4");
    // Every stroke is the very one there was.
    expect(back.filter(isInk)).toEqual(shapes.filter(isInk));
    expect(back.filter(isInk).every(s => shapes.includes(s))).toBe(true);
  });
  it("puts a group before the others as one", () => {
    const { shapes, id } = grouped(box("a", 0), box("b", 10));
    const all = [...shapes, box("c", 5)];
    expect(order(act(all, [id], { type: "arrange", action: "front" }).shapes)).toBe(`c ${id} a b`);
    // The editor of the material orders without handwriting between them. The same comes out here.
    expect(act(all, ["c"], { type: "arrange", action: "backward" }).shapes).toEqual(reorderShapes(all, ["c"], "backward"));
  });

  it("lines figures up and spreads them, a group as one", () => {
    const { shapes, id } = grouped(box("a", 100, 40), box("b", 150, 80));
    const top = act([box("c", 0, 10), ...shapes], ["c", id], { type: "align", action: "top" }).shapes;
    // The upper edge of the group comes to the upper edge of the other, and its parts keep their distance.
    expect([at(top, "c"), at(top, "a"), at(top, "b")]).toEqual([[0, 10], [100, 10], [150, 50]]);
    const spread = act([box("1", 0), box("2", 45), box("3", 160)], ["1", "2", "3"], { type: "distribute", axis: "horizontal" }).shapes;
    expect(["1", "2", "3"].map(name => at(spread, name)[0])).toEqual([0, 80, 160]);
    const alone = [box("1", 0), box("2", 45, 20)];
    expect(act(alone, ["1"], { type: "align", action: "top" }).shapes).toBe(alone);
  });
  it("does not line up a label with the figure it hangs on", () => {
    const label = { ...box("label", 10, 60, 10, 10), anchor: { type: "shape", shapeId: "a", dx: 10, dy: 60 } } as OverlayShape;
    const next = act([box("a", 0), box("b", 100, 20), label], ["a", "b", "label"], { type: "align", action: "bottom" }).shapes;
    expect(at(next, "a")).toEqual([0, 20]);
    expect(next.find(s => s.id === "label")).toBe(label);
  });

  it("groups figures, chooses the group, and takes it apart again", () => {
    const shapes = [box("a", 0), stroke("1", 0), box("b", 60)];
    const made = act(shapes, ["a", "b", "1"], { type: "group" }), [id] = made.ids!;
    expect(chosenUnits(made.shapes, new Set(withGroups(made.shapes, [id]))).map(s => s.id)).toEqual([id]);
    expect(made.shapes.filter(s => s.parentId === id).map(s => s.id)).toEqual(["a", "b"]);
    expect(made.shapes.filter(isInk)).toEqual([shapes[1]]);
    const apart = act(made.shapes, [id], { type: "ungroup" });
    expect(apart.ids!.toSorted()).toEqual(["a", "b"]);
    expect(apart.shapes.some(s => s.type === "group" || s.parentId)).toBe(false);
  });

  it("turns and mirrors handwriting together with the figure it was chosen with", () => {
    const shapes = [box("a", 0), stroke("1", 40, 15)], ids = ["a", "1"], { left, top, width, height } = shapesArea(shapes)!, x = left + width / 2, y = top + height / 2;
    const line = (all: OverlayShape[]) => { const s = all.find(isInk)!; return s.props.points.map(p => [Math.round(s.x + p.x), Math.round(s.y + p.y)]); };
    const about = (put: (dx: number, dy: number) => [number, number]) => [[40, 15], [60, 25]].map(p => put(p[0] - x, p[1] - y)).map(([dx, dy]) => [Math.round(x + dx), Math.round(y + dy)]);
    // They turn about the middle of the frame around both, as two figures do. The box goes along, whose own middle is another one.
    expect(line(act(shapes, ids, { type: "transform", action: "rotateClockwise" }).shapes)).toEqual(about((dx, dy) => [-dy, dx]));
    expect(line(act(shapes, ids, { type: "transform", action: "rotateCounterclockwise" }).shapes)).toEqual(about((dx, dy) => [dy, -dx]));
    expect(line(act(shapes, ids, { type: "transform", action: "horizontal" }).shapes)).toEqual(about((dx, dy) => [-dx, dy]));
    expect(line(act(shapes, ids, { type: "transform", action: "vertical" }).shapes)).toEqual(about((dx, dy) => [dx, -dy]));
    const [mirrored] = act(shapes, ids, { type: "transform", action: "horizontal" }).shapes;
    expect(getShapeSelectionBounds(mirrored).x).toBeCloseTo(2 * x - 40, 6);
    // Four quarter turns bring everything back.
    let turned = shapes;
    for (let i = 0; i < 4; i++) turned = act(turned, ids, { type: "transform", action: "rotateClockwise" }).shapes;
    expect(line(turned)).toEqual(line(shapes));
    expect(Object.values(getShapeSelectionBounds(turned[0])).map(v => Math.round(v * 1e6) / 1e6 + 0)).toEqual(Object.values(getShapeSelectionBounds(shapes[0])));
  });
});

describe("a press on what is locked", () => {
  it("finds a locked figure and a member of a locked group, but not the page of a PDF", () => {
    const { shapes, id } = grouped(box("a", 0), box("b", 60)), page = { widthPx: 600, heightPx: 800 };
    const paper = { ...box("page", 0, 0, 600, 420), stackLayer: "background", locked: true } as OverlayShape;
    const all = [paper, ...shapes.map(s => s.id === id ? { ...s, locked: true } as OverlayShape : s), { ...box("c", 200), locked: true } as OverlayShape, box("d", 300), stroke("1", 0)];
    const found = lockedFigures(all, page);
    expect(found.map(s => s.id)).toEqual(["a", "b", "c"]);
    expect(found.some(s => s.locked)).toBe(false);
  });
});

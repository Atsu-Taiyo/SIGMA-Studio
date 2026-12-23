import { describe, expect, it } from "vitest";
import type { OverlayPoint, OverlayShape } from "@/features/document";
import { alwaysShowsPointHandles, getArcEndpoint, getMirroredShapePoint, getShapeInsertHandles, getShapePointHandles, hasPointOnlySelection } from "./point-handles";

const PEN = { color: "#1f2937", labelColor: "#1f2937", fill: "none", dash: "solid", size: "m" };
const geo = (kind: string, w = 120, h = 80, more: object = {}) => ({ id: "g", type: "geo", x: 10, y: 20, rotation: 0, props: { geo: kind, w, h, ...PEN, ...more } }) as OverlayShape;
const line = (points: OverlayPoint[], kind = "polyline", closed = false) => ({ id: "l", type: "line", x: 0, y: 0, rotation: 0, props: { kind, points, closed, arrowheadStart: "none", arrowheadEnd: "none", ...PEN } }) as OverlayShape;
const arc = (size: number) => ({ id: "a", type: "arc", x: 0, y: 0, rotation: 0, props: { r: size / 2, startAngle: 0, endAngle: Math.PI / 2, closed: false, arrowheadStart: "none", arrowheadEnd: "none", ...PEN } }) as OverlayShape;
const callout = (w = 160, h = 72, more: object = {}) => ({ id: "c", type: "callout", x: 10, y: 20, rotation: 0, ...more,
  props: { w, h, radius: 6, tail: { baseStart: { x: w * .2, y: h }, baseEnd: { x: w * .4, y: h }, tip: { x: w * .1, y: h * 1.4 } }, blocks: [], ...PEN, strokeWidth: "m" } }) as OverlayShape;
const kinds = (shape: OverlayShape, scale?: number) => getShapePointHandles(shape, scale).map(({ handle }) => handle.type);

describe("the points of a figure which are moved by hand", () => {
  it("has those of its kind, in the order in which they lie over each other", () => {
    expect(getShapePointHandles(line([{ x: 0, y: 0 }, { x: 80, y: 100 }, { x: 180, y: 40 }]))).toEqual([
      { handle: { type: "line", index: 0 }, point: { x: 0, y: 0 } }, { handle: { type: "line", index: 1 }, point: { x: 80, y: 100 } }, { handle: { type: "line", index: 2 }, point: { x: 180, y: 40 } }]);
    expect(kinds(callout())).toEqual(["calloutCornerRadius", "calloutTailTip", "calloutTailBase", "calloutTailBase"]);
    expect(kinds(geo("blockArrow"))).toEqual(["blockArrowHead", "blockArrowShaft"]);
    expect(getShapePointHandles(geo("triangle", 120, 80, { apexX: 30 }))).toEqual([{ handle: { type: "triangleApex" }, point: { x: 30, y: 0 } }]);
    expect(getShapePointHandles(arc(120)).map(({ point }) => point)).toEqual([getArcEndpoint(arc(120) as never, "start"), getArcEndpoint(arc(120) as never, "end")]);
    expect(kinds(geo("rectangle"))).toEqual([]);
  });
  it("moves a line drawn by hand by its ends alone", () => {
    const drawn = Array.from({ length: 30 }, (_, i) => ({ x: i * 4, y: (i % 3) * 5 }));
    expect(getShapePointHandles(line(drawn, "freehand")).map(({ handle }) => handle)).toEqual([{ type: "line", index: 0 }, { type: "line", index: 29 }]);
  });
  it("hides them on a figure which is small on the screen, but not where there is nothing else to take hold of", () => {
    expect([kinds(arc(20)), kinds(arc(20), 3), kinds(arc(120), .1)]).toEqual([[], ["arc", "arc"], []]);
    for (const shape of [line([{ x: 0, y: 0 }, { x: 8, y: 0 }]), callout(20, 12)]) {
      expect(alwaysShowsPointHandles(shape)).toBe(true);
      expect(kinds(shape, .5).length).toBeGreaterThan(1);
    }
    expect([line([{ x: 0, y: 0 }, { x: 8, y: 0 }]), callout(), arc(120)].map(hasPointOnlySelection)).toEqual([true, false, false]);
  });
  it("lets a line take another point in the middle of each part which is long on the screen", () => {
    const shape = line([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 20 }]);
    expect(getShapeInsertHandles(shape)).toEqual([{ index: 1, point: { x: 50, y: 0 } }]);
    expect(getShapeInsertHandles(shape, 3)).toEqual([{ index: 1, point: { x: 50, y: 0 } }, { index: 2, point: { x: 100, y: 10 } }]);
    expect(getShapeInsertHandles(callout())).toEqual([]);
  });
  it("finds a point on the other side of a figure which is mirrored", () => {
    const point = { x: 30, y: 10 }, seen = (more: object, of = point) => getMirroredShapePoint(callout(160, 72, more), of);
    expect(seen({})).toEqual(point);
    expect([seen({ flipX: true }).x > 80, seen({ flipX: true }).y, seen({ flipY: true }).x]).toEqual([true, 10, 30]);
    const both = { flipX: true, flipY: true };
    expect(seen(both, seen(both))).toEqual(point);
  });
});

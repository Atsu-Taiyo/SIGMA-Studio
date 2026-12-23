import { describe, expect, it } from "vitest";
import type { OverlayGeoShape, OverlayLineShape, OverlayShape } from "@/features/document";
import { pickShapeAtPoint } from "./shape-hit-test";

const style = { color: "black", labelColor: "black", dash: "solid", size: "s" } as const;
const geo = (id: string, kind: OverlayGeoShape["props"]["geo"], w = 100, h = 100): OverlayGeoShape => ({
  id, x: 50 - w / 2, y: 50 - h / 2, type: "geo",
  props: { ...style, geo: kind, fill: "none", w, h },
});
const box = geo("box", "rectangle");
const small = geo("small", "ellipse", 60, 60);
const painted: OverlayGeoShape = { ...box, id: "painted", props: { ...box.props, fill: "solid" } };
const center = { x: 50, y: 50 };
const line: OverlayLineShape = {
  type: "line", id: "line", x: 0, y: 0,
  props: { ...style, closed: false, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] },
};

describe("point selection", () => {
  it("ranks paint, then stroke tolerance, then the smallest actual area, breaking ties in stack order", () => {
    expect(pickShapeAtPoint([box, small, painted], center)).toBe(painted);
    expect(pickShapeAtPoint([painted, box], { x: 1, y: 50 })).toBe(painted);
    expect(pickShapeAtPoint([box, painted], { x: 1, y: 50 })).toBe(box);
    expect(pickShapeAtPoint([line, painted], { x: 50, y: 4 })).toBe(painted);
    expect(pickShapeAtPoint([box, small, geo("third", "rectangle", 80, 80)], center)).toBe(small);
    const triangle = geo("triangle", "triangle", 110, 110);
    expect(pickShapeAtPoint([box, triangle], center)).toBe(triangle);
    expect(pickShapeAtPoint([box, { ...box, id: "same" }], center)).toBe(box);
  });

  it.each(["ellipse", "triangle", "diamond", "pentagon", "regularPolygon", "blockArrow", "pyramid", "prism", "sphere"] as const)(
    "excludes the blank corner of %s even with pointer tolerance", kind => {
      const item = geo("shape", kind);
      expect(pickShapeAtPoint([item], center)).toBe(item);
      expect(pickShapeAtPoint([item], { x: 1, y: 1 })).toBeUndefined();
    },
  );

  it("picks a callout's mouth and rounded body, excluding the empty space beside them", () => {
    const callout: OverlayShape = {
      type: "callout", id: "speech", x: 0, y: 0,
      props: { ...style, w: 100, h: 100, strokeWidth: "s", blocks: [], radius: 30, tail: {
        baseStart: { x: 30, y: 100 }, baseEnd: { x: 70, y: 100 }, tip: { x: 50, y: 160 },
      } },
    };
    expect(pickShapeAtPoint([callout], center)).toBe(callout);
    expect(pickShapeAtPoint([callout], { x: 50, y: 125 })).toBe(callout);
    expect(pickShapeAtPoint([callout], { x: 10, y: 135 })).toBeUndefined();
    expect(pickShapeAtPoint([callout], { x: 0, y: 0 })).toBeUndefined();
  });

  it("follows the drawn Bézier, and does not connect the control polygon", () => {
    const curve: OverlayLineShape = { ...line, props: { ...line.props, kind: "curve",
      points: [{ x: 0, y: 0 }, { x: 50, y: 100 }, { x: 100, y: 0 }] } };
    expect(pickShapeAtPoint([curve], center)).toBe(curve);
    expect(pickShapeAtPoint([curve], { x: 50, y: 100 })).toBeUndefined();
    expect(pickShapeAtPoint([curve], { x: 50, y: 10 })).toBeUndefined();
  });

  it("picks a rendered line label but lets paint through empty text and fully transparent objects", () => {
    const labelled = { ...line, props: { ...line.props, label: "AB" } };
    const text: OverlayShape = { type: "text", id: "text", x: 0, y: 0,
      props: { ...style, w: 100, h: 100, blocks: [] } };
    const shapes = [{ ...painted, opacity: 0 }, labelled, text, painted];
    expect(pickShapeAtPoint(shapes, center, { hasContent: s => s === labelled })).toBe(labelled);
    expect(pickShapeAtPoint(shapes, center, { hasContent: s => s === text })).toBe(text);
    expect(pickShapeAtPoint(shapes, center, { hasContent: () => false })).toBe(painted);
  });

  it.each([0.75, 1.5])("measures tolerance on screen at scale %s", scale => {
    for (const pointerType of ["mouse", "pen", "touch"]) {
      const pick = (px: number) => pickShapeAtPoint([line], { x: 50, y: px / scale }, { scale, pointerType });
      expect(pick(4)).toBe(line);
      expect(pick(10)).toBe(pointerType === "touch" ? line : undefined);
      expect(pick(16)).toBeUndefined();
    }
  });

  it("excludes only notebook ink for touch, and supports an explicit host policy", () => {
    const ink: OverlayLineShape = { ...line, props: { ...line.props, kind: "freehand", ink: { brush: "pen", width: 3 } } };
    const point = { x: 25, y: 0 };
    expect(pickShapeAtPoint([ink, line], point, { pointerType: "touch" })).toBe(line);
    expect(pickShapeAtPoint([ink], point, { pointerType: "pen" })).toBe(ink);
    expect(pickShapeAtPoint([ink], point, { pointerType: "mouse", includeInk: false })).toBeUndefined();
  });
});

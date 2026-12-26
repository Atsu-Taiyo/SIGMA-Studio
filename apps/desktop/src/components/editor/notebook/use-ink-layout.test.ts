import { describe, expect, it } from "vitest";
import type { OverlayShape, PageOverlay } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { createInkLine, withInkShapes } from "@/lib/notebook-ink";
import { openInkOverlay } from "../overlay-canvas/ink-overlay";
import { carryInk, placeInk } from "./use-ink-layout";

const stroke = (x: number) => createInkLine([{ x, y: 10 }, { x: x + 20, y: 12 }], "pen", "#111111", 2, { type: "sheet", sectionId: "s", leaf: 0, dx: x, dy: 10 });
const overlay = (...lines: OverlayShape[]) => {
  const doc = withInkShapes(createBlankDocument("ノート"), lines);
  return openInkOverlay(doc.pageLayout?.overlay ?? {}, doc.ink);
};
const shapes = (view?: PageOverlay) => view!.overlaySnapshot!.shapes;
const down = (list: readonly OverlayShape[], by: number) => list.map(shape => ({ ...shape, y: shape.y + by }));

describe("strokes where their pins put them", () => {
  const first = overlay(stroke(0), stroke(40));

  it("says nothing about strokes which are where the document has them, but for its rounding", () => {
    expect(placeInk(first, shapes(first))).toBeUndefined();
    expect(placeInk(first, down(shapes(first), .05))).toBeUndefined();
    expect(shapes(placeInk(first, down(shapes(first), 30))?.view).map(s => s.y)).toEqual([40, 40]);
  });

  it("keeps the same figures, and the same layout, when nothing has moved since", () => {
    const placed = placeInk(first, down(shapes(first), 30))!;
    expect(placeInk(first, down(shapes(first), 30), placed)).toBe(placed);
    const further = placeInk(first, shapes(first).map((shape, i) => ({ ...shape, y: shape.y + (i ? 50 : 30) })), placed)!;
    expect(shapes(further.view)[0]).toBe(shapes(placed.view)[0]);
    expect(shapes(further.view)[1].y).toBe(60);
  });

  it("leaves strokes where they are drawn until the next document is laid out", () => {
    const lines = [stroke(0), stroke(40)], before = overlay(...lines), placed = placeInk(before, down(shapes(before), 30))!;
    expect(carryInk(before, placed)).toBe(placed.view);
    expect(carryInk(before, undefined)).toBe(before);
    // The strokes the document already had are the same figures. The new one is where it was written.
    const doc = withInkShapes(createBlankDocument("ノート"), lines), more = withInkShapes(doc, [...shapes(openInkOverlay(doc.pageLayout!.overlay!, doc.ink)), stroke(80)]);
    const own = openInkOverlay(doc.pageLayout!.overlay!, doc.ink), there = placeInk(own, down(shapes(own), 30))!;
    const next = carryInk(openInkOverlay(more.pageLayout!.overlay!, more.ink), there);
    expect(shapes(next).slice(0, 2)).toEqual(shapes(there.view));
    expect(shapes(next)[0]).toBe(shapes(there.view)[0]);
    expect(shapes(next)[2]).toMatchObject({ x: 80, y: 10 });
    // Another document knows nothing of them.
    const other = overlay(stroke(5));
    expect(carryInk(other, there)).toBe(other);
  });
});

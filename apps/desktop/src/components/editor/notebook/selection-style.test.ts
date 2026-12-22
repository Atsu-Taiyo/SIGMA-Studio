import { describe, expect, it } from "vitest";
import type { OverlayShape } from "@/features/document";
import { createInkStroke } from "@/lib/notebook-ink";
import { drawFigure } from "./figure-tools";
import { hasStyle, hasWidths, paletteOf, sharedStyle, withColor, withWidth } from "./selection-style";

const points = [{ x: 0, y: 0 }, { x: 50, y: 20 }];
const pen = createInkStroke(points, "pen", "#1e263b", 3.5), marker = createInkStroke(points, "highlighter", "#ffcb16", 21);
const circle = drawFigure("circle", { x: 0, y: 0 }, { x: 60, y: 40 }, { color: "#1E263B", size: "m", dash: "solid" })!;
const axes = drawFigure("graph", { x: 0, y: 0 }, { x: 200, y: 160 }, { color: "#1e263b", size: "m", dash: "solid" })!;

describe("the color and the width of what is chosen", () => {
  it("offers the colors of the tool it was written with", () => {
    expect(paletteOf([marker])).toBe("highlighter");
    expect(paletteOf([pen, circle])).toBe("pen");
    expect(paletteOf([marker, pen])).toBe("pen");
    expect(hasStyle([axes])).toBe(false);
    expect(hasWidths([axes])).toBe(false);
  });
  it("changes writing and figures together, and leaves the marker between them", () => {
    const [a, b, c] = [pen, circle, marker].map(s => withWidth(withColor(s, "pen", "#ce4751"), "pen", 4));
    expect(a.props).toMatchObject({ color: "#ce4751", ink: { width: 9 }, strokeScale: 1.8 });
    expect(b.props).toMatchObject({ color: "#ce4751", size: "xl" });
    expect(c).toBe(marker);
  });
  it("says what everything chosen shares", () => {
    expect(sharedStyle([pen, circle, marker], "pen")).toEqual({ color: "#1e263b", step: 2 });
    expect(sharedStyle([pen, withColor(circle, "pen", "#ce4751")] as OverlayShape[], "pen")).toEqual({ color: undefined, step: 2 });
    expect(sharedStyle([withWidth(pen, "pen", 0), circle], "pen").step).toBeUndefined();
  });
});

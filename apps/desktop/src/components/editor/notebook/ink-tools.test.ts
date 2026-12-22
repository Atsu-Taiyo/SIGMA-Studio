import { describe, expect, it } from "vitest";
import { chooseColor, currentColor, DEFAULT_INK_PREFERENCES, INK_COLORS, readInkPreferences } from "./ink-preferences";
import type { InkStyle } from "@/features/document";
import type { InkPoint } from "@/features/drawing";
import { recognizeShape, shapePoints } from "./held-shape";

describe("tools as they were left", () => {
  it("reads back what was chosen, for each kind on its own", () => {
    const left = { ...DEFAULT_INK_PREFERENCES, finger: true,
      fountain: { ...chooseColor(DEFAULT_INK_PREFERENCES.fountain, INK_COLORS.pen[4]), width: 9 } };
    const read = readInkPreferences(JSON.stringify(left));
    expect(read).toEqual(left);
    expect(read.ballpoint).toEqual(DEFAULT_INK_PREFERENCES.ballpoint);
  });
  it("falls back for each damaged value alone", () => {
    expect(readInkPreferences("{")).toEqual(DEFAULT_INK_PREFERENCES);
    expect(readInkPreferences(null)).toEqual(DEFAULT_INK_PREFERENCES);
    const damaged = readInkPreferences(JSON.stringify({ finger: "yes", ballpoint: { colors: ["red"], color: 2, width: 7 } }));
    expect(damaged).toEqual({ ...DEFAULT_INK_PREFERENCES, ballpoint: { ...DEFAULT_INK_PREFERENCES.ballpoint, color: 2 } });
  });
  it("the eraser keeps its size and what it takes; “only the highlighter” becomes that choice", () => {
    expect(DEFAULT_INK_PREFERENCES).toMatchObject({ eraser: "stroke", eraserSize: 8,
      erases: { pen: true, pencil: true, highlighter: true, tape: true, shape: true } });
    const left = { ...DEFAULT_INK_PREFERENCES, eraser: "partial", eraserSize: 16, erases: { ...DEFAULT_INK_PREFERENCES.erases, tape: false } };
    expect(readInkPreferences(JSON.stringify(left))).toMatchObject({ eraser: "partial", eraserSize: 16, erases: { pen: true, tape: false } });
    expect(readInkPreferences(JSON.stringify({ eraser: "highlight" }))).toMatchObject({ eraser: "stroke",
      erases: { pen: false, pencil: false, highlighter: true, tape: false, shape: false } });
    expect(readInkPreferences(JSON.stringify({ eraserSize: 5, erases: "all" }))).toMatchObject({ eraserSize: 8, erases: DEFAULT_INK_PREFERENCES.erases });
  });
  it("a color in sight is chosen; one from “more” takes the place of the current one", () => {
    const pen = { ...DEFAULT_INK_PREFERENCES.ballpoint, color: 1 };
    expect(chooseColor(pen, pen.colors[3], 6)).toEqual({ ...pen, color: 3 });
    const swapped = chooseColor(pen, pen.colors[8], 6);
    expect(swapped.color).toBe(1);
    expect(currentColor(swapped)).toBe(pen.colors[8]);
    expect(swapped.colors[8]).toBe(pen.colors[1]);
    expect([...swapped.colors].sort()).toEqual([...pen.colors].sort());
  });
});

describe("rest at the end of a stroke", () => {
  const line = (dy: (i: number) => number) => Array.from({ length: 21 }, (_, i) => ({ x: i*10, y: dy(i), pressure: i/20 }));
  const ends = (points: InkPoint[], brush: InkStyle["brush"] = "pen") => {
    const shape = recognizeShape(points, brush);
    return shape?.kind === "line" ? shapePoints(shape) : undefined;
  };
  it("makes a slightly bent line straight, and level when it nearly is", () => {
    const [start, end] = ends(line(i => Math.sin(i/20*Math.PI)*8 + i*.3))!;
    expect([start, end]).toMatchObject([{ x: 0, y: 0 }, { x: 200, y: 0 }]);
    // One even line, as strong as the stroke was on average.
    expect(start.pressure).toBeCloseTo(.5);
    expect(end.pressure).toBe(start.pressure);
  });
  it("keeps the slope of a clearly sloping line", () => {
    expect(ends(line(i => i*4))![1].y).toBe(80);
  });
  it("ignores the trembling of a resting hand", () => {
    const rest = Array.from({ length: 200 }, (_, i) => ({ x: 200+i%2, y: i%3, pressure: .5 }));
    expect(ends([...line(() => 0), ...rest])).toBeDefined();
  });
  it("turns a bent stroke and a circle into their shapes, but not a tape or a dot", () => {
    const circle = Array.from({ length: 40 }, (_, i) => ({ x: Math.cos(i/39*6.2)*60, y: Math.sin(i/39*6.2)*60, pressure: .5 }));
    expect(recognizeShape(circle, "highlighter")?.kind).toBe("ellipse");
    expect(recognizeShape(circle, "tape")).toBeUndefined();
    expect(recognizeShape(line(i => i < 10 ? i*10 : (20-i)*10), "pen")).toMatchObject({ kind: "polyline", corners: [{}, {}, {}] });
    expect(recognizeShape([{ x: 0, y: 0 }, { x: 9, y: 0 }], "pen")).toBeUndefined();
  });
});

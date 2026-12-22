import { describe, expect, it } from "vitest";
import { chooseColor, chooseWidth, DEFAULT_INK_PREFERENCES, INK_COLORS, readInkPreferences } from "./ink-preferences";
import { canStraighten, straightLine } from "./straight-stroke";

describe("tools as they were left", () => {
  it("reads back what was chosen", () => {
    const left = { ...DEFAULT_INK_PREFERENCES, tool: "highlighter" as const, finger: true, paper: "lines" as const,
      pen: chooseWidth(chooseColor(DEFAULT_INK_PREFERENCES.pen, INK_COLORS.pen[4]), 9) };
    expect(readInkPreferences(JSON.stringify(left))).toEqual(left);
  });
  it("falls back for each damaged value alone", () => {
    expect(readInkPreferences("{")).toEqual(DEFAULT_INK_PREFERENCES);
    expect(readInkPreferences(null)).toEqual(DEFAULT_INK_PREFERENCES);
    const damaged = readInkPreferences(JSON.stringify({ tool: "hand", kind: "fountain", finger: "yes", pen: { colors: ["red"], color: 2, width: 7 } }));
    expect(damaged).toEqual({ ...DEFAULT_INK_PREFERENCES, kind: "fountain", pen: { ...DEFAULT_INK_PREFERENCES.pen, color: 2 } });
  });
  it("puts another color or width in the place of the current one", () => {
    const { pen } = DEFAULT_INK_PREFERENCES;
    expect(chooseColor(pen, pen.colors[2])).toEqual({ ...pen, color: 2 });
    expect(chooseColor(pen, "#22836c").colors).toEqual(["#22836c", pen.colors[1], pen.colors[2]]);
    // Widths stay in order from thin to thick, and the new one is the selected one.
    expect(chooseWidth(pen, 9)).toMatchObject({ widths: [2, 6, 9], width: 2 });
  });
});

describe("rest at the end of a stroke", () => {
  const line = (dy: (i: number) => number) => Array.from({ length: 21 }, (_, i) => ({ x: i*10, y: dy(i), pressure: i/20 }));
  it("makes a slightly bent line straight, and level when it nearly is", () => {
    const points = line(i => Math.sin(i/20*Math.PI)*8 + i*.3);
    expect(canStraighten(points, "pen")).toBe(true);
    const [start, end] = straightLine(points);
    expect([start, end]).toMatchObject([{ x: 0, y: 0 }, { x: 200, y: 0 }]);
    // One even line, as strong as the stroke was on average.
    expect(start.pressure).toBeCloseTo(.5);
    expect(end.pressure).toBe(start.pressure);
  });
  it("keeps the slope of a clearly sloping line", () => {
    expect(straightLine(line(i => i*4))[1].y).toBe(80);
  });
  it("ignores the trembling of a resting hand", () => {
    const rest = Array.from({ length: 200 }, (_, i) => ({ x: 200+i%2, y: i%3, pressure: .5 }));
    expect(canStraighten([...line(() => 0), ...rest], "pen")).toBe(true);
  });
  it("leaves letters, circles and dots alone", () => {
    const circle = Array.from({ length: 40 }, (_, i) => ({ x: Math.cos(i/39*6.2)*60, y: Math.sin(i/39*6.2)*60, pressure: .5 }));
    expect(canStraighten(circle, "highlighter")).toBe(false);
    expect(canStraighten(line(i => i < 10 ? i*10 : (20-i)*10), "pen")).toBe(false);
    expect(canStraighten([{ x: 0, y: 0 }, { x: 9, y: 0 }], "pen")).toBe(false);
  });
});

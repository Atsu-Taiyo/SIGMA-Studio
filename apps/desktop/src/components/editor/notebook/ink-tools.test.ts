import { describe, expect, it } from "vitest";
import { colorsInSight, DEFAULT_INK_PREFERENCES, dropColor, ERASABLE, ERASER_RANGE, erasesOf, figureSize, fineWidth, INK_COLORS, ownColors, POINTER_MODES, readInkPreferences, takeColor, widthOf, withWidth, type InkPreferences } from "./ink-preferences";
import type { InkStyle } from "@/features/document";
import type { InkPoint } from "@/features/drawing";
import { recognizeShape, shapePoints } from "./held-shape";
import { DOCKS } from "./island-dock";

describe("tools as they were left", () => {
  it("reads back what was chosen, for each kind on its own", () => {
    const inked = { ...DEFAULT_INK_PREFERENCES, ...takeColor(DEFAULT_INK_PREFERENCES, "fountain", INK_COLORS.pen[4]) };
    const left = { ...inked, finger: true, fountain: withWidth(inked.fountain, 9) };
    const read = readInkPreferences(JSON.stringify(left));
    expect(read).toEqual(left);
    expect(read.ballpoint).toEqual(DEFAULT_INK_PREFERENCES.ballpoint);
  });
  it("falls back for each damaged value alone", () => {
    expect(readInkPreferences("{")).toEqual(DEFAULT_INK_PREFERENCES);
    expect(readInkPreferences(null)).toEqual(DEFAULT_INK_PREFERENCES);
    const damaged = readInkPreferences(JSON.stringify({ finger: "yes", ballpoint: { color: "red", widths: [2, 3.5, 6], at: 2 }, pencil: { color: "#255fd7", widths: [2, "3", 6], at: 0 }, added: { pen: ["blue", "#112233"], tape: 3 } }));
    expect(damaged).toEqual({ ...DEFAULT_INK_PREFERENCES, ballpoint: { ...DEFAULT_INK_PREFERENCES.ballpoint, at: 2 }, pencil: { ...DEFAULT_INK_PREFERENCES.pencil, color: "#255fd7" },
      added: { pen: ["#112233"], highlighter: [], tape: [] } });
  });
  it("keeps the color and the width from before colors could be added", () => {
    const old = readInkPreferences(JSON.stringify({ ballpoint: { colors: INK_COLORS.pen, color: 4, width: 9 }, shape: { colors: INK_COLORS.pen, color: 1, width: 1.2, command: "line", dash: "solid" } }));
    expect(old.ballpoint).toEqual({ color: INK_COLORS.pen[4], widths: [2, 3.5, 9], at: 2 });
    expect(old.added.pen).toEqual([INK_COLORS.pen[4]]);
    expect([old.shape.color, figureSize(old.shape)]).toEqual([INK_COLORS.pen[1], "xs"]);
  });
  it("the eraser keeps what it takes; “only the highlighter” becomes that choice", () => {
    expect(DEFAULT_INK_PREFERENCES).toMatchObject({ eraser: "stroke", erases: { pen: true, pencil: true, highlighter: true, tape: true, shape: true } });
    const left = { ...DEFAULT_INK_PREFERENCES, eraser: "partial", erases: { ...DEFAULT_INK_PREFERENCES.erases, tape: false } };
    expect(readInkPreferences(JSON.stringify(left))).toEqual(left);
    expect(readInkPreferences(JSON.stringify({ eraser: "highlight" }))).toMatchObject({ eraser: "stroke",
      erases: { pen: false, pencil: false, highlighter: true, tape: false, shape: false } });
    expect(readInkPreferences(JSON.stringify({ erases: "all" })).erases).toEqual(DEFAULT_INK_PREFERENCES.erases);
  });
  it("the settings lie at the top until somebody puts them at another edge, and stay there", () => {
    expect(DEFAULT_INK_PREFERENCES.dock).toBe("top");
    for (const dock of DOCKS) expect(readInkPreferences(JSON.stringify({ ...DEFAULT_INK_PREFERENCES, dock }))).toEqual({ ...DEFAULT_INK_PREFERENCES, dock });
    for (const dock of [undefined, "middle", 1, null]) expect(readInkPreferences(JSON.stringify({ dock })).dock).toBe("top");
  });
  it("the eraser has three sizes, each set finely and kept on its own", () => {
    const { eraserSize: own } = DEFAULT_INK_PREFERENCES;
    expect([own, widthOf(own)]).toEqual([{ widths: [4, 8, 16], at: 1 }, 8]);
    const { min, max } = ERASER_RANGE, eraserSize = fineWidth({ ...fineWidth({ ...own, at: 2 }, max), at: 0 }, min);
    expect(eraserSize).toEqual({ widths: [min, 8, max], at: 0 });
    expect(readInkPreferences(JSON.stringify({ ...DEFAULT_INK_PREFERENCES, eraserSize })).eraserSize).toEqual(eraserSize);
    expect(own).toEqual({ widths: [4, 8, 16], at: 1 });
  });
  it("has the size in hand again from before the three could be set, and falls back for a damaged one", () => {
    const read = (eraserSize: unknown) => readInkPreferences(JSON.stringify({ eraserSize })).eraserSize, widths = [4, 8, 16];
    expect(widths.map(read)).toEqual(widths.map((_, at) => ({ widths, at })));
    for (const damaged of [undefined, null, "8", 0, -4, 49, {}, { widths: 8 }, { widths: [4, 8] }, { widths: [4, 8, 16, 32] }, { widths: [4, null, 16], at: 0 }, { widths: [0, 8, 16], at: 0 }, { widths: [4, 8, 64], at: 2 }]) {
      expect(read(damaged), JSON.stringify(damaged)).toEqual({ widths, at: 1 });
    }
    for (const at of [undefined, 3, -1, "x"]) expect(read({ widths: [2, 9, 40], at })).toEqual({ widths: [2, 9, 40], at: 1 });
  });
  it("the eraser stays in hand until somebody wants it to go back", () => {
    expect(DEFAULT_INK_PREFERENCES.eraserReturns).toBe(false);
    for (const eraserReturns of [undefined, "yes", 1, null]) expect(readInkPreferences(JSON.stringify({ eraserReturns })).eraserReturns).toBe(false);
    expect(readInkPreferences(JSON.stringify({ ...DEFAULT_INK_PREFERENCES, eraserReturns: true }))).toEqual({ ...DEFAULT_INK_PREFERENCES, eraserReturns: true });
  });
  it("the red pointer is a dot until somebody wants its trail to stay, and is as it was left", () => {
    expect(DEFAULT_INK_PREFERENCES.pointer).toBe("dot");
    for (const pointer of [undefined, "trail", 1, null]) expect(readInkPreferences(JSON.stringify({ pointer })).pointer).toBe("dot");
    for (const pointer of POINTER_MODES) expect(readInkPreferences(JSON.stringify({ ...DEFAULT_INK_PREFERENCES, pointer }))).toEqual({ ...DEFAULT_INK_PREFERENCES, pointer });
  });
  it("tells which kinds the eraser takes and which stay, in their order", () => {
    const { erases } = DEFAULT_INK_PREFERENCES, none = Object.fromEntries(ERASABLE.map(kind => [kind, false])) as typeof erases;
    expect(erasesOf(erases)).toEqual({ on: ERASABLE, off: [], takes: "all" });
    expect(erasesOf({ ...erases, shape: false, pencil: false })).toEqual({ on: ["pen", "highlighter", "tape"], off: ["pencil", "shape"], takes: "some" });
    for (const kind of ERASABLE) expect(erasesOf({ ...none, [kind]: true })).toMatchObject({ on: [kind], takes: "some" });
    expect(erasesOf(none)).toEqual({ on: [], off: ERASABLE, takes: "none" });
  });
});

describe("colors and widths of one’s own", () => {
  const base = DEFAULT_INK_PREFERENCES, take = (from: InkPreferences, ...args: [Parameters<typeof takeColor>[1], string, string?]): InkPreferences => ({ ...from, ...takeColor(from, ...args) });
  const drop = (from: InkPreferences, color: string): InkPreferences => ({ ...from, ...dropColor(from, "pen", color) });
  const PINK = "#d6569b", OWN = "#123456";

  it("begins with four colors of a pen, three of a marker and of a tape, and with three widths", () => {
    expect([ownColors(base, "pen").length, ownColors(base, "highlighter").length, ownColors(base, "tape").length]).toEqual([4, 3, 3]);
    expect([base.ballpoint, base.highlighter, base.tape].map(kind => kind.widths)).toEqual([[2, 3.5, 6], [13, 21, 30], [13, 21, 30]]);
    expect([base.ballpoint, base.highlighter, base.tape].map(widthOf)).toEqual([3.5, 21, 21]);
  });
  it("adds a color after the others, once, for whatever has the same palette; the kinds keep their own in hand", () => {
    let now = take(take(base, "ballpoint", PINK), "ballpoint", OWN);
    expect(ownColors(now, "pen").slice(4)).toEqual([PINK, OWN]);
    expect([now.ballpoint.color, now.fountain.color]).toEqual([OWN, INK_COLORS.pen[0]]);
    now = take(take(now, "shape", PINK), "ballpoint", INK_COLORS.pen[1]);
    expect(now.added).toEqual({ pen: [PINK, OWN], highlighter: [], tape: [] });
    expect(readInkPreferences(JSON.stringify(now))).toEqual(now);
  });
  it("replaces and takes away an added color; what had it in hand goes on with the new or the first one", () => {
    const now = take(take(take(base, "ballpoint", PINK), "ballpoint", OWN), "pencil", PINK);
    const replaced = take(now, "ballpoint", "#abcdef", PINK);
    expect(replaced.added.pen).toEqual(["#abcdef", OWN]);
    expect([replaced.pencil.color, replaced.ballpoint.color]).toEqual(["#abcdef", "#abcdef"]);
    // With one which is there already, only the place goes.
    expect(take(now, "ballpoint", OWN, PINK).added.pen).toEqual([OWN]);
    const dropped = drop(now, PINK);
    expect(dropped.added.pen).toEqual([OWN]);
    expect([dropped.pencil.color, dropped.ballpoint.color]).toEqual([INK_COLORS.pen[0], OWN]);
  });
  it("shows the color in hand in the last place where it has no room", () => {
    const own = ["a", "b", "c", "d", "e"];
    expect(colorsInSight(own, "b", 3)).toEqual(["a", "b", "c"]);
    expect(colorsInSight(own, "e", 3)).toEqual(["a", "b", "e"]);
    expect(colorsInSight(own, "e", 1)).toEqual(["e"]);
    expect(colorsInSight(own, "of a text", 3)).toEqual(["a", "b", "c"]);
    expect(colorsInSight(own, "a", 0)).toEqual([]);
  });
  it("sets the width in hand finely, and leaves the two others", () => {
    const fine = fineWidth(fineWidth(base.ballpoint, 4.2), 6);
    expect([fine.widths, widthOf(fine)]).toEqual([[2, 6, 6], 6]);
    expect(withWidth(base.ballpoint, 1.2)).toEqual({ ...base.ballpoint, widths: [1.2, 3.5, 6], at: 0 });
    expect(withWidth(base.ballpoint, 6)).toEqual({ ...base.ballpoint, at: 2 });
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

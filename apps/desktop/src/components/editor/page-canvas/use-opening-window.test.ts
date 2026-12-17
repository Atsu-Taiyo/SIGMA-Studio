import { describe, expect, it } from "vitest";
import { buildRenderUnits } from "./render-units";
import { openBoundary, problemWindow } from "./use-opening-window";

describe("opening a window of a problem book", () => {
  const units = buildRenderUnits([
    { type: "paragraph", id: "start", children: [] },
    { type: "problem", id: "problem", tags: [], lead: [], hints: [], solution: [], prompt: [
      { type: "paragraph", id: "prompt", children: [] },
      { type: "layoutSection", id: "choices", layout: { columnCount: 2 }, children: [
        { type: "paragraph", id: "a", children: [] },
        { type: "paragraph", id: "b", children: [] },
      ] },
    ] },
    { type: "paragraph", id: "end", children: [] },
  ]);

  it("never cuts between a prompt, independent columns and solution", () => {
    expect(units.length).toBeGreaterThan(4);
    for (let index = 2; index < units.length; index++) {
      expect(openBoundary(units, index)).toBe(units.length - 1);
    }
  });

  it("preserves existing boundaries and clamps the last batch", () => {
    expect(openBoundary(units, 1)).toBe(1);
    expect(openBoundary(units, 100)).toBe(units.length);
    expect(openBoundary([], 100)).toBe(0);
  });
});

it("jumps directly to a bounded middle or final window without splitting problems", () => {
  const units = buildRenderUnits(Array.from({ length: 360 }, (_, i) => ({
    type: "problem" as const, id: String(i), tags: [], lead: [], hints: [], solution: [],
    prompt: [{ type: "paragraph" as const, id: "prompt-" + i, children: [] }],
  })));
  for (const position of [0, 0.03, 0.5, 0.97, 1]) {
    const { start, end } = problemWindow(units, position);
    const target = Math.min(units.length - 1, Math.floor(position * units.length));
    expect(start).toBeLessThanOrEqual(target);
    expect(end).toBeGreaterThan(target);
    expect(end - start).toBeLessThan(80);
    expect(openBoundary(units, start)).toBe(start);
    expect(openBoundary(units, end)).toBe(end);
  }
});

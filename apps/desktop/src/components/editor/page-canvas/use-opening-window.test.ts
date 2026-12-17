import { describe, expect, it } from "vitest";
import { buildRenderUnits } from "./render-units";
import { openBoundary } from "./use-opening-window";

describe("opening a prefix of a problem book", () => {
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

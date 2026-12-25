import { describe, expect, it } from "vitest";
import { dockAt, dockThrown, DOCKS, INWARD, isUpright, type Dock, type Region } from "./island-dock";

/** What is free for the island below the bar: of an 11 inch iPad both ways, and of the narrowest window. */
const LANDSCAPE: Region = { left: 8, top: 100, right: 1186, bottom: 790 }, PORTRAIT: Region = { left: 8, top: 100, right: 826, bottom: 1150 }, NARROW: Region = { left: 8, top: 100, right: 312, bottom: 790 };
const middleOf = ({ left, top, right, bottom }: Region) => ({ x: (left + right) / 2, y: (top + bottom) / 2 });
/** The edges the island is drawn to on its way from one place to another. */
const way = (region: Region, now: Dock, from: { x: number; y: number }, to: { x: number; y: number }) => {
  const passed = [now];
  for (let i = 0; i <= 200; i++) {
    const next = dockAt(region, { x: from.x + (to.x - from.x) * i / 200, y: from.y + (to.y - from.y) * i / 200 }, passed.at(-1)!);
    if (next !== passed.at(-1)) passed.push(next);
  }
  return passed;
};

describe("where an island lands", () => {
  it("lands at the edge it is let go beside, from every other one", () => {
    for (const region of [LANDSCAPE, PORTRAIT, NARROW]) {
      const { x, y } = middleOf(region), beside: Record<Dock, { x: number; y: number }> = { top: { x, y: region.top + 24 }, bottom: { x, y: region.bottom - 24 }, left: { x: region.left + 24, y }, right: { x: region.right - 24, y } };
      for (const now of DOCKS) for (const to of DOCKS) expect(dockAt(region, beside[to], now), `${now} → ${to}`).toBe(to);
      // Also when the finger goes on to the edge of the glass.
      for (const to of DOCKS) expect(dockAt(region, { x: to === "left" ? 0 : to === "right" ? region.right + 8 : x, y: to === "top" ? region.top - 60 : to === "bottom" ? region.bottom + 40 : y }, INWARD[to]), to).toBe(to);
    }
  });

  it("goes from the top to the bottom through the middle of the paper without turning to a side", () => {
    for (const region of [LANDSCAPE, PORTRAIT, NARROW]) {
      const { x } = middleOf(region), top = { x, y: region.top + 24 }, bottom = { x, y: region.bottom - 24 };
      expect(way(region, "top", top, bottom)).toEqual(["top", "bottom"]);
      expect(way(region, "bottom", bottom, top)).toEqual(["bottom", "top"]);
    }
    const { y } = middleOf(LANDSCAPE);
    expect(way(LANDSCAPE, "left", { x: 30, y }, { x: 1160, y })).toEqual(["left", "right"]);
  });

  it("stays with the edge it was drawn to last where none is near", () => {
    for (const now of DOCKS) expect(dockAt(LANDSCAPE, middleOf(LANDSCAPE), now)).toBe(now);
  });

  it("does not go to and fro in a corner or half way between two edges", () => {
    for (const region of [LANDSCAPE, PORTRAIT]) {
      const corner = { x: region.left + 24, y: region.top + 24 };
      for (const now of ["top", "left"] as const) for (const [dx, dy] of [[0, 0], [8, 0], [0, 8], [-8, 4], [4, -8]])
        expect(dockAt(region, { x: corner.x + dx, y: corner.y + dy }, now), now).toBe(now);
      // Along the edge of the glass, into the next edge: once.
      expect(way(region, "top", { x: region.left + 24, y: region.top + 24 }, { x: region.left + 24, y: region.bottom - 24 })).toEqual(["top", "left"]);
      expect(way(region, "left", { x: region.left + 24, y: region.bottom - 200 }, { x: middleOf(region).x, y: region.bottom - 24 })).toEqual(["left", "bottom"]);
    }
  });

  it("goes to the edge it is thrown at, from its own edge and from the middle of the paper", () => {
    for (const region of [LANDSCAPE, PORTRAIT]) {
      const { x, y } = middleOf(region), thrown = (from: { x: number; y: number }, dx: number, dy: number, now: Dock) => dockThrown(region, from, { x: from.x + dx, y: from.y + dy }, now);
      expect(thrown({ x, y: region.top + 80 }, 30, 1500, "top")).toBe("bottom");
      expect(thrown({ x: x - 60, y: region.top + 30 }, -900, 40, "top")).toBe("left");
      expect(thrown({ x: x + 60, y: region.top + 30 }, 900, 40, "top")).toBe("right");
      expect(thrown({ x: region.left + 60, y }, 2000, 100, "left")).toBe("right");
      expect(thrown({ x, y }, -900, 200, "top")).toBe("left");
      // Beyond the edge already, or let go without a throw, it lands as it is shown.
      expect(thrown({ x: 2, y }, -400, 0, "top")).toBe("left");
      expect(thrown({ x, y: region.top + 80 }, 0, 0, "top")).toBe("top");
      // A small push along its own edge does not send it round the corner.
      expect(thrown({ x: x - 60, y: region.top + 30 }, -120, 10, "top")).toBe("top");
    }
  });

  it("stands upright at the sides alone, and opens away from its edge", () => {
    expect(DOCKS.filter(isUpright)).toEqual(["left", "right"]);
    for (const dock of DOCKS) { expect(INWARD[INWARD[dock]]).toBe(dock); expect(isUpright(INWARD[dock])).toBe(isUpright(dock)); }
  });
});

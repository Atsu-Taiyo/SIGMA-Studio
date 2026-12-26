import { describe, expect, it } from "vitest";

import type { FlowLine, FlowModel, PageGeometry } from "./model";
import { placeFlow } from "./place-flow";

// region k = [10 + 156k, 110 + 156k]
const GEOMETRY: PageGeometry = {
  pageHeight: 120,
  pageGap: 36,
  contentTop: 10,
  contentHeight: 100,
  contentLeft: 20,
  contentWidth: 200,
  columnCount: 1,
  columnWidth: 200,
  columnGap: 0,
};

function line(key: string, top: number, height: number, extra: Partial<FlowLine> = {}): FlowLine {
  return { kind: "line", key, ownerId: key, top, fitBottom: top + height, bottom: top + height, leadingSpace: 0, ...extra };
}

/** baseline is 12px below the line top in the natural flow. */
function fixed(key: string, top: number, height: number, page: number, baselinePx: number, group?: string): FlowLine {
  return line(key, top, height, { fixed: { page, column: 0, baselinePx, naturalBaseline: top + 12, ...(group ? { group } : {}) } });
}

function model(items: FlowLine[]): FlowModel {
  return { sections: [{ key: "s0", span: "column", items }], containers: [] };
}

function baselineOf(result: ReturnType<typeof placeFlow>, item: FlowLine): number {
  const placed = result.lines.get(item.key)!;
  return placed.y + 12;
}

describe("placeFlow fixed lines", () => {
  it("puts each baseline on the whole pixel the print lands it on, within 0.5px of the fixed value", () => {
    const a = fixed("a", 10, 16, 0, 13.81);
    const b = fixed("b", 26, 16, 0, 37.765625);
    const result = placeFlow(model([a, b]), GEOMETRY);
    expect(baselineOf(result, a)).toBe(24);
    expect(baselineOf(result, b)).toBe(48);
  });

  it("rounds in the stacked print coordinates, so the amount differs per page when the page height is fractional", () => {
    const geometry = { ...GEOMETRY, pageHeight: 120.4 };
    const stride = 120.4 + 36;
    const a = fixed("a", 10, 16, 0, 20);
    const b = fixed("b", 26, 16, 1, 20);
    const result = placeFlow(model([a, b]), geometry);
    // page 1 starts at 120.4 in print: 120.4 + 10 + 20 = 150.4 → 150, i.e. 19.6 below the content top.
    expect(baselineOf(result, a)).toBeCloseTo(10 + 20, 6);
    expect(baselineOf(result, b)).toBeCloseTo(stride + 10 + 19.6, 6);
  });

  it("rounds the drawn 1/64px displacement toward the fixed value, so a near-tie stays within 0.5px", () => {
    // 10 + 13.4995 = 23.4995 → 23. From a natural top of 9.995 the displacement is 1.005: rounded to the
    // nearest 1/64 (1.0) the baseline is 22.995, 0.5045 off; rounded toward the fixed value, 23.0106.
    const a = line("a", 9.995, 16, { fixed: { page: 0, column: 0, baselinePx: 13.4995, naturalBaseline: 21.995 } });
    const result = placeFlow(model([a]), GEOMETRY);
    const placed = result.lines.get("a")!;
    expect(placed.dy * 64).toBe(Math.round(placed.dy * 64));
    expect(Math.abs(placed.y + 12 - (10 + 13.4995))).toBeLessThanOrEqual(0.5);
    expect(Math.round(placed.y + 12)).toBe(23);
  });

  it("does not let a tall line push the next fixed line", () => {
    // `a` holds a 60px formula; natural flow would put `b` at 70.
    const a = fixed("a", 10, 60, 0, 13);
    const b = fixed("b", 70, 16, 0, 37);
    const result = placeFlow(model([a, b]), GEOMETRY);
    expect(baselineOf(result, b)).toBe(10 + 37);
  });

  it("assigns the page from the fixed value, not from the fill", () => {
    const a = fixed("a", 10, 16, 0, 13);
    const b = fixed("b", 26, 16, 2, 20);
    const result = placeFlow(model([a, b]), GEOMETRY);
    expect(result.regions[result.lines.get("b")!.regionIndex].page).toBe(2);
    expect(baselineOf(result, b)).toBe(2 * 156 + 10 + 20);
    expect(result.pageCount).toBe(3);
  });

  it("keeps a fixed line near the bottom even if its ink overflows the region", () => {
    const a = fixed("a", 10, 30, 0, 95);
    const result = placeFlow(model([a]), GEOMETRY);
    expect(result.regions[result.lines.get("a")!.regionIndex].page).toBe(0);
    expect(baselineOf(result, a)).toBe(105);
  });

  it("flows a released line after the last fixed line", () => {
    const a = fixed("a", 10, 16, 0, 13);
    const b = line("b", 28, 16);
    const result = placeFlow(model([a, b]), GEOMETRY);
    // `a` top is placed at 11; `b` keeps its natural 2px gap below `a`.
    expect(result.lines.get("b")!.y).toBe(11 + 16 + 2);
  });

  it("falls back to the flow when the fixed page is already passed", () => {
    const filler = line("filler", 10, 100);
    const late = line("late", 110, 100);
    const a = fixed("a", 210, 16, 0, 20);
    const result = placeFlow(model([filler, late, a]), GEOMETRY);
    expect(result.diagnostics.unplacedFixedLines).toEqual(["a"]);
    expect(result.regions[result.lines.get("a")!.regionIndex].page).toBe(2);
  });

  it("places an ordinary document exactly as before", () => {
    const plain = [line("x", 10, 20), line("y", 40, 20)];
    const result = placeFlow(model(plain), GEOMETRY);
    expect(result.lines.get("y")!.y).toBe(40);
    expect(result.diagnostics.unplacedFixedLines).toBeUndefined();
  });

  describe("pushing the next problem", () => {
    it("moves the next problem down as one when released lines reach it, keeping its spacing", () => {
      // q1: a fixed row, then rows released by an edit that grew to 50px. q2 starts at baseline 40.
      const q1 = fixed("q1a", 10, 16, 0, 13, "q1");
      const grown = line("q1b", 28, 50);
      const q2a = fixed("q2a", 80, 16, 0, 40, "q2");
      const q2b = fixed("q2b", 96, 16, 0, 50, "q2");
      const result = placeFlow(model([q1, grown, q2a, q2b]), GEOMETRY);
      const grownBottom = result.lines.get("q1b")!.y + 50;
      // the natural 2px gap (80 − 78) below the grown row is kept.
      expect(result.lines.get("q2a")!.y).toBeCloseTo(grownBottom + 2, 6);
      expect(baselineOf(result, q2b) - baselineOf(result, q2a)).toBeCloseTo(10, 6);
    });

    it("pushes the following problem too when the pushed one reaches it", () => {
      const q1 = fixed("q1a", 10, 16, 0, 13, "q1");
      const grown = line("q1b", 28, 30);
      const q2 = fixed("q2a", 60, 16, 0, 30, "q2");
      const q3 = fixed("q3a", 76, 16, 0, 46, "q3");
      const result = placeFlow(model([q1, grown, q2, q3]), GEOMETRY);
      expect(result.lines.get("q2a")!.y).toBeGreaterThan(10 + 30 - 12);
      expect(result.lines.get("q3a")!.y).toBeCloseTo(result.lines.get("q2a")!.y + 16, 6);
    });

    it("sends a pushed row that no longer fits to the next page, and the rest of its problem with it", () => {
      const q1 = fixed("q1a", 10, 16, 0, 13, "q1");
      const grown = line("q1b", 28, 70);
      const q2a = fixed("q2a", 100, 16, 0, 60, "q2");
      const q2b = fixed("q2b", 116, 16, 0, 80, "q2");
      const result = placeFlow(model([q1, grown, q2a, q2b]), GEOMETRY);
      expect(result.regions[result.lines.get("q2a")!.regionIndex].page).toBe(1);
      expect(result.lines.get("q2a")!.y).toBeCloseTo(156 + 10, 6);
      expect(baselineOf(result, q2b) - baselineOf(result, q2a)).toBeCloseTo(20, 6);
      expect(result.regions[result.lines.get("q2b")!.regionIndex].page).toBe(1);
    });

    it("is not pushed by lines of its own problem (its number, an empty area)", () => {
      const header = line("q1_lead_empty", 10, 30, { group: "q1" });
      const a = fixed("q1a", 40, 16, 0, 20, "q1");
      const result = placeFlow(model([header, a]), GEOMETRY);
      expect(baselineOf(result, a)).toBe(10 + 20);
    });

    it("compares only content in the same column: a row at the top of column 2 is not pushed by column 1", () => {
      const columns = { ...GEOMETRY, columnCount: 2, columnWidth: 90, columnGap: 20 };
      const q1 = fixed("q1a", 10, 16, 0, 13, "q1");
      const free = line("free", 28, 60);
      const q2 = { ...fixed("q2a", 90, 16, 0, 13, "q2"), fixed: { page: 0, column: 1, baselinePx: 13, naturalBaseline: 102, group: "q2" } };
      const result = placeFlow(model([q1, free, q2]), columns);
      expect(result.regions[result.lines.get("q2a")!.regionIndex].column).toBe(1);
      expect(baselineOf(result, q2)).toBe(10 + 13);
    });

    it("leaves fixed rows that overlap on the computed page alone", () => {
      const a = fixed("a", 10, 40, 0, 13, "q1");
      const b = fixed("b", 50, 16, 0, 30, "q2");
      const result = placeFlow(model([a, b]), GEOMETRY);
      expect(baselineOf(result, b)).toBe(10 + 30);
    });
  });
});

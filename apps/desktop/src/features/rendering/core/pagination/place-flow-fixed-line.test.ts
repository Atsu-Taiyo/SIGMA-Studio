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
function fixed(key: string, top: number, height: number, page: number, baselinePx: number): FlowLine {
  return line(key, top, height, { fixed: { page, column: 0, baselinePx, naturalBaseline: top + 12 } });
}

function model(items: FlowLine[]): FlowModel {
  return { sections: [{ key: "s0", span: "column", items }], containers: [] };
}

function baselineOf(result: ReturnType<typeof placeFlow>, item: FlowLine): number {
  const placed = result.lines.get(item.key)!;
  return placed.y + 12;
}

describe("placeFlow fixed lines", () => {
  it("puts each baseline at the fixed position, with fractional values", () => {
    const a = fixed("a", 10, 16, 0, 13.81);
    const b = fixed("b", 26, 16, 0, 37.765625);
    const result = placeFlow(model([a, b]), GEOMETRY);
    expect(baselineOf(result, a)).toBeCloseTo(10 + 13.81, 6);
    expect(baselineOf(result, b)).toBeCloseTo(10 + 37.765625, 6);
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
});

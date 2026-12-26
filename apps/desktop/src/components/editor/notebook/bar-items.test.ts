import { describe, expect, it } from "vitest";
import { BAR_END, barTools, barWidth, isNarrow } from "./bar-items";
import { BAR_TOOLS } from "./tool-state";

/** The windows of an iPad: landscape, portrait (13, 11, 10.9 inch and mini), Split View and Slide Over, and the narrowest one with the whole bar. */
const WINDOWS = [1366, 1194, 1180, 1024, 834, 820, 744, 694, 600, 507, 420, 375, 360, 320];

describe("the bar of the iPad", () => {
  it.each(WINDOWS)("has room for all its buttons in a window %i wide", window => {
    const width = barWidth(window), end = BAR_END[width];
    // The page and "…" are always there, the bookmark where the window is not narrow, and the sheet has a button for its settings beside it.
    expect(44 * (1 + Number(!isNarrow(width)) + barTools(width).length + end.length + 1) + (end.includes("sheet") ? 28 : 0)).toBeLessThanOrEqual(window);
  });

  it("has every tool in sight, but for the pointer in the narrowest windows: it is in “…” there", () => {
    for (const window of WINDOWS) expect(BAR_TOOLS.filter(tool => !barTools(barWidth(window)).includes(tool)), String(window)).toEqual(window < 420 ? ["pointer"] : []);
    expect(WINDOWS.filter(window => isNarrow(barWidth(window)))).toEqual([507, 420, 375, 360, 320]);
  });
});

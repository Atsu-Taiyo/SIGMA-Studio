/**
 * Where things go on the bar of the iPad. It is two rows of pictures:
 *
 * - The upper one has the way home, the tabs of what is open (`bar-tabs.ts`) and the search, and nothing else.
 * - The lower one has the list of pages at its left end, the tools in the middle, and at its right end the buttons of
 *   `BAR_END` before "…", which is always last. "insert" opens the list of `insert-items.ts`; an entry of that list is
 *   added there, not here.
 *
 * Undo and redo, and what belongs to the tool in hand, are not on the bar.
 *
 * A new button is one more name in `BAR_END`, and one entry of the same name in `NotebookTools` (`endButtons`). The
 * order here is the order on the screen.
 */
export type BarEnd = "insert" | "sheet" | "comments";

/** How much the bar can show. Each width has fixed contents, and nothing scrolls sideways. */
export type BarWidth = "wide" | "medium" | "narrow" | "slim";
/** Landscape on an 11-inch iPad is 1194pt wide, portrait 834pt, the narrow side of Split View 375pt, Slide Over 320pt. */
export const barWidth = (width: number): BarWidth => width >= 1000 ? "wide" : width >= 600 ? "medium" : width >= 360 ? "narrow" : "slim";
export const isNarrow = (width: BarWidth) => width === "narrow" || width === "slim";
/** What has no room at the right end is in "…". */
export const BAR_END: Record<BarWidth, readonly BarEnd[]> = {
  wide: ["insert", "sheet", "comments"], medium: ["insert", "sheet", "comments"], narrow: ["insert"], slim: [],
};
/** How many colors and widths are in sight; the rest are under "more". */
export const IN_SIGHT: Record<BarWidth, { colors: number; widths: number }> = {
  wide: { colors: Infinity, widths: 5 },
  medium: { colors: 6, widths: 3 },
  narrow: { colors: 1, widths: 1 },
  slim: { colors: 1, widths: 1 },
};
/** The widths in sight: `count` of them around the current one, in order. */
export function widthsInSight(all: readonly number[], current: number, count: number): number[] {
  if (count >= all.length) return [...all];
  const at = Math.max(0, all.indexOf(current));
  const start = Math.min(Math.max(0, at - Math.floor(count / 2)), all.length - count);
  return all.slice(start, start + count);
}

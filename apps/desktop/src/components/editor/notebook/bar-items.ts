/**
 * Where things go on the bar of the iPad. A new button is one more name in one of these lists, and one entry of
 * the same name in `NotebookTools` (`endButtons`). The order here is the order on the screen.
 *
 * - `BAR_START`: after the workspace button, the name of the note and its pages, undo and redo.
 * - `BAR_END`: at the right end of the upper row, before "…" (which is always last). "insert" opens the list of
 *   `insert-items.ts`; an entry of that list is added there, not here.
 * - `BAR_ABOVE`: a whole row above the bar, in portrait and in a narrow window (the tabs of open notes).
 *   In landscape the tabs take the place of the name of the note instead.
 */
export const BAR_START = ["workspace", "title", "undo", "redo"] as const;
export const BAR_END = ["insert", "sheet", "comments"] as const;
export const BAR_ABOVE = ["tabs"] as const;
export type BarEnd = typeof BAR_END[number];

/** How much the row below the bar can show. Each width has fixed contents, and nothing scrolls sideways. */
export type BarWidth = "wide" | "medium" | "narrow";
/** Landscape on an 11-inch iPad is 1194pt wide, portrait 834pt, the narrow side of Split View 375pt. */
export const barWidth = (width: number): BarWidth => width >= 1000 ? "wide" : width >= 600 ? "medium" : "narrow";
/** How many colors and widths are in sight; the rest are under "more". */
export const IN_SIGHT: Record<BarWidth, { colors: number; widths: number }> = {
  wide: { colors: Infinity, widths: 5 },
  medium: { colors: 6, widths: 3 },
  narrow: { colors: 1, widths: 1 },
};
/** The widths in sight: `count` of them around the current one, in order. */
export function widthsInSight(all: readonly number[], current: number, count: number): number[] {
  if (count >= all.length) return [...all];
  const at = Math.max(0, all.indexOf(current));
  const start = Math.min(Math.max(0, at - Math.floor(count / 2)), all.length - count);
  return all.slice(start, start + count);
}

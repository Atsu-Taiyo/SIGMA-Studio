import { getRunningRegionPageRange, isRunningRegionShownOnPage, type PageLayout, type PageRunningRegion } from "@/features/document";

/** Where the pages went, by their number from 0. A page which is gone has no place. */
type Went = ReadonlyMap<number, number>;

/** The entries of pages which are still there, by their new numbers. Of two pages which became one, the first keeps its own. */
function renumber<T extends { page: number }>(entries: readonly T[] | undefined, went: Went): T[] | undefined {
  const next = new Map<number, T>();
  for (const entry of entries ?? []) {
    const to = went.get(entry.page - 1);
    if (to !== undefined && !next.has(to)) next.set(to, to === entry.page - 1 ? entry : { ...entry, page: to + 1 });
  }
  return next.size ? [...next.values()].sort((a, b) => a.page - b.page) : undefined;
}
const same = (a: readonly unknown[] = [], b: readonly unknown[] = []) => a.length === b.length && a.every((entry, i) => entry === b[i]);

function renumberRegion(region: PageRunningRegion, went: Went): PageRunningRegion {
  const later = region.showOnLaterPages !== false, key = later ? "hiddenPages" : "shownPages";
  const { pageContents: _contents, [key]: _exceptions, ...rest } = region, pageContents = renumber(region.pageContents, went);
  void _contents; void _exceptions;
  let first = region.showOnFirstPage, exceptions: number[] = [];
  // "All", "only the first" and "not on the first" are said of places and stay. What is set page by page goes with the pages.
  if (getRunningRegionPageRange(region) === null) {
    for (const [from, to] of went) {
      const shown = isRunningRegionShownOnPage({ ...region, enabled: true }, from + 1);
      if (!to) first = shown; else if (shown !== later) exceptions.push(to + 1);
    }
    exceptions = [...new Set(exceptions)].sort((a, b) => a - b);
  }
  if (first === region.showOnFirstPage && same(region.pageContents, pageContents) && same(region[key], exceptions)) return region;
  return { ...rest, showOnFirstPage: first, ...(exceptions.length && { [key]: exceptions }), ...(pageContents && { pageContents }) };
}

/** What a note says of single pages by their number goes with them: headers and footers of their own, and rules between columns. */
export function renumberPages(layout: PageLayout, count: number, went: Went): PageLayout {
  if (count === went.size && [...went].every(([from, to]) => from === to)) return layout;
  const header = layout.header && renumberRegion(layout.header, went), footer = layout.footer && renumberRegion(layout.footer, went);
  const rules = renumber(layout.flow?.pageColumnRules, went);
  const sameRules = same(layout.flow?.pageColumnRules, rules);
  if (header === layout.header && footer === layout.footer && sameRules) return layout;
  const { pageColumnRules: _rules, ...flow } = layout.flow ?? {};
  void _rules;
  return { ...layout, ...(header && { header }), ...(footer && { footer }),
    ...(!sameRules && { flow: { ...flow, ...(rules && { pageColumnRules: rules }) } as PageLayout["flow"] }) };
}

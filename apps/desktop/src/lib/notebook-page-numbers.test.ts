import { describe, expect, it } from "vitest";
import { getDefaultPageLayout, isRunningRegionShownOnPage, type PageLayout, type PageRunningRegion } from "@/features/document";
import { renumberPages } from "./notebook-page-numbers";

const own = (page: number) => ({ page, blocks: [{ type: "paragraph" as const, id: "h" + page, children: [{ type: "text" as const, text: page + "ページだけ" }] }] });
const region = (more: Partial<PageRunningRegion>): PageRunningRegion => ({ enabled: true, heightMm: 10, offsetMm: 5, showOnFirstPage: true, blocks: [], ...more });
const layout = (header: Partial<PageRunningRegion>): PageLayout => ({ ...getDefaultPageLayout(), header: region(header) });
/** The pages in their new order, by the numbers they had. */
const went = (...order: number[]) => new Map(order.map((from, to) => [from - 1, to]));
const shown = ({ header }: PageLayout, count: number) => Array.from({ length: count }, (_, i) => isRunningRegionShownOnPage(header, i + 1));

describe("what is said of single pages by their number", () => {
  it("goes with the page: a header of its own, and whether it has one", () => {
    const before = layout({ pageContents: [own(1), own(3)], hiddenPages: [3, 4] });
    const { header } = renumberPages(before, 5, went(4, 3, 1, 2, 5));
    expect(header).toEqual(region({ showOnFirstPage: false, pageContents: [{ ...own(3), page: 2 }, { ...own(1), page: 3 }], hiddenPages: [2] }));
    expect(shown({ ...before, header }, 5)).toEqual([4, 3, 1, 2, 5].map(page => shown(before, 5)[page - 1]));
    // And comes back with it.
    expect(renumberPages({ ...before, header }, 5, went(3, 4, 2, 1, 5))).toEqual(before);
  });
  it("goes with the page also where a header is shown on single pages only", () => {
    const before = layout({ showOnFirstPage: false, showOnLaterPages: false, shownPages: [2, 5] });
    expect(renumberPages(before, 5, went(5, 1, 2, 3, 4)).header).toEqual(region({ showOnFirstPage: true, showOnLaterPages: false, shownPages: [3] }));
  });
  it("leaves alone what is said of places: all pages, only the first, not on the first", () => {
    for (const rule of [{}, { showOnLaterPages: false }, { showOnFirstPage: false }]) {
      const before = layout(rule);
      expect(renumberPages(before, 3, went(3, 1, 2))).toBe(before);
    }
  });
  it("forgets pages which are gone, and those the note no longer had", () => {
    const before = layout({ pageContents: [own(2), own(3), own(9)], hiddenPages: [2, 3, 9] });
    expect(renumberPages(before, 4, went(1, 3, 4)).header).toEqual(region({ pageContents: [{ ...own(3), page: 2 }], hiddenPages: [2] }));
    expect(renumberPages(layout({ pageContents: [own(2)], hiddenPages: [2] }), 2, went(1)).header).toEqual(region({}));
  });
  it("takes the rule between the columns of a page along", () => {
    const rule = { style: "solid" as const, widthPx: 1, color: "#111111" }, base = getDefaultPageLayout();
    const before: PageLayout = { ...base, flow: { ...base.flow, columnCount: 2, pageColumnRules: [{ page: 1, rule }] } };
    expect(renumberPages(before, 3, went(2, 3, 1)).flow).toEqual({ ...before.flow, pageColumnRules: [{ page: 3, rule }] });
    expect(renumberPages(before, 3, went(2, 3)).flow).toEqual({ ...base.flow, columnCount: 2 });
    expect(renumberPages(before, 3, went(1, 3, 2))).toBe(before);
  });
});

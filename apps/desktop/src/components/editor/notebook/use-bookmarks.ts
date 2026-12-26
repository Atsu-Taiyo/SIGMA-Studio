import { useEffect, useLayoutEffect, useState } from "react";
import { notebookSections } from "@/lib/notebook";
import type { SheetPlaces } from "@/lib/notebook-pages";
import { bookmarkFor, bookmarksOf, pageOfBookmark, type Bookmark } from "@/lib/page-bookmarks";
import { useStableCallback } from "@/lib/react/use-stable-callback";
import type { MeasuredBlock } from "../overlay-canvas/anchor";
import { readDrawnBands, shownClientRects, type BlockBand } from "../page-canvas/layout-snapshot";
import { measuredText } from "../page-canvas/measured-text";
import { canvasSpace, sheetPlaces } from "./ink-geometry";
import { pageKey, type PagedNote } from "./page-pictures";
import { onPageView } from "./page-view";
import { isWriting } from "./pencil-down";

/** The paper has come to rest: this long nothing was typed or moved. */
const REST_MS = 450;

/** The page (from 0) on which each block of the body begins, in the order of the text. `wanted`: of these alone. */
function blocksOnPages(canvas: HTMLElement, wanted?: ReadonlySet<string>): Map<string, number> {
  const space = canvasSpace(canvas), pages = new Map<string, number>();
  // What goes on from another page has the same ID, and comes later.
  const sought = (id: string) => !pages.has(id) && (!wanted || wanted.has(id));
  // The first line of a page can be measured a hair above its edge.
  const put = (id: string, y: number) => pages.set(id, Math.max(0, Math.floor((y + .5) / space.stride)));
  for (const el of canvas.querySelectorAll<HTMLElement>(".page-flow :is([data-sigma-doc-id], [data-problem-id][id], [data-measured-text])")) {
    if (el.hasAttribute("data-measured-text")) {
      // Far from the view a long material has only the measure of its text there.
      const { y } = space.box(el.getBoundingClientRect());
      let unit: MeasuredBlock | undefined, bands: readonly BlockBand[] = [];
      for (const { block, isFlowUnit } of measuredText.get(el)?.entries ?? []) {
        if (isFlowUnit || !unit) {
          unit = block;
          bands = readDrawnBands(canvas, block.id, { x: block.left ?? 0, y: y + block.top, width: block.width ?? 0, height: block.height ?? 0 });
        }
        // What lies in a unit is on the page to which that goes on there.
        const down = block.top - unit.top, band = bands.findLast(({ sourceOffsetY }) => sourceOffsetY <= down + .5) ?? bands[0];
        if (sought(block.id)) put(block.id, band ? band.y + down - band.sourceOffsetY : y + block.top);
      }
      continue;
    }
    const id = el.dataset.sigmaDocId ?? el.id;
    if (!id || !sought(id)) continue;
    const [rect] = shownClientRects(el);
    if (rect?.height) put(id, space.box(rect).y);
  }
  return pages;
}

/** The names of the pages in the list (`PageEntry`), from the first one. With parts of the problems hidden they have only numbers. */
function pageNames({ pages, count }: SheetPlaces, partial?: boolean): string[] {
  const starts = partial ? [] : [...pages];
  return Array.from({ length: count }, (_, page) => {
    const start = starts.findLast(([, first]) => first <= page);
    return start ? pageKey(start[0], page - start[1]) : String(page);
  });
}

/** A bookmark for the page which has this name in the list, as the paper has it now. */
export function bookmarkOn(name: string, canvas: HTMLElement, { paged, count, partial }: Omit<PagedNote, "doc">): Bookmark | undefined {
  const places = sheetPlaces(canvas, paged, count), page = pageNames(places, partial).indexOf(name);
  return page < 0 ? undefined : bookmarkFor(page, places, blocksOnPages(canvas));
}

/**
 * The pages which have a bookmark, by their names in the list, with its rows in the note. The first page of a section is
 * known by its name alone, and goes with it at once. For a page on which the text of a section goes on the paper is looked
 * at: at once when the bookmark is put there, and again when the text has changed and has come to rest. Nothing is looked
 * at while the pencil is on the glass, and never in a note without such bookmarks. Without a canvas (a board) there are none.
 */
export function useBookmarks(canvas: HTMLElement | null | undefined, { doc, paged, count, partial }: PagedNote): ReadonlyMap<string, readonly string[]> {
  const bookmarks = canvas ? bookmarksOf(doc) : [], sections = new Set(bookmarks.length ? notebookSections(paged).map(({ id }) => id) : []);
  const isName = (key: string) => !partial && sections.has(key), sought = bookmarks.filter(({ key }) => !isName(key));
  const [found, find] = useState<ReadonlyMap<string, string>>(new Map());
  const look = useStableCallback(() => {
    // Behind another note nothing has a place. The size of the canvas tells when it is back.
    if (!canvas?.clientWidth) return;
    const places = sheetPlaces(canvas, paged, count), names = pageNames(places, partial);
    const begins = blocksOnPages(canvas, new Set(sought.flatMap(({ blocks }) => blocks)));
    const next = new Map(sought.flatMap(bookmark => {
      const name = names[pageOfBookmark(bookmark, places, begins) ?? -1];
      return name === undefined ? [] : [[bookmark.key, name]];
    }));
    find(was => was.size === next.size && [...next].every(([key, name]) => was.get(key) === name) ? was : next);
  });
  const rows = sought.map(({ key }) => key).join();
  useLayoutEffect(() => { if (rows) look(); }, [canvas, rows, partial, look]);
  useEffect(() => {
    if (!canvas || !rows) return;
    let timer = 0;
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { if (isWriting(canvas)) later(); else look(); }, REST_MS);
    };
    const size = new ResizeObserver(later), forget = onPageView(canvas, later);
    size.observe(canvas);
    document.fonts?.addEventListener("loadingdone", later);
    return () => {
      window.clearTimeout(timer);
      size.disconnect(); forget();
      document.fonts?.removeEventListener("loadingdone", later);
    };
  // The text, or the number of pages, is another one: a new observer looks at the canvas as it is now.
  }, [canvas, rows, doc.content, count, partial, look]);

  const pages = new Map<string, string[]>();
  for (const { key } of bookmarks) {
    const name = isName(key) ? key : found.get(key);
    if (name !== undefined) pages.set(name, [...pages.get(name) ?? [], key]);
  }
  return pages;
}

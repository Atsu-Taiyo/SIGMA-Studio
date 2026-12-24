"use client";
import { PAGE_GAP_PX } from "@/features/document";
import { isPlainInk, isTape } from "@/features/drawing";
import { useEffect, useState, type RefObject } from "react";
import type { ResolvedOverlayView } from "../overlay-canvas/view-cache";
import { calculateVisiblePageRange } from "./virtualization";

/** A page with fewer strokes is there at once. */
export const DENSE_PAGE_STROKES = 400;
/** So many strokes are added at a time. In between the page is shown, scrolls, and takes the pencil. */
const STROKES_AT_ONCE = 1000;

/**
 * The strokes which are not on the paper yet while a full note opens. The places of the paper and the text are measured
 * several times then, and each time the browser goes through every element there is. So the paper comes first, and the
 * strokes when it has settled, those of the page on the screen before the others.
 * Only the drawing waits: the document, erasing and saving have all strokes from the start, and what is written
 * meanwhile was never held back. Tape is there with the paper: what it covers must not be seen.
 */
export class InkAfterPaper {
  private held: ReadonlySet<string> | null;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly view: Pick<ResolvedOverlayView, "pageSlicesByLayer" | "shapeById">, waits: boolean) {
    const ink = waits ? this.pages().map(page => page.ink) : [];
    this.held = ink.some(ids => ids.length >= DENSE_PAGE_STROKES) ? new Set(ink.flat()) : null;
  }

  private pages() {
    const { pageSlicesByLayer, shapeById } = this.view;
    return pageSlicesByLayer.all.map(({ pageIndex, shapeIds }) => ({
      pageIndex, ink: shapeIds.filter(id => { const shape = shapeById.get(id); return shape && isPlainInk(shape) && !isTape(shape); }),
    }));
  }

  readonly current = () => this.held;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** From the pages on the screen outwards. `next` calls back when the browser has shown what it has. */
  release(seen: { start: number; end: number }, next: (then: () => void) => void) {
    const away = (page: number) => Math.max(0, seen.start - page, page - seen.end);
    const order = this.pages().sort((a, b) => away(a.pageIndex) - away(b.pageIndex)).flatMap(page => page.ink);
    let from = 0;
    const step = () => {
      if (!this.held) return;
      const rest = new Set(this.held);
      for (let added = 0; added < STROKES_AT_ONCE && from < order.length; from += 1) if (rest.delete(order[from])) added += 1;
      this.held = from < order.length && rest.size ? rest : null;
      this.listeners.forEach(listener => listener());
      if (this.held) next(step);
    };
    next(step);
  }
}

/** For the note this screen was opened with. Another output than the screen needs everything at once. */
export function useInkAfterPaper(view: ResolvedOverlayView, waits: boolean, canvas: RefObject<HTMLElement | null>, pageHeightPx: number, pagesPerRow: number, zoom: number) {
  const [ink] = useState(() => new InkAfterPaper(view, waits));
  useEffect(() => {
    if (!ink.current()) return;
    let frame = 0, timer = 0;
    const next = (then: () => void) => {
      const soon = () => { timer = window.setTimeout(then); };
      // No frame comes while the window is hidden.
      if (document.hidden) soon();
      else frame = requestAnimationFrame(soon);
    };
    next(() => {
      const paper = canvas.current?.getBoundingClientRect(), room = canvas.current?.closest(".editor-canvas")?.getBoundingClientRect();
      ink.release(paper && room ? calculateVisiblePageRange({
        canvasRect: paper, viewportRect: room, overscan: 0, pageCount: Infinity, pageGapPx: PAGE_GAP_PX, pageHeightPx, pagesPerRow, zoomScale: zoom / 100,
      }) : { start: 0, end: 0 }, next);
    });
    return () => { cancelAnimationFrame(frame); window.clearTimeout(timer); };
    // The strokes are held back once, when the note opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ink]);
  return ink;
}

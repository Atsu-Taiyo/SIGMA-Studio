import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n/react";
import type { OutlineNavigationItem } from "@/lib/outline-navigation";
import { blockTop, OutlineList, useReadingItemId } from "../OutlineList";
import { findBlockElement } from "../page-canvas/comment-geometry";
import { scrollToShownElement } from "../page-canvas/visible-block-pieces";
import { canvasSpace } from "./ink-geometry";
import { asOnPaper } from "./note-search";
import { onPaperPress } from "./page-panel";
import { onPageView, pageFigureBounds } from "./page-view";
import { scrollToArea } from "./reference-places";
import { textOfBox } from "./text-format";
import { still } from "./views";

/** Farther than this many screens the paper goes at once, without passing all between. */
const FAR_SCREENS = 1.5;
/** The longest the paper takes to draw a box which has come into sight. */
const DRAWN_MS = 500;

/** What an item is drawn as. Of the boxes only those near the pages in sight are drawn. */
const drawnAs = (canvas: HTMLElement, { id, box }: OutlineNavigationItem) =>
  box ? textOfBox(canvas, box.id)?.querySelectorAll<HTMLElement>("h1,h2,h3")[box.index] : findBlockElement(canvas, id);

/** The items as they lie on the paper: those in a box come where the box is. */
function useAsOnPaper(items: readonly OutlineNavigationItem[], canvas: HTMLElement) {
  const [sorted, set] = useState(items), boxes = items.some(({ box }) => box);
  useLayoutEffect(() => {
    if (!boxes) return;
    let frame = 0;
    const sort = () => {
      frame = 0;
      const space = canvasSpace(canvas), next = asOnPaper(items, ({ id, box }) => {
        const bounds = box && pageFigureBounds(canvas, box.id);
        if (bounds) return { top: bounds.y, left: bounds.x };
        const rect = document.getElementById(id)?.getBoundingClientRect(), at = rect && space.box(rect);
        return at && { top: at.y, left: at.x };
      }, space.stride);
      set(before => before.length === next.length && next.every((item, i) => item === before[i]) ? before : next);
    };
    sort();
    const leave = onPageView(canvas, () => { frame ||= requestAnimationFrame(sort); });
    return () => { leave(); cancelAnimationFrame(frame); };
  }, [items, boxes, canvas]);
  return boxes ? sorted : items;
}

/** Brings a heading to where one reads on from it. Whether the paper knows where it is. */
function goTo(canvas: HTMLElement, item: OutlineNavigationItem): boolean {
  const element = drawnAs(canvas, item), box = item.box && pageFigureBounds(canvas, item.box.id);
  if (element) {
    const far = Math.abs(element.getBoundingClientRect().top) > window.innerHeight * FAR_SCREENS;
    scrollToShownElement(element, far || still() ? "instant" : "smooth", "start");
    return true;
  }
  if (!box) return false;
  scrollToArea(canvas, { left: box.x, top: box.y, width: box.w, height: box.h }, "instant", "start");
  // How far down its box it stands is known once that is drawn.
  const scroller = canvas.closest(".editor-canvas"), top = scroller?.scrollTop, until = performance.now() + DRAWN_MS;
  const look = () => {
    const line = drawnAs(canvas, item);
    if (scroller?.scrollTop !== top) return;
    if (line) scrollToShownElement(line, "instant", "start"); else if (performance.now() < until) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
  return true;
}

/** The headings and the problems of the note, as the editor of the material lists them. A press goes there. */
export function NotebookOutline({ items, canvas, went }: { items: readonly OutlineNavigationItem[]; canvas: HTMLElement; went(): void }) {
  const t = useT("editor");
  const list = useRef<HTMLElement>(null);
  const shown = useAsOnPaper(items, canvas);
  const reading = useReadingItemId(shown, canvas, useCallback(item => {
    if (!item.box) return blockTop(item);
    const line = drawnAs(canvas, item), box = line ? undefined : pageFigureBounds(canvas, item.box.id);
    return line?.getBoundingClientRect().top ?? (box && canvasSpace(canvas).screen(box).y);
  }, [canvas]));
  /** The one pressed last, until the paper is touched: near the end of the note it cannot come up to where one reads. */
  const [pressed, press] = useState<string>();
  useEffect(() => onPaperPress(canvas, () => press(undefined)), [canvas]);
  const current = shown.some(item => item.id === pressed) ? pressed! : reading;
  useLayoutEffect(() => list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" }), [current]);
  return <OutlineList ref={list} items={shown} selectedId={current} readingId={current} label={t("outline.title")} onSelectItem={id => {
    if (!goTo(canvas, shown.find(item => item.id === id)!)) return;
    press(id);
    went();
  }}/>;
}

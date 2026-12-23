import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n/react";
import type { OutlineNavigationItem } from "@/lib/outline-navigation";
import { OutlineList, useReadingItemId } from "../OutlineList";
import { findBlockElement } from "../page-canvas/comment-geometry";
import { scrollToShownElement } from "../page-canvas/visible-block-pieces";
import { onPaperPress } from "./page-panel";
import { still } from "./views";

/** Farther than this many screens the paper goes at once, without passing all between. */
const FAR_SCREENS = 1.5;

/** The headings and the problems of the note, as the editor of the material lists them. A press goes there. */
export function NotebookOutline({ items, canvas, went }: { items: readonly OutlineNavigationItem[]; canvas: HTMLElement; went(): void }) {
  const t = useT("editor");
  const list = useRef<HTMLElement>(null);
  const reading = useReadingItemId(items, canvas);
  /** The one pressed last, until the paper is touched: near the end of the note it cannot come up to where one reads. */
  const [pressed, press] = useState<string>();
  useEffect(() => onPaperPress(canvas, () => press(undefined)), [canvas]);
  const current = items.some(item => item.id === pressed) ? pressed! : reading;
  useLayoutEffect(() => list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" }), [current]);
  return <OutlineList ref={list} items={items} selectedId={current} readingId={current} label={t("outline.title")} onSelectItem={id => {
    const element = findBlockElement(canvas, id);
    if (!element) return;
    const far = Math.abs(element.getBoundingClientRect().top) > window.innerHeight * FAR_SCREENS;
    scrollToShownElement(element, far || still() ? "instant" : "smooth", "start");
    press(id);
    went();
  }}/>;
}

import type { NotebookSection } from "@/lib/notebook";
import { canvasSpace, findSectionElement } from "./ink-geometry";

/** The paper takes a few frames to lay out other pages. */
const SETTLE_MS = 800;

/**
 * Pages come, go and move before the one which is seen. The sheet stays, or comes, where the page `page` (from 0)
 * was on the screen before the `change`, until the paper is laid out or a hand takes hold of something.
 */
export function holdSheet(canvas: HTMLElement, sheet: NotebookSection, page: number, change: () => boolean) {
  const scroller = canvas.closest<HTMLElement>(".editor-canvas"), start = scroller?.scrollTop ?? 0;
  if (!change() || !scroller) return;
  let frame = 0, until = 0;
  const hold = () => {
    const head = findSectionElement(canvas, sheet);
    if (!head) return;
    const { box, stride, scale } = canvasSpace(canvas);
    const top = start + (Math.floor((box(head.getBoundingClientRect()).y + .5) / stride) - page) * stride * scale;
    if (Math.abs(scroller.scrollTop - top) > 1) scroller.scrollTop = top;
  };
  // A page more or less is seen by the size of the paper, before the frame is painted.
  const resized = new ResizeObserver(hold);
  const each = () => {
    until ||= performance.now() + SETTLE_MS;
    hold();
    if (performance.now() < until) frame = requestAnimationFrame(each); else stop();
  };
  const stop = () => {
    cancelAnimationFrame(frame);
    resized.disconnect();
    for (const press of ["pointerdown", "wheel"]) window.removeEventListener(press, stop, true);
  };
  resized.observe(canvas);
  frame = requestAnimationFrame(each);
  for (const press of ["pointerdown", "wheel"]) window.addEventListener(press, stop, { capture: true, passive: true });
}

/**
 * Runs `then` once the paper has `pages` pages: one which was just added takes a slow iPad a while to lay out.
 * A hand which takes hold of something first stays where it is.
 */
export function whenLaidOut(canvas: HTMLElement, pages: number, then: () => void) {
  const over = new AbortController(), until = performance.now() + 5000;
  const look = () => {
    if (over.signal.aborted) return;
    const there = Number(canvas.dataset.pageCount) >= pages;
    if (!there && performance.now() < until) { setTimeout(look, 50); return; }
    over.abort();
    if (there) then();
  };
  setTimeout(() => {
    window.addEventListener("pointerdown", () => over.abort(), { capture: true, passive: true, signal: over.signal });
    look();
  }, 220);
}

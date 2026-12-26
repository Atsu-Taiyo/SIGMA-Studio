import { useLayoutEffect, type RefObject } from "react";
import type { ResolvedOverlayView } from "../overlay-canvas/view-cache";

// The editor mounts only nearby shapes. Its page slices also hold the ones off screen,
// with the same resolved text, picture and ink anchors. Keep them scoped to this canvas.
const views = new WeakMap<HTMLElement, ResolvedOverlayView>();
const changed = "notebook-page-view";

export function usePublishPageView(ref: RefObject<HTMLElement | null>, view: ResolvedOverlayView) {
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    views.set(canvas, view);
    canvas.dispatchEvent(new Event(changed));
    return () => { views.delete(canvas); };
  }, [ref, view]);
}

/** The paper of a board (`usePaper`) lies in the canvas which has the view. */
const canvasOf = (paper: HTMLElement) => paper.closest<HTMLElement>(".page-canvas") ?? paper;

/** The owning figure can move completely outside the editor's mounted page range. */
export function pageFigureBounds(paper: HTMLElement, id: string) {
  return pageViewOf(paper)?.boundsById.get(id);
}

export const pageViewOf = (paper: HTMLElement) => views.get(canvasOf(paper));
/** Told each time the paper has put its figures and strokes in place. */
export function onPageView(paper: HTMLElement, notify: () => void) {
  const canvas = canvasOf(paper);
  canvas.addEventListener(changed, notify);
  return () => canvas.removeEventListener(changed, notify);
}

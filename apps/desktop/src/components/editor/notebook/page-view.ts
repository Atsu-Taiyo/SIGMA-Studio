import { useLayoutEffect, type RefObject } from "react";
import type { ResolvedOverlayView } from "../overlay-canvas/view-cache";

// The editor mounts only nearby shapes. Its page slices also hold the ones off screen,
// with the same resolved text, picture and ink anchors. Keep them scoped to this canvas.
const views = new WeakMap<HTMLElement, ResolvedOverlayView>();

export function usePublishPageView(ref: RefObject<HTMLElement | null>, view: ResolvedOverlayView) {
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    views.set(canvas, view);
    return () => { views.delete(canvas); };
  }, [ref, view]);
}

/** The owning figure can move completely outside the editor's mounted page range. */
export function pageFigureBounds(canvas: HTMLElement, id: string) {
  return views.get(canvas)?.boundsById.get(id);
}

export const pageViewOf = (canvas: HTMLElement) => views.get(canvas);

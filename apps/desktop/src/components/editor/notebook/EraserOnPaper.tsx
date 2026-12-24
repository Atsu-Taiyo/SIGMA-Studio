import { useLayoutEffect, useRef } from "react";
import { canvasSpace, seenPaper } from "./ink-geometry";
import { isLeftHanded } from "./PencilPalette";
import { placeRing } from "./use-ink-gestures";

/**
 * The size of the eraser while it is being set, as large on the paper as what it takes. It lies in the larger room above
 * or below the `slider`, away from the hand which writes, and below `top`, where the paper is free.
 */
export function EraserOnPaper({ canvas, size, scale, top, slider }: { canvas: HTMLElement; size: number; scale: number; top: number; slider: DOMRect }) {
  const ring = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const paper = seenPaper(canvas, top), above = slider.top - paper.top, below = paper.bottom - slider.bottom;
    const x = paper.left + (paper.right - paper.left) * (isLeftHanded() ? 2 : 1) / 3, y = above > below ? paper.top + above / 2 : paper.bottom - below / 2;
    placeRing(ring.current, canvasSpace(canvas).point(x, y), size, scale);
  });
  return <div ref={ring} className="notebook-ring" hidden/>;
}

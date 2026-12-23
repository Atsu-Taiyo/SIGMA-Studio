import { useRef, type RefObject } from "react";
import type { OverlayPoint, OverlayShape, SigmaDocument } from "@/features/document";
import { getPageMetrics } from "@/features/document/application/page-layout";
import { isInk, moveShape } from "@/features/drawing";
import { getBodyVerticalSnapGuides } from "../page-canvas/page-chrome";
import type { MovingView } from "./DragLines";
import { canvasSpace } from "./ink-geometry";
import { snapping, type Snapping } from "./snap";
import type { Selection } from "./use-selection";

const NOTHING: OverlayShape[] = [];
/**
 * What is dragged with a finger or the pencil comes to lie on the other figures (`snap.ts`). On the desktop a notebook
 * leaves it where it is put (`enabled`).
 */
export function useSnapping({ canvas, doc, board, selection, view, enabled }: {
  canvas: HTMLElement | null; doc: SigmaDocument; board: boolean; selection: Selection;
  /** Shows what the selection comes to lie on while it is moved. */
  view: RefObject<MovingView | null>;
  enabled: boolean;
}) {
  const drag = useRef<Snapping>(undefined);
  const begin = (chosen: OverlayShape[], moving: readonly string[], loose = false): Snapping | undefined => {
    if (!enabled || !canvas) return;
    const metrics = board ? undefined : getPageMetrics(doc.pageLayout);
    return snapping(selection.standing(), chosen, new Set(moving), { scale: canvasSpace(canvas).scale, loose,
      page: metrics && { width: canvas.offsetWidth, height: canvas.offsetHeight, columns: getBodyVerticalSnapGuides(metrics) } });
  };
  const { chosen, moving, region } = selection;
  /** Handwriting goes where the hand puts it, also with figures among it. */
  const written = chosen.some(isInk);
  return {
    /** A grip of the frame is taken hold of. The frame of a lasso lies where the pencil went, and not on a figure. */
    grip: () => begin(chosen, moving, written || !!region),
    /** A new line starts. */
    line: () => begin(NOTHING, []),
    /** What is chosen is moved this far, or as far as it comes to lie on something. Without a way the drag is over. */
    slide(by?: OverlayPoint): OverlayPoint | undefined {
      if (!by) { drag.current = undefined; view.current?.show(); return; }
      const snap = drag.current ??= begin(chosen, moving, written);
      if (!snap) return by;
      const { at, guides } = snap.slide(by);
      view.current?.show({ guides, lines: snap.follow(shape => moveShape(shape, at.x, at.y)) });
      return at;
    },
  };
}

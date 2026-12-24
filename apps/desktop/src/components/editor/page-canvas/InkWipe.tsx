"use client";
import type { OverlayShape } from "@/features/document";
import { getShapeBounds, getStrokeInflation, isPlainInk } from "@/features/drawing";
import { pageIndexForModelY, pageShift, type PageArrangement } from "@/features/rendering/core";
import { useLayoutEffect, useRef } from "react";

/** WebKit clears to the bare edge of what was drawn; a hair of a line lies outside. */
const EDGE_PX = 4;

/**
 * Where strokes went or were drawn anew, the paper is drawn again a little farther out. WebKit leaves a hair of the old
 * line otherwise. An edge round each stroke does the same, but then the strokes of a full page reach over each other,
 * and each new one waits for all it touches. So one box which is not seen is put over the place, only when it is needed.
 */
export function InkWipe({ shapes, arrangement }: { shapes: readonly OverlayShape[]; arrangement: PageArrangement }) {
  const place = useRef<HTMLDivElement>(null), last = useRef<ReadonlyMap<string, OverlayShape>>(new Map());
  useLayoutEffect(() => {
    const now = new Map(shapes.map(shape => [shape.id, shape])), before = last.current;
    last.current = now;
    const pages = new Map<number, { left: number; top: number; right: number; bottom: number }>();
    for (const [id, shape] of before) {
      if (now.get(id) === shape || !isPlainInk(shape)) continue;
      const { x, y, w, h } = getShapeBounds(shape), edge = getStrokeInflation(shape) + EDGE_PX, page = pageIndexForModelY(arrangement, y), box = pages.get(page);
      pages.set(page, {
        left: Math.min(box?.left ?? Infinity, x - edge), top: Math.min(box?.top ?? Infinity, y - edge),
        right: Math.max(box?.right ?? -Infinity, x + w + edge), bottom: Math.max(box?.bottom ?? -Infinity, y + h + edge),
      });
    }
    if (!pages.size) return;
    // Always another element: one which stays where it is would not be drawn.
    place.current?.replaceChildren(...[...pages].map(([page, { left, top, right, bottom }]) => {
      const box = document.createElement("div"), shift = pageShift(arrangement, page);
      Object.assign(box.style, { left: `${left + shift.x}px`, top: `${top + shift.y}px`, width: `${right - left}px`, height: `${bottom - top}px` });
      return box;
    }));
  }, [shapes, arrangement]);
  return <div ref={place} className="ink-wipe" aria-hidden="true" />;
}

import { useLayoutEffect, useRef, type ReactNode } from "react";

const GAP_PX = 12, EDGE_PX = 8;

/** The actions for a selection. They keep their size at any zoom, and stay on the visible part of the paper. */
export function SelectionBar({ canvas, area, scale, children }: {
  canvas: HTMLElement; area: { left: number; top: number; width: number; height: number }; scale: number; children: ReactNode;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const { left, top, height } = area;
  useLayoutEffect(() => {
    const el = bar.current!, seen = canvas.closest(".editor-canvas")?.getBoundingClientRect();
    if (!seen) return;
    const paper = canvas.getBoundingClientRect(), size = { width: el.offsetWidth, height: el.offsetHeight };
    const x = Math.max(seen.left + EDGE_PX, Math.min(seen.right - size.width - EDGE_PX, paper.left + left * scale));
    const above = paper.top + top * scale - GAP_PX - size.height, below = paper.top + (top + height) * scale + GAP_PX;
    // Below the selection when the bar at the top of the screen would cover the actions.
    const y = above >= seen.top + EDGE_PX ? above : Math.min(below, seen.bottom - size.height - EDGE_PX);
    el.style.left = (x - paper.left) / scale + "px";
    el.style.top = (y - paper.top) / scale + "px";
  }, [canvas, left, top, height, scale]);
  return <div ref={bar} className="notebook-actions" data-notebook-control="" style={{ transform: `scale(${1 / scale})` }}>{children}</div>;
}

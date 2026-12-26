import type { OverlayBounds } from "../overlay-canvas/types";

export type OverlayBleed = {
  x: number;
  top: number;
};

/**
 * How far a shape that does not touch the paper may lie from its edge and still get room on the
 * canvas. Farther out, a shape gets none: it is neither printed nor visible near the page, and
 * making room for it pushes page one down by the whole distance.
 */
export const OFF_PAPER_REACH_PX = 96;

/** Moves stop short of the reach, so re-measuring a dropped shape by a few px cannot lose it. */
const OFF_PAPER_MOVE_LIMIT_PX = OFF_PAPER_REACH_PX / 2;

function isWithinReach(bounds: OverlayBounds, paperWidth: number): boolean {
  return bounds.y + bounds.h >= -OFF_PAPER_REACH_PX &&
    bounds.x + bounds.w >= -OFF_PAPER_REACH_PX &&
    bounds.x <= paperWidth + OFF_PAPER_REACH_PX;
}

/**
 * The room the canvas keeps around the paper for shapes that stick out of it. There is none to
 * keep below: the page count already covers the lowest shape. Horizontal room is the same on both
 * sides so the centered page never shifts beneath the pointer.
 */
export function resolveOverlayBleed(shapeBounds: Iterable<OverlayBounds>, paperWidth: number): OverlayBleed {
  const bleed = { x: 0, top: 0 };
  for (const bounds of shapeBounds) {
    if (!isWithinReach(bounds, paperWidth)) continue;
    bleed.x = Math.max(bleed.x, -bounds.x, bounds.x + bounds.w - paperWidth);
    bleed.top = Math.max(bleed.top, -bounds.y);
  }
  return bleed;
}

/** Shortens a move that would carry a shape so far off the paper that the canvas stops making room for it. */
export function keepMoveWithinReach(
  shapeBounds: Iterable<OverlayBounds>,
  offset: { x: number; y: number },
  paperWidth: number,
): { x: number; y: number } {
  let { x, y } = offset;
  for (const bounds of shapeBounds) {
    if (!isWithinReach(bounds, paperWidth)) continue;
    y = Math.max(y, Math.min(0, -OFF_PAPER_MOVE_LIMIT_PX - (bounds.y + bounds.h)));
    x = Math.max(x, Math.min(0, -OFF_PAPER_MOVE_LIMIT_PX - (bounds.x + bounds.w)));
    x = Math.min(x, Math.max(0, paperWidth + OFF_PAPER_MOVE_LIMIT_PX - bounds.x));
  }
  return { x, y };
}

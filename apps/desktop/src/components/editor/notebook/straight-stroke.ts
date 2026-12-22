import type { InkStyle } from "@/features/document";
import type { InkPoint } from "@/features/drawing";

/** Resting this long at the end of a stroke turns it into a straight line. The iPad app uses the same numbers. */
export const HOLD_MS = 450;
export const HOLD_MOVE_PX = 3;

/** A letter which ends with a rest stays a letter. A marker may bend more, as it is drawn along text. */
export function canStraighten(points: readonly InkPoint[], brush: InkStyle["brush"]) {
  const a = points[0], b = points[points.length - 1];
  if (!a || !b) return false;
  // The trembling of a resting hand is not part of the way.
  let length = 0, last = a;
  for (const p of points) {
    const step = Math.hypot(p.x - last.x, p.y - last.y);
    if (step < HOLD_MOVE_PX) continue;
    length += step;
    last = p;
  }
  length += Math.hypot(b.x - last.x, b.y - last.y);
  const direct = Math.hypot(b.x - a.x, b.y - a.y);
  return direct >= 24 && direct / length > (brush === "highlighter" || brush === "tape" ? 0.6 : 0.92);
}

/** Almost level or upright lines become exactly level or upright, as an underline should be. */
export function straightLine(points: readonly InkPoint[]): InkPoint[] {
  const start = points[0], end = { ...points[points.length - 1] };
  const dx = Math.abs(end.x - start.x), dy = Math.abs(end.y - start.y);
  if (dy < dx * 0.07) end.y = start.y;
  else if (dx < dy * 0.07) end.x = start.x;
  const pressure = points.reduce((sum, p) => sum + (p.pressure ?? 0.5), 0) / points.length;
  return [{ ...start, pressure }, { ...end, pressure }];
}

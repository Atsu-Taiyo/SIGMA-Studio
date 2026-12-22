export interface Rect { left: number; top: number; width: number; height: number }

const apart = (a: Rect, b: Rect) => a.left >= b.left + b.width || b.left >= a.left + a.width || a.top >= b.top + b.height || b.top >= a.top + a.height;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/**
 * Where the actions for a selection go, on the screen. Close to it and never over it: above, below, then beside it.
 * `taken` is what floats over the page already. Only a selection which leaves no room around it is covered, at the
 * end which is farther from the hand.
 */
export function placeBar(area: Rect, size: { width: number; height: number }, seen: Rect, taken: readonly Rect[] = [], gap = 12, edge = 8): { left: number; top: number } {
  const right = seen.left + seen.width - edge - size.width, bottom = seen.top + seen.height - edge - size.height;
  const x = clamp(area.left + area.width / 2 - size.width / 2, seen.left + edge, right);
  const y = clamp(area.top + area.height / 2 - size.height / 2, seen.top + edge, bottom);
  const above = area.top - gap - size.height, below = area.top + area.height + gap;
  const places = [{ left: x, top: above }, { left: x, top: below },
    { left: area.left + area.width + gap, top: y }, { left: area.left - gap - size.width, top: y }];
  return places.find(p => p.left >= seen.left + edge - .5 && p.left <= right + .5 && p.top >= seen.top + edge - .5 && p.top <= bottom + .5
    && taken.every(other => apart({ ...p, ...size }, other))) ?? { left: x, top: clamp(above, Math.max(seen.top, ...taken.map(t => t.top + t.height)) + edge, bottom) };
}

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

/** As close to the place it would get as this, the island for the letters stays where it is. */
const STILL = 8;
/** About six lines. Further it does not lie from the line which is written: beside a higher box or paragraph it goes with the line. */
const FAR = 160;

/**
 * Where the island for the letters goes, on the screen: above what is written, or below it where there is no room above.
 * It begins where that begins, so that it stays while the text grows to the right. `areas`: what it is best beside, such as the
 * box or the paragraph, and as the last one the line in it which is written. That is never covered, unless what is selected
 * fills the screen. `now`: where it is beside the same text. There it stays above the lines which follow, as long as it is
 * near: what was written last is read under it. `text`: other lines around, which are hidden only where every place near hides some.
 */
export function placeBeside(areas: readonly Rect[], size: { width: number; height: number }, seen: Rect, taken: readonly Rect[] = [], now?: { left: number; top: number }, text: readonly Rect[] = []): { left: number; top: number; side: "top" | "bottom" } {
  const line = areas[areas.length - 1];
  const across = (area: { left: number }, edge: number) => clamp(area.left, seen.left + edge, seen.left + seen.width - edge - size.width);
  const free = (at: { left: number; top: number }, edge: number) => at.top >= seen.top + edge && at.top + size.height <= seen.top + seen.height - edge
    && taken.every(other => apart({ left: at.left - edge, top: at.top - edge, width: size.width + 2 * edge, height: size.height + 2 * edge }, other));
  const near = (at: { top: number }) => line.top - at.top - size.height <= FAR && at.top - line.top - line.height <= FAR;
  // How far from the text, and from the edges and the islands above. A little closer it still goes above: what is written next comes below.
  const tries = (spaces: number[][]) => areas.flatMap(area => (["top", "bottom"] as const).flatMap(side => spaces.map(([gap, edge]) => (
    { left: across(area, edge), top: side === "top" ? area.top - gap - size.height : area.top + area.height + gap, side, edge }))));
  // On a small screen it may lie quite close.
  const places = [...tries([[12, 8], [8, 4]]), ...tries([[4, 2]])].filter(at => free(at, at.edge) && near(at));
  const best = places.find(at => text.every(other => apart({ left: at.left, top: at.top, ...size }, other))) ?? places[0];
  if (best) {
    const { left, top, side, edge } = best, lower = now ? now.top - top : 0;
    const stays = now && free(now, edge) && Math.abs(across(now, edge) - now.left) < 1 && apart({ left: now.left, top: now.top, ...size }, line)
      && (side === "top" && lower < STILL ? near(now) && Math.abs(now.left - left) <= FAR : Math.abs(lower) < STILL && Math.abs(now.left - left) < STILL);
    return stays ? { left: now.left, top: now.top, side } : { left, top, side };
  }
  const left = across(line, 8), over = taken.filter(other => other.left < left + size.width && other.left + other.width > left);
  const top = Math.max(seen.top, ...over.map(other => other.top + other.height)) + 8, bottom = seen.top + seen.height - 8 - size.height;
  const hidden = (at: number) => Math.max(0, Math.min(at + size.height, line.top + line.height) - Math.max(at, line.top));
  return hidden(bottom) < hidden(top) ? { left, top: bottom, side: "bottom" } : { left, top, side: "top" };
}

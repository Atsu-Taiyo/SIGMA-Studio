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
 * The menu which iPadOS shows for letters which are selected (cut, copy …) is so wide at most, and ends this far from them. It
 * lies above them, and below them when something to press is as close above them as `CLOSE`, if there is room (WebKit looks for
 * that in `evasionRectsAboveSelection`).
 */
const MENU = { width: 486, end: 62, edge: 19 }, CLOSE = 48;
/** Further to the side of the letters than this, the island does not seem to belong to them. Just past the menu of iPadOS it still does. */
const ASIDE = 340;

/**
 * Where the island for the letters goes, on the screen: above what is written, or below it where there is no room above.
 * It begins where that begins, so that it stays while the text grows to the right; the `letters` which are selected have it
 * over their middle, as on the PC, and where there is one (`menu`), room for the menu of iPadOS. `areas`: what it is best beside,
 * such as the box or the paragraph, and as the last one the line in it which is written. That is never covered, unless what is
 * selected fills the screen. `now`: where it is beside the same text. There it stays above the lines which follow, as long as it
 * is near: what was written last is read under it. `text`: other lines around, which are hidden only where every place near hides
 * some. `crowded`: there is no such place for it. With 1 it is far to the side, with 2 the menu of iPadOS may come over it, and
 * with 3 it lies on the line.
 */
export function placeBeside(areas: readonly Rect[], size: { width: number; height: number }, seen: Rect, taken: readonly Rect[] = [], now?: { left: number; top: number }, text: readonly Rect[] = [], letters?: Rect, menu = !!letters): { left: number; top: number; side: "top" | "bottom"; crowded?: 1 | 2 | 3 } {
  const line = areas[areas.length - 1], end = line.top + line.height, middle = letters ? letters.left + letters.width / 2 : 0;
  const across = (left: number, edge: number, width = size.width) => clamp(left, seen.left + edge, seen.left + seen.width - edge - width);
  const begins = (area: Rect) => letters ? middle - size.width / 2 : area.left;
  const free = (at: { left: number; top: number }, edge: number) => at.top >= seen.top + edge && at.top + size.height <= seen.top + seen.height - edge
    && taken.every(other => apart({ left: at.left - edge, top: at.top - edge, width: size.width + 2 * edge, height: size.height + 2 * edge }, other));
  const near = (at: { top: number }) => line.top - at.top - size.height <= FAR && at.top - end <= FAR;
  /** The menu of iPadOS above the letters, and below them. */
  const room = MENU.end + STILL, wide = Math.min(MENU.width, seen.width - 2 * MENU.edge);
  const menus = menu ? [line.top - MENU.end, end].map(top => ({ left: across(middle - wide / 2, MENU.edge, wide), top, width: wide, height: MENU.end })) : [];
  const crowds = (at: { left: number; top: number }): 0 | 1 | 2 => {
    if (!menu) return 0;
    const [above, below] = menus.map(menu => !apart({ left: at.left, top: at.top, ...size }, menu)), aside = Math.max(at.left - middle, middle - at.left - size.width);
    // Right above the letters it sends that menu below them.
    const sends = aside <= 0 && line.top - at.top - size.height <= CLOSE && end + room <= seen.top + seen.height;
    return below || (above && !sends) ? 2 : aside > ASIDE ? 1 : 0;
  };
  // How far from the text, and from the edges and the islands above. A little closer it still goes above: what is written next comes below.
  const tries = (spaces: number[][], left = (edge: number, area: Rect) => across(begins(area), edge)) => areas.flatMap(area => (["top", "bottom"] as const).flatMap(side => spaces.map(([gap, edge]) =>
    ({ left: left(edge, area), top: side === "top" ? area.top - gap - size.height : area.top + area.height + gap, side, edge }))));
  /** Beside the islands above and that menu, the nearest place first. */
  const past = [...taken, ...menus.slice(1)].flatMap(other => [(edge: number) => other.left + other.width + edge, (edge: number) => other.left - edge - size.width])
    .sort((a, b) => Math.abs(a(0) - begins(line)) - Math.abs(b(0) - begins(line)));
  // On a small screen it may lie quite close, and on a low one, as over the keyboard in landscape, beside the islands.
  const places = [...tries([[12, 8], [8, 4]]), ...tries([[4, 2]]), ...past.flatMap(left => tries([[12, 8], [8, 4], [4, 2]], left))];
  // A little further away that menu fits between.
  const open = [...places.map(at => crowds(at) === 2 ? { ...at, top: at.side === "top" ? line.top - room - size.height : end + room } : at), ...places]
    .filter(at => across(at.left, at.edge) === at.left && free(at, at.edge) && near(at));
  const [best] = [0, 1, 2].flatMap(crowded => {
    const those = open.filter(at => crowds(at) === crowded);
    return those.find(at => text.every(other => apart({ left: at.left, top: at.top, ...size }, other))) ?? those[0] ?? [];
  });
  if (best) {
    const { left, top, side, edge } = best, crowded = crowds(best), lower = now ? now.top - top : 0;
    const stays = now && free(now, edge) && Math.abs(across(now.left, edge) - now.left) < 1 && apart({ left: now.left, top: now.top, ...size }, line) && crowds(now) <= crowded
      && (side === "top" && lower < STILL ? near(now) && Math.abs(now.left - left) <= FAR : Math.abs(lower) < STILL && Math.abs(now.left - left) < STILL);
    return { ...(stays ? { left: now.left, top: now.top } : { left, top }), side, ...(crowded && { crowded }) };
  }
  const left = across(begins(line), 8), over = taken.filter(other => other.left < left + size.width && other.left + other.width > left);
  const top = Math.max(seen.top, ...over.map(other => other.top + other.height)) + 8, bottom = seen.top + seen.height - 8 - size.height;
  const hidden = (at: number) => Math.max(0, Math.min(at + size.height, end) - Math.max(at, line.top));
  const last = hidden(bottom) < hidden(top) ? { left, top: bottom, side: "bottom" as const } : { left, top, side: "top" as const };
  return hidden(last.top) ? { ...last, crowded: 3 } : last;
}

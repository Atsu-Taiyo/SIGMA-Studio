import type { InkStyle, OverlayPoint } from "@/features/document";
import { cutInk, inkPoint, strokeBounds, type InkPoint, type InkStroke } from "./ink";

/**
 * Scribbling back and forth over handwriting with a pen takes away what lies under it. In doubt nothing is taken away:
 * a mathematical note is full of shading, springs, waves and letters written over others.
 *
 * All limits stand here. Lengths are points of the screen, so that they do not depend on the zoom.
 */
export const SCRATCH_OUT = {
  /** How often the pencil goes across at least. Long strokes across a word are counted from `longPass`. */
  passes: 7,
  longPasses: 5,
  longPass: 55,
  /** The usual length of a way across, and the smaller side of what is scribbled over. A dot or a thickened line is less. */
  pass: 11,
  side: 9,
  /** The longer side has to be at least this. A filled dot on a graph stays. */
  reach: 20,
  /** From one way across to the next: at most this far, and at most this part of the way across. */
  gap: 13,
  gapPart: .42,
  /** Letters like m and w go up and down as well, and end where the letters below do. In their size more is asked for. */
  letter: { pass: 18, upTo: 26, gapPart: .2, ends: .45 },
  /** How much all of it goes along one direction, 0 for a circle and 1 for straight lines. */
  straight: .35,
  /** Ways across in a second, or how fast the pencil goes. Drawing with care is slower. */
  rate: 5,
  speed: 450,
  /** From this part on a stroke is hidden and goes as a whole, also when no more than `rest` is left of it. */
  hidden: .75,
  rest: 6,
  /** The part of the ways across which meet hidden strokes with their middle. Shading meets lines with its ends. */
  crossed: .5,
  /** A long line of which only a part is hidden, and nothing else, asks for more: an axis runs through shading too. */
  part: { passes: 9, gap: 4.5, gapPart: .18, crossed: .75, length: 52, pass: 60, ends: .4 },
  /** The side of a pencil shades from this angle on. */
  lying: 43 * Math.PI / 180,
  /** Lines which are shading themselves are being shaded again. This many parallel ones are shading. */
  parallel: 4,
  /**
   * Two or three times back and forth, or round in loops, is a scribble too when the ways lie close together for their
   * length and go over what is under them. A W or an m on a letter has wider gaps; an 8 or ∞ fewer ways.
   */
  close: { passes: 5, gapPart: .3, crossed: .6, ends: .65, loops: 7, loopGapPart: .3, loopCrossed: .5, loopEnds: .7 },
} as const;

interface Way { from: number; to: number; length: number }
interface Trace { points: (OverlayPoint & { time?: number })[]; ways: Way[]; axis: OverlayPoint; straight: number }

const distance = (a: OverlayPoint, b: OverlayPoint) => Math.hypot(b.x - a.x, b.y - a.y);
const median = (values: readonly number[]) => values.length ? [...values].sort((a, b) => a - b)[values.length >> 1] : 0;

/** Points at even distances, so that a slow start does not weigh more than a quick middle. */
function evenly(points: readonly InkPoint[], scale: number, step: number) {
  const result: Trace["points"] = [];
  let last: Trace["points"][number] | undefined;
  for (const p of points) {
    const at = { x: p.x * scale, y: p.y * scale, time: p.time };
    if (!last) { result.push(last = at); continue; }
    const length = distance(last, at), parts = Math.floor(length / step), from = last;
    for (let i = 1; i <= parts; i++) {
      const t = i * step / length;
      result.push(last = { x: from.x + (at.x - from.x) * t, y: from.y + (at.y - from.y) * t,
        time: from.time === undefined || at.time === undefined ? undefined : from.time + (at.time - from.time) * t });
    }
  }
  return result;
}

/** Where the pencil turns back on its main direction. */
function waysAcross(values: readonly number[], tremor: number): Way[] {
  const turns = [0];
  let top = 0, way = 0;
  for (let i = 1; i < values.length; i++) {
    const beyond = (values[i] - values[top]) * (way || Math.sign(values[i] - values[0]));
    if (!way) { if (Math.abs(values[i] - values[0]) > tremor) { way = Math.sign(values[i] - values[0]); top = i; } continue; }
    if (beyond >= 0) top = i;
    else if (-beyond > tremor) { turns.push(top); way = -way; top = i; }
  }
  turns.push(top > turns[turns.length - 1] ? top : values.length - 1);
  return turns.slice(1).map((to, i) => ({ from: turns[i], to, length: Math.abs(values[to] - values[turns[i]]) }));
}

function trace(points: readonly InkPoint[], scale: number): Trace | undefined {
  const even = evenly(points, scale, 2);
  if (even.length < 20) return;
  let c = 0, s = 0, count = 0;
  for (let i = 3; i < even.length; i++) {
    const angle = 2 * Math.atan2(even[i].y - even[i - 3].y, even[i].x - even[i - 3].x);
    c += Math.cos(angle); s += Math.sin(angle); count++;
  }
  const angle = Math.atan2(s, c) / 2, axis = { x: Math.cos(angle), y: Math.sin(angle) };
  const along = even.map(p => p.x * axis.x + p.y * axis.y);
  const usual = median(waysAcross(along, 5).map(w => w.length));
  return { points: even, axis, straight: Math.hypot(c, s) / count, ways: waysAcross(along, Math.max(5, usual * .3)) };
}

/** What lies between two ways across which follow each other, and between every other two, which run side by side. */
interface Patch { corners: OverlayPoint[]; left: number; right: number; top: number; bottom: number; }
function patches({ points, ways }: Trace): Patch[] {
  const some = ({ from, to }: Way) => Array.from({ length: 7 }, (_, i) => points[Math.round(from + (to - from) * i / 6)]);
  const patch = (first: Way, second: Way, beside: boolean): Patch => {
    const corners = [...some(first), ...(beside ? some(second).reverse() : some(second))];
    const xs = corners.map(p => p.x), ys = corners.map(p => p.y);
    return { corners, left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  };
  return [...ways.slice(1).map((way, i) => patch(ways[i], way, false)), ...ways.slice(2).map((way, i) => patch(ways[i], way, true))];
}
function within(p: OverlayPoint, { corners }: Patch) {
  let inside = false;
  for (let i = 0, j = corners.length - 1; i < corners.length; j = i++) {
    const a = corners[i], b = corners[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

const CELL = 2;
const cell = (x: number, y: number, size = CELL) => Math.round(x / size) * 65536 + Math.round(y / size);
/** The places of some strokes, to be asked quickly whether one of them is near. */
function places(samples: readonly OverlayPoint[]) {
  const known = new Set(samples.map(p => cell(p.x, p.y)));
  return (p: OverlayPoint) => {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (known.has(cell(p.x + dx * CELL, p.y + dy * CELL))) return true;
    return false;
  };
}
/** The outline of a scribble, as a convex polygon counterclockwise. */
function hull(points: readonly OverlayPoint[]): OverlayPoint[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: OverlayPoint, a: OverlayPoint, b: OverlayPoint) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: OverlayPoint[]) => {
    const out: OverlayPoint[] = [];
    for (const p of list) { while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop(); out.push(p); }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}
const inHull = (ring: readonly OverlayPoint[], p: OverlayPoint) => ring.length > 2
  && ring.every((a, i) => { const b = ring[(i + 1) % ring.length]; return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= 0; });

/** Whether a place lies within `reach` of the samples. */
function closeTo(samples: readonly OverlayPoint[], reach: number) {
  const size = Math.max(CELL, reach), known = new Map<number, OverlayPoint[]>();
  for (const p of samples) { const k = cell(p.x, p.y, size); (known.get(k) ?? known.set(k, []).get(k)!).push(p); }
  return (p: OverlayPoint) => {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const q of known.get(cell(p.x + dx * size, p.y + dy * size, size)) ?? []) if (distance(p, q) <= reach) return true;
    }
    return false;
  };
}

export interface ScratchOptions {
  /** How many points of the screen one of the page takes. */
  scale?: number;
  brush?: InkStyle["brush"];
  /** Other limits, to measure them. */
  limits?: ScratchLimits;
}
export type ScratchLimits = { -readonly [K in keyof typeof SCRATCH_OUT]: (typeof SCRATCH_OUT)[K] extends object ? { -readonly [J in keyof (typeof SCRATCH_OUT)[K]]: number } : number };
export interface ScratchReading {
  passes: number; pass: number; gap: number; straight: number; rate: number; speed: number; sides: [number, number];
  whole: InkStroke[]; partly: InkStroke[]; crossed: number; ends: number;
  /** Why it stays handwriting. */
  no?: string;
}

/** What is measured on a stroke of the pen, and what it hides. Without `no` it takes that away. */
export function readScratchOut(points: readonly InkPoint[], strokes: readonly InkStroke[], { scale = 1, brush = "pen", limits }: ScratchOptions = {}): ScratchReading {
  const L = limits ?? SCRATCH_OUT;
  const reading: ScratchReading = { passes: 0, pass: 0, gap: 0, straight: 0, rate: 0, speed: 0, sides: [0, 0], whole: [], partly: [], crossed: 0, ends: 0 };
  const no = (why: string) => ({ ...reading, no: why });
  const path = trace(points, scale);
  if (!path) return no("short");
  // Nobody lays a pencil down to cross something out.
  if (brush === "pencil" && median(points.map(p => p.altitude ?? Infinity)) < L.lying) return no("shading");
  const usual = median(path.ways.map(w => w.length));
  const ways = path.ways.filter(w => w.length >= usual * .35);
  const large = Math.min(1, Math.max(0, (usual - L.letter.pass) / (L.letter.upTo - L.letter.pass)));
  reading.passes = ways.length;
  reading.pass = usual;
  reading.straight = path.straight;
  const all = patches({ ...path, ways });
  const across = path.points.map(p => p.x * -path.axis.y + p.y * path.axis.x);
  // Every other way across runs the same way, also when the scribble is made of loops.
  const middles = ways.map(({ from, to }) => across[(from + to) >> 1]);
  reading.gap = median(middles.slice(2).map((at, i) => Math.abs(at - middles[i]) / 2));
  reading.sides = [Math.max(...across) - Math.min(...across), usual];
  const begin = path.points[ways[0].from]?.time, end = path.points[ways[ways.length - 1].to]?.time;
  const seconds = begin === undefined || end === undefined ? 0 : (end - begin) / 1000;
  reading.rate = seconds > 0 ? ways.length / seconds : Infinity;
  reading.speed = seconds > 0 ? path.points.length * 2 / seconds : Infinity;

  const round = path.straight < L.straight;
  // Many ways across in one direction are a scribble by their form. Fewer, or loops, have to lie closer together.
  const clear = !round && ways.length >= (usual >= L.longPass ? L.longPasses : L.passes);
  if (ways.length < (round ? L.close.loops : L.close.passes)) return no("passes");
  if (usual < L.pass || Math.min(...reading.sides) < L.side || Math.max(...reading.sides) < L.reach) return no("small");
  // Large letters are scribbled over with wider gaps.
  if (reading.gap > Math.max(L.gap, usual * L.close.gapPart * large) || reading.gap > usual * (L.letter.gapPart + (L.gapPart - L.letter.gapPart) * large)) return no("loose");
  if (!clear && reading.gap > usual * (round ? L.close.loopGapPart : L.close.gapPart)) return no(round ? "round" : "passes");
  if (reading.rate < L.rate && reading.speed < L.speed) return no("slow");

  const box = { left: Math.min(...all.map(p => p.left)), right: Math.max(...all.map(p => p.right)), top: Math.min(...all.map(p => p.top)), bottom: Math.max(...all.map(p => p.bottom)) };
  const hides = (p: OverlayPoint) => all.some(patch => p.x >= patch.left && p.x <= patch.right && p.y >= patch.top && p.y <= patch.bottom && within(p, patch));
  // A scribble rarely ends exactly where the writing ends.
  // The edge of what is scribbled over lies about a gap beyond the outer ways and the turns.
  const nearPath = closeTo(path.points, Math.max(3, reading.gap * 1.1)), area = hull(path.points.slice(ways[0].from, ways[ways.length - 1].to + 1));
  const close = (p: OverlayPoint) => inHull(area, p) || nearPath(p);
  const hidden = new Map<InkStroke, { samples: OverlayPoint[]; whole: boolean }>();
  for (const stroke of strokes) {
    const b = strokeBounds([stroke]);
    if (b.left * scale > box.right || (b.left + b.width) * scale < box.left || b.top * scale > box.bottom || (b.top + b.height) * scale < box.top) continue;
    const outline = stroke.props.points.map(p => inkPoint(stroke, p));
    const samples = [{ x: outline[0].x * scale, y: outline[0].y * scale }, ...evenly(outline, scale, 2)];
    const under = samples.filter(hides), inside = samples.filter(p => inHull(area, p)).length;
    // A line at the turns of the scribble lies within it, though not between its ways.
    if (!under.length && inside < samples.length * L.hidden) continue;
    const near = under.length < samples.length ? samples.filter(p => hides(p) || close(p)) : under;
    const whole = (under.length >= samples.length * .3 || inside >= samples.length * L.hidden) && near.length >= samples.length * L.hidden
      || (samples.length - near.length) * 2 <= L.rest;
    hidden.set(stroke, { samples: under, whole });
  }
  /** The part of the ways across which meet these strokes between their ends. */
  const meets = (samples: readonly OverlayPoint[], over: readonly Way[]) => {
    const near = places(samples);
    return over.filter(({ from, to }) => {
      for (let i = Math.ceil(from + (to - from) * .2); i <= from + (to - from) * .8; i++) if (near(path.points[i])) return true;
      return false;
    }).length / Math.max(1, over.length);
  };
  const found = [...hidden];
  const whole = found.filter(([, h]) => h.whole);
  reading.crossed = meets(whole.flatMap(([, h]) => h.samples), ways);
  const nearWhole = places(whole.flatMap(([, h]) => h.samples));
  reading.ends = ways.filter(({ to }) => nearWhole(path.points[to])).length / ways.length;
  // An m or a w turns on the lines it is written over, where a scribble goes beyond them. Few ways close together
  // are no letter (a W or an m has wider gaps), but a turn may well fall on a line.
  if (large < 1 && reading.ends > (round ? L.close.loopEnds : clear ? L.letter.ends : L.close.ends)) return no("letters");
  const crossed = clear ? L.crossed : round ? L.close.loopCrossed : L.close.crossed;
  const taken = whole.length > 0 && reading.crossed >= crossed && !isShading(whole.map(([stroke, h]) => ({ stroke, length: h.samples.length })), scale);

  // A long line: only the ways across which reach it count.
  const partly = found.filter(([, h]) => {
    if (h.whole || !clear) return false;
    const near = places(h.samples);
    const over = ways.filter(({ from, to }) => { for (let i = from; i <= to; i++) if (near(path.points[i])) return true; return false; });
    if (over.length < 3 || meets(h.samples, over) < L.part.crossed) return false;
    if (taken) return true;
    const ends = over.filter(({ to }) => near(path.points[to])).length / over.length;
    return h.samples.length * 2 >= L.part.length && over.length >= L.part.passes && reading.gap <= L.part.gap && reading.gap <= usual * L.part.gapPart
      && usual <= L.part.pass && over.length >= ways.length * L.part.crossed && ends <= L.part.ends;
  });
  reading.whole = taken ? whole.map(([stroke]) => stroke) : [];
  reading.partly = partly.map(([stroke]) => stroke);
  return reading.whole.length || partly.length ? reading : no(whole.length ? taken ? "" : "shading" : found.length ? "beside" : "blank");
}

/** Many lines side by side, or one which goes back and forth itself, and nothing else worth mentioning. */
function isShading(strokes: { stroke: InkStroke; length: number }[], scale: number) {
  const total = strokes.reduce((sum, s) => sum + s.length, 0);
  let zigzag = 0;
  const angles: { angle: number; length: number }[] = [];
  for (const { stroke, length } of strokes) {
    const { points } = stroke.props, a = points[0], b = points[points.length - 1];
    if (distance(a, b) * scale > length * 2 * .9 && distance(a, b) * scale > 14) angles.push({ angle: 2 * Math.atan2(b.y - a.y, b.x - a.x), length });
    const path = trace(points, scale);
    if (path && path.straight >= SCRATCH_OUT.straight && path.ways.length >= SCRATCH_OUT.passes && median(path.ways.map(w => w.length)) >= SCRATCH_OUT.pass) zigzag += length;
  }
  const parallel = Math.max(0, ...angles.map(({ angle }) => {
    const same = angles.filter(other => Math.cos(other.angle - angle) > .9);
    return same.length >= SCRATCH_OUT.parallel ? same.reduce((sum, s) => sum + s.length, 0) : 0;
  }));
  return Math.max(zigzag, parallel) > total * .85;
}

/**
 * What is left of the strokes under a scribble, by their IDs, or nothing when it is no scribble but handwriting.
 * A stroke which is hidden for the most part is gone. Of a long one only the hidden part is.
 */
export function scratchOut(points: readonly InkPoint[], strokes: readonly InkStroke[], newId: () => string, options: ScratchOptions = {}): Map<string, InkStroke[]> | undefined {
  const { no, whole, partly } = readScratchOut(points, strokes, options), { scale = 1 } = options;
  if (no !== undefined) return;
  const rest = new Map<string, InkStroke[]>(whole.map(stroke => [stroke.id, []]));
  if (partly.length) {
    const path = trace(points, scale)!, all = patches(path);
    const hides = (p: OverlayPoint) => {
      const at = { x: p.x * scale, y: p.y * scale };
      return all.some(patch => at.x >= patch.left && at.x <= patch.right && at.y >= patch.top && at.y <= patch.bottom && within(at, patch));
    };
    for (const stroke of partly) rest.set(stroke.id, cutInk(stroke, hides, 1 / scale, newId));
  }
  return rest;
}

import type { InkStyle, OverlayPoint } from "@/features/document";
import { getLineSvgPath } from "./line-geometry";

/**
 * What a stroke looks like. The stroke under the pencil, the finished one, the PDF and exported pictures all
 * ask here, so that nothing changes when the pencil is lifted.
 */
export interface InkPart {
  d: string;
  opacity: number;
  /** A line of one width. Without it `d` is an outline to fill. */
  line?: { width: number; cap: "round" | "butt" };
  /** Which of the two grains of the paper shows through. */
  grain?: 0 | 1;
}

/** The pencil at one place of the stroke. `ax` and `ay` point from the tip to the end of the pencil. */
interface Tip extends OverlayPoint { pressure: number; altitude: number; ax: number; ay: number }
/** The oval which touches the paper: half its length, half its width, and the direction in which it is long. */
export interface Nib { long: number; short: number; ux: number; uy: number }
/** What each side of the tip leaves behind. */
interface Mark { line: Nib; core?: Nib; film?: Nib; shade?: Nib; pressed?: Nib }

const DEGREE = Math.PI / 180;
const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));
/** 0 at `from`, 1 at `to`, and no sudden step at either end. */
const between = (value: number, from: number, to: number) => {
  const t = clamp((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** A pen, a marker and a tape keep one width: a ballpoint does, and an even band covers a line of text. */
const isEven = (ink: InkStyle) => !ink.samples || (ink.brush !== "pencil" && ink.brush !== "fountain");

function tips(ink: InkStyle, points: readonly OverlayPoint[]): Tip[] {
  const samples = ink.samples!;
  return points.map(({ x, y }, i) => {
    const [pressure = .5, altitude = Math.PI / 2, azimuth = 0] = samples.slice(i * 4, i * 4 + 3);
    // An average hand presses with a quarter of what the pencil can measure, and light touches should differ as well.
    return { x, y, pressure: Math.sqrt(clamp(pressure)), altitude, ax: Math.cos(azimuth), ay: Math.sin(azimuth) };
  });
}

/** The same curve as a ballpoint draws through these points, close enough together for an outline. */
function along(raw: readonly Tip[]): Tip[] {
  const at = (a: Tip, b: Tip, t: number): Tip => ({ x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), pressure: mix(a.pressure, b.pressure, t),
    altitude: mix(a.altitude, b.altitude, t), ax: mix(a.ax, b.ax, t), ay: mix(a.ay, b.ay, t) });
  const result = [raw[0]];
  const add = (tip: Tip, last = false) => {
    const before = result[result.length - 1], step = Math.hypot(tip.x - before.x, tip.y - before.y);
    if (step >= .6) result.push(tip);
    else if (last && step > 0) { if (result.length > 1) result.pop(); result.push(tip); }
  };
  let from = raw[0];
  for (let i = 1; i < raw.length - 1; i++) {
    const control = raw[i], to = i === raw.length - 2 && raw.length === 3 ? raw[2] : at(control, raw[i + 1], .5);
    const steps = Math.max(1, Math.ceil((Math.hypot(control.x - from.x, control.y - from.y) + Math.hypot(to.x - control.x, to.y - control.y)) / 3));
    for (let k = 1; k <= steps; k++) add(at(at(from, control, k / steps), at(control, to, k / steps), k / steps));
    from = to;
  }
  const end = raw[raw.length - 1], length = Math.hypot(end.x - from.x, end.y - from.y), steps = Math.max(1, Math.ceil(length / 3));
  for (let k = 1; k <= steps; k++) add(at(from, end, k / steps), k === steps);
  return result;
}

const round = (width: number): Nib => ({ long: width / 2, short: width / 2, ux: 1, uy: 0 });
const scaled = (nib: Nib, factor: number): Nib => ({ ...nib, long: nib.long * factor, short: nib.short * factor });
/** How far an oval reaches in the direction of `n`, and the place on its edge which reaches that far. */
function edge({ long, short, ux, uy }: Nib, nx: number, ny: number) {
  const along = long * (nx * ux + ny * uy), across = short * (ny * ux - nx * uy), reach = Math.hypot(along, across) || 1e-9;
  return { reach, x: (long * along * ux - short * across * uy) / reach, y: (long * along * uy + short * across * ux) / reach };
}

/** The nib of someone who holds the pen upright, or of a mouse, lies as a right hand would hold it. */
const NIB_REST = { ux: Math.SQRT1_2, uy: -Math.SQRT1_2 };

function mark(ink: InkStyle, tip: Tip): Mark {
  const { width } = ink, { pressure, altitude } = tip;
  const size = Math.hypot(tip.ax, tip.ay) || 1, ax = tip.ax / size, ay = tip.ay / size;
  if (ink.brush === "fountain") {
    // The edge lies across the pen: pulled along the pen it leaves its full width, sideways a thin line.
    const held = between(altitude, 85 * DEGREE, 70 * DEGREE), side = ay * NIB_REST.ux - ax * NIB_REST.uy < 0 ? -1 : 1;
    const x = mix(NIB_REST.ux, side * ay, held), y = mix(NIB_REST.uy, -side * ax, held), length = Math.hypot(x, y) || 1;
    const long = width * (.25 + 1.05 * pressure) * (1 + .25 * between(altitude, 60 * DEGREE, 25 * DEGREE)) / 2;
    return { line: { long, short: long * .3, ux: x / length, uy: y / length } };
  }
  // Upright, a pencil writes with its point. Laid down, the side of the lead touches the paper along the pencil and covers
  // a broad and pale strip. The point has left the paper before the strip is broad.
  const side = between(altitude, 46 * DEGREE, 24 * DEGREE);
  const line = round(width * (.45 + .8 * pressure) * (1 - between(altitude, 43 * DEGREE, 34 * DEGREE)));
  const long = width * (1 + 6.5 * side) * Math.min(1, side * 5) / 2;
  const shade = { long, short: long * .22, ux: ax, uy: ay };
  // The rim shows the grain only, so that a strip has no hard border.
  return { line, core: scaled(line, clamp(1.2 * pressure, .2)), film: scaled(shade, .74), shade, pressed: scaled(shade, clamp(1.25 * pressure - .1, .15)) };
}

/** A hand trembles, so how the pencil is held is taken from a short way around each place. */
function steady(line: readonly Tip[]): Tip[] {
  const all = line.map(tip => ({ ...tip }));
  const soften = (i: number, from: number) => {
    const keep = Math.exp(-Math.hypot(line[i].x - line[from].x, line[i].y - line[from].y) / 2.5);
    for (const key of ["pressure", "altitude", "ax", "ay"] as const) all[i][key] = mix(all[i][key], all[from][key], keep);
  };
  for (let i = 1; i < all.length; i++) soften(i, i - 1);
  for (let i = all.length - 2; i >= 0; i--) soften(i, i + 1);
  return all;
}

/** Across the way the pencil goes at each point, seen over a short distance. */
function normals(line: readonly OverlayPoint[]) {
  const step = (i: number) => Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y);
  return line.map((_, i) => {
    let a = i, b = i, back = 0, ahead = 0;
    while (a > 0 && back < 2) back += step(a--);
    while (b < line.length - 1 && ahead < 2) ahead += step(++b);
    let dx = line[b].x - line[a].x, dy = line[b].y - line[a].y;
    // It turns back here.
    if (Math.hypot(dx, dy) < .3 * (back + ahead)) { const k = Math.max(1, i); dx = line[k].x - line[k - 1].x; dy = line[k].y - line[k - 1].y; }
    const length = Math.hypot(dx, dy) || 1;
    return [dy / length, -dx / length] as const;
  });
}

const number = (value: number) => String(Math.round(value * 100) / 100);

/**
 * What an oval covers on its way. The outline is made of strips and ovals which all turn the same way:
 * where they lie over each other they add up, and no crossing or sharp turn leaves a hole.
 */
export function ribbon(line: readonly OverlayPoint[], nibs: readonly Nib[]): string {
  let path = "", left: string[] = [], right: string[] = [];
  const across = normals(line), text = (p: OverlayPoint) => number(p.x) + " " + number(p.y);
  const oval = (i: number) => {
    const { long, short, ux, uy } = nibs[i], { x, y } = line[i];
    if (long <= .05) return;
    const arc = `a${number(long)} ${number(short)} ${number(Math.atan2(uy, ux) / DEGREE)} 1 1 `, dx = long * ux, dy = long * uy;
    path += `M${number(x - dx)} ${number(y - dy)}${arc}${number(2 * dx)} ${number(2 * dy)}${arc}${number(-2 * dx)} ${number(-2 * dy)}Z`;
  };
  const close = () => {
    if (left.length > 1) path += `M${left.join("L")}L${right.reverse().join("L")}Z`;
    left = [];
    right = [];
  };
  const sides = (i: number, [nx, ny]: readonly [number, number]) => {
    const e = edge(nibs[i], nx, ny), { x, y } = line[i];
    return [{ x: x + e.x, y: y + e.y }, { x: x - e.x, y: y - e.y }];
  };
  oval(0);
  for (let i = 1; i < line.length; i++) {
    const dx = line[i].x - line[i - 1].x, dy = line[i].y - line[i - 1].y, length = Math.hypot(dx, dy);
    if (nibs[i - 1].long < .05 && nibs[i].long < .05) { if (left.length) { close(); oval(i - 1); } continue; }
    if (!length) continue;
    const from = sides(i - 1, across[i - 1]), to = sides(i, across[i]);
    const bend = across[i - 1][0] * across[i][0] + across[i - 1][1] * across[i][1];
    if (bend > .95 && from.every((a, k) => (to[k].x - a.x) * dx + (to[k].y - a.y) * dy >= 0)) {
      if (!left.length) { left.push(text(from[0])); right.push(text(from[1])); }
      left.push(text(to[0]));
      right.push(text(to[1]));
      continue;
    }
    // A quick bend, or a turn tighter than the line is wide: this step stands alone, and ovals fill the outside of the corner.
    close();
    oval(i - 1);
    const n = [dy / length, -dx / length] as const, a = sides(i - 1, n), b = sides(i, n);
    path += `M${text(a[0])}L${text(b[0])}L${text(b[1])}L${text(a[1])}Z`;
    oval(i);
  }
  close();
  oval(line.length - 1);
  return path;
}

/** A page asks again and again for strokes which have not changed. The points of a finished stroke are never altered. */
function remembered<T>() {
  const known = new WeakMap<readonly OverlayPoint[], { ink: InkStyle; value: T }>();
  return (ink: InkStyle, points: readonly OverlayPoint[], make: () => T): T => {
    const before = known.get(points);
    if (before && before.ink.brush === ink.brush && before.ink.width === ink.width && before.ink.samples === ink.samples) return before.value;
    const value = make();
    known.set(points, { ink, value });
    return value;
  };
}
const knownParts = remembered<InkPart[]>(), knownWidths = remembered<{ across: number[]; full: number[] }>();

export function inkParts(ink: InkStyle, points: readonly OverlayPoint[], opacity = 1): InkPart[] {
  return knownParts(ink, points, () => makeParts(ink, points)).map(part => ({ ...part, opacity: Math.round(part.opacity * opacity * 1000) / 1000 }));
}

/**
 * A band begins and ends flat. A hand trembles on the glass before it sets off and before it lifts, and a line this
 * wide would draw a piece of a circle at each of those turns, so its ends point to where it has really gone.
 */
function band(points: readonly OverlayPoint[], width: number): OverlayPoint[] {
  const first = points[0], last = points[points.length - 1];
  const away = (from: OverlayPoint, reach: number) => (p: OverlayPoint) => Math.hypot(p.x - from.x, p.y - from.y) >= reach;
  const begin = points.findIndex(away(first, width / 2)), end = points.findLastIndex(away(last, width / 2));
  if (begin > 0 && end >= begin) return [first, ...points.slice(begin, end + 1), last];
  return away(first, width * .15)(last) ? [first, last] : [];
}

function makeParts(ink: InkStyle, points: readonly OverlayPoint[]): InkPart[] {
  if (ink.brush === "highlighter" || ink.brush === "tape") {
    const line = band(points, ink.width);
    return line.length ? [{ d: getLineSvgPath(line, "freehand"), opacity: 1, line: { width: ink.width, cap: "butt" } }] : [];
  }
  if (isEven(ink) || points.length < 2) return [{ d: getLineSvgPath([...points], "freehand"), opacity: 1, line: { width: ink.width, cap: "round" } }];
  const line = steady(along(tips(ink, points))), all = line.map(tip => mark(ink, tip));
  const strip = (key: keyof Mark) => ribbon(line, all.map(m => m[key]!));
  if (ink.brush === "fountain") return [{ d: strip("line"), opacity: 1 }];
  const shaded = all.some(m => m.shade!.long);
  // Several pale layers instead of one: where the pencil is pressed they lie over each other and are darker.
  return [
    { d: strip("line"), opacity: .65 },
    { d: strip("core"), opacity: .75 },
    ...(shaded ? [{ d: strip("film"), opacity: .16 }, { d: strip("shade"), opacity: .42, grain: 0 as const },
      { d: strip("pressed"), opacity: .5, grain: 1 as const }] : []),
  ].filter(part => part.d);
}

function widths(ink: InkStyle, points: readonly OverlayPoint[]) {
  if (isEven(ink) || points.length < 2) { const even = points.map(() => ink.width); return { across: even, full: even }; }
  return knownWidths(ink, points, () => {
    const line = tips(ink, points), n = normals(line);
    const all = line.map(tip => { const { line: point, shade } = mark(ink, tip); return shade && shade.long > point.long ? shade : point; });
    return { across: all.map((nib, i) => 2 * edge(nib, ...n[i]).reach), full: all.map(nib => 2 * nib.long) };
  });
}
/** How wide a stroke is at each of its points, across the way it goes: what an eraser touches. */
export const inkWidths = (ink: InkStyle, points: readonly OverlayPoint[]): number[] => widths(ink, points).across;
/** How far it reaches there in any direction: what a frame around it holds. */
export const inkExtent = (ink: InkStyle, points: readonly OverlayPoint[]): number[] => widths(ink, points).full;

/**
 * The tooth of the paper, as two small tiles of specks. They are turned against each other and their sizes have
 * no common measure, so that the repetition does not show.
 */
export const INK_GRAIN = [{ size: 11, turn: 17 }, { size: 13, turn: -38 }].map(({ size, turn }, seed) => {
  let state = 7 + seed * 1013;
  const random = () => (state = state * 48271 % 2147483647) / 2147483647;
  let d = "";
  for (let i = 0; i < size * size * .62; i++) {
    d += `M${number(random() * (size - 1.2))} ${number(random() * (size - 1))}h${number(.5 + random() * .8)}v${number(.45 + random() * .45)}h-${number(.45 + random() * .7)}Z`;
  }
  return { size, turn, d };
});

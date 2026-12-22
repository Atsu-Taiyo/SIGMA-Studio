import type { InkPoint } from "@/features/drawing";
import type { HeldShape, ShapeKind } from "./held-shape";

/**
 * Strokes as a hand draws them, for measuring how well shapes are recognized: the line trembles, corners are round,
 * a closed shape stops short or runs past its start, the speed changes along the way, and the pencil rests at the end.
 * The same seed gives the same strokes. Only tests use this.
 */
type Point = { x: number; y: number };
export interface Drawn {
  name: string;
  /** What it should become. Letters should stay as they are. */
  expected: ShapeKind | "letter";
  points: InkPoint[];
  /** The corners or the ellipse it was meant to be, before the hand changed it. */
  corners?: Point[];
  ellipse?: { cx: number; cy: number; rx: number; ry: number; angle: number };
  size: number;
}

export function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Random = () => number;
const between = (r: Random, a: number, b: number) => a + (b - a) * r();
const pick = <T>(r: Random, all: readonly T[]) => all[Math.floor(r() * all.length)];
const DEGREE = Math.PI / 180;
const rotate = (p: Point, angle: number, c: Point = { x: 0, y: 0 }) => ({
  x: c.x + (p.x - c.x) * Math.cos(angle) - (p.y - c.y) * Math.sin(angle),
  y: c.y + (p.x - c.x) * Math.sin(angle) + (p.y - c.y) * Math.cos(angle),
});

/** Corners rounded off by `radius` as a moving hand rounds them, with dense points between. */
function rounded(given: Point[], closed: boolean, radius: number): Point[] {
  const corners = given.filter((p, i) => !i || Math.hypot(p.x - given[i - 1].x, p.y - given[i - 1].y) > 1e-6);
  const all = closed ? [...corners, corners[0], corners[1]] : corners, path: Point[] = [];
  if (!closed) path.push(corners[0]);
  for (let i = 1; i < all.length - 1; i++) {
    const a = all[i - 1], b = all[i], c = all[i + 1];
    const ab = Math.hypot(b.x - a.x, b.y - a.y), bc = Math.hypot(c.x - b.x, c.y - b.y);
    const cut = Math.min(radius, ab * .4, bc * .4);
    const p = { x: b.x + (a.x - b.x) * cut / ab, y: b.y + (a.y - b.y) * cut / ab }, q = { x: b.x + (c.x - b.x) * cut / bc, y: b.y + (c.y - b.y) * cut / bc };
    for (let k = 0; k <= 8; k++) {
      const t = k / 8;
      path.push({ x: (1 - t) ** 2 * p.x + 2 * (1 - t) * t * b.x + t * t * q.x, y: (1 - t) ** 2 * p.y + 2 * (1 - t) * t * b.y + t * t * q.y });
    }
  }
  if (!closed) path.push(corners[corners.length - 1]);
  else path.push(path[0]);
  return path;
}

function length(path: readonly Point[]) {
  let total = 0;
  for (let i = 1; i < path.length; i++) total += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
  return total;
}
/** The place `s` along the way. Beyond its end a closed way goes round again. */
function walker(path: readonly Point[], closed: boolean) {
  const sums = [0];
  for (let i = 1; i < path.length; i++) sums.push(sums[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
  const total = sums[sums.length - 1];
  return (s: number): Point => {
    if (closed) s = ((s % total) + total) % total; else s = Math.max(0, Math.min(total, s));
    let low = 1, high = path.length - 1;
    while (low < high) { const mid = (low + high) >> 1; if (sums[mid] < s) low = mid + 1; else high = mid; }
    const step = sums[low] - sums[low - 1], t = step ? (s - sums[low - 1]) / step : 0;
    return { x: path[low - 1].x + (path[low].x - path[low - 1].x) * t, y: path[low - 1].y + (path[low].y - path[low - 1].y) * t };
  };
}

export interface Hand {
  /** How much the line wanders, as a part of the size. */
  wander: number;
  /** For closed ways: how far before (negative) or past (positive) the start the pencil stops, as a part of the size. */
  ending: number;
  /** Pixels a second. */
  speed: number;
  /** How long the pencil rests at the end, in points at 240 a second which moved at least .4 px. */
  rest: number;
}
export function someHand(r: Random, closed: boolean): Hand {
  return {
    wander: between(r, .004, .02),
    ending: closed ? between(r, -.15, .18) : 0,
    speed: between(r, 150, 1100),
    rest: Math.floor(between(r, 0, 60)),
  };
}

/** The way drawn by a hand at 240 points a second, from the start of `path`. */
export function draw(r: Random, path: Point[], closed: boolean, size: number, hand: Hand): InkPoint[] {
  const total = length(path), at = walker(path, closed), end = closed ? total + hand.ending * size : total;
  const waves = [1, 2, 3].map(k => ({ amount: size * hand.wander / k, period: between(r, .2, .6) * size / k, phase: between(r, 0, 7) }));
  const pressure = between(r, .2, .7), altitude = between(r, 40, 70) * DEGREE, azimuth = between(r, -3, 3);
  const points: InkPoint[] = [];
  let s = 0, time = between(r, 0, 1000);
  while (s <= end) {
    const p = at(s), q = at(s + 1), d = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    const off = waves.reduce((sum, w) => sum + w.amount * Math.sin(s / w.period + w.phase), 0) + between(r, -.25, .25);
    points.push({ x: p.x - (q.y - p.y) / d * off, y: p.y + (q.x - p.x) / d * off, pressure: pressure + .1 * Math.sin(s / 40), altitude, azimuth, time });
    // Slower at the start, the end and in the middle of corners, as a hand is.
    const part = s / Math.max(1, end), v = hand.speed * (.35 + .65 * Math.sin(Math.PI * Math.min(1, Math.max(0, part)))) * between(r, .8, 1.2);
    s += Math.max(.5, v / 240);
    time += 1000 / 240;
  }
  const last = points[points.length - 1];
  let x = last.x, y = last.y;
  for (let i = 0; i < hand.rest; i++) {
    x = last.x + Math.max(-1.6, Math.min(1.6, x - last.x + between(r, -.6, .6)));
    y = last.y + Math.max(-1.6, Math.min(1.6, y - last.y + between(r, -.6, .6)));
    time += 1000 / 240 * between(r, 1, 4);
    points.push({ ...last, x, y, time });
  }
  return points;
}

/** A random place and size on the page. */
function place(r: Random, corners: Point[], size: number) {
  const ox = between(r, 100, 600), oy = between(r, 100, 900);
  return corners.map(p => ({ x: ox + p.x * size, y: oy + p.y * size }));
}
/** A direction which is level a third of the time, nearly level another third, and anything otherwise. */
function slant(r: Random) {
  const roll = r();
  return roll < .33 ? 0 : roll < .66 ? between(r, -4, 4) * DEGREE + pick(r, [0, Math.PI / 2]) : between(r, 0, Math.PI);
}

function polygon(r: Random, name: string, expected: ShapeKind, unit: Point[]): Drawn {
  const size = between(r, 64, 420), angle = name.startsWith("axis") ? between(r, -3, 3) * DEGREE : slant(r);
  const turned = unit.map(p => rotate(p, angle));
  const xs = turned.map(p => p.x), ys = turned.map(p => p.y), scale = 1 / Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const corners = place(r, turned.map(p => ({ x: p.x * scale, y: p.y * scale })), size);
  // A hand draws a polygon starting at a corner, but it may start along a side as well.
  const first = r() < .7 ? 0 : Math.floor(r() * corners.length);
  const order = [...corners.slice(first), ...corners.slice(0, first)];
  const hand = someHand(r, true);
  const path = rounded(order, true, size * between(r, 0, .09));
  // A start in the middle of a side.
  const shift = r() < .2 ? length(path) * between(r, .02, .1) : 0;
  const around = walker(path, true), whole = length(path);
  const shifted = shift ? Array.from({ length: 400 }, (_, i) => around(shift + i / 399 * whole)) : path;
  return { name, expected, points: draw(r, shifted, true, size, hand), corners, size };
}

export function shapes(seed: number, each: number): Drawn[] {
  const r = random(seed), all: Drawn[] = [];
  for (let n = 0; n < each; n++) {
    // Lines.
    {
      const size = between(r, 40, 420), angle = slant(r), a = { x: between(r, 100, 600), y: between(r, 100, 900) };
      const b = { x: a.x + Math.cos(angle) * size, y: a.y + Math.sin(angle) * size };
      all.push({ name: "line", expected: "line", points: draw(r, [a, b], false, size, { ...someHand(r, false), wander: between(r, .003, .012) }), corners: [a, b], size });
    }
    // Lines with corners: a zigzag, a bend, an angle sign.
    for (;;) {
      const count = 2 + Math.floor(r() * 3), corners: Point[] = [{ x: 0, y: 0 }];
      let angle = slant(r);
      for (let k = 0; k < count; k++) {
        const last = corners[corners.length - 1], step = between(r, .5, 1);
        corners.push({ x: last.x + Math.cos(angle) * step, y: last.y + Math.sin(angle) * step });
        angle += (r() < .5 ? -1 : 1) * between(r, 45, 150) * DEGREE;
      }
      const xs = corners.map(p => p.x), ys = corners.map(p => p.y), scale = 1 / Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
      // One which ends where it began is a closed shape, and is drawn as one below.
      const end = corners[corners.length - 1];
      if (Math.hypot(end.x, end.y) * scale < .4) continue;
      const size = between(r, 70, 420), placed = place(r, corners.map(p => ({ x: p.x * scale, y: p.y * scale })), size);
      all.push({ name: "polyline" + count, expected: "polyline", points: draw(r, rounded(placed, false, size * between(r, 0, .04)), false, size, someHand(r, false)), corners: placed, size });
      break;
    }
    // Triangles: any, right, and standing on a level side.
    {
      const kind = pick(r, ["any", "right", "isosceles"]);
      let unit: Point[];
      if (kind === "right") unit = [{ x: 0, y: 0 }, { x: 0, y: between(r, .5, 1.2) }, { x: between(r, .5, 1.2), y: between(r, .5, 1.2) }].map((p, i, all) => i === 2 ? { x: p.x, y: all[1].y } : p);
      else if (kind === "isosceles") unit = [{ x: 0, y: 1 }, { x: .5, y: 1 - between(r, .5, 1.1) }, { x: 1, y: 1 }];
      else {
        for (;;) {
          unit = [0, 1, 2].map(() => ({ x: r(), y: r() }));
          const angles = unit.map((b, i) => {
            const a = unit[(i + 2) % 3], c = unit[(i + 1) % 3];
            return Math.acos(((a.x - b.x) * (c.x - b.x) + (a.y - b.y) * (c.y - b.y)) / (Math.hypot(a.x - b.x, a.y - b.y) * Math.hypot(c.x - b.x, c.y - b.y)));
          });
          if (Math.min(...angles) > 28 * DEGREE) break;
        }
      }
      all.push(polygon(r, "triangle-" + kind, "triangle", unit));
    }
    // Four sides.
    {
      const kind = pick(r, ["rectangle", "square", "rhombus", "parallelogram", "trapezoid", "any"]);
      const w = between(r, .5, 1), h = between(r, .3, 1), lean = between(r, .2, .45) * pick(r, [-1, 1]);
      const unit = kind === "rectangle" ? [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }]
        : kind === "square" ? [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]
        : kind === "rhombus" ? [{ x: .5, y: 0 }, { x: 1, y: h }, { x: .5, y: 2 * h }, { x: 0, y: h }]
        : kind === "parallelogram" ? [{ x: lean, y: 0 }, { x: lean + w, y: 0 }, { x: w, y: h }, { x: 0, y: h }]
        : kind === "trapezoid" ? [{ x: between(r, .15, .35), y: 0 }, { x: between(r, .65, .85), y: 0 }, { x: 1, y: h }, { x: 0, y: h }]
        : [{ x: between(r, 0, .3), y: between(r, 0, .3) }, { x: between(r, .7, 1), y: between(r, 0, .3) }, { x: between(r, .7, 1), y: between(r, .7, 1) }, { x: between(r, 0, .3), y: between(r, .7, 1) }];
      all.push(polygon(r, (kind === "rectangle" && r() < .5 ? "axis-" : "") + kind, "quadrilateral", r() < .5 ? unit : [...unit].reverse()));
    }
    // Circles and ellipses.
    for (const kind of ["circle", "ellipse"]) {
      const size = between(r, 64, 400), rx = size / 2, ry = kind === "circle" ? rx * between(r, .93, 1) : rx / between(r, 1.3, 3);
      const angle = kind === "circle" ? 0 : slant(r), cx = between(r, 200, 600), cy = between(r, 200, 900), start = between(r, 0, 2 * Math.PI);
      const direction = r() < .5 ? 1 : -1;
      const path = Array.from({ length: 200 }, (_, i) => {
        const t = start + direction * i / 199 * 2 * Math.PI;
        return rotate({ x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) }, angle, { x: cx, y: cy });
      });
      all.push({ name: kind, expected: "ellipse", points: draw(r, path, true, size, someHand(r, true)), ellipse: { cx, cy, rx, ry, angle }, size });
    }
  }
  return all;
}

/**
 * Single strokes of letters, digits and signs which look like shapes, as wide as handwriting is.
 * Each is drawn in a box of one unit and ends with a rest.
 */
const LETTERS: Record<string, { path: Point[]; closed?: boolean; curve?: boolean }> = {
  "0": { path: Array.from({ length: 60 }, (_, i) => ({ x: .5 + .32 * Math.sin(i / 59 * 2 * Math.PI), y: .5 - .5 * Math.cos(i / 59 * 2 * Math.PI) })), closed: true },
  o: { path: Array.from({ length: 60 }, (_, i) => ({ x: .5 + .5 * Math.sin(-i / 59 * 2 * Math.PI), y: .6 - .4 * Math.cos(i / 59 * 2 * Math.PI) })), closed: true },
  O: { path: Array.from({ length: 60 }, (_, i) => ({ x: .5 - .45 * Math.sin(i / 59 * 2 * Math.PI), y: .5 - .5 * Math.cos(i / 59 * 2 * Math.PI) })), closed: true },
  D: { path: [{ x: 0, y: 0 }, { x: 0, y: 1 }, ...Array.from({ length: 30 }, (_, i) => ({ x: .3 * 0 + .65 * Math.sin(i / 29 * Math.PI), y: 1 - i / 29 })), { x: 0, y: 0 }] },
  L: { path: [{ x: 0, y: 0 }, { x: 0, y: 1 }, { x: .7, y: 1 }] },
  V: { path: [{ x: 0, y: 0 }, { x: .4, y: 1 }, { x: .8, y: 0 }] },
  Z: { path: [{ x: 0, y: 0 }, { x: .8, y: 0 }, { x: 0, y: 1 }, { x: .8, y: 1 }] },
  "7": { path: [{ x: 0, y: 0 }, { x: .7, y: 0 }, { x: .25, y: 1 }] },
  "Σ": { path: [{ x: .8, y: 0 }, { x: 0, y: 0 }, { x: .45, y: .5 }, { x: 0, y: 1 }, { x: .8, y: 1 }] },
  "√": { path: [{ x: 0, y: .6 }, { x: .12, y: .5 }, { x: .3, y: 1 }, { x: .5, y: 0 }, { x: 1.1, y: 0 }] },
  "A": { path: [{ x: 0, y: 1 }, { x: .4, y: 0 }, { x: .8, y: 1 }] },
  "△": { path: [{ x: .5, y: 0 }, { x: 1, y: .9 }, { x: 0, y: .9 }, { x: .5, y: 0 }] },
  "kanji-mouth": { path: [{ x: 0, y: 0 }, { x: .9, y: 0 }, { x: .9, y: .9 }, { x: 0, y: .9 }] },
  "ㄱ": { path: [{ x: 0, y: 0 }, { x: .8, y: 0 }, { x: .8, y: 1 }] },
  "N": { path: [{ x: 0, y: 1 }, { x: 0, y: 0 }, { x: .7, y: 1 }, { x: .7, y: 0 }] },
  "M": { path: [{ x: 0, y: 1 }, { x: .1, y: 0 }, { x: .45, y: .7 }, { x: .8, y: 0 }, { x: .9, y: 1 }] },
  "W": { path: [{ x: 0, y: 0 }, { x: .25, y: 1 }, { x: .5, y: .3 }, { x: .75, y: 1 }, { x: 1, y: 0 }] },
  "2": { path: [...Array.from({ length: 20 }, (_, i) => ({ x: .4 - .4 * Math.cos(i / 19 * Math.PI * 1.1), y: .3 - .3 * Math.sin(i / 19 * Math.PI * 1.1) })), { x: 0, y: 1 }, { x: .8, y: 1 }] },
  "4": { path: [{ x: .6, y: 0 }, { x: 0, y: .7 }, { x: .9, y: .7 }] },
  "<": { path: [{ x: .8, y: 0 }, { x: 0, y: .5 }, { x: .8, y: 1 }] },
  "ɑ": { path: [...Array.from({ length: 40 }, (_, i) => ({ x: .4 + .4 * Math.cos(Math.PI * .1 + i / 39 * 2 * Math.PI), y: .5 - .4 * Math.sin(Math.PI * .1 + i / 39 * 2 * Math.PI) })), { x: .8, y: 1 }] },
};

/** Letters `millimetres` high. The page has 96 points to the inch. */
export function letters(seed: number, each: number, millimetres: [number, number]): Drawn[] {
  const r = random(seed), all: Drawn[] = [];
  for (let n = 0; n < each; n++) for (const [name, { path, closed }] of Object.entries(LETTERS)) {
    const size = between(r, ...millimetres) * 96 / 25.4, angle = between(r, -12, 12) * DEGREE;
    const placed = place(r, path.map(p => rotate(p, angle)), size);
    const hand = { ...someHand(r, !!closed), rest: Math.floor(between(r, 5, 60)) };
    all.push({ name, expected: "letter", points: draw(r, closed ? placed : rounded(placed, false, size * .05), !!closed, size, hand), size });
  }
  return all;
}

/** Whether a stroke became what it was meant to be, and close to where it was meant to be. */
export function judge(drawn: Drawn, shape: HeldShape | undefined): boolean {
  if (drawn.expected === "letter") return !shape;
  if (!shape || shape.kind !== drawn.expected) return false;
  const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) < drawn.size * .12;
  if (drawn.ellipse) {
    const e = shape.ellipse!, t = drawn.ellipse;
    return near({ x: e.cx, y: e.cy }, { x: t.cx, y: t.cy })
      && Math.abs(Math.max(e.rx, e.ry) / Math.max(t.rx, t.ry) - 1) < .15 && Math.abs(Math.min(e.rx, e.ry) / Math.min(t.rx, t.ry) - 1) < .2;
  }
  // People's drawings are judged by kind only: what they meant is not known more closely.
  const truth = drawn.corners;
  if (!truth) return true;
  if (truth.length !== shape.corners.length) return false;
  if (drawn.expected === "line" || drawn.expected === "polyline") return truth.every((p, i) => near(p, shape.corners[i]));
  return truth.every(p => shape.corners.some(q => near(p, q)));
}

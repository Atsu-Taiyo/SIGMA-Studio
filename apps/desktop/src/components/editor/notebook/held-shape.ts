import type { InkStyle } from "@/features/document";
import type { InkPoint } from "@/features/drawing";

/**
 * Resting the pencil at the end of a stroke makes the stroke the shape it was meant to be: a line, a line with corners,
 * a triangle, a four-sided figure or an ellipse. Nothing in here knows the page, so that it can be measured alone.
 */

/** How long the pencil rests before a line becomes straight. The iPad app uses the same numbers. */
export const HOLD_MS = 450;
/** Other shapes wait longer: a letter may end with a short rest, and it should stay a letter. */
export const SHAPE_HOLD_MS = 650;
export const HOLD_MOVE_PX = 3;
/**
 * A resting pencil is not still: the hand trembles and creeps. It rests while its places stay this many millimetres of
 * the glass from the newest one (js-draw takes 11 points of the screen, about 2 mm).
 */
export const STILL_MM = 2;
/** Millimetres of the glass in a point of the screen of an iPad (132 points an inch). */
const MM_PER_POINT = 25.4 / 132;
/** Without the zoom, smaller strokes are letters: 15 mm on the page, which is larger than handwriting in a notebook. */
export const MIN_SHAPE_PX = 57;
/**
 * Handwriting has its size on the glass, whatever the zoom. Where the zoom is known, shapes are told from letters by
 * their size there: from 12 mm, and a round from 8 mm, as a small o is rarely held still.
 */
export const MIN_SHAPE_MM = 12, MIN_ROUND_MM = 8;
/** A line shorter than this on the glass is a stroke of a letter which rests, as 一 or the bar of a 7 while the hand thinks. */
export const MIN_LINE_MM = 8;

type Point = { x: number; y: number };
export type ShapeKind = "line" | "polyline" | "triangle" | "quadrilateral" | "ellipse";
interface Ellipse { cx: number; cy: number; rx: number; ry: number; angle: number }
export interface HeldShape {
  kind: ShapeKind;
  /** The ends and corners in order. A closed shape does not repeat its first corner. */
  corners: Point[];
  ellipse?: Ellipse;
  /** Where the pencil was when the shape appeared. Moving it from there changes the size. */
  grip: Point;
  /** One even line, held as the stroke was held on average. */
  pen: Omit<InkPoint, "x" | "y">;
}

const DEGREE = Math.PI / 180;
const SAMPLES = 128;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** The trembling of a resting hand is not part of the way. */
function settled(points: readonly InkPoint[]): Point[] {
  const last = points[points.length - 1];
  let end = points.length - 1;
  while (end > 0 && distance(points[end - 1], last) <= HOLD_MOVE_PX + 1) end--;
  const kept: Point[] = [];
  for (const p of points.slice(0, end + 1)) if (!kept.length || distance(kept[kept.length - 1], p) > .2) kept.push({ x: p.x, y: p.y });
  return kept;
}

function pathLength(points: readonly Point[]) {
  let length = 0;
  for (let i = 1; i < points.length; i++) length += distance(points[i - 1], points[i]);
  return length;
}

/** The same way with points at even distances, so that a slow part of the stroke does not count more. */
function resample(points: readonly Point[], count: number): Point[] {
  const step = pathLength(points) / (count - 1), result = [points[0]];
  let carried = 0;
  for (let i = 1; i < points.length && result.length < count; i++) {
    let from = points[i - 1];
    const to = points[i];
    let left = distance(from, to);
    while (carried + left >= step && result.length < count) {
      const t = (step - carried) / left;
      from = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
      result.push(from);
      left = distance(from, to);
      carried = 0;
    }
    carried += left;
  }
  while (result.length < count) result.push(points[points.length - 1]);
  return result;
}

function bounds(points: readonly Point[]) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const p of points) { left = Math.min(left, p.x); right = Math.max(right, p.x); top = Math.min(top, p.y); bottom = Math.max(bottom, p.y); }
  return { width: right - left, height: bottom - top };
}

function toSegment(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** The corners of a way which bends only at a few places (Ramer–Douglas–Peucker). */
function simplify(points: readonly Point[], tolerance: number, from = 0, to = points.length - 1, found: number[] = [from]): number[] {
  let far = -1, most = tolerance;
  for (let i = from + 1; i < to; i++) {
    const d = toSegment(points[i], points[from], points[to]);
    if (d > most) { most = d; far = i; }
  }
  if (far >= 0) { simplify(points, tolerance, from, far, found); simplify(points, tolerance, far, to, found); }
  else found.push(to);
  return found;
}

const turn = (a: Point, b: Point, c: Point) => {
  const one = Math.atan2(b.y - a.y, b.x - a.x), two = Math.atan2(c.y - b.y, c.x - b.x);
  return Math.abs(Math.atan2(Math.sin(two - one), Math.cos(two - one)));
};

/** Places where the way hardly bends are not corners, nor two corners close together. */
function realCorners(points: readonly Point[], corners: number[], closed: boolean, size: number) {
  const result = [...corners];
  for (;;) {
    const n = result.length, first = closed ? 0 : 1, last = closed ? n : n - 1;
    if (n <= (closed ? 3 : 2)) return result;
    let weakest = -1, least = Infinity;
    for (let k = first; k < last; k++) {
      const a = points[result[(k + n - 1) % n]], b = points[result[k]], c = points[result[(k + 1) % n]];
      const bend = turn(a, b, c), short = Math.min(distance(a, b), distance(b, c)) < size * .18;
      const weight = short ? bend / 3 : bend;
      if (weight < least) { least = weight; weakest = k; }
    }
    if (least > 28 * DEGREE) return result;
    result.splice(weakest, 1);
  }
}

interface Side { at: Point; angle: number }
/** The straight line through the middle of a side. Its ends bend into the next side and are left out. */
function fitSide(points: readonly Point[], from: number, to: number): Side {
  const all: Point[] = [];
  const count = to - from, skip = Math.floor(count * .18);
  for (let i = from + skip; i <= to - skip; i++) all.push(points[i % points.length]);
  if (all.length < 2) { const a = points[from % points.length], b = points[to % points.length]; return { at: a, angle: Math.atan2(b.y - a.y, b.x - a.x) }; }
  const cx = all.reduce((s, p) => s + p.x, 0) / all.length, cy = all.reduce((s, p) => s + p.y, 0) / all.length;
  let xx = 0, xy = 0, yy = 0;
  for (const p of all) { xx += (p.x - cx) ** 2; xy += (p.x - cx) * (p.y - cy); yy += (p.y - cy) ** 2; }
  let angle = Math.atan2(2 * xy, xx - yy) / 2;
  // The way the pencil went along the side.
  const a = all[0], b = all[all.length - 1];
  if (Math.cos(angle) * (b.x - a.x) + Math.sin(angle) * (b.y - a.y) < 0) angle += Math.PI;
  return { at: { x: cx, y: cy }, angle };
}

function meet(one: Side, two: Side): Point | undefined {
  const ux = Math.cos(one.angle), uy = Math.sin(one.angle), vx = Math.cos(two.angle), vy = Math.sin(two.angle);
  const cross = ux * vy - uy * vx;
  if (Math.abs(cross) < Math.sin(12 * DEGREE)) return;
  const s = ((two.at.x - one.at.x) * vy - (two.at.y - one.at.y) * vx) / cross;
  return { x: one.at.x + s * ux, y: one.at.y + s * uy };
}
const along = (side: Side, p: Point): Point => {
  const ux = Math.cos(side.angle), uy = Math.sin(side.angle), s = (p.x - side.at.x) * ux + (p.y - side.at.y) * uy;
  return { x: side.at.x + s * ux, y: side.at.y + s * uy };
};

/** The difference between two directions of lines, from 0 to 90 degrees. */
const apart = (a: number, b: number) => {
  const d = Math.abs(((a - b) % Math.PI + Math.PI) % Math.PI);
  return Math.min(d, Math.PI - d);
};
/** `angle` turned by the least amount to lie on `to` or across it. */
const onto = (angle: number, to: number, step: number) => to + Math.round((angle - to) / step) * step;
const AXIS = 6 * DEGREE, SQUARE = 7 * DEGREE, PARALLEL = 6 * DEGREE;

/** Nearly level, upright, square or parallel sides are made exactly so. Clearly sloping ones keep their slope. */
function straighten(sides: Side[], closed: boolean) {
  const fixed = sides.map(side => {
    const near = onto(side.angle, 0, Math.PI / 2);
    if (Math.abs(side.angle - near) >= AXIS) return false;
    side.angle = near;
    return true;
  });
  // A side is turned once at most, so that making one corner square does not undo another.
  const turned = [...fixed], n = sides.length;
  if (closed && n === 4) {
    for (const [i, j] of [[0, 2], [1, 3]]) {
      if (apart(sides[i].angle, sides[j].angle) >= PARALLEL || (fixed[i] && fixed[j])) continue;
      if (!fixed[i] && !fixed[j]) sides[i].angle += (onto(sides[i].angle, sides[j].angle, Math.PI) - sides[i].angle) / 2;
      const lead = fixed[j] ? j : i, other = lead === i ? j : i;
      sides[other].angle = onto(sides[other].angle, sides[lead].angle, Math.PI);
      turned[i] = turned[j] = true;
    }
  }
  for (let k = closed ? 0 : 1; k < n; k++) {
    const i = (k + n - 1) % n, j = k;
    if (Math.abs(apart(sides[i].angle, sides[j].angle) - Math.PI / 2) >= SQUARE) continue;
    if (fixed[i] !== fixed[j]) {
      const lead = fixed[i] ? i : j, other = lead === i ? j : i;
      if (turned[other]) continue;
      sides[other].angle = onto(sides[other].angle, sides[lead].angle, Math.PI / 2);
      fixed[other] = turned[other] = true;
    } else if (!turned[i] && !turned[j]) {
      const shift = (onto(sides[j].angle, sides[i].angle, Math.PI / 2) - sides[j].angle) / 2;
      sides[i].angle -= shift;
      sides[j].angle += shift;
      turned[i] = turned[j] = true;
    }
  }
}

/** A four-sided figure whose sides are nearly as long as each other's opposite and square becomes a rectangle, maybe a square. */
function rectangle(corners: Point[], sides: Side[]): Point[] | undefined {
  const square = corners.every((c, i) => {
    const a = sides[(i + 3) % 4], b = sides[i];
    return Math.abs(apart(a.angle, b.angle) - Math.PI / 2) < SQUARE;
  });
  if (!square) return;
  // One direction for all four sides, from the way the longer sides lie.
  const turns = sides.map(s => ((s.angle % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2));
  const weights = sides.map((_, i) => distance(corners[i], corners[(i + 1) % 4]));
  let sx = 0, sy = 0;
  turns.forEach((t, i) => { sx += Math.cos(t * 4) * weights[i]; sy += Math.sin(t * 4) * weights[i]; });
  let angle = Math.atan2(sy, sx) / 4;
  if (Math.abs(onto(angle, 0, Math.PI / 2) - angle) < AXIS) angle = onto(angle, 0, Math.PI / 2);
  const ux = Math.cos(angle), uy = Math.sin(angle);
  const cx = corners.reduce((s, p) => s + p.x, 0) / 4, cy = corners.reduce((s, p) => s + p.y, 0) / 4;
  const local = corners.map(p => ({ u: (p.x - cx) * ux + (p.y - cy) * uy, v: -(p.x - cx) * uy + (p.y - cy) * ux }));
  let half = { u: local.reduce((s, p) => s + Math.abs(p.u), 0) / 4, v: local.reduce((s, p) => s + Math.abs(p.v), 0) / 4 };
  if (Math.abs(half.u - half.v) < .1 * Math.max(half.u, half.v)) half = { u: (half.u + half.v) / 2, v: (half.u + half.v) / 2 };
  return local.map(p => {
    const u = Math.sign(p.u) * half.u, v = Math.sign(p.v) * half.v;
    return { x: cx + u * ux - v * uy, y: cy + u * uy + v * ux };
  });
}

/** The ellipse with the same area and spread as the figure inside the way. */
function ellipseOf(points: readonly Point[]): Ellipse | undefined {
  let area = 0, cx = 0, cy = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[i], b = points[(i + 1) % n], cross = a.x * b.y - b.x * a.y;
    area += cross; cx += (a.x + b.x) * cross; cy += (a.y + b.y) * cross;
  }
  area /= 2;
  if (Math.abs(area) < 1) return;
  cx /= 6 * area; cy /= 6 * area;
  let xx = 0, xy = 0, yy = 0;
  for (let i = 0; i < n; i++) {
    const a = { x: points[i].x - cx, y: points[i].y - cy }, b = { x: points[(i + 1) % n].x - cx, y: points[(i + 1) % n].y - cy };
    const cross = a.x * b.y - b.x * a.y;
    xx += (a.x * a.x + a.x * b.x + b.x * b.x) * cross;
    yy += (a.y * a.y + a.y * b.y + b.y * b.y) * cross;
    xy += (a.x * b.y + 2 * a.x * a.y + 2 * b.x * b.y + b.x * a.y) * cross;
  }
  xx /= 12 * area; yy /= 12 * area; xy /= 24 * area;
  const mean = (xx + yy) / 2, spread = Math.hypot((xx - yy) / 2, xy);
  if (mean - spread <= 0) return;
  return { cx, cy, rx: 2 * Math.sqrt(mean + spread), ry: 2 * Math.sqrt(mean - spread), angle: Math.atan2(2 * xy, xx - yy) / 2 };
}
/**
 * The ellipse through the points by least squares on x² + bxy + cy² + dx + ey + f = 0. Unlike the area, it needs no
 * closed way: an arc of most of the round is enough.
 */
function conicOf(points: readonly Point[]): Ellipse | undefined {
  const n = points.length, cx = points.reduce((s, p) => s + p.x, 0) / n, cy = points.reduce((s, p) => s + p.y, 0) / n;
  const m = Array.from({ length: 5 }, () => new Array<number>(6).fill(0));
  for (const p of points) {
    const x = p.x - cx, y = p.y - cy, row = [x * y, y * y, x, y, 1], rhs = -x * x;
    for (let i = 0; i < 5; i++) { for (let j = 0; j < 5; j++) m[i][j] += row[i] * row[j]; m[i][5] += row[i] * rhs; }
  }
  for (let i = 0; i < 5; i++) {
    let best = i;
    for (let k = i + 1; k < 5; k++) if (Math.abs(m[k][i]) > Math.abs(m[best][i])) best = k;
    [m[i], m[best]] = [m[best], m[i]];
    if (Math.abs(m[i][i]) < 1e-12) return;
    for (let k = 0; k < 5; k++) if (k !== i) { const f = m[k][i] / m[i][i]; for (let j = i; j < 6; j++) m[k][j] -= f * m[i][j]; }
  }
  const [b, c, d, e, f] = m.map((row, i) => row[5] / row[i]), a = 1;
  if (b * b - 4 * a * c >= 0) return;
  const det = 4 * a * c - b * b, x0 = (b * e - 2 * c * d) / det, y0 = (b * d - 2 * a * e) / det;
  const value = a * x0 * x0 + b * x0 * y0 + c * y0 * y0 + d * x0 + e * y0 + f;
  const angle = Math.atan2(b, a - c) / 2, cos = Math.cos(angle), sin = Math.sin(angle);
  const along = a * cos * cos + b * cos * sin + c * sin * sin, across = a * sin * sin - b * cos * sin + c * cos * cos;
  if (value >= 0 || along <= 0 || across <= 0) return;
  return { cx: x0 + cx, cy: y0 + cy, rx: Math.sqrt(-value / along), ry: Math.sqrt(-value / across), angle };
}
function offEllipse({ cx, cy, rx, ry, angle }: Ellipse, p: Point) {
  const dx = p.x - cx, dy = p.y - cy, u = dx * Math.cos(angle) + dy * Math.sin(angle), v = -dx * Math.sin(angle) + dy * Math.cos(angle);
  const k = Math.hypot(u / rx, v / ry) || 1e-9;
  return Math.abs(1 - 1 / k) * Math.hypot(u, v);
}
/** Nearly round is round, and a nearly level ellipse is level. */
function tidyEllipse(e: Ellipse): Ellipse {
  if (Math.min(e.rx, e.ry) / Math.max(e.rx, e.ry) > .88) { const r = (e.rx + e.ry) / 2; return { ...e, rx: r, ry: r, angle: 0 }; }
  const near = onto(e.angle, 0, Math.PI / 2);
  if (Math.abs(near - e.angle) < 8 * DEGREE) return { ...e, angle: near };
  return e;
}

function polylineError(points: readonly Point[], corners: readonly Point[], closed: boolean) {
  const ring = closed ? [...corners, corners[0]] : corners;
  let sum = 0, most = 0;
  for (const p of points) {
    let near = Infinity;
    for (let i = 1; i < ring.length; i++) near = Math.min(near, toSegment(p, ring[i - 1], ring[i]));
    sum += near; most = Math.max(most, near);
  }
  return { mean: sum / points.length, most };
}

/** Each side must be straight: a bow is part of a curve, not a side. */
function straightSides(points: readonly Point[], at: number[], corners: readonly Point[], closed: boolean, size: number) {
  const n = at.length, sides = closed ? n : n - 1;
  for (let k = 0; k < sides; k++) {
    const from = at[k], to = closed && k === n - 1 ? at[0] + points.length : at[k + 1];
    const a = corners[k], b = corners[(k + 1) % corners.length], length = distance(a, b);
    if (length < size * .1) return false;
    // A hand wavers to both sides of a side. A part of a curve bows to one side only.
    let most = 0, bow = 0, count = 0;
    const skip = Math.floor((to - from) * .2), ux = (b.x - a.x) / (length || 1), uy = (b.y - a.y) / (length || 1);
    for (let i = from + skip; i <= to - skip; i++) {
      const p = points[i % points.length];
      most = Math.max(most, toSegment(p, a, b));
      bow += (p.x - a.x) * uy - (p.y - a.y) * ux;
      count++;
    }
    if (most > Math.max(2, .075 * length + .02 * size) || Math.abs(bow / Math.max(1, count)) > .035 * length + 1) return false;
  }
  return true;
}

/**
 * A hand rounds a corner a little. Where the way passes the corner further off than a round of a quarter of the
 * shorter side would, it was a curve.
 */
function sharp(way: readonly Point[], a: Point, corner: Point, b: Point) {
  let near = Infinity;
  for (const p of way) near = Math.min(near, distance(p, corner));
  const inside = Math.PI - turn(a, corner, b), round = .25 * Math.min(distance(a, corner), distance(corner, b));
  return near <= 2.5 + round * (1 / Math.sin(inside / 2) - 1);
}

/** The two ends of a closed way, cut where it meets itself: a gap is closed, and the part drawn past the start is dropped. */
function closing(points: readonly Point[], size: number): Point[] | undefined {
  const n = points.length, step = pathLength(points) / (n - 1);
  // Of the places where the ends come together, the one which leaves least of the stroke away.
  let best = Infinity, from = 0, to = n - 1;
  for (let i = 0; i < n * .12; i++) for (let j = Math.ceil(n * .88); j < n; j++) {
    const d = distance(points[i], points[j]);
    // A round shape left open by up to 15 % of its way is closed too, as in Excalidraw. A C is open wider.
    if (d > Math.max(size * .28, step * (n - 1) * .15)) continue;
    const cost = d + .15 * step * (i + n - 1 - j);
    if (cost < best) { best = cost; from = i; to = j; }
  }
  if (best === Infinity) return;
  const ring = points.slice(from, to + 1);
  return pathLength(ring) > size * 1.7 ? ring : undefined;
}

/** A letter which ends with a rest stays a letter. A marker may bend more, as it is drawn along text. */
function asLine(kept: readonly Point[], end: Point, brush: InkStyle["brush"], least = 24): Point[] | undefined {
  const a = kept[0];
  let length = 0, last = a;
  for (const p of kept) {
    const step = distance(p, last);
    if (step < HOLD_MOVE_PX) continue;
    length += step;
    last = p;
  }
  length += distance(end, last);
  const direct = distance(end, a);
  if (direct < least || direct / length <= (brush === "highlighter" || brush === "tape" ? .6 : .92)) return;
  return levelLine(a, end);
}
/** Almost level or upright lines become exactly level or upright, as an underline should be. */
function levelLine(start: Point, end: Point): Point[] {
  const dx = Math.abs(end.x - start.x), dy = Math.abs(end.y - start.y);
  const to = { x: end.x, y: end.y };
  if (dy < dx * .07) to.y = start.y;
  else if (dx < dy * .07) to.x = start.x;
  return [{ x: start.x, y: start.y }, to];
}

function penOf(points: readonly InkPoint[]): HeldShape["pen"] {
  const pressure = points.reduce((sum, p) => sum + (p.pressure ?? .5), 0) / points.length;
  const held = points.filter(p => p.altitude !== undefined && p.azimuth !== undefined);
  if (!held.length) return { pressure };
  const altitude = held.reduce((s, p) => s + p.altitude!, 0) / held.length;
  const azimuth = Math.atan2(held.reduce((s, p) => s + Math.sin(p.azimuth!), 0), held.reduce((s, p) => s + Math.cos(p.azimuth!), 0));
  return { pressure, altitude, azimuth };
}

/** The shape a stroke which has come to rest was meant to be, or nothing when it is writing. */
export function recognizeShape(points: readonly InkPoint[], brush: InkStyle["brush"], scale?: number): HeldShape | undefined {
  if (points.length < 2) return;
  const grip = { x: points[points.length - 1].x, y: points[points.length - 1].y }, pen = penOf(points);
  const kept = settled(points);
  const onGlass = (mm: number) => scale ? mm / MM_PER_POINT / scale : MIN_SHAPE_PX;
  const line = (): HeldShape | undefined => {
    const corners = asLine(kept, grip, brush, scale ? Math.max(24, onGlass(MIN_LINE_MM)) : 24);
    return corners && { kind: "line", corners, grip, pen };
  };
  if (brush === "tape" || kept.length < 3) return line();
  const { width, height } = bounds(kept), size = Math.max(width, height);
  const small = size < onGlass(MIN_SHAPE_MM);
  if (small && size < onGlass(MIN_ROUND_MM)) return line();
  const way = resample(kept, SAMPLES);
  const ring = closing(way, size);
  if (small) {
    const round = ring && closedShape(resample(ring, SAMPLES), size, grip, pen);
    return round && round.kind === "ellipse" ? round : line();
  }
  // A clear corner makes two lines, even where the whole is nearly straight.
  // Ends which happen to come close do not make a line with corners a closed shape.
  return (ring && closedShape(resample(ring, SAMPLES), size, grip, pen)) || openShape(way, size, grip, pen) || line();
}

function openShape(way: Point[], size: number, grip: Point, pen: HeldShape["pen"]): HeldShape | undefined {
  const at = realCorners(way, simplify(way, Math.max(2.5, size * .045)), false, size);
  if (at.length < 3 || at.length > 13) return;
  const sides = at.slice(1).map((to, k) => fitSide(way, at[k], to));
  straighten(sides, false);
  const corners: Point[] = [along(sides[0], way[0])];
  for (let k = 1; k < sides.length; k++) {
    const corner = meet(sides[k - 1], sides[k]);
    if (!corner) return;
    corners.push(corner);
  }
  corners.push(along(sides[sides.length - 1], way[way.length - 1]));
  if (!straightSides(way, at, corners, false, size)) return;
  // Each corner must really turn, and be a corner: a wave bends as much, but round.
  for (let k = 1; k < corners.length - 1; k++) {
    if (turn(corners[k - 1], corners[k], corners[k + 1]) < 25 * DEGREE || !sharp(way, corners[k - 1], corners[k], corners[k + 1])) return;
  }
  const error = polylineError(way, corners, false);
  if (error.mean > size * .035 || error.most > size * .12) return;
  return { kind: "polyline", corners, grip, pen };
}

function closedShape(ring: Point[], size: number, grip: Point, pen: HeldShape["pen"]): HeldShape | undefined {
  const centre = ring.reduce((s, p) => ({ x: s.x + p.x / ring.length, y: s.y + p.y / ring.length }), { x: 0, y: 0 });
  // Begin at the place farthest from the middle, which is a corner when there are corners.
  let start = 0;
  ring.forEach((p, i) => { if (distance(p, centre) > distance(ring[start], centre)) start = i; });
  const turned = [...ring.slice(start), ...ring.slice(0, start)];
  const loop = [...turned, turned[0]];
  const at = realCorners(loop, simplify(loop, Math.max(2.5, size * .05)).slice(0, -1), true, size);
  let polygon: { corners: Point[]; error: number } | undefined;
  if (at.length === 3 || at.length === 4) {
    const sides = at.map((from, k) => fitSide(turned, from, k === at.length - 1 ? at[0] + turned.length : at[k + 1]));
    straighten(sides, true);
    let corners = sides.map((side, k) => meet(sides[(k + sides.length - 1) % sides.length], side));
    if (corners.every(Boolean)) {
      corners = (at.length === 4 && rectangle(corners as Point[], sides)) || corners;
      const found = corners as Point[];
      const error = polylineError(turned, found, true);
      if (straightSides(turned, at, found, true, size) && error.mean < size * .04 && error.most < size * .14) polygon = { corners: found, error: error.mean };
    }
  }
  let ellipse: { shape: Ellipse; error: number } | undefined;
  for (const fitted of [ellipseOf(turned), conicOf(turned)]) {
    if (!fitted || Math.max(fitted.rx, fitted.ry) > size) continue;
    let sum = 0, most = 0;
    for (const p of turned) { const d = offEllipse(fitted, p); sum += d; most = Math.max(most, d); }
    const round = Math.sqrt(fitted.rx * fitted.ry), error = sum / turned.length;
    if (error < round * .085 && most < round * .3 && Math.min(fitted.rx, fitted.ry) > size * .08 && (!ellipse || error < ellipse.error)) ellipse = { shape: fitted, error };
  }
  if (polygon && (!ellipse || polygon.error <= ellipse.error)) {
    return { kind: polygon.corners.length === 3 ? "triangle" : "quadrilateral", corners: polygon.corners, grip, pen };
  }
  if (ellipse) return { kind: "ellipse", corners: [], ellipse: tidyEllipse(ellipse.shape), grip, pen };
}

/** The shape grown or shrunk by moving the pencil. Lines and lines with corners take their end to the pencil. */
export function resizeShape(shape: HeldShape, to: Point): HeldShape {
  if (shape.kind === "line") return { ...shape, corners: levelLine(shape.corners[0], to) };
  if (shape.kind === "polyline") {
    const corners = [...shape.corners.slice(0, -1), { x: to.x, y: to.y }];
    const before = corners[corners.length - 2], dx = Math.abs(to.x - before.x), dy = Math.abs(to.y - before.y);
    if (dy < dx * Math.tan(AXIS)) corners[corners.length - 1].y = before.y;
    else if (dx < dy * Math.tan(AXIS)) corners[corners.length - 1].x = before.x;
    return { ...shape, corners };
  }
  const centre = shape.ellipse ? { x: shape.ellipse.cx, y: shape.ellipse.cy }
    : shape.corners.reduce((s, p) => ({ x: s.x + p.x / shape.corners.length, y: s.y + p.y / shape.corners.length }), { x: 0, y: 0 });
  const scale = Math.max(.1, distance(centre, to) / (distance(centre, shape.grip) || 1));
  const grow = (p: Point) => ({ x: centre.x + (p.x - centre.x) * scale, y: centre.y + (p.y - centre.y) * scale });
  return {
    ...shape,
    corners: shape.corners.map(grow),
    ellipse: shape.ellipse && { ...shape.ellipse, rx: shape.ellipse.rx * scale, ry: shape.ellipse.ry * scale },
    grip: { x: to.x, y: to.y },
  };
}

/**
 * The points the stroke is drawn through. The page draws ink as curves between the middles of its steps,
 * so a corner is given twice to stay sharp.
 */
export function shapePoints(shape: HeldShape): InkPoint[] {
  const { pen } = shape;
  const put = (p: Point): InkPoint => ({ x: p.x, y: p.y, ...pen });
  if (shape.ellipse) {
    const { cx, cy, rx, ry, angle } = shape.ellipse, count = Math.max(24, Math.min(96, Math.ceil(Math.PI * (rx + ry) / 6)));
    // It begins and ends at the place nearest to where the stroke ended, so that the joint lies under the pencil.
    const start = Math.atan2(-(shape.grip.x - cx) * Math.sin(angle) + (shape.grip.y - cy) * Math.cos(angle),
      ((shape.grip.x - cx) * Math.cos(angle) + (shape.grip.y - cy) * Math.sin(angle)) * ry / rx);
    return Array.from({ length: count + 1 }, (_, i) => {
      const t = start + i / count * 2 * Math.PI, u = rx * Math.cos(t), v = ry * Math.sin(t);
      return put({ x: cx + u * Math.cos(angle) - v * Math.sin(angle), y: cy + u * Math.sin(angle) + v * Math.cos(angle) });
    });
  }
  const closed = shape.kind === "triangle" || shape.kind === "quadrilateral";
  const corners = closed ? [...shape.corners, shape.corners[0]] : shape.corners;
  return corners.flatMap((p, i) => i === 0 || i === corners.length - 1 ? [put(p)] : [put(p), put(p)]);
}

/** How long the pencil has to rest for this shape. */
export const holdFor = (shape: HeldShape) => shape.kind === "line" ? HOLD_MS : SHAPE_HOLD_MS;

/**
 * Since when the pencil has rested: the time from which all its places lie within `STILL_MM` of the newest one.
 * `scale` is the points of the screen in one of the page.
 */
export class Stillness {
  private recent: (Point & { time: number })[] = [];
  since = -Infinity;
  constructor(private readonly mm: number, private readonly scale: number) {}
  /** Takes the newest points and tells whether the pencil moved, so that the time of rest starts anew. */
  add(points: readonly (Point & { time?: number })[]): boolean {
    const reach = this.mm / MM_PER_POINT / this.scale, before = this.since;
    for (const p of points) {
      const time = p.time ?? 0;
      this.recent.push({ x: p.x, y: p.y, time });
      let first = this.recent.length - 1;
      while (first > 0 && distance(this.recent[first - 1], p) <= reach) first--;
      if (first > 0) this.recent.splice(0, first);
      this.since = this.recent[0].time;
    }
    return this.since !== before;
  }
}

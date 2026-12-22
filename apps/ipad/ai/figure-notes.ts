import { z } from "zod";
import type { OverlayShape } from "@/features/document";

/**
 * What a figure of a problem carries besides its lines: the names of its vertices, the lengths and angles that are
 * known, a right-angle mark; for a circle or a sector its centre, radius and central angle. The desktop's
 * insert_shape makes one shape a call and has no field for them, so SIGMA AI on the iPad gives them with the
 * figure, and they are made here as parts of their own (text, a mark, an arc), each editable on the note, and put
 * where they cross no line and no other note.
 */
export const FigureNotesSchema = {
  vertexLabels: z.array(z.string().max(12)).max(24).optional()
    .describe("kind:\"polyline\" (closed) の頂点の名前。points と同じ順 (例 [\"A\",\"B\",\"C\"])。"),
  sideLabels: z.array(z.string().max(40).nullable()).max(24).optional()
    .describe("辺の長さ。i 番目は points[i] から次の点 (最後は最初の点) への辺。分かっている長さだけ書き、ほかは null (例 [\"3cm\",\"4cm\",null])。"),
  angleLabels: z.array(z.string().max(24).nullable()).max(24).optional()
    .describe("頂点の角。points と同じ順で、分かっている角だけ書き、ほかは null (例 [null,\"90°\",null])。90° は直角の印になります。"),
  centerLabel: z.string().max(12).optional().describe("kind:\"circle\"・\"sector\" の中心の名前 (例 \"O\")。"),
  radiusLabel: z.string().max(40).optional().describe("kind:\"circle\"・\"sector\" の半径 (例 \"2cm\")。"),
  angleLabel: z.string().max(24).optional().describe("kind:\"sector\" の中心角 (例 \"90°\")。"),
};
export type FigureNotes = { [K in keyof typeof FigureNotesSchema]?: z.infer<typeof FigureNotesSchema[K]> };
export const FIGURE_NOTE_KEYS = Object.keys(FigureNotesSchema) as (keyof FigureNotes)[];

export type Pt = { x: number; y: number };
export type Box = { x: number; y: number; w: number; h: number };
type Seg = [Pt, Pt];

/** A note's words, as TeX: "3cm" → 3\,\mathrm{cm}, "60°" → 60^\circ, a point's name upright. */
export function noteTex(text: string): string {
  const value = text.trim();
  if (/^[A-Z][A-Z']{0,3}$|^[A-Z]_?\d$/.test(value)) return `\\mathrm{${value.replace(/_?(\d)$/, "_$1")}}`;
  const unit = /^(-?[\d.]+|\\frac\{\d+\}\{\d+\}|\\sqrt\{\d+\}|\d*\\sqrt\{\d+\})\s*(cm|mm|m)$/.exec(value);
  if (unit) return `${unit[1]}\\,\\mathrm{${unit[2]}}`;
  return value.replace(/°|度$/g, "^\\circ").replace(/\^\\circ\^\\circ/, "^\\circ");
}
const isRight = (tex: string) => /^90\s*\^\\circ$/.test(tex) || /^\\frac\{\\pi\}\{2\}$/.test(tex);

const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Pt, b: Pt, k = 1): Pt => ({ x: a.x + b.x * k, y: a.y + b.y * k });
const unit = (a: Pt): Pt => { const l = Math.hypot(a.x, a.y) || 1; return { x: a.x / l, y: a.y / l }; };
const turn = (a: Pt, deg: number): Pt => { const r = deg * Math.PI / 180; return { x: a.x * Math.cos(r) - a.y * Math.sin(r), y: a.x * Math.sin(r) + a.y * Math.cos(r) }; };
/** How far the centre of a box of `size` must be from a point for the box to clear it, going along `dir`. */
const reach = (dir: Pt, size: { w: number; h: number }) => Math.abs(dir.x) * size.w / 2 + Math.abs(dir.y) * size.h / 2;

/** The absolute vertices of a closed polyline (its first point is its position, the others are relative to it). */
export function polygonOf(shape: OverlayShape): Pt[] | null {
  const props = shape.props as { kind?: string; points?: Pt[]; closed?: boolean };
  if (shape.type !== "line" || props.kind !== "polyline" || !props.closed || !props.points || props.points.length < 3) return null;
  return props.points.map(p => ({ x: shape.x + p.x, y: shape.y + p.y }));
}
/** The centre and radius of a circle (an ellipse with equal sides) or a sector (an arc), and the sector's angles. */
export function roundOf(shape: OverlayShape): { c: Pt; r: number; start?: number; end?: number } | null {
  const props = shape.props as { geo?: string; w?: number; h?: number; r?: number; startAngle?: number; endAngle?: number };
  if (shape.type === "geo" && props.geo === "ellipse" && props.w && props.h && Math.abs(props.w - props.h) < .5)
    return { c: { x: shape.x + props.w / 2, y: shape.y + props.h / 2 }, r: props.w / 2 };
  if (shape.type === "arc" && props.r) return { c: { x: shape.x + props.r, y: shape.y + props.r }, r: props.r, start: props.startAngle, end: props.endAngle };
  return null;
}

/** A part to make for a note: a text label (placed later, once its size is known), a mark of lines, or an arc. */
export type NotePart =
  | { kind: "text"; tex: string; candidates: (size: { w: number; h: number }) => Pt[] }
  | { kind: "lines"; points: Pt[]; closed?: boolean; fill?: boolean }
  | { kind: "arc"; c: Pt; r: number; start: number; end: number };
export interface NotePlan { parts: NotePart[]; segments: Seg[]; readings: string[]; shown: string[] }

const ANGLE_R = 16, MARK = 10, GAP = 5;

function arcSegments(c: Pt, r: number, start: number, end: number, steps = 24): Seg[] {
  const points = Array.from({ length: steps + 1 }, (_, i) => { const a = start + (end - start) * i / steps; return { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) }; });
  return points.slice(1).map((p, i) => [points[i], p]);
}
/** The clockwise sweep (screen coordinates) from one direction to another that is less than half a turn. */
function interior(u: Pt, v: Pt): { start: number; end: number } {
  let start = Math.atan2(u.y, u.x), end = Math.atan2(v.y, v.x);
  let sweep = ((end - start) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
  if (sweep > Math.PI) { [start, end] = [end, start]; sweep = 2 * Math.PI - sweep; }
  return { start, end: start + sweep };
}

/** Labels around a vertex, going out along `out` and then a little to either side. */
function around(p: Pt, out: Pt) {
  return (size: { w: number; h: number }) => [0, 25, -25, 50, -50, 80, -80].flatMap(deg => [GAP, GAP + 5, GAP + 12].map(d => {
    const dir = turn(out, deg);
    return add(p, dir, d + reach(dir, size));
  }));
}

export function planNotes(shape: OverlayShape, notes: FigureNotes): NotePlan {
  const plan: NotePlan = { parts: [], segments: [], readings: [], shown: [] };
  const polygon = polygonOf(shape);
  if (polygon) {
    const n = polygon.length, c = polygon.reduce((s, p) => add(s, p, 1 / n), { x: 0, y: 0 });
    polygon.forEach((p, i) => plan.segments.push([p, polygon[(i + 1) % n]]));
    const names = (notes.vertexLabels ?? []).slice(0, n).map(name => name?.trim() ?? "");
    // Read as a problem gives them: the sides, then the angles.
    const angleReadings: string[] = [];
    polygon.forEach((p, i) => {
      const u = unit(sub(polygon[(i + n - 1) % n], p)), v = unit(sub(polygon[(i + 1) % n], p));
      const bisector = add(u, v);
      const inward = Math.hypot(bisector.x, bisector.y) > 1e-6 ? unit(bisector) : unit(sub(c, p));
      const out = { x: -inward.x, y: -inward.y };
      if (names[i]) {
        const tex = noteTex(names[i]);
        plan.parts.push({ kind: "text", tex, candidates: around(p, out) });
        plan.shown.push(tex);
      }
      const angle = notes.angleLabels?.[i];
      if (angle) {
        const tex = noteTex(angle);
        const at = names[i] ? `\\angle ${noteTex(names[i])}` : "";
        angleReadings.push(at ? `${at}=${tex}` : tex);
        plan.shown.push(tex);
        if (isRight(tex)) {
          const mark = [add(p, u, MARK), add(add(p, u, MARK), v, MARK), add(p, v, MARK)];
          plan.parts.push({ kind: "lines", points: mark });
          plan.segments.push([mark[0], mark[1]], [mark[1], mark[2]]);
        } else {
          const { start, end } = interior(u, v);
          plan.parts.push({ kind: "arc", c: p, r: ANGLE_R, start, end });
          plan.segments.push(...arcSegments(p, ANGLE_R, start, end));
          plan.parts.push({ kind: "text", tex, candidates: size => [0, 4, 8, 14, 22, 32, 44].map(d => add(p, inward, ANGLE_R + GAP + d + reach(inward, size))) });
        }
      }
    });
    polygon.forEach((p, i) => {
      const side = notes.sideLabels?.[i];
      if (!side) return;
      const q = polygon[(i + 1) % n], m = add(p, sub(q, p), .5), along = unit(sub(q, p));
      let normal = { x: -along.y, y: along.x };
      if ((m.x - c.x) * normal.x + (m.y - c.y) * normal.y < 0) normal = { x: -normal.x, y: -normal.y };
      const tex = noteTex(side);
      plan.parts.push({ kind: "text", tex, candidates: size => [0, .15, -.15, .3, -.3].flatMap(shift => [GAP, GAP + 5, GAP + 12].map(d =>
        add(add(m, sub(q, p), shift), normal, d + reach(normal, size)))) });
      plan.readings.push(names[i] && names[(i + 1) % n] ? `\\mathrm{${names[i]}${names[(i + 1) % n]}}=${tex}` : tex);
      plan.shown.push(tex);
    });
    plan.readings.push(...angleReadings);
    return plan;
  }
  const round = roundOf(shape);
  if (!round) return plan;
  const { c, r } = round;
  const sector = round.start !== undefined && round.end !== undefined;
  plan.segments.push(...(sector ? arcSegments(c, r, round.start!, round.end!, 48) : arcSegments(c, r, 0, 2 * Math.PI, 64)));
  const first = sector ? { x: Math.cos(round.start!), y: Math.sin(round.start!) } : { x: Math.cos(-Math.PI / 6), y: Math.sin(-Math.PI / 6) };
  const last = sector ? { x: Math.cos(round.end!), y: Math.sin(round.end!) } : first;
  if (sector) plan.segments.push([c, add(c, first, r)], [c, add(c, last, r)]);
  const middle = sector ? unit(add(first, last)) : { x: -first.x, y: -first.y };
  if (notes.centerLabel) {
    const tex = noteTex(notes.centerLabel);
    if (!sector) plan.parts.push({ kind: "lines", points: [{ x: c.x - 1.5, y: c.y - 1.5 }, { x: c.x + 1.5, y: c.y - 1.5 }, { x: c.x + 1.5, y: c.y + 1.5 }, { x: c.x - 1.5, y: c.y + 1.5 }], closed: true, fill: true });
    plan.parts.push({ kind: "text", tex, candidates: around(c, { x: -middle.x, y: -middle.y }) });
    plan.shown.push(tex);
  }
  if (notes.radiusLabel) {
    const tex = noteTex(notes.radiusLabel), end = add(c, first, r);
    if (!sector) { plan.parts.push({ kind: "lines", points: [c, end] }); plan.segments.push([c, end]); }
    let normal = { x: first.y, y: -first.x };
    if (normal.x * middle.x + normal.y * middle.y > 0) normal = { x: -normal.x, y: -normal.y };
    const m = add(c, first, r / 2);
    plan.parts.push({ kind: "text", tex, candidates: size => [0, .2, -.2].flatMap(shift => [GAP, GAP + 5, GAP + 12].map(d => add(add(m, first, r * shift), normal, d + reach(normal, size)))) });
    plan.readings.push(`r=${tex}`);
    plan.shown.push(tex);
  }
  if (sector && notes.angleLabel) {
    const tex = noteTex(notes.angleLabel);
    if (isRight(tex)) {
      const mark = [add(c, first, MARK), add(add(c, first, MARK), last, MARK), add(c, last, MARK)];
      plan.parts.push({ kind: "lines", points: mark });
      plan.segments.push([mark[0], mark[1]], [mark[1], mark[2]]);
    } else {
      plan.parts.push({ kind: "arc", c, r: ANGLE_R, start: round.start!, end: round.end! });
      plan.segments.push(...arcSegments(c, ANGLE_R, round.start!, round.end!));
      plan.parts.push({ kind: "text", tex, candidates: size => [0, 4, 8, 14, 22].map(d => add(c, middle, ANGLE_R + GAP + d + reach(middle, size))) });
    }
    plan.readings.push(`\\theta=${tex}`);
    plan.shown.push(tex);
  }
  return plan;
}

function crosses(box: Box, [a, b]: Seg): boolean {
  const inside = (p: Pt) => p.x > box.x && p.x < box.x + box.w && p.y > box.y && p.y < box.y + box.h;
  if (inside(a) || inside(b)) return true;
  // Liang–Barsky: does the segment meet the box?
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - box.x], [dx, box.x + box.w - a.x], [-dy, a.y - box.y], [dy, box.y + box.h - a.y]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
}
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The first place for a label of `size` that crosses no line and no label already placed (or the first, if none is free). */
export function placeLabel(size: { w: number; h: number }, candidates: Pt[], segments: Seg[], placed: Box[], pad = 2): Box {
  const boxes = candidates.map(c => ({ x: c.x - size.w / 2, y: c.y - size.h / 2, w: size.w, h: size.h }));
  const free = boxes.find(box => {
    const grown = { x: box.x - pad, y: box.y - pad, w: box.w + 2 * pad, h: box.h + 2 * pad };
    return !segments.some(segment => crosses(grown, segment)) && !placed.some(other => overlaps(grown, other));
  });
  return free ?? boxes[0];
}

/** Whether a box crosses any of the lines: for the checks of what was placed. */
export const boxCrosses = (box: Box, segments: Seg[]) => segments.some(segment => crosses(box, segment));

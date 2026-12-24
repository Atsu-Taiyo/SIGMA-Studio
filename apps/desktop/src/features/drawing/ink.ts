import type { InkStyle, OverlayLineShape, OverlayPoint, OverlayShape } from "@/features/document";
import { inkExtent, inkWidths } from "./ink-look";

export interface InkPoint extends OverlayPoint {
  pressure?: number;
  altitude?: number;
  azimuth?: number;
  time?: number;
  /** Apple Pencil Pro: the roll about the pencil's axis (`UITouch.rollAngle`, radians). */
  roll?: number;
}
/**
 * 編集面で描く手書きの線 (保存しない)。保存される線 (`InkLine`、model/ink.ts) を lib/notebook-ink.ts が
 * 広げたもの。`x`,`y` が最初の点、`points` はそこからの差。`props.ink.pin` が無ければ文書の座標のまま (`free`)。
 */
export type InkLine = OverlayLineShape & { props: { ink: InkStyle } };
export function isInk(shape: OverlayShape): shape is InkLine {
  return shape.type === "line" && shape.props.kind === "freehand" && !!shape.props.ink;
}
/** Handwriting nobody gave an arrow head, a sketched line or a filling: those are drawn like any other line. */
export function isPlainInk(shape: OverlayShape): shape is InkLine {
  if (!isInk(shape)) return false;
  const { arrowheadStart, arrowheadEnd, roughness, closed } = shape.props;
  return !roughness && !closed && [arrowheadStart, arrowheadEnd].every(head => !head || head === "none");
}
export function isTape(shape: OverlayShape): boolean {
  return isInk(shape) && shape.props.ink.brush === "tape";
}

export function containsPoint(polygon: OverlayPoint[], point: OverlayPoint): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a.y > point.y) !== (b.y > point.y)
        && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function inkPoint(shape: InkLine, p: OverlayPoint): OverlayPoint {
  return { x: shape.x + p.x, y: shape.y + p.y };
}

export function distanceToSegment(p: OverlayPoint, a: OverlayPoint, b: OverlayPoint): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x-a.x)*dx + (p.y-a.y)*dy) / (dx*dx + dy*dy || 1)));
  return Math.hypot(p.x - a.x - t*dx, p.y - a.y - t*dy);
}

/** How far a point is from the edge of a stroke. On the stroke it is zero. */
export function distanceToInk(shape: InkLine, point: OverlayPoint): number {
  const local = { x: point.x - shape.x, y: point.y - shape.y };
  const { points, ink } = shape.props, widths = inkWidths(ink, points);
  let nearest = Infinity;
  for (let i = 0; i < points.length; i++) {
    const before = Math.max(0, i-1);
    nearest = Math.min(nearest, distanceToSegment(local, points[before], points[i]) - Math.max(widths[before], widths[i]) / 2);
  }
  return Math.max(0, nearest);
}

export function hitsInk(shape: InkLine, point: OverlayPoint, radius = 0): boolean {
  return distanceToInk(shape, point) <= radius;
}

/** From angle `a` towards `b` (radians) the short way round. */
export function lerpAngle(a: number, b: number, t: number): number {
  let delta = (b - a) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return a + delta * t;
}

type Gap = [from: number, to: number];
/**
 * Leave out parts of a stroke. `gaps` tells which parts of the way from one point to the next go, from 0 to 1 and in order.
 * The pieces keep the old local origin and pin, so that they move together after a text edit.
 */
function leaveOut(shape: InkLine, newId: () => string, gaps: (a: OverlayPoint, b: OverlayPoint, i: number, length: number) => Gap[]): InkLine[] {
  const { points, ink } = shape.props, pieces: InkLine[] = [];
  let run: OverlayPoint[] = [], samples: number[] = [], roll: number[] = [];
  const end = () => {
    if (run.length > 1) pieces.push({ ...shape, id: pieces.length ? newId() : shape.id,
      props: { ...shape.props, points: run, ink: { ...ink, ...(ink.samples ? { samples } : {}), ...(ink.roll ? { roll } : {}) } } });
    run = [];
    samples = [];
    roll = [];
  };
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1], b = points[i], dx = b.x-a.x, dy = b.y-a.y, length = Math.hypot(dx, dy);
    if (length === 0) continue;
    const append = (u: number) => {
      run.push({ x: a.x + u*dx, y: a.y + u*dy });
      // The azimuth (third of four) and the roll turn the short way round.
      if (ink.samples) for (let c=0; c<4; c++) {
        const k = 4*(i-1)+c;
        samples.push(c === 2 ? lerpAngle(ink.samples[k], ink.samples[k+4], u) : ink.samples[k]*(1-u) + ink.samples[k+4]*u);
      }
      if (ink.roll) roll.push(lerpAngle(ink.roll[i-1], ink.roll[i], u));
    };
    let at = 0;
    for (const [from, to] of [...gaps(a, b, i, length), [1, 1] as Gap]) {
      const stop = Math.min(1, from);
      if (stop > at) { if (!run.length) append(at); append(stop); }
      if (to > from) end();
      at = Math.max(at, to);
    }
  }
  end();
  return pieces;
}

/**
 * Cut the way of an eraser disk out of a stroke, including sparse two-point lines.
 * What disappears is as long as the disk is wide where it crosses the stroke, however wide the stroke itself is.
 */
export function clipInk(shape: InkLine, point: OverlayPoint, radius: number, whole: boolean, newId: () => string): InkLine[] {
  if (!hitsInk(shape, point, radius)) return [shape];
  if (whole || shape.props.points.length === 1) return [];
  const { points, ink } = shape.props, widths = inkWidths(ink, points);
  const cx = point.x - shape.x, cy = point.y - shape.y;
  const round = ink.brush !== "highlighter" && ink.brush !== "tape";
  return leaveOut(shape, newId, (a, b, i, length) => {
    const dx = b.x-a.x, dy = b.y-a.y, t = ((cx-a.x)*dx + (cy-a.y)*dy) / (length*length);
    const half = Math.max(widths[i-1], widths[i]) / 2;
    // How far the disk stays outside the edge of the stroke. Beside it only a part of the disk touches.
    const outside = Math.max(0, Math.abs((cx-a.x)*dy - (cy-a.y)*dx) / length - half);
    const reach = outside >= radius ? 0 : (Math.sqrt(radius*radius - outside*outside) + (round ? half : 0)) / length;
    return reach && t+reach > 0 && t-reach < 1 ? [[Math.max(0, t-reach), Math.min(1, t+reach)]] : [];
  });
}

/** Cut what is hidden out of a stroke, looking at places `step` apart. */
export function cutInk(shape: InkLine, hides: (p: OverlayPoint) => boolean, step: number, newId: () => string): InkLine[] {
  return leaveOut(shape, newId, (a, b, _i, length) => {
    const parts = Math.max(1, Math.ceil(length / step)), gaps: Gap[] = [];
    for (let k = 0; k < parts; k++) {
      const t = (k + .5) / parts;
      if (!hides(inkPoint(shape, { x: a.x + (b.x-a.x)*t, y: a.y + (b.y-a.y)*t }))) continue;
      const last = gaps[gaps.length - 1];
      if (last && last[1] === k / parts) last[1] = (k + 1) / parts; else gaps.push([k / parts, (k + 1) / parts]);
    }
    return gaps;
  });
}

export interface InkGeometry {
  text(blockId: string, offset: number): OverlayPoint | undefined;
  formula(id: string): { x: number; y: number; w: number; h: number } | undefined;
  figure(id: string): { x: number; y: number; w: number; h: number } | undefined;
  sheet(id: string, leaf: number): OverlayPoint | undefined;
}

/** Layout owns the geometry. Lost targets keep the concrete fallback and never jump to another copy. */
export function resolveInk(shape: InkLine, geometry: InkGeometry): InkLine {
  const pin = shape.props.ink.pin;
  if (!pin || pin.type === "free") return shape;
  let x: number, y: number;
  if (pin.type === "text" || pin.type === "sheet") {
    const origin = pin.type === "text" ? geometry.text(pin.blockId, pin.offset) : geometry.sheet(pin.sectionId, pin.leaf);
    if (!origin) return shape;
    x = pin.type === "text" && pin.edge ? pin.dx : origin.x + pin.dx;
    y = origin.y + pin.dy;
  } else {
    const box = pin.type === "formula" ? geometry.formula(pin.mathInlineId) : geometry.figure(pin.shapeId);
    if (!box) return shape;
    x = box.x + box.w * pin.rx;
    y = box.y + box.h * pin.ry;
  }
  return Math.abs(x - shape.x) < 0.01 && Math.abs(y - shape.y) < 0.01 ? shape : { ...shape, x, y };
}

export function strokeBounds(strokes: InkLine[]) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const s of strokes) {
    const widths = inkExtent(s.props.ink, s.props.points);
    s.props.points.forEach((p, i) => {
      const r = widths[i] / 2;
      left = Math.min(left, s.x+p.x-r);
      top = Math.min(top, s.y+p.y-r);
      right = Math.max(right, s.x+p.x+r);
      bottom = Math.max(bottom, s.y+p.y+r);
    });
  }
  return { left, top, width: right-left, height: bottom-top };
}

/** `strokeBounds` of strokes which are being turned. How far each point reaches is asked once, and not at every angle. */
export function turnedStrokeBounds(strokes: readonly InkLine[]) {
  const points = new Float64Array(strokes.reduce((sum, s) => sum + s.props.points.length, 0) * 3);
  let next = 0;
  for (const s of strokes) {
    const widths = inkExtent(s.props.ink, s.props.points);
    s.props.points.forEach((p, i) => { points[next++] = s.x + p.x; points[next++] = s.y + p.y; points[next++] = widths[i] / 2; });
  }
  return (middle: OverlayPoint, angle: number) => {
    const cos = Math.cos(angle), sin = Math.sin(angle);
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (let i = 0; i < points.length; i += 3) {
      const dx = points[i] - middle.x, dy = points[i + 1] - middle.y, r = points[i + 2];
      const x = middle.x + dx * cos - dy * sin, y = middle.y + dx * sin + dy * cos;
      left = Math.min(left, x - r); top = Math.min(top, y - r); right = Math.max(right, x + r); bottom = Math.max(bottom, y + r);
    }
    return { left, top, width: right - left, height: bottom - top };
  };
}

export function scaleInk(shape:InkLine, factor:number, origin:OverlayPoint):InkLine {
  const width=Math.min(256,shape.props.ink.width*factor);
  return {...shape,x:origin.x+(shape.x-origin.x)*factor,y:origin.y+(shape.y-origin.y)*factor,
    props:{...shape.props,strokeScale:width/5,ink:{...shape.props.ink,width},
      points:shape.props.points.map(p=>({x:p.x*factor,y:p.y*factor}))}};
}

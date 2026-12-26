import type { InkStyle, OverlayLineShape, OverlayPoint, OverlayShape } from "@/features/document";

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
  let nearest = Infinity;
  for (let i = 0; i < shape.props.points.length; i++) {
    const p = shape.props.points[i];
    nearest = Math.min(nearest, distanceToSegment(local, shape.props.points[i-1] ?? p, p));
  }
  return Math.max(0, nearest - shape.props.ink.width / 2);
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

/** Clip each segment against an eraser disk, including sparse two-point lines. */
export function clipInk(shape: InkLine, point: OverlayPoint, radius: number, whole: boolean, newId: () => string): InkLine[] {
  if (!hitsInk(shape, point, radius)) return [shape];
  if (whole || shape.props.points.length === 1) return [];
  const { points, ink } = shape.props;
  const cx = point.x - shape.x, cy = point.y - shape.y, r = radius + ink.width / 2;
  const pieces: InkLine[] = [];
  let run: OverlayPoint[] = [], samples: number[] = [], roll: number[] = [];
  function end() {
    if (run.length > 1) {
      // Keep the old local origin and pin. Both fragments translate together after a text edit.
      pieces.push({ ...shape, id: pieces.length ? newId() : shape.id,
        props: { ...shape.props, points: run, ink: { ...ink, ...(ink.samples ? { samples } : {}), ...(ink.roll ? { roll } : {}) } } });
    }
    run = [];
    samples = [];
    roll = [];
  }
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1], b = points[i], dx = b.x-a.x, dy = b.y-a.y;
    const length2 = dx*dx + dy*dy;
    if (length2 === 0) continue;
    const t = ((cx-a.x)*dx + (cy-a.y)*dy) / length2;
    const half2 = (r*r - (a.x+t*dx-cx)**2 - (a.y+t*dy-cy)**2) / length2;
    const cuts = half2 <= 0 ? [0, 1] : [0, t-Math.sqrt(half2), t+Math.sqrt(half2), 1].filter(v => v >= 0 && v <= 1);
    const append = (u: number) => {
      run.push({ x: a.x + u*dx, y: a.y + u*dy });
      // The azimuth (third of four) and the roll turn the short way round.
      if (ink.samples) for (let c=0; c<4; c++) {
        const k = 4*(i-1)+c;
        samples.push(c === 2 ? lerpAngle(ink.samples[k], ink.samples[k+4], u) : ink.samples[k]*(1-u) + ink.samples[k+4]*u);
      }
      if (ink.roll) roll.push(lerpAngle(ink.roll[i-1], ink.roll[i], u));
    };
    for (let j=1; j<cuts.length; j++) {
      const left = cuts[j-1], right = cuts[j], mid = (left + right) / 2;
      if (left === right) continue;
      if (Math.hypot(a.x+mid*dx-cx, a.y+mid*dy-cy) < r) end();
      else { if (!run.length) append(left); append(right); }
    }
  }
  end();
  return pieces;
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
  for (const s of strokes) for (const p of s.props.points) {
    const r = s.props.ink.width / 2;
    left = Math.min(left, s.x+p.x-r);
    top = Math.min(top, s.y+p.y-r);
    right = Math.max(right, s.x+p.x+r);
    bottom = Math.max(bottom, s.y+p.y+r);
  }
  return { left, top, width: right-left, height: bottom-top };
}

export function scaleInk(shape:InkLine, factor:number, origin:OverlayPoint):InkLine {
  const width=Math.min(256,shape.props.ink.width*factor);
  return {...shape,x:origin.x+(shape.x-origin.x)*factor,y:origin.y+(shape.y-origin.y)*factor,
    props:{...shape.props,strokeScale:width/5,ink:{...shape.props.ink,width},
      points:shape.props.points.map(p=>({x:p.x*factor,y:p.y*factor}))}};
}

/** A single filled outline avoids darker seams where translucent strokes overlap themselves. */
export function nibOutline(ink:InkStyle, points:OverlayPoint[]) {
  const samples=ink.samples;
  if (!samples || (ink.brush!=="pencil" && ink.brush!=="fountain") || points.length<2) return;
  const sides:string[][]=[[],[]];
  for (let i=0;i<points.length;i++) {
    const p=points[i],a=points[i-1] ?? p,b=points[i+1] ?? p;
    const angle = Math.atan2(b.y-a.y,b.x-a.x);
    const pressure=Math.min(1,Math.max(0,samples[i*4]));
    const tilt=Math.cos(samples[i*4+1]), azimuth=samples[i*4+2];
    const aspect=ink.brush==="fountain" ? .65+.35*Math.abs(Math.sin(angle-azimuth)) : 1+.6*tilt;
    const r=ink.width*(.14+.56*pressure)*aspect;
    const nx=Math.sin(angle)*r,ny=Math.cos(angle)*r;
    sides[0].push((p.x-nx).toFixed(2)+","+(p.y+ny).toFixed(2));
    sides[1].push((p.x+nx).toFixed(2)+","+(p.y-ny).toFixed(2));
  }
  return "M"+sides[0].concat(sides[1].reverse()).join("L")+"Z";
}

import rough from "roughjs";
import type { OverlayGeoShape, OverlayPoint, OverlayShape } from "@/features/document";
import { getGeoPolygonPoints } from "@/features/drawing/polygon-points";

const generator = rough.generator();

// Use local coordinates and a fresh, nonzero seed. Rough.js mutates its options' randomizer.
function options(id: string, level: number, dashed = false) {
  let seed = 17;
  for (const ch of id) seed = (Math.imul(seed, 31) + ch.charCodeAt(0)) & 0x7fffffff;
  return { seed: seed || 1, roughness: level === 1 ? 1.2 : 1.55, disableMultiStroke: level !== 2, preserveVertices: dashed || level !== 2 };
}

// Rough.js interleaves the two passes edge by edge. Rejoin each pass so
// dashes continue around corners and both fills share the stroke boundary.
// One SVG path composites the ink once, including at crossings.
function outline(drawable: ReturnType<typeof generator.path>, closed: boolean, overshoot = false) {
  const set = drawable.sets[0];
  if (!set?.ops.length) return undefined;
  const count = drawable.options.disableMultiStroke ? 1 : 2;
  const curves = set.ops.filter(op => op.op === "bcurveTo");
  const paths: string[] = [];
  for (let pass = 0; pass < count; pass++) {
    const start = set.ops[pass * 2];
    if (!start) continue;
    const edges = curves.filter((_, i) => i % count === pass);
    if (closed && edges.length) edges[edges.length - 1].data.splice(4, 2, ...start.data);
    paths.push(generator.opsToPath({ ...set, ops: [start, ...edges] }, 3) + (closed ? " Z" : ""));
    if (pass && overshoot) {
      for (const { data: [, , cx, cy, x, y] } of edges) {
        const scale = Math.min(0.18, 3 / Math.max(1, Math.hypot(x - cx, y - cy)));
        paths.push(`M${x} ${y} l${(x-cx)*scale} ${(y-cy)*scale}`);
      }
    }
  }
  return paths.join(" ");
}

function ellipse(drawable: ReturnType<typeof generator.ellipse>) {
  const set = drawable.sets[0];
  const starts = set.ops.flatMap((op, i) => op.op === "move" ? [i] : []);
  return starts.map((index, i) => {
    // Drop the intentional overlap, then mirror the outgoing handle at the seam.
    const ops = set.ops.slice(index, (starts[i+1] ?? set.ops.length) - 1);
    const [x, y] = ops[0].data;
    const [cx, cy] = ops[1].data;
    ops[ops.length - 1].data.splice(2, 4, 2*x-cx, 2*y-cy, x, y);
    return generator.opsToPath({ ...set, ops }, 3) + " Z";
  }).join(" ");
}

type LineShape = Extract<OverlayShape, { type: "line" | "arrow" }>;

export function sketchArrowhead(shape: LineShape | undefined, endpoint: string, points: readonly OverlayPoint[]) {
  if (!shape?.props.roughness || (shape.type === "line" && (shape.props.kind ?? "polyline") !== "polyline")) return;
  const opts = options(shape.id + endpoint, shape.props.roughness);
  return outline(generator.linearPath(points.map(p => [p.x, p.y]), { ...opts, maxRandomnessOffset: 0.32 }), false);
}

export function sketchLine(shape: Extract<OverlayShape, { type: "line" | "arrow" }>, points: OverlayPoint[], closed = false) {
  if (!shape.props.roughness || points.length < 2 ||
    (shape.type === "line" && (shape.props.kind ?? "polyline") !== "polyline")) return;
  const vertices: [number, number][] = points.map(p => [p.x, p.y]);
  if (closed) vertices.push(vertices[0]);
  return outline(generator.linearPath(vertices, { ...options(shape.id, shape.props.roughness, shape.props.dash !== "solid"), bowing: shape.props.roughness === 1 ? 2.5 : 1.25 }), closed);
}

export function styledGeoPath(shape: OverlayGeoShape) {
  const { geo, w, h, radius, roundedDiamond, roughness } = shape.props;
  if (!roughness && !(geo === "diamond" && roundedDiamond)) return;
  const opts = options(shape.id, roughness ?? 0, shape.props.dash !== "solid");
  if (geo === "ellipse") {
    return ellipse(generator.ellipse(w/2, h/2, w, h, { ...opts, curveFitting: 1, roughness: roughness === 1 ? 0.65 : 1.25 }));
  }
  if (geo === "prism" || geo === "sphere" || geo === "pyramid") return;
  const x = Math.max(2, w - 1), y = Math.max(2, h - 1);
  let path: string;
  if (geo === "rectangle") {
    const r = Math.max(0, Math.min(radius ?? 0, (x - 1) / 2, (y - 1) / 2));
    if (!r) return outline(generator.rectangle(1, 1, x - 1, y - 1, opts), true, shape.props.dash === "solid");
    path = `M${1+r} 1 H${x-r} Q${x} 1 ${x} ${1+r} V${y-r} Q${x} ${y} ${x-r} ${y} H${1+r} Q1 ${y} 1 ${y-r} V${1+r} Q1 1 ${1+r} 1 Z`;
  } else if (geo === "diamond" && roundedDiamond) {
    const a = w / 2, b = h / 2;
    const fraction = Math.min(0.4, 12 / Math.hypot(a - 1, b - 1));
    const dx = (a - 1) * fraction, dy = (b - 1) * fraction;
    path = `M${a+dx} ${1+dy} L${x-dx} ${b-dy} Q${x} ${b} ${x-dx} ${b+dy} L${a+dx} ${y-dy} Q${a} ${y} ${a-dx} ${y-dy} L${1+dx} ${b+dy} Q1 ${b} ${1+dx} ${b-dy} L${a-dx} ${1+dy} Q${a} 1 ${a+dx} ${1+dy} Z`;
  } else {
    const { apexX, headLengthRatio, shaftRatio, polygonSides } = shape.props;
    path = "M" + getGeoPolygonPoints(geo, w, h, apexX, headLengthRatio, shaftRatio, polygonSides) + " Z";
  }
  if (!roughness) return path;
  // A rounded path is already back at its start: "Z" would add a zero-length edge, drawn as a hook at the seam.
  const rounded = path.includes("Q");
  return outline(generator.path(rounded ? path.replace(/ Z$/, "") : path, opts), true, !rounded && shape.props.dash === "solid");
}

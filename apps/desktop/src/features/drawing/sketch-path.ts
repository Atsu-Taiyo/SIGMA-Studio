import rough from "roughjs";
import type { OverlayGeoShape, OverlayPoint, OverlayShape } from "@/features/document";
import { getGeoPolygonPoints } from "./polygon-points";

const generator = rough.generator();

// Use local coordinates and a fresh, nonzero seed. Rough.js mutates its options' randomizer.
function options(id: string, level: number) {
  let seed = 17;
  for (const ch of id) seed = (Math.imul(seed, 31) + ch.charCodeAt(0)) & 0x7fffffff;
  return { seed: seed || 1, roughness: level === 1 ? 1.2 : 2.6, disableMultiStroke: true, preserveVertices: true };
}

function outline(drawable: ReturnType<typeof generator.path>, closed: boolean) {
  const set = drawable.sets[0];
  if (!set?.ops.length) return undefined;
  // Each edge starts with a move. Keep a single contour for fills, dashes and endpoint markers.
  const ops = set.ops.filter((op, i) => !i || op.op !== "move");
  return generator.opsToPath({ ...set, ops }, 3) + (closed ? " Z" : "");
}

export function sketchLine(shape: Extract<OverlayShape, { type: "line" | "arrow" }>, points: OverlayPoint[], closed = false) {
  if (!shape.props.roughness || points.length < 2 ||
    (shape.type === "line" && (shape.props.kind ?? "polyline") !== "polyline")) return;
  const vertices: [number, number][] = points.map(p => [p.x, p.y]);
  if (closed) vertices.push(vertices[0]);
  return outline(generator.linearPath(vertices, { ...options(shape.id, shape.props.roughness), bowing: 2.5 }), closed);
}

export function styledGeoPath(shape: OverlayGeoShape) {
  const { geo, w, h, radius, roundedDiamond, roughness } = shape.props;
  if (!roughness && !(geo === "diamond" && roundedDiamond)) return;
  const opts = options(shape.id, roughness ?? 0);
  if (geo === "ellipse") {
    // An ellipse drawable deliberately overshoots the seam. Two arcs form a single closed fill.
    const a = w / 2, b = h / 2;
    return outline(generator.path(`M0 ${b} A${a} ${b} 0 1 1 ${w} ${b} A${a} ${b} 0 1 1 0 ${b} Z`, opts), true);
  }
  if (geo === "prism" || geo === "sphere" || geo === "pyramid") return;
  const x = Math.max(2, w - 1), y = Math.max(2, h - 1);
  let path: string;
  if (geo === "rectangle") {
    const r = Math.max(0, Math.min(radius ?? 0, (x - 1) / 2, (y - 1) / 2));
    if (!r) return outline(generator.rectangle(1, 1, x - 1, y - 1, opts), true);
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
  return roughness ? outline(generator.path(path, opts), true) : path;
}

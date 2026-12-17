import type { OverlayBounds, OverlayPoint, OverlayShape } from "@/features/document";

import { getCalloutGeometry } from "./callout-geometry";
import { isConnectionTarget, type DrawingPoint } from "./connector";
import { clamp, normalizePositiveAngle, pagePointToUnrotatedShapePoint } from "./math";
import { getCalloutBodySize } from "./overlay-text-box";
import { getShapeDimensionBounds, getShapeRotation } from "./shape-bounds";
import { closestPointOnSegment } from "./shape-hit-test";
import { getLocalGeoPolygonPoints, getShapeSnapPoints, shapePointTransform } from "./shape-snap-points";
import { getShapeRotationPivot } from "./shape-visual-bounds";
import { getSolidStrokes } from "./solid-geometry";

export interface ConnectionGuide {
  type: "connection";
  paths: OverlayPoint[][];
  points: OverlayPoint[];
  active?: DrawingPoint;
  radius: number;
}

function arc(cx: number, cy: number, rx: number, ry: number, start = 0, sweep = Math.PI * 2) {
  const steps = Math.max(1, Math.ceil(sweep * 16));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = start + sweep * i / steps;
    return { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) };
  });
}

function boxOutline({ x, y, w, h }: OverlayBounds, radius: number) {
  const r = Math.min(w / 2, h / 2, radius);
  const corners = [
    { x: x + r, y: y + r }, { x: x + w - r, y: y + r },
    { x: x + w - r, y: y + h - r }, { x: x + r, y: y + h - r },
  ];
  const points = r ? corners.flatMap((p, i) => arc(p.x, p.y, r, r, Math.PI + i * Math.PI / 2, Math.PI / 2)) : corners;
  return [...points, points[0]];
}

/** Outline in untransformed page coordinates. Only build it for shapes near the pointer. */
function outline(shape: OverlayShape, box: OverlayBounds) {
  const absolute = (p: OverlayPoint) => ({ x: shape.x + p.x, y: shape.y + p.y });
  const { x, y, w, h } = box;
  const center = { x: x + w / 2, y: y + h / 2 };
  if (shape.type === "arc") {
    const { startAngle, endAngle, kind } = shape.props;
    const path = arc(center.x, center.y, w / 2, h / 2, startAngle, normalizePositiveAngle(endAngle - startAngle));
    return [kind === "sector" ? [center, ...path, center] : path];
  }
  if (shape.type === "geo" && (shape.props.geo === "ellipse" || shape.props.geo === "sphere")) {
    return [arc(center.x, center.y, w / 2, h / 2)];
  }
  const polygon = shape.type === "geo" ? getLocalGeoPolygonPoints(shape)
    : shape.type === "line" ? shape.props.points : null;
  if (polygon?.length) return [[...polygon, polygon[0]].map(absolute)];
  if (shape.type === "geo") {
    const strokes = getSolidStrokes(shape);
    if (strokes.length) return strokes.map((stroke) => stroke.points.map(absolute));
  }
  if (shape.type === "callout") {
    const { body, radius, tip, baseStart, baseEnd } = getCalloutGeometry(shape);
    return [boxOutline({ x: shape.x, y: shape.y, w: body.right, h: body.bottom }, radius),
      [baseStart, tip, baseEnd].map(absolute)];
  }
  return [boxOutline(box, shape.type === "geo" ? shape.props.radius ?? 0 : 0)];
}

function sideHandles(shape: OverlayShape, bounds: OverlayBounds) {
  const { x, y, w, h } = shape.type === "callout"
    ? { x: shape.x, y: shape.y, ...getCalloutBodySize(shape) }
    : bounds;
  return [
    { x: x + w / 2, y }, { x: x + w, y: y + h / 2 },
    { x: x + w / 2, y: y + h }, { x, y: y + h / 2 },
  ];
}

function distance(a: OverlayPoint, b: OverlayPoint) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Prefer a side midpoint within the normal snap radius. Show the outline a little earlier
 * so it is possible to discover the handles before the end actually attaches. */
export function findConnectionGuide(
  shapes: readonly OverlayShape[], point: OverlayPoint, threshold: number,
): ConnectionGuide | null {
  if (threshold <= 0) return null;
  let best: ConnectionGuide | null = null;
  let nearest = threshold * 2;
  for (let i = shapes.length - 1; i >= 0 && nearest > 0; i--) {
    const shape = shapes[i];
    if (shape.hidden || !isConnectionTarget(shape)) continue;
    const bounds = getShapeDimensionBounds(shape);
    const { x, y, w, h } = bounds;
    const rotation = getShapeRotation(shape);
    const pivot = rotation || shape.flipX || shape.flipY ? getShapeRotationPivot(shape) : null;
    const untransform = (p: OverlayPoint) => pivot
      ? pagePointToUnrotatedShapePoint(p, pivot, rotation, shape.flipX, shape.flipY)
      : p;
    const local = untransform(point);
    if (w <= 0 || h <= 0 || local.x < x - nearest || local.x > x + w + nearest ||
      local.y < y - nearest || local.y > y + h + nearest) continue;

    const paths = outline(shape, bounds);
    let closest: OverlayPoint | undefined;
    let gap = nearest;
    for (const path of paths) {
      for (let j = 1; j < path.length; j++) {
        const candidate = closestPointOnSegment(local, path[j - 1], path[j]);
        const d = distance(local, candidate);
        if (d < gap) {
          closest = candidate;
          gap = d;
        }
      }
    }
    if (!closest) continue;
    nearest = gap;
    const transform = shapePointTransform(shape);
    const points = getShapeSnapPoints(shape) ?? sideHandles(shape, bounds).map(transform);
    best = { type: "connection", paths: paths.map((path) => path.map(transform)), points, radius: threshold / 2 };
    if (gap > threshold) continue;
    let snapDistance = threshold;
    for (const handle of points) {
      const d = distance(point, handle);
      if (d <= snapDistance) {
        closest = untransform(handle);
        snapDistance = d;
      }
    }
    best.active = {
      ...transform(closest),
      connection: { shapeId: shape.id, rx: clamp((closest.x - x) / w, 0, 1), ry: clamp((closest.y - y) / h, 0, 1) },
    };
  }
  return best;
}

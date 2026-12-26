import type { OverlayPoint, OverlayShape, OverlayGeoShape, OverlayCalloutShape } from "@/features/document";
import { getTextBoxDecoration, overlayStrokeWidth, scaleArrowheadGeometry } from "@/features/rendering/core";
import { getShapeArrowheadPlan } from "./arrowhead-trim";

import { getBlockArrowPolygonPoints } from "./block-arrow-geometry";
import { getCalloutPath } from "./callout-geometry";
import { containsPoint, distanceToInk, distanceToSegment, isInk } from "./ink";
import { polygonArea2D } from "./graph3d-geometry";
import { isClosedPolyline, getLinePathSegments, quadraticAt } from "./line-geometry";
import {
  angleInSweep, normalizePositiveAngle, pagePointToUnrotatedShapePoint,
} from "./math";
import {
  getRegularPolygonPoints,
  normalizeRegularPolygonSides,
} from "./regular-polygon-geometry";
import {
  getArcRadii,
  getShapeRotation,
  getShapeSelectionBounds,
} from "./shape-bounds";
import { getShapeRotationPivot } from "./shape-visual-bounds";
import { getSolidFillPolygon, getSolidStrokes, isSolidShape } from "./solid-geometry";

export interface ShapePickOptions {
  /** CSS pixels per document unit. */
  scale?: number;
  pointerType?: string;
  /** Notebook ink is expanded to line.props.ink before picking. */
  includeInk?: boolean;
  eligible?: (shape: OverlayShape) => boolean;
  /** The host can supply measured ink for plots and labels. */
  hasContent?: (shape: OverlayShape) => boolean;
}

type Hit = "paint" | "near" | number; // number = area of an unpainted interior

/** Renderable members in front-to-back order. Resolve the winning member's group afterwards. */
export function pickShapeAtPoint(
  candidates: readonly OverlayShape[],
  point: OverlayPoint,
  options: ShapePickOptions = {},
): OverlayShape | undefined {
  const { pointerType, includeInk = pointerType !== "touch", scale = 1 } = options;
  const unit = scale > 0 ? 1 / scale : 1;
  const margin = (pointerType === "touch" ? 12 : 5) * unit;
  let nearby: OverlayShape | undefined;
  let interior: OverlayShape | undefined;
  let smallest = Infinity;
  for (const shape of candidates) {
    if (shape.type === "group" || shape.type === "inkLayer" || shape.hidden || shape.opacity === 0 ||
        (!includeInk && isInk(shape))) continue;
    // Keep the larger existing grab target for small inline formulas.
    const tolerance = shape.type === "text" ? Math.max(margin, 8 * unit) : margin;
    const hit = classify(shape, point, tolerance, options.hasContent);
    if (hit === undefined || options.eligible?.(shape) === false) continue;
    if (hit === "paint") return shape;
    if (hit === "near") nearby ??= shape;
    else if (hit < smallest) {
      interior = shape;
      smallest = hit;
    }
  }
  return nearby ?? interior;
}

export function hitTestShape(shape: OverlayShape, point: OverlayPoint, margin = 6): boolean {
  return classify(shape, point, margin) !== undefined;
}

function classify(
  shape: OverlayShape, point: OverlayPoint, margin: number,
  hasContent?: ShapePickOptions["hasContent"],
): Hit | undefined {
  const rotation = getShapeRotation(shape);
  const p = rotation || shape.flipX || shape.flipY
    ? pagePointToUnrotatedShapePoint(point, getShapeRotationPivot(shape), rotation, shape.flipX, shape.flipY)
    : point;
  if (isInk(shape)) {
    const distance = distanceToInk(shape, p);
    return distance === 0 ? "paint" : distance <= margin ? "near" : undefined;
  }
  const local = { x: p.x - shape.x, y: p.y - shape.y };
  const { props } = shape;
  // Labels can extend beyond their parent stroke or polygon.
  if ("label" in props && props.label && hasContent?.(shape)) return "paint";
  const stroke = shape.type === "callout" ? overlayStrokeWidth(shape.props.strokeWidth)
    : shape.type === "geo" || shape.type === "arc" || shape.type === "arrow" || shape.type === "line"
      ? overlayStrokeWidth(shape.props.size, shape.props.strokeScale) : 0;
  const half = stroke / 2;
  const visibleStroke = !("strokeOpacity" in props && props.strokeOpacity === 0);
  const filled = "fill" in props && props.fill === "solid" && props.fillOpacity !== 0 &&
    !("hitTestMode" in props && props.hitTestMode === "stroke");
  const edge = (distance: number): Hit | undefined => !visibleStroke ? undefined
    : distance <= half ? "paint" : distance <= half + margin ? "near" : undefined;
  const closed = (distance: number, inside: boolean, area: number): Hit | undefined => {
    if (inside && (filled || (shape.type === "callout" && hasContent?.(shape)))) return "paint";
    return edge(distance) ?? (inside ? area : undefined);
  };

  if (shape.type === "arrow" || shape.type === "line" || shape.type === "arc") {
    if (visibleStroke && (shape.props.arrowheadStart || shape.props.arrowheadEnd || shape.type === "arrow")) {
      if (hitTestEndpointHeads(shape, p, 0)) return "paint";
      if (hitTestEndpointHeads(shape, p, margin)) return "near";
    }
    if (shape.type === "arrow") return edge(distanceToSegment(local, shape.props.start, shape.props.end));
    if (shape.type === "line") {
      const { points, kind } = shape.props;
      if (isClosedPolyline(kind, points, shape.props.closed)) {
        return closed(outlineDistance(local, points), containsPoint(points, local), Math.abs(polygonArea2D(points)));
      }
      if (!kind || kind === "polyline") return edge(outlineDistance(local, points, false));
      let distance = Infinity;
      for (const segment of getLinePathSegments(points, kind)) {
        if (segment.kind === "line") distance = Math.min(distance, distanceToSegment(local, segment.from, segment.to));
        else {
          let previous = segment.from;
          for (const next of sampleQuadratic(segment.from, segment.control, segment.to)) {
            distance = Math.min(distance, distanceToSegment(local, previous, next));
            previous = next;
          }
        }
      }
      return edge(distance);
    }
    const { rx, ry } = getArcRadii(shape);
    const { startAngle, endAngle, kind } = shape.props;
    const center = { x: shape.x + rx, y: shape.y + ry };
    const angle = Math.atan2((local.y - ry) / ry, (local.x - rx) / rx);
    const inSweep = angleInSweep(angle, startAngle, endAngle);
    const start = getArcEndpoint(shape, startAngle), end = getArcEndpoint(shape, endAngle);
    const distance = inSweep ? Math.abs(ellipseDistance(local, rx, ry))
      : Math.min(Math.hypot(p.x - start.x, p.y - start.y), Math.hypot(p.x - end.x, p.y - end.y));
    if (kind !== "sector") return edge(distance);
    return closed(Math.min(distance, distanceToSegment(p, center, start),
      distanceToSegment(p, center, end)),
      inSweep && ellipseDistance(local, rx, ry) <= 0, rx * ry * normalizePositiveAngle(endAngle - startAngle) / 2);
  }

  const bounds = getShapeSelectionBounds(shape);
  const dx = Math.abs(p.x - bounds.x - bounds.w / 2) - bounds.w / 2;
  const dy = Math.abs(p.y - bounds.y - bounds.h / 2) - bounds.h / 2;
  if (Math.max(dx, dy) > margin + half) return;
  if (shape.type === "callout") {
    const points = calloutOutline(shape);
    return closed(outlineDistance(local, points), containsPoint(points, local), Math.abs(polygonArea2D(points)));
  }
  if (shape.type === "geo") {
    const { w, h, geo } = shape.props;
    if (geo === "rectangle") {
      const radius = Math.max(0, Math.min(shape.props.radius ?? 0, w / 2 - 1, h / 2 - 1));
      const x = dx + 1 + radius, y = dy + 1 + radius;
      const distance = Math.hypot(Math.max(x, 0), Math.max(y, 0)) + Math.min(Math.max(x, y), 0) - radius;
      return closed(Math.abs(distance), distance <= 0, w * h - (4 - Math.PI) * radius ** 2);
    }
    if (geo === "ellipse" || geo === "sphere") {
      const distance = ellipseDistance(local, w / 2, h / 2);
      const equator = geo === "sphere" ? solidEdgeDistance(shape, local) : Infinity;
      return closed(Math.min(equator, Math.abs(distance)), distance <= 0, Math.PI * w * h / 4);
    }
    const solid = isSolidShape(shape);
    const polygon = solid ? getSolidFillPolygon(shape) : getGeoPolygonPoints(shape);
    return closed(solid ? solidEdgeDistance(shape, local) : outlineDistance(p, polygon),
      containsPoint(polygon, solid ? local : p), Math.abs(polygonArea2D(polygon)));
  }
  if (Math.max(dx, dy) > 0) return shape.type === "graph2dShape" ? undefined : "near";
  if (shape.type === "text") {
    const decoration = getTextBoxDecoration(shape);
    if (filled || (decoration && decoration.stroke !== "none" && visibleStroke &&
      -Math.max(dx, dy) <= decoration.strokeWidth / 2)) return "paint";
  }
  if ((shape.type === "graph2dShape" || shape.type === "text") && hasContent?.(shape) === false) {
    return bounds.w * bounds.h;
  }
  return "paint";
}

function solidEdgeDistance(shape: OverlayGeoShape, point: OverlayPoint) {
  let distance = Infinity;
  for (const stroke of getSolidStrokes(shape)) {
    distance = Math.min(distance, outlineDistance(point, stroke.points, false));
  }
  return distance;
}

function outlineDistance(point: OverlayPoint, points: OverlayPoint[], closed = true) {
  let distance = Infinity;
  for (let i = closed ? 0 : 1; i < points.length; i++) {
    distance = Math.min(distance, distanceToSegment(point, points[i], points[(i || points.length) - 1]));
  }
  return distance;
}

// Signed distance along the normal to the ellipse (first order at the stroke).
function ellipseDistance(point: OverlayPoint, rx: number, ry: number) {
  const x = (point.x - rx) / rx, y = (point.y - ry) / ry;
  const r = Math.hypot(x, y);
  return r ? (r - 1) * r / Math.hypot(x / rx, y / ry) : -Math.min(rx, ry);
}

function sampleQuadratic(from: OverlayPoint, control: OverlayPoint, to: OverlayPoint) {
  // Bound the chord error to 1/4 document pixel.
  const count = Math.min(128, Math.max(1, Math.ceil(Math.sqrt(Math.hypot(
    from.x - 2 * control.x + to.x, from.y - 2 * control.y + to.y,
  )))));
  const segment = { kind: "quad" as const, from, control, to };
  return Array.from({ length: count }, (_, i) => quadraticAt(segment, (i + 1) / count));
}

// getCalloutPath emits only absolute M/L/Q/Z, including mouths spanning two different sides.
function calloutOutline(shape: OverlayCalloutShape) {
  const tokens = getCalloutPath(shape).split(/[ ,]+/);
  const points: OverlayPoint[] = [];
  let index = 0;
  const read = () => ({ x: Number(tokens[index++]), y: Number(tokens[index++]) });
  while (index < tokens.length) {
    const command = tokens[index++];
    if (command === "Z") break;
    if (command === "Q") points.push(...sampleQuadratic(points[points.length - 1], read(), read()));
    else points.push(read());
  }
  return points;
}

/** The endpoint head is part of its owning shape, including independently scaled imports. */
function hitTestEndpointHeads(shape: Extract<OverlayShape, { type: "arrow" | "line" | "arc" }>, point: OverlayPoint, margin: number): boolean {
  const plan = getShapeArrowheadPlan(shape);
  const stroke = overlayStrokeWidth(shape.props.size, shape.props.strokeScale);
  const endpoints = (): { start: OverlayPoint; end: OverlayPoint; startDirection: OverlayPoint; endDirection: OverlayPoint } | null => {
    if (shape.type === "arc") {
      const { rx, ry } = getArcRadii(shape);
      const at = (angle: number) => ({ x: rx + Math.cos(angle) * rx, y: ry + Math.sin(angle) * ry });
      const tangent = (angle: number) => ({ x: -Math.sin(angle) * rx, y: Math.cos(angle) * ry });
      const first = tangent(shape.props.startAngle), last = tangent(shape.props.endAngle);
      return { start: at(shape.props.startAngle), end: at(shape.props.endAngle),
        startDirection: { x: -first.x, y: -first.y }, endDirection: last };
    }
    const points = shape.type === "arrow" ? [shape.props.start, shape.props.end] : shape.props.points;
    if (points.length < 2) return null;
    const start = points[0], end = points[points.length - 1];
    const after = points.find((p) => p.x !== start.x || p.y !== start.y);
    const before = [...points].reverse().find((p) => p.x !== end.x || p.y !== end.y);
    if (!after || !before) return null;
    return { start, end, startDirection: { x: start.x - after.x, y: start.y - after.y },
      endDirection: { x: end.x - before.x, y: end.y - before.y } };
  };
  const ends = endpoints();
  if (!ends) return false;
  for (const endpoint of ["start", "end"] as const) {
    const spec = plan[endpoint].spec;
    if (!spec) continue;
    const direction = ends[endpoint === "start" ? "startDirection" : "endDirection"];
    const length = Math.hypot(direction.x, direction.y);
    if (!length) continue;
    const ux = direction.x / length, uy = direction.y / length, at = ends[endpoint];
    const geometry = scaleArrowheadGeometry(spec, stroke, false);
    const project = (p: OverlayPoint) => ({ x: shape.x + at.x + p.x * ux - p.y * uy,
      y: shape.y + at.y + p.x * uy + p.y * ux });
    if (geometry.kind === "circle") {
      const center = project({ x: geometry.cx, y: geometry.cy });
      if (Math.hypot(point.x - center.x, point.y - center.y) <= geometry.r + margin) return true;
      continue;
    }
    const points = geometry.points.map(project);
    if (geometry.filled && containsPoint(points, point)) return true;
    const count = geometry.closed ? points.length : points.length - 1;
    for (let i = 0; i < count; i += 1) {
      if (distanceToSegment(point, points[i], points[(i + 1) % points.length]) <= margin + geometry.strokeWidth * stroke / 2) return true;
    }
  }
  return false;
}

function getGeoPolygonPoints(
  shape: Extract<OverlayShape, { type: "geo" }>,
): OverlayPoint[] {
  if (shape.props.geo === "blockArrow") {
    return getBlockArrowPolygonPoints(
      shape.props.w,
      shape.props.h,
      shape.props.headLengthRatio,
      shape.props.shaftRatio,
    ).map((point) => ({ x: shape.x + point.x, y: shape.y + point.y }));
  }

  if (shape.props.geo === "triangle") {
    return [
      { x: shape.x + getTriangleApexX(shape), y: shape.y },
      { x: shape.x + shape.props.w, y: shape.y + shape.props.h },
      { x: shape.x, y: shape.y + shape.props.h },
    ];
  }

  if (shape.props.geo === "diamond") {
    return [
      { x: shape.x + shape.props.w / 2, y: shape.y },
      { x: shape.x + shape.props.w, y: shape.y + shape.props.h / 2 },
      { x: shape.x + shape.props.w / 2, y: shape.y + shape.props.h },
      { x: shape.x, y: shape.y + shape.props.h / 2 },
    ];
  }

  const sides = shape.props.geo === "pentagon"
    ? 5
    : normalizeRegularPolygonSides(shape.props.polygonSides);
  return getRegularPolygonPoints(shape.props.w, shape.props.h, sides)
    .map((point) => ({ x: shape.x + point.x, y: shape.y + point.y }));
}

function getTriangleApexX(
  shape: Extract<OverlayShape, { type: "geo" }>,
): number {
  return Math.min(
    shape.props.w,
    Math.max(0, shape.props.apexX ?? shape.props.w / 2),
  );
}

function getArcEndpoint(
  shape: Extract<OverlayShape, { type: "arc" }>,
  angle: number,
): OverlayPoint {
  const { rx, ry } = getArcRadii(shape);
  return {
    x: shape.x + rx + Math.cos(angle) * rx,
    y: shape.y + ry + Math.sin(angle) * ry,
  };
}

export function closestPointOnSegment(point: OverlayPoint, start: OverlayPoint, end: OverlayPoint): OverlayPoint {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) {
    return start;
  }

  const t = Math.max(
    0,
    Math.min(
      1,
      ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared,
    ),
  );
  return { x: start.x + t * dx, y: start.y + t * dy };
}

import type { OverlayConnection, OverlayPoint, OverlayShape } from "@/features/document";

import { snapPointAround } from "./angle";
import type { PointHandle } from "./interaction-mode";
import { pagePointToUnrotatedShapePoint } from "./math";
import { getShapeDimensionBounds, getShapeRotation } from "./shape-bounds";
import { shapePointTransform } from "./shape-snap-points";
import { getShapeRotationPivot } from "./shape-visual-bounds";

type Connector = Extract<OverlayShape, { type: "arrow" | "line" }>;
type Endpoint = "start" | "end";
export type DrawingPoint = OverlayPoint & { connection?: OverlayConnection };

export function isConnector(shape: OverlayShape): shape is Connector {
  return shape.type === "arrow" || (shape.type === "line" && !shape.props.closed &&
    shape.props.kind !== "freehand" && shape.props.points.length >= 2);
}

// Never target another connector, or a group whose bounds depend on its own connector.
// Each painted member of a group has its own stable id and page coordinates.
export function isConnectionTarget(shape: OverlayShape): boolean {
  return shape.type !== "group" && shape.type !== "arrow" &&
    (shape.type !== "line" || shape.props.closed);
}

export function connectorEndpoint(shape: OverlayShape, handle: PointHandle): Endpoint | null {
  if (!isConnector(shape)) return null;
  if (shape.type === "arrow" && handle.type === "arrow") return handle.endpoint;
  if (shape.type !== "line" || handle.type !== "line") return null;
  if (handle.index === 0) return "start";
  return handle.index === shape.props.points.length - 1 ? "end" : null;
}

export function connectionPoint(target: OverlayShape, connection: OverlayConnection): OverlayPoint {
  const { x, y, w, h } = getShapeDimensionBounds(target);
  return shapePointTransform(target)({ x: x + connection.rx * w, y: y + connection.ry * h });
}

function pointsOf(shape: Connector): OverlayPoint[] {
  return shape.type === "arrow" ? [shape.props.start, shape.props.end] : shape.props.points;
}

function withPoints(shape: Connector, points: OverlayPoint[]): Connector {
  return shape.type === "arrow"
    ? { ...shape, props: { ...shape.props, start: points[0], end: points[1] } }
    : { ...shape, props: { ...shape.props, points } };
}

/** Retain the original transform and origin (including any block anchor) when an end moves.
 * The pivot changes with the path. Translate the local points by that pivot's displacement
 * under the old transform so untouched points remain fixed on the page. */
function route(shape: Connector, start?: OverlayPoint, end?: OverlayPoint): Connector {
  const old = pointsOf(shape);
  const last = old.length - 1;
  const toPage = shapePointTransform(shape);
  const pivot = getShapeRotationPivot(shape);
  const rotation = getShapeRotation(shape);
  const points = old.slice();
  function place(index: number, point?: OverlayPoint) {
    if (!point) return;
    const current = toPage({ x: shape.x + old[index].x, y: shape.y + old[index].y });
    if (Math.hypot(point.x - current.x, point.y - current.y) < 1e-7) return;
    const local = pagePointToUnrotatedShapePoint(point, pivot, rotation, shape.flipX, shape.flipY);
    points[index] = { x: local.x - shape.x, y: local.y - shape.y };
    // A manually drawn right-angle bend keeps its two axes. Leave arbitrary waypoints alone.
    if (last < 2 || shape.type !== "line" || shape.props.kind === "curve") return;
    const step = index === 0 ? 1 : -1;
    const corner = index + step;
    const beyond = corner + step;
    for (const axis of ["x", "y"] as const) {
      const other = axis === "x" ? "y" : "x";
      if (old[index][axis] === old[corner][axis] && old[corner][other] === old[beyond][other]) {
        points[corner] = { ...points[corner], [axis]: points[index][axis] };
      }
    }
  }
  place(0, start);
  place(last, end);
  if (points[0] === old[0] && points[last] === old[last]) return shape;
  const next = withPoints(shape, points);
  if (!rotation && !shape.flipX && !shape.flipY) return next;
  const nextPivot = getShapeRotationPivot(next);
  const transformed = toPage(nextPivot);
  return withPoints(next, points.map(({ x, y }) => ({
    x: x + transformed.x - nextPivot.x,
    y: y + transformed.y - nextPivot.y,
  })));
}

/** With Shift an end keeps to every 15°, seen on the page from the point next to it. */
export function snapConnectorEndpointAngle(shape: Connector, end: Endpoint, point: OverlayPoint): OverlayPoint {
  const points = pointsOf(shape);
  const reference = points[end === "start" ? 1 : points.length - 2];
  return snapPointAround(shapePointTransform(shape)({ x: shape.x + reference.x, y: shape.y + reference.y }), point);
}

export function dragConnectorEndpoint(shape: Connector, end: Endpoint, point: DrawingPoint): Connector {
  const next = route(shape, end === "start" ? point : undefined, end === "end" ? point : undefined);
  const result = next === shape ? withPoints(shape, pointsOf(shape)) : next;
  const key = end === "start" ? "startConnection" : "endConnection";
  if (point.connection) result.props[key] = point.connection;
  else delete result.props[key];
  return result;
}

/** Resolve against the full overlay before clipping, splitting into layers or cropping for print.
 * A missing target (e.g. selection export) leaves the stored geometry alone. During a move the
 * renderer applies dragOffset separately, so only the relative displacement belongs here. */
export function resolveConnectorEndpoints<T extends OverlayShape>(
  shapes: T[],
  moving?: ReadonlySet<string> | null,
  offset?: OverlayPoint | null,
): T[] {
  let targets: Map<string, T> | undefined;
  let result: T[] | undefined;
  for (const [index, shape] of shapes.entries()) {
    if (!isConnector(shape)) continue;
    const { startConnection, endConnection } = shape.props;
    if (!startConnection && !endConnection) continue;
    targets ??= new Map(shapes.map((item) => [item.id, item]));
    const resolve = (connection?: OverlayConnection) => {
      if (!connection) return undefined;
      const target = targets?.get(connection.shapeId);
      if (!target || !isConnectionTarget(target)) return undefined;
      const point = connectionPoint(target, connection);
      if (!moving || !offset) return point;
      const delta = Number(moving.has(target.id)) - Number(moving.has(shape.id));
      return { x: point.x + delta * offset.x, y: point.y + delta * offset.y };
    };
    const updated = route(shape, resolve(startConnection), resolve(endConnection));
    if (updated === shape) continue;
    result ??= shapes.slice();
    result[index] = updated as T;
  }
  return result ?? shapes;
}

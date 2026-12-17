import type { OverlayBounds, OverlayPoint, OverlayShape, PageMetrics } from "@/features/document";
import {
  getAlignDelta,
  getAxisAlignedRotatedBounds,
  getBoundsUnion,
  getShapeDimensionBounds,
  getShapeRotation,
  getShapeRotationPivot,
  getShapeSnapPoints,
  moveShape,
  pagePointToUnrotatedShapePoint,
  resizeBoxShape,
  rotateShape,
  type OverlayAlignAction,
} from "@/features/drawing";

export type PlacementEdges = { horizontal: "left" | "right"; vertical: "top" | "bottom" };

export function placementArea(metrics: PageMetrics, origin: OverlayPoint) {
  return {
    page: { ...origin, w: metrics.page.widthPx, h: metrics.page.heightPx },
    margins: {
      x: origin.x + metrics.margins.leftPx, y: origin.y + metrics.margins.topPx,
      w: metrics.content.widthPx, h: metrics.content.heightPx,
    },
  };
}

/** Distances refer to the turned box on the sheet. Size refers to the unturned shape. */
export function placementBounds(shape: OverlayShape) {
  return getAxisAlignedRotatedBounds(getShapeDimensionBounds(shape), getShapeRotation(shape), getShapeRotationPivot(shape));
}

export function selectionBox(shapes: OverlayShape[]) {
  return getBoundsUnion(shapes.map(placementBounds))!;
}

export function alignPlacement(shapes: OverlayShape[], target: OverlayBounds, action: OverlayAlignAction) {
  return shapes.map((shape) => {
    const delta = getAlignDelta(placementBounds(shape), target, action);
    return moveShape(shape, delta.x, delta.y);
  });
}

export function edgePosition(bounds: OverlayBounds, edges: PlacementEdges) {
  return {
    x: edges.horizontal === "left" ? bounds.x : bounds.x + bounds.w,
    y: edges.vertical === "top" ? bounds.y : bounds.y + bounds.h,
  };
}

export function changeSize(shape: OverlayShape, patch: { w?: number; h?: number; degrees?: number }, edges: PlacementEdges) {
  const fixed = edgePosition(placementBounds(shape), edges);
  const changed = patch.degrees === undefined
    ? resizeBoxShape(shape, { ...getShapeDimensionBounds(shape), ...patch })
    : rotateShape(shape, patch.degrees * Math.PI / 180);
  const moved = edgePosition(placementBounds(changed), edges);
  return moveShape(changed, fixed.x - moved.x, fixed.y - moved.y);
}

export function lineEnds(shape: OverlayShape): OverlayPoint[] | null {
  if (shape.type === "arrow" || (shape.type === "line" && shape.props.points.length === 2)) {
    return getShapeSnapPoints(shape)!.slice(0, 2);
  }
  return null;
}

/** Keep the other endpoint fixed even on a flipped or rotated segment, whose pivot also moves. */
export function changeLineEnd(shape: OverlayShape, index: number, patch: Partial<OverlayPoint>): OverlayShape {
  const points = lineEnds(shape);
  if (!points || (shape.type !== "arrow" && shape.type !== "line")) return shape;
  points[index] = { ...points[index], ...patch };
  const pivot = { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 };
  const [start, end] = points.map((point) => {
    const local = pagePointToUnrotatedShapePoint(point, pivot, getShapeRotation(shape), shape.flipX, shape.flipY);
    return { x: local.x - shape.x, y: local.y - shape.y };
  });
  return shape.type === "line"
    ? { ...shape, props: { ...shape.props, points: [start, end] } }
    : { ...shape, props: { ...shape.props, start, end } };
}

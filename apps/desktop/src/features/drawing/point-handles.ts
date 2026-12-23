import type { OverlayPoint, OverlayShape } from "@/features/document";

import { getBlockArrowHeadHandlePoint, getBlockArrowShaftHandlePoint } from "./block-arrow-geometry";
import { getCalloutCornerRadiusHandlePoint, getCalloutGeometry } from "./callout-geometry";
import type { PointHandle } from "./interaction-mode";
import { getLineInsertHandlePoints, normalizeLineKind } from "./line-geometry";
import { clamp, scaleBounds, shouldShowPointHandles } from "./math";
import { getArcRadii, getShapeSelectionBounds } from "./shape-bounds";
import { getShapeRotationPivot } from "./shape-visual-bounds";
import { getSolidPoints, isSolidShape } from "./solid-geometry";

/**
 * The points of a figure which are moved by hand, on every surface which offers them: the canvas of the material and
 * the paper of a note. Which there are, where they lie and in which order is decided here alone; a surface only adds
 * how they are taken hold of. All points are relative to the figure's `x`/`y`, before its turn.
 */
export interface ShapePointHandle {
  handle: Exclude<PointHandle, { type: "arcRadius" }>;
  point: OverlayPoint;
}

/** A line has no frame: its points are all there is to take hold of. */
export function hasPointOnlySelection(shape: OverlayShape): boolean {
  return shape.type === "line" || shape.type === "arrow";
}

/**
 * 選択枠が小さくても点ハンドルを隠さない図形。line/arrow は点ハンドルが唯一の編集手段。
 * callout も口の麓・頂点・角丸ハンドルが本体リサイズとは別の必須の編集手段なので同様に扱う
 * (でないと本文矩形を縮めていくと麓ハンドルごと消え、口の形を一切調整できなくなる)。
 */
export function alwaysShowsPointHandles(shape: OverlayShape): boolean {
  return hasPointOnlySelection(shape) || shape.type === "callout";
}

/**
 * `scale`: px of the screen per px of the page, where the handles keep their size on the screen. Left out, they grow with
 * the page, and what is small on it is small at every zoom.
 */
export function getShapePointHandles(shape: OverlayShape, scale = 1): ShapePointHandle[] {
  // 図形が小さいとリサイズハンドルと重なって掴めないため、一定より小さい間は点ハンドル自体を出さない。
  // ただし alwaysShowsPointHandles な図形(line/arrow/callout)は点ハンドルが唯一の編集手段なので対象外。
  //
  // 判定に使うのは選択枠ではなく図形の基準箱。選択枠は「実際に描かれている範囲」に縮んだので、
  // 弧を閉じ気味にすると枠が数 px になり、角度ハンドルが消えて二度と開けなくなる。
  if (!alwaysShowsPointHandles(shape) && !shouldShowPointHandles(scaleBounds(getShapeSelectionBounds(shape), scale))) {
    return [];
  }

  switch (shape.type) {
    case "arc":
      return [
        { handle: { type: "arc", endpoint: "start" }, point: getArcEndpoint(shape, "start") },
        { handle: { type: "arc", endpoint: "end" }, point: getArcEndpoint(shape, "end") },
      ];
    case "arrow":
      return [
        { handle: { type: "arrow", endpoint: "start" }, point: shape.props.start },
        { handle: { type: "arrow", endpoint: "end" }, point: shape.props.end },
      ];
    case "callout": {
      const geometry = getCalloutGeometry(shape);
      return [
        { handle: { type: "calloutCornerRadius" }, point: getCalloutCornerRadiusHandlePoint(shape) },
        { handle: { type: "calloutTailTip" }, point: geometry.tip },
        { handle: { type: "calloutTailBase", endpoint: "start" }, point: geometry.baseStart },
        { handle: { type: "calloutTailBase", endpoint: "end" }, point: geometry.baseEnd },
      ];
    }
    case "line": {
      const all = shape.props.points.map((point, index): ShapePointHandle => ({ handle: { type: "line", index }, point }));
      return normalizeLineKind(shape.props.kind) === "freehand" && all.length > 1 ? [all[0], all[all.length - 1]] : all;
    }
    case "geo":
      if (isSolidShape(shape)) {
        // 球には頂点が無い。角錐・角柱は頂点ごとに、線の頂点と同じ丸いハンドルを出す。
        return shape.props.geo === "sphere"
          ? []
          : getSolidPoints(shape).map((point, index) => ({ handle: { type: "solidVertex", index }, point }));
      }
      if (shape.props.geo === "triangle") {
        return [{ handle: { type: "triangleApex" }, point: { x: clamp(shape.props.apexX ?? shape.props.w / 2, 0, shape.props.w), y: 0 } }];
      }
      if (shape.props.geo === "blockArrow") {
        return [
          { handle: { type: "blockArrowHead" }, point: getBlockArrowHeadHandlePoint(shape) },
          { handle: { type: "blockArrowShaft" }, point: getBlockArrowShaftHandlePoint(shape) },
        ];
      }
      return [];
    default:
      return [];
  }
}

/**
 * Where a line takes another point, and the index it gets.
 *
 * Not gated on the selection box: that box is the ink, and a horizontal line's ink is a few pixels tall, so any size
 * test against it would hide these handles on the most ordinary line there is. The shortest segment which has one
 * (`getLineInsertHandlePoints`) is what keeps them from crowding the vertices.
 */
export function getShapeInsertHandles(shape: OverlayShape, scale = 1): Array<{ index: number; point: OverlayPoint }> {
  return shape.type === "line"
    ? getLineInsertHandlePoints(shape.props.points, normalizeLineKind(shape.props.kind), shape.props.closed === true, scale)
    : [];
}

/** A point of a figure where it is drawn before the figure's turn: on the other side of one which is mirrored. */
export function getMirroredShapePoint(shape: OverlayShape, point: OverlayPoint): OverlayPoint {
  if (!shape.flipX && !shape.flipY) {
    return point;
  }
  const pivot = getShapeRotationPivot(shape);
  return {
    x: shape.flipX ? (pivot.x - shape.x) * 2 - point.x : point.x,
    y: shape.flipY ? (pivot.y - shape.y) * 2 - point.y : point.y,
  };
}

/**
 * Where an arc's stored endpoint is, in shape-local coordinates.
 *
 * Deliberately the stored angle and never the drawn one: the angle handles and the radius handle
 * are positioned from this, and an arc trimmed for its arrow head would leave them floating off
 * the end of the ink the author is dragging.
 */
export function getArcEndpoint(shape: Extract<OverlayShape, { type: "arc" }>, endpoint: "start" | "end"): OverlayPoint {
  const angle = endpoint === "start" ? shape.props.startAngle : shape.props.endAngle;
  return getArcPointAtAngle(shape, angle);
}

export function getArcPointAtAngle(shape: Extract<OverlayShape, { type: "arc" }>, angle: number): OverlayPoint {
  const { rx, ry } = getArcRadii(shape);
  return {
    x: rx + Math.cos(angle) * rx,
    y: ry + Math.sin(angle) * ry,
  };
}

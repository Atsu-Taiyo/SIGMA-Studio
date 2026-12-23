import { normalizeFillOpacity } from "@/lib/fill-opacity";

import { applyShapeOpacity } from "./render-attrs";
import { isSolidShape, setSolidDash, setSolidEdgeDash, setSolidEdgeSize, setSolidSize } from "@/features/drawing";
import type { OverlayArrowhead, OverlayShape } from "./types";
import { isClosedPolyline } from "./shapes/line";
import type { OverlaySelectionStylePatch, OverlaySolidEdgeSelection } from "../page-overlay-types";

export function canShapeStyleStroke(shape: OverlayShape): boolean {
  return shape.type === "text" || shape.type === "geo" || shape.type === "arrow" || shape.type === "line" || shape.type === "arc";
}

export function canShapeStyleFill(shape: OverlayShape): boolean {
  return shape.type === "text" || shape.type === "geo" ||
    (shape.type === "arc" && shape.props.kind === "sector") ||
    (shape.type === "line" && isClosedPolyline(shape.props.kind, shape.props.points, shape.props.closed));
}

export function canShapeStyleLine(shape: OverlayShape): boolean {
  return shape.type === "text" || shape.type === "geo" || shape.type === "arrow" || shape.type === "line" || shape.type === "arc" || shape.type === "callout";
}

export function canShapeStyleLineEndpoints(shape: OverlayShape): boolean {
  if (shape.type === "line") {
    return !isClosedPolyline(shape.props.kind, shape.props.points, shape.props.closed);
  }

  return shape.type === "arrow" || isOpenArcShape(shape);
}

export function isOpenStrokeShape(shape: OverlayShape): boolean {
  return shape.type === "arrow" || shape.type === "line" || shape.type === "arc";
}

export function sharedArrowhead(shapes: OverlayShape[], endpoint: "start" | "end"): OverlayArrowhead | null {
  let result: OverlayArrowhead | null = null;
  for (const shape of shapes) {
    if (shape.type !== "arrow" && shape.type !== "line" && !isOpenArcShape(shape)) {
      continue;
    }
    if (shape.type === "line" && isClosedPolyline(shape.props.kind, shape.props.points, shape.props.closed)) {
      continue;
    }
    const value = endpoint === "start"
      ? shape.props.arrowheadStart ?? "none"
      : shape.props.arrowheadEnd ?? "none";
    if (result === null) {
      result = value;
    } else if (result !== value) {
      return null;
    }
  }
  return result;
}

/**
 * What the selection's fill currently is, so the toolbar can show the document's value rather than
 * whatever was applied last.
 *
 * Shaped like `sharedArrowhead`: shapes that cannot take a fill are skipped entirely, and a
 * disagreement collapses to `mixed` instead of picking one shape's value to display.
 */
export type SharedFillState =
  | { kind: "none" }
  | { kind: "solid"; fillColor: string; fillOpacity: number }
  | { kind: "mixed" }
  | { kind: "unavailable" };

export function sharedFill(shapes: OverlayShape[]): SharedFillState {
  let result: SharedFillState | null = null;
  for (const shape of shapes) {
    if (!canShapeStyleFill(shape)) {
      continue;
    }
    const props = shape.props as { fill?: "none" | "solid"; fillColor?: string; color: string; fillOpacity?: number };
    const current: SharedFillState = props.fill === "solid"
      ? {
        kind: "solid",
        // The renderers fall back to the stroke colour when no fill colour was stored, so the
        // toolbar has to read the same fallback or it shows an empty swatch for a filled shape.
        fillColor: props.fillColor ?? props.color,
        fillOpacity: normalizeFillOpacity(props.fillOpacity),
      }
      : { kind: "none" };
    if (result === null) {
      result = current;
    } else if (!isSameFillState(result, current)) {
      return { kind: "mixed" };
    }
  }
  return result ?? { kind: "unavailable" };
}

function isSameFillState(a: SharedFillState, b: SharedFillState): boolean {
  if (a.kind !== b.kind) {
    return false;
  }
  if (a.kind === "solid" && b.kind === "solid") {
    return a.fillColor === b.fillColor && a.fillOpacity === b.fillOpacity;
  }
  return true;
}

export function canSketch(shape: OverlayShape) {
  return shape.type === "arrow" || (shape.type === "line" && (shape.props.kind ?? "polyline") === "polyline") ||
    (shape.type === "geo" && !isSolidShape(shape));
}

export function canRound(shape: OverlayShape) {
  return shape.type === "geo" && (shape.props.geo === "rectangle" || shape.props.geo === "diamond");
}

/** 選んでいる図形へ書式をかける。立体の辺を選んでいる間の線種・線の太さは、その辺だけに効く。ほかの項目 (色など) は図形全体のまま。 */
export function applyStylePatchToSelected(shape: OverlayShape, style: OverlaySelectionStylePatch, edge?: OverlaySolidEdgeSelection | null): OverlayShape {
  if (!edge || (style.dash === undefined && style.size === undefined)) return applyStylePatchToShape(shape, style);
  const styled = applyStylePatchToShape(shape, { ...style, dash: undefined, size: undefined });
  if (edge.shapeId !== shape.id || !isSolidShape(styled)) return styled;
  const dashed = style.dash === undefined ? styled : setSolidEdgeDash(styled, edge.index, style.dash);
  return style.size === undefined ? dashed : setSolidEdgeSize(dashed, edge.index, style.size);
}

export function applyStylePatchToShape(shape: OverlayShape, style: OverlaySelectionStylePatch): OverlayShape {
  if (shape.type === "geo") {
    const base = applyShapeOpacity(shape, style.opacity);
    const styled: OverlayShape = {
      ...base,
      props: {
        ...shape.props,
        ...(style.roughness !== undefined && canSketch(shape) ? { roughness: style.roughness || undefined } : {}),
        color: style.color ?? shape.props.color,
        fillColor: style.fillColor ?? shape.props.fillColor,
        strokeOpacity: style.strokeOpacity ?? shape.props.strokeOpacity,
        fillOpacity: style.fillOpacity ?? shape.props.fillOpacity,
        labelColor: style.color ?? shape.props.labelColor,
        ...(style.rounded !== undefined && shape.props.geo === "rectangle" ? { radius: style.rounded ? 12 : undefined } : {}),
        ...(style.rounded !== undefined && shape.props.geo === "diamond" ? { roundedDiamond: style.rounded || undefined } : {}),
        fill: style.fill ?? shape.props.fill,
        dash: style.dash ?? shape.props.dash,
        ...(style.dash !== undefined ? { dashPattern: undefined } : {}),
        size: style.size ?? shape.props.size,
      },
    };
    // 立体を丸ごと選んで線種・太さを変えたら、辺ごとの指定は捨てて全部の辺をそろえる。
    if (!isSolidShape(styled)) {
      return styled;
    }
    const dashed = style.dash !== undefined ? setSolidDash(styled, style.dash) : styled;
    return style.size !== undefined ? setSolidSize(dashed, style.size) : dashed;
  }

  if (shape.type === "arrow") {
    const base = applyShapeOpacity(shape, style.opacity);
    return {
      ...base,
      props: {
        ...shape.props,
        ...(style.roughness !== undefined && canSketch(shape) ? { roughness: style.roughness || undefined } : {}),
        color: style.color ?? shape.props.color,
        strokeOpacity: style.strokeOpacity ?? shape.props.strokeOpacity,
        labelColor: style.color ?? shape.props.labelColor,
        dash: style.dash ?? shape.props.dash,
        ...(style.dash !== undefined ? { dashPattern: undefined } : {}),
        size: style.size ?? shape.props.size,
        arrowheadStart: style.arrowheadStart ?? shape.props.arrowheadStart,
        arrowheadEnd: style.arrowheadEnd ?? shape.props.arrowheadEnd,
      },
    };
  }

  if (shape.type === "line") {
    const base = applyShapeOpacity(shape, style.opacity);
    const closed = isClosedPolyline(shape.props.kind, shape.props.points, shape.props.closed);
    return {
      ...base,
      props: {
        ...shape.props,
        ...(style.roughness !== undefined && canSketch(shape) ? { roughness: style.roughness || undefined } : {}),
        color: style.color ?? shape.props.color,
        fillColor: closed ? style.fillColor ?? shape.props.fillColor : shape.props.fillColor,
        strokeOpacity: style.strokeOpacity ?? shape.props.strokeOpacity,
        fillOpacity: closed ? style.fillOpacity ?? shape.props.fillOpacity : shape.props.fillOpacity,
        fill: closed ? style.fill ?? shape.props.fill : shape.props.fill,
        labelColor: style.color ?? shape.props.labelColor,
        dash: style.dash ?? shape.props.dash,
        ...(style.dash !== undefined ? { dashPattern: undefined } : {}),
        size: style.size ?? shape.props.size,
        arrowheadStart: closed ? shape.props.arrowheadStart : style.arrowheadStart ?? shape.props.arrowheadStart,
        arrowheadEnd: closed ? shape.props.arrowheadEnd : style.arrowheadEnd ?? shape.props.arrowheadEnd,
      },
    };
  }

  if (shape.type === "arc") {
    const base = applyShapeOpacity(shape, style.opacity);
    const isSector = shape.props.kind === "sector";
    return {
      ...base,
      props: {
        ...shape.props,
        color: style.color ?? shape.props.color,
        fillColor: isSector ? style.fillColor ?? shape.props.fillColor : shape.props.fillColor,
        fillOpacity: isSector ? style.fillOpacity ?? shape.props.fillOpacity : shape.props.fillOpacity,
        fill: isSector ? style.fill ?? shape.props.fill : shape.props.fill,
        strokeOpacity: style.strokeOpacity ?? shape.props.strokeOpacity,
        dash: style.dash ?? shape.props.dash,
        ...(style.dash !== undefined ? { dashPattern: undefined } : {}),
        size: style.size ?? shape.props.size,
        arrowheadStart: isSector ? shape.props.arrowheadStart : style.arrowheadStart ?? shape.props.arrowheadStart,
        arrowheadEnd: isSector ? shape.props.arrowheadEnd : style.arrowheadEnd ?? shape.props.arrowheadEnd,
      },
    };
  }

  if (shape.type === "text") {
    const base = applyShapeOpacity(shape, style.opacity);
    return {
      ...base,
      props: {
        ...shape.props,
        fill: style.fill ?? shape.props.fill,
        fillColor: style.fillColor ?? shape.props.fillColor,
        fillOpacity: style.fillOpacity ?? shape.props.fillOpacity,
        strokeColor: style.color ?? shape.props.strokeColor,
        strokeOpacity: style.strokeOpacity ?? shape.props.strokeOpacity,
        dash: style.dash ?? (style.color !== undefined || style.size !== undefined || (style.strokeOpacity ?? 0) > 0 ? shape.props.dash ?? "solid" : shape.props.dash),
        strokeWidth: style.size ?? shape.props.strokeWidth,
      },
    };
  }

  if (shape.type === "callout") {
    const base = applyShapeOpacity(shape, style.opacity);
    return {
      ...base,
      props: {
        ...shape.props,
        dash: style.dash ?? shape.props.dash,
        strokeWidth: style.size ?? shape.props.strokeWidth,
      },
    };
  }

  return applyShapeOpacity(shape, style.opacity);
}

export function isOpenArcShape(shape: OverlayShape): shape is Extract<OverlayShape, { type: "arc" }> {
  return shape.type === "arc" && shape.props.kind !== "sector";
}

import type { OverlayRegularPolygonSides } from "@/features/document";
import { clamp } from "./math";
import { getBlockArrowPolygonPoints } from "./block-arrow-geometry";
import { getRegularPolygonPoints, normalizeRegularPolygonSides } from "./regular-polygon-geometry";

export function getGeoPolygonPoints(
  geo: "triangle" | "diamond" | "pentagon" | "regularPolygon" | "blockArrow",
  width: number,
  height: number,
  apexX?: number,
  headLengthRatio?: number,
  shaftRatio?: number,
  polygonSides?: OverlayRegularPolygonSides,
): string {
  if (geo === "blockArrow") {
    return getBlockArrowPolygonPoints(width, height, headLengthRatio, shaftRatio, 1)
      .map((point) => `${point.x},${point.y}`)
      .join(" ");
  }

  if (geo === "triangle") {
    return `${clamp(apexX ?? width / 2, 1, Math.max(1, width - 1))},1 ${Math.max(1, width - 1)},${Math.max(1, height - 1)} 1,${Math.max(1, height - 1)}`;
  }

  if (geo === "diamond") {
    return `${width / 2},1 ${Math.max(1, width - 1)},${height / 2} ${width / 2},${Math.max(1, height - 1)} 1,${height / 2}`;
  }

  return getRegularPolygonPoints(
    width,
    height,
    geo === "pentagon" ? 5 : normalizeRegularPolygonSides(polygonSides),
    1,
  ).map((point) => `${point.x},${point.y}`).join(" ");
}

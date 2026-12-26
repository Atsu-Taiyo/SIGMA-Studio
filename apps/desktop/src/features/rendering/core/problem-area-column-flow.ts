import { MM_TO_PX } from "@/features/document";

const MAX_PROBLEM_AREA_MIN_HEIGHT_SEGMENTS = 1_000;

/** 文書由来の予約高を有限なページ数へ正規化する。 */
export function getSafeProblemAreaMinHeightPx(
  minHeightMm: number,
  segmentHeightPx: number,
): number {
  if (!Number.isFinite(minHeightMm) || minHeightMm <= 0) {
    return 0;
  }
  const safeSegmentHeightPx = Number.isFinite(segmentHeightPx)
    ? Math.max(1, segmentHeightPx)
    : 1;
  return Math.min(
    minHeightMm * MM_TO_PX,
    safeSegmentHeightPx * MAX_PROBLEM_AREA_MIN_HEIGHT_SEGMENTS,
  );
}

export interface TextFlowColumnBlockLayout {
  x: number;
  y: number;
  width: number;
}

export function roundTextFlowColumnBlockLayout(
  layout: TextFlowColumnBlockLayout,
): TextFlowColumnBlockLayout {
  return {
    x: Math.round(layout.x),
    y: Math.round(layout.y),
    width: Math.round(layout.width),
  };
}

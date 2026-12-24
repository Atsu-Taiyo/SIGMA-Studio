import type { OverlayPoint, PageMetrics } from "@/features/document";
import type { ImageInsertionPlace } from "@/features/drawing";
import { visiblePageArea, type PageArrangement } from "@/features/rendering/core";
import { canvasSpace, seenPaper } from "../notebook/ink-geometry";
import { placementArea } from "../overlay-canvas/figure-placement";

/** 場所を指定せずに入れる画像 (写真のボタンなど) の置き場所: 見ているページの見えている所。余白の内側に収める。 */
export function pageImagePlace(
  canvas: HTMLElement,
  arrangement: PageArrangement,
  metrics: PageMetrics,
  pageCount: number,
): ImageInsertionPlace {
  const { rect, scale } = canvasSpace(canvas);
  const shown = seenPaper(canvas);
  const { page, area } = visiblePageArea(arrangement, {
    left: (shown.left - rect.left) / scale,
    top: (shown.top - rect.top) / scale,
    width: (shown.right - shown.left) / scale,
    height: (shown.bottom - shown.top) / scale,
  }, pageCount);
  return {
    seen: { x: area.left, y: area.top, w: area.width, h: area.height },
    paper: placementArea(metrics, { x: 0, y: page * arrangement.stride }).margins,
  };
}

/** ホワイトボードでは、いま見えている所。端が無いので、収める範囲は無い。 */
export function boardImagePlace(
  canvas: HTMLElement,
  pointFromClient: (clientX: number, clientY: number) => OverlayPoint | null,
): ImageInsertionPlace | undefined {
  const shown = seenPaper(canvas);
  const from = pointFromClient(shown.left, shown.top);
  const to = pointFromClient(shown.right, shown.bottom);
  return from && to ? { seen: { x: from.x, y: from.y, w: to.x - from.x, h: to.y - from.y } } : undefined;
}

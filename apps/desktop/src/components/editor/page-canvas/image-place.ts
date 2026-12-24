import type { OverlayPoint, PageMetrics } from "@/features/document";
import type { ImageInsertionPlace } from "@/features/drawing";
import { pageIndexAtDisplayPoint, pageOrigin, pageShift, type ArrangementRect, type PageArrangement } from "@/features/rendering/core";
import { canvasSpace, seenPaper } from "../notebook/ink-geometry";
import { placementArea } from "../overlay-canvas/figure-placement";

/**
 * 見ているページと、そのページのうち見えている所 (モデル座標)。`seen` は表示座標で見えている範囲。
 *
 * 見ているページは、見えている所の真ん中にあるページ。2 列で真ん中がページの間に来たら左のページにする
 * (2 ページとも見えているときのページ番号の表示も左のページ)。
 */
export function visiblePageArea(
  arrangement: PageArrangement,
  seen: ArrangementRect,
  pageCount: number,
): { page: number; area: ArrangementRect } {
  const halfColumnGap = arrangement.columns === 1 ? 0 : (arrangement.columnPitch - arrangement.pageWidth) / 2;
  const page = Math.min(Math.max(1, pageCount) - 1, pageIndexAtDisplayPoint(arrangement, {
    x: seen.left + seen.width / 2 - halfColumnGap,
    y: seen.top + seen.height / 2,
  }));
  const origin = pageOrigin(arrangement, page);
  const shift = pageShift(arrangement, page);
  const left = Math.max(seen.left, origin.x);
  const top = Math.max(seen.top, origin.y);
  return {
    page,
    area: {
      left: left - shift.x,
      top: top - shift.y,
      width: Math.max(0, Math.min(seen.left + seen.width, origin.x + arrangement.pageWidth) - left),
      height: Math.max(0, Math.min(seen.top + seen.height, origin.y + arrangement.pageHeight) - top),
    },
  };
}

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

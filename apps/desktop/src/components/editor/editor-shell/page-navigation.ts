import { PAGE_NAVIGATOR_SCROLL_PADDING_PX } from "@/components/editor/editor-shell/constants";
import { readCanvasPageArrangement } from "@/components/editor/page-canvas/page-arrangement-dom";
import { pageOrigin } from "@/features/rendering/core";
import {
  getPageMetrics,
  mmToPx,
  normalizePageLayout,
  PAGE_GAP_PX,
  type SigmaDocument,
} from "@/features/document";

export function getVisibleEditorPageNumber(
  scroller: HTMLElement | null,
  document: SigmaDocument,
  zoom: number,
): number | null {
  const canvas = scroller?.querySelector<HTMLElement>(".page-canvas");
  if (!scroller || !canvas) {
    return null;
  }

  const { pageStride } = getEditorPageNavigationMetrics(document);
  const zoomScale = Math.max(0.01, zoom / 100);
  const canvasRect = canvas.getBoundingClientRect();
  const viewportRect = scroller.getBoundingClientRect();
  // 見えている範囲は «紙の中» に限る。ビューポートを丸ごとモデル座標へ割り戻すと、
  // 縮小するほど下端が紙の外まで伸びて、スクロールしていないのに最終ページを指す
  // (実測: 3ページの教材を 10% にすると、1ページ目が画面上端にあるのに「3 / 3」)。
  // 高さが取れない環境 (レイアウト前・テストのスタブ) では従来どおり無制限にする。
  // height ではなく bottom - top で採る。DOMRect なら同じ値だが、こちらは
  // 「top と bottom しか持たない矩形」でも成立する。
  const renderedHeight = canvasRect.bottom - canvasRect.top;
  const contentHeight = renderedHeight > 0
    ? renderedHeight / zoomScale
    : Number.POSITIVE_INFINITY;
  const visibleTop = Math.min(Math.max(0, (viewportRect.top - canvasRect.top) / zoomScale), contentHeight);
  const visibleBottom = Math.min(
    Math.max(visibleTop, (viewportRect.bottom - canvasRect.top) / zoomScale),
    contentHeight,
  );
  const focusY = visibleTop + (visibleBottom - visibleTop) * 0.5;
  // 2 ページ並びでは縦の刻み 1 つが 1 行 (2 ページ)。その行の左のページを今のページとする。
  const pagesPerRow = readCanvasPageArrangement(canvas)?.columns ?? 1;

  return Math.max(1, Math.floor(focusY / pageStride) * pagesPerRow + 1);
}

/**
 * How far below the top of the view a page comes to lie. `covered` is how far down something floats over the paper: it
 * may lie on the blank at the head of the page, and not on what is written there.
 */
export function pageTopInset(document: SigmaDocument, zoomScale: number, covered = 0): number {
  const { marginsMm, header } = normalizePageLayout(document.pageLayout);
  const blank = mmToPx(header?.enabled ? Math.min(header.offsetMm, marginsMm.top) : marginsMm.top);
  return Math.max(PAGE_NAVIGATOR_SCROLL_PADDING_PX, covered - blank * zoomScale);
}

export function scrollEditorCanvasToPage(
  scroller: HTMLElement | null,
  document: SigmaDocument,
  zoom: number,
  pageNumber: number,
  behavior: ScrollBehavior = "smooth",
  covered = 0,
): boolean {
  const canvas = scroller?.querySelector<HTMLElement>(".page-canvas");
  if (!scroller || !canvas || !Number.isFinite(pageNumber)) {
    return false;
  }

  const { pageStride } = getEditorPageNavigationMetrics(document);
  const zoomScale = Math.max(0.01, zoom / 100);
  const canvasRect = canvas.getBoundingClientRect();
  const scrollerRect = scroller.getBoundingClientRect();
  const canvasTopInScroller = canvasRect.top - scrollerRect.top + scroller.scrollTop;
  const pageIndex = Math.max(0, Math.floor(pageNumber) - 1);
  const arrangement = readCanvasPageArrangement(canvas);
  const pageTop = (arrangement ? pageOrigin(arrangement, pageIndex).y : pageIndex * pageStride) * zoomScale;

  scroller.scrollTo({
    top: Math.max(0, canvasTopInScroller + pageTop - pageTopInset(document, zoomScale, covered)),
    behavior,
  });
  return true;
}

export function getEditorPageNavigationMetrics(document: SigmaDocument): { pageStride: number } {
  const metrics = getPageMetrics(normalizePageLayout(document.pageLayout));
  return {
    pageStride: metrics.page.heightPx + PAGE_GAP_PX,
  };
}

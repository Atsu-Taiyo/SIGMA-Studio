// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { getDefaultPageLayout, getPageMetrics, PAGE_GAP_PX, type OverlayBounds } from "@/features/document";
import { createPageArrangement } from "@/features/rendering/core";
import { boardImagePlace, pageImagePlace } from "./image-place";

const metrics = getPageMetrics(getDefaultPageLayout());
const { widthPx, heightPx } = metrics.page;
const { leftPx, topPx } = metrics.margins;
const arrangement = (mode: "single" | "spread") => createPageArrangement({ mode, pageWidth: widthPx, pageHeight: heightPx, pageGap: PAGE_GAP_PX });

/** 用紙の大きさは整数でない。 */
const rounded = ({ x, y, w, h }: OverlayBounds) => [x, y, w, h].map(Math.round);

/** 画面の (100, 80) から 800 × 600 見える所に、`width` 幅の紙が、2倍の大きさで `left`・`top` から描かれている。 */
function paper(width: number, left: number, top: number) {
  const room = document.createElement("div");
  room.className = "editor-canvas";
  room.getBoundingClientRect = () => new DOMRect(100, 80, 800, 600);
  const canvas = document.createElement("div");
  canvas.className = "page-canvas";
  canvas.style.width = `${width}px`;
  canvas.getBoundingClientRect = () => new DOMRect(left, top, width * 2, 20_000);
  room.append(canvas);
  document.body.replaceChildren(room);
  return canvas;
}

it("is what is seen of the page one looks at, and the inside of its margins", () => {
  const { stride } = arrangement("single");
  // 3ページ目の (50, 200) が、見える所の左上にある。
  const canvas = paper(widthPx, 100 - 50 * 2, 80 - (2 * stride + 200) * 2);
  const place = pageImagePlace(canvas, arrangement("single"), metrics, 3);
  expect(rounded(place.seen)).toEqual([50, Math.round(2 * stride + 200), 400, 300]);
  expect(place.paper).toEqual({ x: leftPx, y: 2 * stride + topPx, w: metrics.content.widthPx, h: metrics.content.heightPx });
});

it("is on the right page of two side by side when that one is seen", () => {
  const { stride, columnPitch } = arrangement("spread");
  // 上の段の右のページ (2ページ目) の (50, 200) が、見える所の左上にある。
  const canvas = paper(columnPitch + widthPx, 100 - (columnPitch + 50) * 2, 80 - 200 * 2);
  const place = pageImagePlace(canvas, arrangement("spread"), metrics, 4);
  expect(rounded(place.seen)).toEqual([50, Math.round(stride + 200), 400, 300]);
  expect(place.paper).toMatchObject({ x: leftPx, y: stride + topPx });
});

it("is what is seen of a board, which has no margins", () => {
  const canvas = paper(widthPx, 100, 80);
  const place = boardImagePlace(canvas, (x, y) => ({ x: (x - 100) / 2 - 900, y: (y - 80) / 2 - 700 }));
  expect(place).toEqual({ seen: { x: -900, y: -700, w: 400, h: 300 } });
  expect(boardImagePlace(canvas, () => null)).toBeUndefined();
});

// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { getShapeVisualBounds } from "@/features/drawing";

import { PointHandles, SolidEdgeHighlight } from "./selection-handles";
import { OverlayShapeReadOnlyView } from "./shape-renderer";
import type { OverlayPoint, OverlayShape } from "./types";

const PEN = { color: "#111111", labelColor: "#111111", fill: "none", dash: "solid", size: "m" };
/** 図形と、描かれる範囲の真ん中と、反転していないときのつまみ。どれも紙の上の位置で、図形の左上は (100, 50)。 */
const FIGURES: Array<[name: string, figure: { type: string; props: object }, middle: OverlayPoint, handles: OverlayPoint[]]> = [
  ["三角形", { type: "geo", props: { geo: "triangle", w: 120, h: 80, apexX: 30, ...PEN } }, { x: 160, y: 90 }, [{ x: 130, y: 50 }]],
  ["太矢印", { type: "geo", props: { geo: "blockArrow", w: 120, h: 80, headLengthRatio: 0.25, shaftRatio: 0.5, ...PEN } }, { x: 160, y: 90 }, [{ x: 190, y: 90 }, { x: 145, y: 70 }]],
  ["吹き出し", { type: "callout", props: { w: 160, h: 80, radius: 20, blocks: [], strokeWidth: "m", ...PEN,
    tail: { baseStart: { x: 40, y: 80 }, baseEnd: { x: 70, y: 80 }, tip: { x: 20, y: 110 } } } }, { x: 180, y: 105 },
    [{ x: 105.86, y: 55.86 }, { x: 120, y: 160 }, { x: 140, y: 130 }, { x: 170, y: 130 }]],
  // 右下の四半円。描かれるのは円の右下だけなので、真ん中は円の中心 (160, 110) ではない。
  ["円弧", { type: "arc", props: { kind: "arc", r: 60, startAngle: 0, endAngle: Math.PI / 2, ...PEN } }, { x: 190, y: 140 }, [{ x: 220, y: 110 }, { x: 160, y: 170 }]],
  ["折れ線", { type: "line", props: { kind: "polyline", closed: false, points: [{ x: 0, y: 0 }, { x: 60, y: 80 }, { x: 200, y: 20 }], ...PEN } }, { x: 200, y: 90 },
    [{ x: 130, y: 90 }, { x: 230, y: 100 }, { x: 100, y: 50 }, { x: 160, y: 130 }, { x: 300, y: 70 }]],
  ["矢印", { type: "arrow", props: { start: { x: 0, y: 0 }, end: { x: 80, y: 40 }, arrowheadEnd: "arrow", ...PEN } }, { x: 140, y: 70 }, [{ x: 100, y: 50 }, { x: 180, y: 90 }]],
  ["三角錐", { type: "geo", props: { geo: "pyramid", baseSides: 3, w: 120, h: 80, solidPoints: [{ x: 0, y: 60 }, { x: 90, y: 80 }, { x: 120, y: 50 }, { x: 40, y: 0 }], ...PEN } }, { x: 160, y: 90 },
    [{ x: 100, y: 110 }, { x: 190, y: 130 }, { x: 220, y: 100 }, { x: 140, y: 50 }]],
];

const near = (value: number) => Math.round(value * 100) / 100 + 0;

/** つまみの紙の上の位置。図形が回っているときは、回す前の位置 (回すのは枠の CSS)。 */
function handlesOf(shape: OverlayShape): OverlayPoint[] {
  const bounds = getShapeVisualBounds(shape);
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <PointHandles shape={shape} bounds={bounds} onPointPointerDown={vi.fn()} onLineInsertPointerDown={vi.fn()} />,
  );
  // `left:calc(50% + 12px)`: 枠の真ん中からの距離。
  return Array.from(host.children, (handle) => {
    const [x, y] = Array.from(handle.getAttribute("style")!.matchAll(/calc\(50% \+ (.+?)px\)/g), ([, away]) => Number(away));
    return { x: near(bounds.x + bounds.w / 2 + x), y: near(bounds.y + bounds.h / 2 + y) };
  });
}

/** 画面の図形が反転する軸の、紙の上の位置。 */
function mirrorOf(shape: OverlayShape): OverlayPoint {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<OverlayShapeReadOnlyView shape={shape} assets={{}} />);
  const { left, top, width, height, transform, transformOrigin } = (host.firstElementChild as HTMLElement).style;
  expect(transform).toBe("scale(-1, 1)");
  const [x, y] = transformOrigin === "center" ? [parseFloat(width) / 2, parseFloat(height) / 2] : transformOrigin.split(" ").map(parseFloat);
  return { x: near(parseFloat(left) + x), y: near(parseFloat(top) + y) };
}

it.each(FIGURES)("点のつまみは、反転した図形でも描かれている側に出る: %s", (_, figure, middle, handles) => {
  const shape = { id: "figure", x: 100, y: 50, ...figure } as unknown as OverlayShape;
  expect(handlesOf(shape)).toEqual(handles);
  expect(mirrorOf({ ...shape, flipX: true } as OverlayShape)).toEqual(middle);
  for (const rotation of [0, 0.6]) for (const [flipX, flipY] of [[true, false], [false, true], [true, true]]) {
    expect(handlesOf({ ...shape, rotation, flipX, flipY } as OverlayShape), JSON.stringify({ rotation, flipX, flipY })).toEqual(handles.map(({ x, y }) => (
      { x: near(flipX ? middle.x * 2 - x : x), y: near(flipY ? middle.y * 2 - y : y) }
    )));
  }
});

it("立体の選んだ辺の印は、反転した図形でも両端の頂点のつまみを結ぶ", () => {
  const [, figure] = FIGURES[FIGURES.length - 1];
  const solid = { id: "figure", x: 100, y: 50, flipX: true, ...figure } as unknown as Extract<OverlayShape, { type: "geo" }>;
  const bounds = getShapeVisualBounds(solid);
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<SolidEdgeHighlight shape={solid} bounds={bounds} edge={0} />);
  const ends = host.querySelector(".core")!.getAttribute("points")!.split(" ").map((point) => {
    const [x, y] = point.split(",").map(Number);
    return { x: near(bounds.x + x), y: near(bounds.y + y) };
  });
  expect(ends).toEqual(handlesOf(solid).slice(0, 2));
});

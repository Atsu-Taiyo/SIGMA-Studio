import type { OverlayGraphShape, OverlayLineShape, OverlayTextShape, ParagraphNode } from "@/features/document";

import type { TemplateBuilder } from "./build";

const ink = "#222222";

// 14 px の印は文字でなく、SIGMA の折れ線を一筆で描く。必ず隣に用途を示す日本語を置く。
// 先頭の全角空白に収めるため、図だけを外しても本文は読める。
const marks = {
  pencil: [[0, 13], [1, 9], [10, 0], [13, 3], [4, 12], [0, 13], [1, 9], [4, 12]],
  check: [[0, 7], [5, 12], [14, 1]],
  thirds: [[0, 1], [15, 1], [15, 12], [0, 12], [0, 1], [5, 1], [5, 12], [10, 12], [10, 1]],
  gap: [[0, 0], [14, 0], [7, 0], [7, 12], [4, 9], [7, 12], [10, 9], [7, 12], [7, 14], [12, 14], [2, 14]],
};

export function worksheetMark(
  b: TemplateBuilder, kind: keyof typeof marks, anchor: ParagraphNode, x: number, y: number,
): OverlayLineShape {
  return {
    id: b.id(kind), type: "line", x, y,
    anchor: { type: "block", blockId: anchor.id, dx: 1, dy: 4 },
    props: {
      kind: "polyline", points: marks[kind].map(([x, y]) => ({ x, y })),
      closed: false, color: ink, dash: "solid", size: "s", strokeScale: kind === "check" ? 1.3 : 0.95,
    },
  };
}

/** 軸・点名は数式のまま編集できる文字。プロットを拡縮すると同じ位置に追従する。 */
export function graphLabel(
  b: TemplateBuilder, graph: OverlayGraphShape, tex: string, left: number, top: number, width = 14, size = 9,
): OverlayTextShape {
  return {
    id: b.id("label"), type: "text", x: graph.x + left, y: graph.y + top,
    anchor: { type: "shape", shapeId: graph.id, dx: 0, dy: 0, rx: left / graph.props.w, ry: top / graph.props.h },
    props: {
      w: width, h: 15, color: ink, size: "s", fontSize: size,
      blocks: [b.p([b.math(tex, { size })], { align: "center" })],
    },
  };
}

interface NumberLineOptions {
  anchor: ParagraphNode;
  x: number;
  y: number;
  dx: number;
  dy: number;
  width: number;
  min: number;
  max: number;
  points: { at: number; label: string; width: number; above?: boolean; hollow?: boolean }[];
  /** 条件を満たす半直線を太線にする場合の境界。 */
  shadeFrom?: number;
}

export function worksheetNumberLine(
  b: TemplateBuilder, { anchor, x, y, dx, dy, width, min, max, points, shadeFrom }: NumberLineOptions,
): [OverlayGraphShape, ...OverlayTextShape[]] {
  const height = 24;
  const entries = points.map((point) => ({ ...point, id: b.id("point") }));
  const graph: OverlayGraphShape = {
    id: b.id("number_line"), type: "graph2dShape", x, y,
    anchor: { type: "block", blockId: anchor.id, dx, dy },
    props: {
      boundsMode: "plot", w: width, h: height,
      spec: {
        kind: "numberLine", title: "", width: width + 62, height: height + 50,
        viewBox: { xMin: String(min), xMax: String(max), yMin: "-1", yMax: "1" },
        axes: {
          grid: false, showTicks: false, showX: true, showY: false,
          xLabel: "", yLabel: "", originLabel: "", xAxisEndStyle: "none", axisColor: ink, axisStrokeWidth: 1,
        },
        curves: shadeFrom === undefined ? [] : [{
          id: b.id("interval"), mode: "yOfX", expr: "0", color: ink,
          strokeWidth: 3.5, domain: { min: String(shadeFrom), max: String(max) },
        }],
        points: entries.map(({ id, at, label, above, hollow }) => ({
          id, x: String(at), y: "0", label, labelPlacement: above ? "n" : "s",
          fill: hollow ? "none" : "solid", radius: 3, color: ink,
        })),
      },
    },
  };
  const labels = entries.map((entry) => graphLabel(b, graph, entry.label,
    (entry.at - min) / (max - min) * width - entry.width / 2, entry.above ? -10 : 16, entry.width, 8.5));
  graph.props.pointLabelTextShapeIdsByPointId = Object.fromEntries(entries.map(({ id }, i) => [id, labels[i].id]));
  return [graph, ...labels];
}

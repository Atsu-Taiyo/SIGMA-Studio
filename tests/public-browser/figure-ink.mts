import { expect, test as base, type Page } from "@playwright/test";

/**
 * 図の検査 (流す形・紙面) で共有する見本の図と、描かれた範囲の測り方。
 *
 * 図は `<svg>` の中の `<foreignObject>` (HTML) で描く。WebKit (Safari) は foreignObject の中の層
 * (position・transform を持つ要素。グラフや MathLive の数式) に、SVG の拡大縮小と viewBox のずらしを
 * 当てない (WebKit Bug 23113)。レイアウトの値 (`getBoundingClientRect`) は正しいまま描画だけがずれるので、
 * 画面を撮って色ごとの描かれた範囲 (インク) を測る。
 */

/**
 * 色相 (度) で見分ける。ほかの文字・線は灰色なので拾わない。曲線と長方形が重なる角では 2 色が混ざり、
 * 赤紫〜紫の画素ができるので、ほかの 2 色はその間に無い色相 (緑・青緑) にする。
 */
export const INK = {
  /** グラフの曲線 (foreignObject の中の HTML が描く SVG)。 */
  curve: { hex: "#c2410c", hue: 17 },
  /** グラフの描画域に重ねた長方形 (図の SVG がじかに描く)。 */
  frame: { hex: "#2563eb", hue: 221 },
  /** 図形の文字に書いた数式 (MathLive)。数える画素が多くなるよう、太字で大きく書く。 */
  label: { hex: "#16a34a", hue: 142 },
  /** 表の罫線。 */
  table: { hex: "#0d9488", hue: 175 },
} as const;
type InkName = keyof typeof INK;
export const INK_NAMES = Object.keys(INK) as InkName[];

/**
 * Linux の Chromium は文字をサブピクセル (LCD) で描き、灰色の文字 (目盛りの数字・表・本文) の縁に色の
 * 付いた画素ができる。それを図の色と数えないよう、Chromium ではサブピクセルの文字を切る。
 */
export const figureInkTest = base.extend({
  launchOptions: [async ({ launchOptions, browserName }, use) => {
    await use(browserName === "chromium"
      ? { ...launchOptions, args: [...(launchOptions.args ?? []), "--disable-lcd-text"] }
      : launchOptions);
  }, { scope: "worker" }],
});

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function expectInside(inner: Box, outer: Box, message: string, tolerance = 2) {
  expect(inner.left, `${message} (left)`).toBeGreaterThanOrEqual(outer.left - tolerance);
  expect(inner.top, `${message} (top)`).toBeGreaterThanOrEqual(outer.top - tolerance);
  expect(inner.right, `${message} (right)`).toBeLessThanOrEqual(outer.right + tolerance);
  expect(inner.bottom, `${message} (bottom)`).toBeLessThanOrEqual(outer.bottom + tolerance);
}

/** 画面を撮った PNG から、色ごとに描かれた範囲を画像の座標で返す (無ければ null)。 */
export async function measureInk(page: Page, png: Buffer): Promise<Record<InkName, Box | null>> {
  const hues = Object.fromEntries(Object.entries(INK).map(([name, { hue }]) => [name, hue]));
  return page.evaluate(async ({ source, hues }) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    const boxes: Record<string, { left: number; top: number; right: number; bottom: number } | null> = {};
    const counts: Record<string, number> = {};
    for (const name of Object.keys(hues)) {
      boxes[name] = null;
      counts[name] = 0;
    }
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4;
        const red = data[offset]!;
        const green = data[offset + 1]!;
        const blue = data[offset + 2]!;
        const max = Math.max(red, green, blue);
        const chroma = max - Math.min(red, green, blue);
        // 灰色 (文字・軸・格子) と、白に溶けた縁の薄い画素は数えない。
        if (chroma < 60) {
          continue;
        }
        const sector = max === red
          ? ((green - blue) / chroma + 6) % 6
          : max === green
            ? (blue - red) / chroma + 2
            : (red - green) / chroma + 4;
        const hue = sector * 60;
        for (const [name, target] of Object.entries(hues)) {
          const distance = Math.min(Math.abs(hue - target), 360 - Math.abs(hue - target));
          if (distance > 15) {
            continue;
          }
          counts[name] += 1;
          const box = boxes[name];
          boxes[name] = box
            ? { left: Math.min(box.left, x), top: Math.min(box.top, y), right: Math.max(box.right, x + 1), bottom: Math.max(box.bottom, y + 1) }
            : { left: x, top: y, right: x + 1, bottom: y + 1 };
        }
      }
    }
    // 数画素のにじみは描かれたものに数えない。
    for (const name of Object.keys(hues)) {
      if (counts[name]! < 20) {
        boxes[name] = null;
      }
    }
    return boxes as Record<InkName, Box | null>;
  }, { source: `data:image/png;base64,${png.toString("base64")}`, hues });
}

/** 固定先の段落の左上からのずれ (px)。 */
interface FigureOffset {
  dx: number;
  dy: number;
}

/** グラフに、描画域と同じ位置・大きさ (420×300px) の長方形を重ね、数式の文字を添えた図。 */
export function createGraphFigure(blockId: string, { dx, dy }: FigureOffset) {
  return [
    {
      id: "shape_graph",
      type: "graph2dShape",
      x: 0,
      y: 0,
      rotation: 0,
      anchor: { type: "block", blockId, dx, dy },
      props: {
        boundsMode: "plot",
        w: 420,
        h: 300,
        spec: {
          kind: "cartesian",
          title: "",
          width: 420,
          height: 300,
          viewBox: { xMin: "-2", xMax: "2", yMin: "-1", yMax: "4" },
          axes: { grid: true, showX: true, showY: true, showTicks: true, xTickStep: "1", yTickStep: "1" },
          curves: [{ id: "curve_parabola", expr: "x^2", mode: "yOfX", color: INK.curve.hex }],
        },
      },
    },
    {
      id: "shape_label",
      type: "text",
      x: 0,
      y: 0,
      rotation: 0,
      // 描画域の上のほう、曲線と軸の目盛りの文字から離れたところに置く。
      anchor: { type: "block", blockId, dx: dx + 230, dy: dy + 32 },
      props: {
        w: 96,
        h: 36,
        color: INK.label.hex,
        size: "xl",
        blocks: [{
          type: "paragraph",
          id: "shape_label_p",
          children: [{ type: "mathInline", id: "m_label", tex: "\\boldsymbol{y=x^2}", display: "inline" }],
        }],
      },
    },
    {
      id: "shape_frame",
      type: "geo",
      x: 0,
      y: 0,
      rotation: 0,
      anchor: { type: "block", blockId, dx, dy },
      props: {
        geo: "rectangle",
        w: 420,
        h: 300,
        color: INK.frame.hex,
        fill: "none",
        dash: "solid",
        size: "m",
        label: "",
        labelColor: "#111111",
      },
    },
  ];
}

/** 文字と数式のセルを持つ表 (300×60px)。 */
export function createTableFigure(blockId: string, { dx, dy }: FigureOffset) {
  return {
    id: "shape_table",
    type: "tableShape",
    x: 0,
    y: 0,
    rotation: 0,
    anchor: { type: "block", blockId, dx, dy },
    props: {
      w: 300,
      h: 60,
      table: {
        version: 1,
        kind: "plain",
        columns: [{ id: "column_0", width: { mode: "auto" } }, { id: "column_1", width: { mode: "auto" } }],
        rows: [{ id: "row_0", height: { mode: "auto" } }],
        cells: [
          { id: "cell_0_0", rowId: "row_0", columnId: "column_0", content: [{ type: "paragraph", id: "cell_0_0_p", children: [{ type: "text", text: "TABLE_CELL" }] }] },
          { id: "cell_0_1", rowId: "row_0", columnId: "column_1", content: [{ type: "paragraph", id: "cell_0_1_p", children: [{ type: "mathInline", id: "m_cell", tex: "\\frac{1}{2}", display: "inline" }] }] },
        ],
        grid: { borderColor: INK.table.hex, borderWidth: 2 },
        defaultCellStyle: {},
      },
    },
  };
}

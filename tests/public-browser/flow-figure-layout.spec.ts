import { expect, test as base, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { SigmaDocument } from "@sigma-studio/viewer";

/**
 * `@sigma-studio/viewer/server` の流す形で、段落に固定した図がコンテナの幅に収まり、図の中の HTML
 * (グラフ・文字・数式・表) が SVG の図形と同じ位置に描かれることを、スマホ幅と PC 幅で確かめる。
 *
 * 図は `<svg>` の中の `<foreignObject>` (HTML) で描く。WebKit (Safari) は foreignObject の中の層
 * (position・transform を持つ要素。グラフや MathLive の数式) に、SVG の拡大縮小と viewBox のずらしを
 * 当てない (WebKit Bug 23113)。レイアウトの値 (`getBoundingClientRect`) は正しいまま描画だけがずれるので、
 * 画面を撮って色ごとの描かれた範囲 (インク) を測る。
 *
 * 縮める値は図の枠の style 属性で渡す。値が届かないとき (CSP で style 属性を禁じたホスト、古い版の
 * HTML、`@property` の無いブラウザ) は、枠の大きさを保ったまま viewBox で縮める形に戻ることも確かめる。
 *
 * WebKit と Firefox では `pnpm run viewer:build && pnpm run test:public-browser:engines` で流す
 * (CI は Chromium だけ)。
 */
const WIDTHS = [390, 1280] as const;

/**
 * Linux の Chromium は文字をサブピクセル (LCD) で描き、灰色の文字 (目盛りの数字・表・本文) の縁に色の
 * 付いた画素ができる。それを図の色と数えないよう、Chromium ではサブピクセルの文字を切る。
 */
const test = base.extend({
  launchOptions: [async ({ launchOptions, browserName }, use) => {
    await use(browserName === "chromium"
      ? { ...launchOptions, args: [...(launchOptions.args ?? []), "--disable-lcd-text"] }
      : launchOptions);
  }, { scope: "worker" }],
});

/**
 * 色相 (度) で見分ける。ほかの文字・線は灰色なので拾わない。曲線と長方形が重なる角では 2 色が混ざり、
 * 赤紫〜紫の画素ができるので、ほかの 2 色はその間に無い色相 (緑・青緑) にする。
 */
const INK = {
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

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 図の値を style 属性で渡せないとき、viewBox で縮める形に戻ることを確かめる場合。 */
const FALLBACKS = [
  {
    name: "the host forbids style attributes (CSP)",
    // 配布の CSS は nonce で許し、style 属性はすべて禁じる。
    page: { csp: true },
  },
  {
    name: "the HTML comes from an older version without the scaling values",
    // 0.548.0 までの HTML は、図の枠に紙面での幅だけを渡していた。
    page: { html: (html: string) => html.replace(/;?--sigma-doc-flow-figure-(?:natural-width|ratio):[^;"]*/g, "") },
  },
  {
    name: "the browser has no @property",
    // Safari 16.4・Firefox 128 より前と同じく、登録が無い。
    page: { styles: (styles: string) => styles.replace(/@property\s[^{]+\{[^}]*\}/g, "") },
  },
] as const;

interface FlowPageOptions {
  /** ホストのページの書字方向 (`<main dir>`)。 */
  dir?: "rtl";
  csp?: boolean;
  html?: (html: string) => string;
  styles?: (styles: string) => string;
}

/**
 * サーバーで描いた HTML を、JavaScript なしで読むページとして開く。図の枠の大きさは CSS だけで決まる。
 * ホストのページによくある CSS のリセット (`svg { max-width: 100%; max-height: 100% }`) も置く。
 */
async function openFlowPage(page: Page, width: number, options: FlowPageOptions = {}) {
  const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
  const styles = await readFile(require.resolve("@sigma-studio/viewer/styles.css"), "utf8");
  const { html, errors, omittedShapeIds } = renderSigmaDocHtml(createFigureDocument());
  expect(errors).toEqual([]);
  expect(omittedShapeIds).toEqual([]);

  const nonce = "flow-figure-layout";
  const csp = options.csp ? `<meta http-equiv="Content-Security-Policy" content="style-src 'nonce-${nonce}'">` : "";
  const style = (css: string) => `<style nonce="${nonce}">${css}</style>`;
  await page.setViewportSize({ width, height: 900 });
  await page.setContent(
    `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${csp}${style("img,svg{display:block;max-width:100%;max-height:100%}")}${style(options.styles?.(styles) ?? styles)}${style("body{margin:0;padding:16px}main{max-width:720px;margin:0 auto}")}</head><body><main${options.dir ? ` dir="${options.dir}"` : ""}>${options.html?.(html) ?? html}</main></body></html>`,
    { waitUntil: "load" },
  );
}

// 右から左に読むページでも、縮める前の SVG は枠の左端から縮む (右寄せになって左に切れない)。
for (const [width, dir] of WIDTHS.flatMap((width) => [[width, undefined], [width, "rtl"]] as const)) {
  test(`flow figures fit a ${width}px ${dir ? `${dir} ` : ""}page and draw their HTML where the SVG puts it`, async ({ page }) => {
    await openFlowPage(page, width, { dir });

    const layout = await page.evaluate(() => {
      const toBox = (rect: DOMRect) => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
      const article = document.querySelector<HTMLElement>("[data-sigma-doc-flow]")!;
      const figure = (anchor: string) => document.querySelector<HTMLElement>(`[data-sigma-doc-flow-figure="${anchor}"]`)!;
      const graphFigure = figure("p_graph_slot");
      const tableFigure = figure("p_table_host");
      // 図 1 の foreignObject はグラフと数式の 2 つ。小さいほうが数式の文字。
      const graphObjects = Array.from(graphFigure.querySelectorAll("foreignObject"))
        .map((element) => element.getBoundingClientRect())
        .sort((left, right) => left.width * left.height - right.width * right.height);
      return {
        pageScrollWidth: document.documentElement.scrollWidth,
        pageClientWidth: document.documentElement.clientWidth,
        article: toBox(article.getBoundingClientRect()),
        graphFigure: toBox(graphFigure.getBoundingClientRect()),
        /** 図の紙面での幅 (SVG の width 属性)。 */
        graphNaturalWidth: graphFigure.querySelector("svg")!.width.baseVal.value,
        graphFigureNext: toBox(graphFigure.nextElementSibling!.getBoundingClientRect()),
        labelObject: toBox(graphObjects[0]!),
        graphObjectCount: graphObjects.length,
        tableFigure: toBox(tableFigure.getBoundingClientRect()),
        tableFigureNext: toBox(tableFigure.nextElementSibling!.getBoundingClientRect()),
        tableObject: toBox(tableFigure.querySelector("foreignObject")!.getBoundingClientRect()),
      };
    });

    // 図の枠はページを横に伸ばさず、本文の幅に収まる。
    expect(layout.pageScrollWidth).toBeLessThanOrEqual(layout.pageClientWidth);
    for (const box of [layout.graphFigure, layout.tableFigure]) {
      expect(box.left).toBeGreaterThanOrEqual(layout.article.left - 0.5);
      expect(box.right).toBeLessThanOrEqual(layout.article.right + 0.5);
    }
    expect(layout.graphObjectCount).toBe(2);

    const ink = await measureInk(page);
    // 図の中のものがページの中に描かれている (はみ出して画面の外に出ていない)。
    for (const name of Object.keys(INK) as InkName[]) {
      expect(ink[name], `${name} is drawn on the page`).not.toBeNull();
    }
    const curve = ink.curve!;
    const frame = ink.frame!;
    const label = ink.label!;
    const table = ink.table!;

    // グラフ (HTML) と、その描画域に重ねた長方形 (SVG) が重なる。y = x² は描画域の左上と右上の角を通る。
    expect(Math.abs(curve.left - frame.left), "curve vs frame (left)").toBeLessThanOrEqual(4);
    expect(Math.abs(curve.right - frame.right), "curve vs frame (right)").toBeLessThanOrEqual(4);
    expect(Math.abs(curve.top - frame.top), "curve vs frame (top)").toBeLessThanOrEqual(4);

    // 長方形 (紙面で幅 420px) は、図の枠の幅 ÷ 紙面での幅の比で縮む (二重に縮まない)。
    const scale = (layout.graphFigure.right - layout.graphFigure.left) / layout.graphNaturalWidth;
    expect(Math.abs(frame.right - frame.left - 420 * scale), "frame width").toBeLessThanOrEqual(4);

    // 図が描くものはすべて図の枠の中にあり、あとの段落に重ならない。
    expectInside(curve, layout.graphFigure, "curve in figure");
    expectInside(frame, layout.graphFigure, "frame in figure");
    expectInside(label, layout.labelObject, "math label in its box");
    expectInside(table, layout.tableObject, "table in its box");
    expectInside(table, layout.tableFigure, "table in figure");
    expect(Math.max(curve.bottom, frame.bottom, label.bottom)).toBeLessThanOrEqual(layout.graphFigureNext.top);
    expect(table.bottom).toBeLessThanOrEqual(layout.tableFigureNext.top);
  });
}

for (const fallback of FALLBACKS) {
  test(`flow figures keep their frame and scale by viewBox when ${fallback.name}`, async ({ page }) => {
    await openFlowPage(page, 390, fallback.page);

    const layout = await page.evaluate(() => {
      const toBox = (rect: DOMRect) => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
      const article = document.querySelector<HTMLElement>("[data-sigma-doc-flow]")!;
      return {
        pageScrollWidth: document.documentElement.scrollWidth,
        pageClientWidth: document.documentElement.clientWidth,
        article: toBox(article.getBoundingClientRect()),
        figures: Array.from(document.querySelectorAll<HTMLElement>("[data-sigma-doc-flow-figure]")).map((figure) => {
          const svg = figure.querySelector("svg")!;
          return {
            anchor: figure.dataset.sigmaDocFlowFigure!,
            figure: toBox(figure.getBoundingClientRect()),
            svg: toBox(svg.getBoundingClientRect()),
            /** SVG の width・height 属性 (紙面での大きさ) の比。 */
            ratio: svg.height.baseVal.value / svg.width.baseVal.value,
            transform: getComputedStyle(svg).transform,
            next: toBox(figure.nextElementSibling!.getBoundingClientRect()),
            /** 枠に効いている値と、SVG で登録したプロパティの値 (登録が無ければ書いたままの 100cqw)。 */
            figureWidthValue: getComputedStyle(figure).getPropertyValue("--sigma-doc-flow-figure-width").trim(),
            naturalWidthValue: getComputedStyle(figure).getPropertyValue("--sigma-doc-flow-figure-natural-width").trim(),
            inlineSizeValue: getComputedStyle(svg).getPropertyValue("--sigma-doc-flow-figure-inline-size").trim(),
          };
        }),
      };
    });

    expect(layout.figures).toHaveLength(2);
    // 場合を作れていることを確かめる。
    const [first] = layout.figures;
    if ("csp" in fallback.page) {
      expect(first!.figureWidthValue, "the style attribute is blocked").toBe("");
    } else if ("html" in fallback.page) {
      expect(first!.figureWidthValue).not.toBe("");
      expect(first!.naturalWidthValue, "the older HTML has no natural width").toBe("");
    } else {
      expect(first!.naturalWidthValue).not.toBe("");
      expect(first!.inlineSizeValue, "the property is not registered").toBe("100cqw");
    }

    // 図の枠は本文の幅に収まり、SVG の縦横比の高さを取る。SVG は枠いっぱいに viewBox で縮み、
    // transform は使わない。あとの段落に重ならず、ページは横に伸びない。
    expect(layout.pageScrollWidth).toBeLessThanOrEqual(layout.pageClientWidth);
    for (const { anchor, figure, svg, ratio, transform, next } of layout.figures) {
      const width = figure.right - figure.left;
      expect(figure.left, `${anchor} figure (left)`).toBeGreaterThanOrEqual(layout.article.left - 0.5);
      expect(figure.right, `${anchor} figure (right)`).toBeLessThanOrEqual(layout.article.right + 0.5);
      expect(Math.abs(figure.bottom - figure.top - width * ratio), `${anchor} figure height`).toBeLessThanOrEqual(1);
      for (const side of ["left", "top", "right", "bottom"] as const) {
        expect(Math.abs(svg[side] - figure[side]), `${anchor} svg fills its figure (${side})`).toBeLessThanOrEqual(1);
      }
      expect(transform, `${anchor} svg transform`).toBe("none");
      expect(figure.bottom, `${anchor} figure above the next block`).toBeLessThanOrEqual(next.top + 0.5);
    }
  });
}

function expectInside(inner: Box, outer: Box, message: string, tolerance = 2) {
  expect(inner.left, `${message} (left)`).toBeGreaterThanOrEqual(outer.left - tolerance);
  expect(inner.top, `${message} (top)`).toBeGreaterThanOrEqual(outer.top - tolerance);
  expect(inner.right, `${message} (right)`).toBeLessThanOrEqual(outer.right + tolerance);
  expect(inner.bottom, `${message} (bottom)`).toBeLessThanOrEqual(outer.bottom + tolerance);
}

/**
 * ページ全体を CSS px で撮り、色ごとに描かれた範囲を返す (無ければ null)。ページは画面の高さに収まって
 * スクロールしないので、画像の座標は `getBoundingClientRect` の座標と同じ。
 */
async function measureInk(page: Page): Promise<Record<InkName, Box | null>> {
  const png = await page.screenshot({ fullPage: true, scale: "css", animations: "disabled" });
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

/**
 * 段落からずらして固定した図 (切り出す範囲の左上が 0 でない) と、文字のある段落に固定した表。
 * グラフには、描画域と同じ位置・大きさの長方形を重ね、数式の文字を添える。
 */
function createFigureDocument(): SigmaDocument {
  return {
    version: "2.0",
    docId: "doc_flow_figure_layout",
    metadata: { title: "Flow figure layout" },
    content: [
      { type: "paragraph", id: "p_before", children: [{ type: "text", text: "図の前の段落。" }] },
      { type: "paragraph", id: "p_graph_slot", children: [] },
      { type: "paragraph", id: "p_after_graph", children: [{ type: "text", text: "図のあとの説明文。図が重ならないこと。" }] },
      { type: "paragraph", id: "p_table_host", children: [{ type: "text", text: "表を固定した段落。" }] },
      { type: "paragraph", id: "p_last", children: [{ type: "text", text: "最後の段落。" }] },
    ],
    outputProfiles: {
      student: { showSolutions: false, showHints: false, includeAnswers: false },
      teacher: { showSolutions: true, showHints: true, includeAnswers: true },
      answerBook: { onlySolutions: true, showSolutions: true, showHints: false, includeAnswers: true },
    },
    pageLayout: {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      overlay: {
        overlaySnapshot: {
          version: 1,
          assets: {},
          shapes: [
            {
              id: "shape_graph",
              type: "graph2dShape",
              x: 0,
              y: 0,
              rotation: 0,
              anchor: { type: "block", blockId: "p_graph_slot", dx: 110, dy: 8 },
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
              anchor: { type: "block", blockId: "p_graph_slot", dx: 340, dy: 40 },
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
              anchor: { type: "block", blockId: "p_graph_slot", dx: 110, dy: 8 },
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
            {
              id: "shape_table",
              type: "tableShape",
              x: 0,
              y: 0,
              rotation: 0,
              anchor: { type: "block", blockId: "p_table_host", dx: 60, dy: 40 },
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
            },
          ],
        },
      },
    },
  } as unknown as SigmaDocument;
}

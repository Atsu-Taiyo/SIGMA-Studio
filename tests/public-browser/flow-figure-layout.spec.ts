import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { SigmaDocument } from "@sigma-studio/viewer";
import {
  createGraphFigure,
  createTableFigure,
  expectInside,
  figureInkTest as test,
  INK_NAMES,
  measureInk,
} from "./figure-ink.mjs";

/**
 * `@sigma-studio/viewer/server` の流す形で、段落に固定した図がコンテナの幅に収まり、図の中の HTML
 * (グラフ・文字・数式・表) が SVG の図形と同じ位置に描かれることを、スマホ幅と PC 幅で確かめる。
 *
 * 図が描かれたことは、画面を撮って色ごとの描かれた範囲 (インク) で測る (理由は `figure-ink.mts`)。
 *
 * 縮める値は図の枠の style 属性で渡す。値が届かないとき (CSP で style 属性を禁じたホスト、古い版の
 * HTML、`@property` の無いブラウザ) は、枠の大きさを保ったまま viewBox で縮める形に戻ることも確かめる。
 *
 * WebKit と Firefox では `pnpm run editor:example:build && pnpm run test:public-browser:engines` で流す
 * (CI は Chromium だけ)。
 */
const WIDTHS = [390, 1280] as const;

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

    // ページは画面の高さに収まってスクロールしないので、画像の座標は `getBoundingClientRect` の座標と同じ。
    const ink = await measureInk(page, await page.screenshot({ fullPage: true, scale: "css", animations: "disabled" }));
    // 図の中のものがページの中に描かれている (はみ出して画面の外に出ていない)。
    for (const name of INK_NAMES) {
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

/**
 * 読む人がページを拡大した (Safari の拡大と同じく、ページ全体に CSS の zoom を掛けた) とき。直す前は、WebKit と
 * Firefox で図の SVG (矢印・枠) だけが倍率ぶん大きく描かれ、グラフ (HTML) からずれて本文に重なった
 * (理由は docs/architecture.md の流す形の図)。
 */
for (const zoom of [1.25, 2]) {
  test(`flow figures keep their frame on the graph when the page is zoomed to ${zoom * 100}%`, async ({ page }) => {
    await openFlowPage(page, 1280, { styles: (styles) => `${styles}html{zoom:${zoom}}` });
    const ink = await measureInk(page, await page.screenshot({ fullPage: true, scale: "css", animations: "disabled" }));
    for (const name of INK_NAMES) {
      expect(ink[name], `${name} is drawn on the page`).not.toBeNull();
    }
    const curve = ink.curve!;
    const frame = ink.frame!;
    const label = ink.label!;
    // 曲線 (HTML) と長方形 (SVG) が重なり、長方形は紙面での幅 420px に倍率を掛けた幅になる。
    const tolerance = 4 * zoom;
    expect(Math.abs(curve.left - frame.left), "curve vs frame (left)").toBeLessThanOrEqual(tolerance);
    expect(Math.abs(curve.right - frame.right), "curve vs frame (right)").toBeLessThanOrEqual(tolerance);
    expect(Math.abs(curve.top - frame.top), "curve vs frame (top)").toBeLessThanOrEqual(tolerance);
    expect(Math.abs(frame.right - frame.left - 420 * zoom), "frame width").toBeLessThanOrEqual(tolerance);
    expectInside(label, frame, "math label in the frame", tolerance);
    // 図はあとの表に重ならない。
    expect(Math.max(curve.bottom, frame.bottom, label.bottom)).toBeLessThan(ink.table!.top);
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

/**
 * 段落からずらして固定した図 (切り出す範囲の左上が 0 でない) と、文字のある段落に固定した表。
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
            ...createGraphFigure("p_graph_slot", { dx: 110, dy: 8 }),
            createTableFigure("p_table_host", { dx: 60, dy: 40 }),
          ],
        },
      },
    },
  } as unknown as SigmaDocument;
}

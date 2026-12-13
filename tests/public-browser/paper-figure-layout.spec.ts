import { expect, type Page } from "@playwright/test";
import type { SigmaDocument } from "@sigma-studio/viewer";
import {
  createGraphFigure,
  createTableFigure,
  expectInside,
  figureInkTest as test,
  INK,
  measureInk,
  type Box,
} from "./figure-ink.mjs";

/**
 * 紙面で見せる `SigmaDocViewer` で、2 ページ目からの図も、固定した段落からの正しい位置に描かれることと、
 * 段落の間の余白を数えてページに分け、行がページの下で切れないことを確かめる。
 *
 * 図が描かれたことは、画面を撮って色ごとの描かれた範囲 (インク) で測る (理由は `figure-ink.mts`)。
 *
 * ホストのページが、同じ教材の流す形の HTML を閉じた `<details>` に入れて先に置く場合も確かめる。SVG の
 * `url(#…)` は、ページで最初の同じ id を指す。それが描かれていない `<details>` の中にあると、Chromium は
 * 矢じりを描かない。
 *
 * WebKit と Firefox では、見本を作って (`pnpm run editor:example:build`) `pnpm run test:public-browser:engines`
 * で流す (CI は Chromium だけ)。
 */
const STORAGE_KEY = "sigma-sdk-answer-share-document-v2";

for (const hostHasClosedFlow of [false, true]) {
  test(`paper figures stay on their paragraphs on every page${hostHasClosedFlow ? " below the same figures in a closed <details>" : ""}`, async ({ page }) => {
    await openPaperPage(page, hostHasClosedFlow);

    const pages = await readPages(page);
    expect(pages).toHaveLength(3);

    // 段の中身は段の高さに収まり、どの行もページの下で切れない。
    for (const [index, { columns, lastBlock, content }] of pages.entries()) {
      for (const { contentHeight, height } of columns) {
        expect(contentHeight, `page ${index + 1} content height`).toBeLessThanOrEqual(height);
      }
      expect(lastBlock.bottom, `page ${index + 1} last line`).toBeLessThanOrEqual(content.bottom + 0.5);
    }

    const [, second, third] = pages;
    const scale = second!.scale;
    /** 固定先の段落の左上から、紙面で `dx`・`dy` ずれた `width`×`height` の場所。 */
    const placeOf = (anchor: Box, dx: number, dy: number, width: number, height: number): Box => ({
      left: anchor.left + dx * scale,
      top: anchor.top + dy * scale,
      right: anchor.left + (dx + width) * scale,
      bottom: anchor.top + (dy + height) * scale,
    });

    // 2 ページ目: グラフ (HTML)・数式の文字 (HTML)・長方形 (SVG)。
    const graphInk = await measureInk(page, await capturePage(page, second!.box));
    const graphPlace = placeOf(second!.blocks.p_graph_host!, 110, 8, 420, 300);
    expectSameBox(graphInk.frame, graphPlace, "frame");
    // y = x² は描画域の左上と右上の角を通り、原点 (下から 1/5) で折り返す。
    expectSameBox(graphInk.curve, { ...graphPlace, bottom: graphPlace.bottom - 60 * scale }, "curve");
    expect(graphInk.label, "math label is drawn").not.toBeNull();
    expectInside(graphInk.label!, placeOf(second!.blocks.p_graph_host!, 340, 40, 96, 36), "math label in its box", 4);

    // 3 ページ目: 表 (HTML)・画像 (切り抜き)・矢印 (矢じり)。
    const otherInk = await measureInk(page, await capturePage(page, third!.box));
    expectSameBox(otherInk.table, placeOf(third!.blocks.p_table_host!, 60, 40, 300, 60), "table");
    expectSameBox(otherInk.curve, placeOf(third!.blocks.p_image_host!, 60, 40, 120, 80), "image");
    expect(otherInk.frame, "arrow is drawn").not.toBeNull();
    // 線の太さは 2px。矢じりが描かれなければ、描かれた高さは線の太さだけになる。
    expect(otherInk.frame!.bottom - otherInk.frame!.top, "arrowhead height").toBeGreaterThanOrEqual(6 * scale);
  });
}

/** 見本のページを、教材を入れて開き、紙面をすべて見せる。 */
async function openPaperPage(page: Page, hostHasClosedFlow: boolean) {
  const material = createPaperDocument();
  if (hostHasClosedFlow) {
    const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
    const { html, errors } = renderSigmaDocHtml(material);
    expect(errors).toEqual([]);
    await page.route((url) => url.pathname === "/", async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace("<body>", `<body><details><summary>解答</summary>${html}</details>`);
      await route.fulfill({ response, body });
    });
  }
  await page.addInitScript(([key, value]) => {
    localStorage.setItem(key, value);
  }, [STORAGE_KEY, JSON.stringify(material)] as const);
  await page.goto("/");
  await page.getByRole("button", { name: "完全版", exact: true }).click();
  await expect(page.locator(".print-a4-page")).toHaveCount(3, { timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
}

/** 各ページの位置と、その中の段落の位置 (ページの左上から。見本の幅に縮めた後の px)。 */
async function readPages(page: Page) {
  return page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>(".print-a4-page")).map((paper) => {
    const paperRect = paper.getBoundingClientRect();
    const box = {
      x: Math.floor(paperRect.left + window.scrollX),
      y: Math.floor(paperRect.top + window.scrollY),
      width: Math.ceil(paperRect.width),
      height: Math.ceil(paperRect.height),
    };
    const toBox = (element: Element) => {
      const rect = element.getBoundingClientRect();
      const left = rect.left + window.scrollX - box.x;
      const top = rect.top + window.scrollY - box.y;
      return { left, top, right: left + rect.width, bottom: top + rect.height };
    };
    const content = paper.querySelector(".print-page-content-layer")!;
    const blocks = Array.from(content.querySelectorAll<HTMLElement>('[data-sigma-doc-id^="p_"]'));
    return {
      box,
      scale: paperRect.width / paper.offsetWidth,
      content: toBox(content),
      columns: Array.from(content.querySelectorAll<HTMLElement>(".print-page-column"))
        .map((column) => ({ contentHeight: column.scrollHeight, height: column.clientHeight })),
      lastBlock: toBox(blocks.at(-1)!),
      blocks: Object.fromEntries(blocks.map((block) => [block.dataset.sigmaDocId!, toBox(block)])),
    };
  }));
}

function capturePage(page: Page, clip: { x: number; y: number; width: number; height: number }) {
  return page.screenshot({ fullPage: true, clip, scale: "css", animations: "disabled" });
}

function expectSameBox(actual: Box | null, expected: Box, message: string, tolerance = 3) {
  expect(actual, `${message} is drawn`).not.toBeNull();
  for (const side of ["left", "top", "right", "bottom"] as const) {
    expect(Math.abs(actual![side] - expected[side]), `${message} (${side})`).toBeLessThanOrEqual(tolerance);
  }
}

/** 解答が 1 ページに収まらず、2 ページ目にグラフ、3 ページ目 (手動の改ページ) に表・画像・矢印がある教材。 */
function createPaperDocument(): SigmaDocument {
  const paragraph = (id: string, text: string, rest: object = {}) => (
    { type: "paragraph", id, children: [{ type: "text", text }], ...rest }
  );
  const lines = (name: string, count: number) => Array.from({ length: count }, (_, index) => (
    paragraph(`p_${name}_${index + 1}`, `解答の ${index + 1} 行目。`)
  ));
  const image = `data:image/svg+xml;base64,${Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80" width="120" height="80"><rect width="120" height="80" fill="${INK.curve.hex}"/></svg>`,
  ).toString("base64")}`;
  return {
    version: "2.0",
    docId: "doc_paper_figure_layout",
    metadata: { title: "Paper figure layout" },
    content: [{
      type: "problem",
      id: "problem",
      tags: [],
      numbering: { enabled: false },
      lead: [],
      prompt: [paragraph("p_prompt", "問題文。")],
      hints: [],
      solution: [
        ...lines("before", 36),
        paragraph("p_graph_host", "グラフを固定した段落。"),
        ...lines("after", 12),
        paragraph("p_table_host", "表を固定した段落。", { pagination: { break: true } }),
        ...lines("table", 4),
        paragraph("p_image_host", "画像を固定した段落。"),
        ...lines("image", 4),
        paragraph("p_arrow_host", "矢印を固定した段落。"),
        paragraph("p_last", "最後の段落。"),
      ],
    }],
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
          assets: {
            asset_image: {
              id: "asset_image",
              type: "image",
              props: { w: 120, h: 80, name: "image.svg", isAnimated: false, mimeType: "image/svg+xml", src: image, fileSize: 1 },
            },
          },
          shapes: [
            ...createGraphFigure("p_graph_host", { dx: 110, dy: 8 }),
            createTableFigure("p_table_host", { dx: 60, dy: 40 }),
            {
              id: "shape_image",
              type: "image",
              x: 0,
              y: 0,
              rotation: 0,
              anchor: { type: "block", blockId: "p_image_host", dx: 60, dy: 40 },
              props: { w: 120, h: 80, assetId: "asset_image" },
            },
            {
              id: "shape_arrow",
              type: "line",
              x: 0,
              y: 0,
              rotation: 0,
              anchor: { type: "block", blockId: "p_arrow_host", dx: 200, dy: 12 },
              props: {
                kind: "polyline",
                points: [{ x: 0, y: 0 }, { x: 160, y: 0 }],
                closed: false,
                arrowheadEnd: "triangle",
                color: INK.frame.hex,
                dash: "solid",
                size: "m",
              },
            },
          ],
        },
      },
    },
  } as unknown as SigmaDocument;
}

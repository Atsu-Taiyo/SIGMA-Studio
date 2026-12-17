import { expect, test, type Page } from "@playwright/test";
import type { SigmaDocument } from "@sigma-studio/viewer";
import { openViewerHost } from "./viewer-page.js";

/**
 * 流す形の段落は、長い式を中で横に送るため縦にはみ出した字を隠す。背の高い数式の字が、段落の上下で欠けない
 * こと。数式の字は、その箱 (`getBoundingClientRect`) の外にも描かれるので、隠すのをやめた画面を撮って、描かれた
 * 画素が段落の枠の中にあることを測る。リストは式そのものを送るので、式の四方で欠けないことを測る。
 */
const FORMULAS = {
  "a fraction under a root": String.raw`\sqrt{\dfrac{1}{1+\dfrac{1}{x}}}`,
  "nested roots": String.raw`\sqrt{1+\sqrt{2+\sqrt{3}}}`,
  "a cube root": String.raw`\sqrt[3]{\dfrac{a}{b}}`,
  "a continued fraction": String.raw`\dfrac{1}{1+\dfrac{1}{1+\dfrac{1}{x}}}`,
  "a fraction with a descender": String.raw`\dfrac{p^2}{g_y}`,
  "a system of equations": String.raw`\begin{cases}\dfrac{1}{x}+y=1\\x-\sqrt{\dfrac{1}{y}}=2\end{cases}`,
  "a matrix": String.raw`\begin{pmatrix}\dfrac12&2\\3&4\\5&\dfrac{1}{6}\end{pmatrix}`,
  "tall brackets": String.raw`\left\{\dfrac{1}{x}\right\}`,
  "a formula drawn by KaTeX": String.raw`1,2,\dots,\dfrac{1}{g}`,
};
/**
 * 箱の左右に字が少し出る式。リストでは項目の先頭にも置くので、行の左端 (番号のすぐ右) で式の左の字が欠けないことも
 * 測る (`j`・`\jmath`・`\mathit{f}` は字の左端が箱の左へ出る)。
 */
const SIDE_FORMULAS = [String.raw`\vec{b}`, String.raw`\overrightarrow{AB}`, "f", "y_g", "j", String.raw`\jmath`, String.raw`\mathit{f}`];
const LONG_FORMULA = Array.from({ length: 12 }, (_, index) => String.raw`\sqrt{\dfrac{x}{${index + 1}}}`).join("+");
const PAGE_WIDTH = 480;

test.use({ deviceScaleFactor: 2, viewport: { width: PAGE_WIDTH, height: 800 } });

test("tall math in flow HTML is drawn whole inside its paragraph, which still scrolls sideways", async ({ page }) => {
  const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
  const { html, errors } = renderSigmaDocHtml(createTallMathDocument());
  expect(errors).toEqual([]);
  await openViewerHost(page, html);
  expect(await page.evaluate(() => Array.from(document.fonts).some((font) => font.family.startsWith("KaTeX_") && font.status === "loaded"))).toBe(true);

  const long = page.locator('[data-sigma-doc-id="p_long"]');
  expect(await long.evaluate((paragraph) => {
    paragraph.scrollLeft = 100;
    return { scrolled: paragraph.scrollLeft, pageScrollWidth: document.documentElement.scrollWidth };
  })).toEqual({ scrolled: 100, pageScrollWidth: PAGE_WIDTH });

  // 隣の段落の字を数えないように間を空け、段落の枠の外の字も見えるようにする。
  await page.addStyleTag({ content: ".sigma-doc-flow > * { margin-block: 40px !important; overflow: visible !important; }" });
  const clipped: string[] = [];
  for (const { id, top, bottom } of await readBlocks(page)) {
    const ink = await measureInkRows(page, top - 30, bottom + 30);
    if (ink.top < top || ink.bottom > bottom) {
      clipped.push(`${id}: ${(top - ink.top).toFixed(1)}px above, ${(ink.bottom - bottom).toFixed(1)}px below`);
    }
  }
  expect(clipped).toEqual([]);
});

/** リストに置く短い式。そのまま・枠付き・下線付き。 */
const SHORT_LIST_MATH: { tex: string; marks?: string[] }[] = [...Object.values(FORMULAS), ...SIDE_FORMULAS]
  .flatMap((tex) => [{ tex }, { tex, marks: ["boxed"] }, { tex, marks: ["underline"] }]);

test("math in a flow list is drawn whole on every side, and only the long one scrolls", async ({ page }) => {
  const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
  const { html, errors } = renderSigmaDocHtml(createListMathDocument());
  expect(errors).toEqual([]);
  await openViewerHost(page, html);

  const readScroll = (selector: string) => page.locator(`${selector} .math-preview`).evaluateAll((formulas) => formulas.map((formula) => {
    formula.scrollLeft = 100;
    const scrolled = formula.scrollLeft;
    formula.scrollLeft = 0;
    return `${formula.parentElement!.dataset.tex}: ${scrolled}`;
  }));
  expect(await readScroll('[data-sigma-doc-id="short"]')).toEqual(SHORT_LIST_MATH.flatMap(({ tex }) => [`${tex}: 0`, `${tex}: 0`]));
  expect(await readScroll('[data-sigma-doc-id="long"]')).toEqual(Array<string>(3).fill(`${LONG_FORMULA}: 100`));
  // 囲みの中の式は、送っても枠の線の外に出ない。行の右端で終わる式の余白も、ページを広げない。
  const boxed = page.locator('[data-sigma-doc-id="long"] .boxed-text');
  expect(await boxed.evaluateAll((frames) => frames.map((frame) => {
    const line = frame.getBoundingClientRect();
    const formula = frame.querySelector(".math-preview")!.getBoundingClientRect();
    return formula.left >= line.left && formula.right <= line.right;
  }))).toEqual([true]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(PAGE_WIDTH);

  // 隠すのをやめても、画面は変わらない。
  const list = page.locator('[data-sigma-doc-id="short"]');
  const clipped = await list.screenshot({ animations: "disabled" });
  await page.addStyleTag({ content: '[data-sigma-doc-id="short"] .math-preview { overflow: visible !important; }' });
  expect(await countDifferentPixels(page, clipped, await list.screenshot({ animations: "disabled" }))).toBe(0);
});

/** 同じ範囲を撮った 2 枚で、色がはっきり違う画素の数。 */
async function countDifferentPixels(page: Page, before: Buffer, after: Buffer) {
  return page.evaluate(async (sources) => {
    const [first, second] = await Promise.all(sources.map(async (source) => {
      const image = new Image();
      image.src = source;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, canvas.width, canvas.height).data;
    }));
    return first!.length === second!.length
      ? first!.reduce((count, value, index) => count + (Math.abs(value - second![index]!) > 40 ? 1 : 0), 0)
      : Number.POSITIVE_INFINITY;
  }, [before, after].map((png) => `data:image/png;base64,${png.toString("base64")}`));
}

async function readBlocks(page: Page) {
  return page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>(".sigma-doc-flow > *"), (block) => {
    const { top, bottom } = block.getBoundingClientRect();
    return { id: block.dataset.sigmaDocId, top: top + window.scrollY, bottom: bottom + window.scrollY };
  }));
}

/** ページの `top` から `bottom` までを撮り、字の描かれた範囲をページの座標で返す。 */
async function measureInkRows(page: Page, top: number, bottom: number) {
  const y = Math.floor(top);
  const png = await page.screenshot({
    animations: "disabled",
    clip: { x: 0, y, width: PAGE_WIDTH, height: Math.ceil(bottom) - y },
    fullPage: true,
  });
  const rows = await page.evaluate(async (source) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    const hasInk = (row: number) => {
      for (let offset = row * width * 4; offset < (row + 1) * width * 4; offset += 4) {
        // 白い紙に溶けた縁の薄い画素は数えない。
        if (data[offset]! < 213) {
          return true;
        }
      }
      return false;
    };
    const inked = Array.from({ length: height }, (_, row) => row).filter(hasInk);
    return { first: inked[0]!, last: inked.at(-1)! };
  }, `data:image/png;base64,${png.toString("base64")}`);
  return { top: y + rows.first / 2, bottom: y + (rows.last + 1) / 2 };
}

const math = (id: string, tex: string, marks?: string[]) => ({ type: "mathInline", id, tex, display: "inline", marks });
const text = (value: string, marks?: string[]) => ({ type: "text", text: value, marks });

function createTallMathDocument(): SigmaDocument {
  return createDocument([
    ...Object.entries(FORMULAS).flatMap(([name, tex], index) => [
      { type: "paragraph", id: name, children: [math(`m_${index}`, tex)] },
      { type: "heading", id: `${name} in a heading`, level: 2, children: [math(`mh_${index}`, tex)] },
      { type: "paragraph", id: `${name} in a frame`, children: [math(`mb_${index}`, tex, ["boxed"])] },
      { type: "paragraph", id: `${name} underlined`, children: [math(`mu_${index}`, tex, ["underline"])] },
    ]),
    { type: "paragraph", id: "p_long", children: [math("m_long", LONG_FORMULA)] },
  ]);
}

/** それぞれの式を、項目の先頭と文の途中に置く。 */
function createListMathDocument(): SigmaDocument {
  const item = (id: string, children: unknown[]) => ({ type: "listItem", id, children });
  const list = (id: string, items: unknown[]) => ({ type: "list", id, listType: "ordered", items });
  return createDocument([
    list("short", SHORT_LIST_MATH.map(({ tex, marks }, index) => (
      item(`li_${index}`, [math(`first_${index}`, tex, marks), text("と"), math(`inner_${index}`, tex, marks), text("。")])
    ))),
    list("right", [{ ...item("right_0", [text("右寄せ"), math("right_0_m", "x")]), align: "right" }]),
    list("long", [undefined, ["boxed"], ["underline"]].map((marks, style) => item(`long_${style}`, [text("文"), math(`long_${style}_m`, LONG_FORMULA, marks)]))),
  ]);
}

function createDocument(content: unknown[]): SigmaDocument {
  return {
    version: "2.0",
    docId: "doc_flow_math_clip",
    metadata: { title: "Flow math clip" },
    content,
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
    },
  } as unknown as SigmaDocument;
}

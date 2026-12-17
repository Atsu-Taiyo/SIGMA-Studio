import { expect, test, type Page } from "@playwright/test";
import type { SigmaDocument } from "@sigma-studio/viewer";
import sampleDocument from "../../examples/editor-react19/src/sample-document.json";
import { bundleViewer, mountViewer, openViewerHost } from "./viewer-page";

/**
 * ビューアのリストが、編集画面から書き出す PDF と同じ字下げ・同じ折り返し・同じ改ページになること。
 *
 * PDF の側は、エディタの書き出しプレビュー (PDF と同じ紙面エンジンが描く、確定したページ) を読む。ビューアだけが
 * 字下げを上書きすると、行頭がずれて折り返しが変わり、その後の改ページまでずれる。流す形にはページが無いので、PDF の
 * 段と同じ幅に流して、字下げと折り返しだけを比べる。
 *
 * ページの下端をまたぐリストは、PDF と同じく行で分ける (1 段に収まるリストも次の段へ丸ごと送らない)。
 *
 * リストと関係のない紙面の違いが 2 つあり、ここでは比べない。
 * - 紙面の段は PDF より 2〜3px 広い (本文の箱を左右に引っ込める幅が違う。PDF は本文を余白から 2px、枠付きの問題は
 *   枠を余白の位置に置いて中を引っ込め、紙面はどちらも本文の層ごと 1px 引っ込める)。その差では 1 行の字数が
 *   変わらない余白と段の間隔にしてある。行頭の位置は、本文の段落からの字下げで比べる。
 * - ページの最後の行を、PDF は字が収まれば置き、紙面は行間まで収まれば置く。その差に入る行の無い下の余白にしてある。
 */
const MARGINS_MM = { top: 45, right: 20.5, bottom: 46.8, left: 20 };
const COLUMN_GAP_MM = 10.5;
const STORAGE_KEY = "sigma-sdk-answer-share-document-v2";
/** どの字もちょうど 1em。かなと句読点は書体が詰めるので、端数が出ないように漢字だけにする。 */
const LONG_TEXT = "字下幅違折返位置変長項目文比較用本文行末切替".repeat(5);

type Block = Record<string, unknown>;

interface ListOptions {
  listType?: "ordered" | "bullet";
  markerStyle?: string;
  start?: number;
  count?: number;
  indentEm?: number;
  nested?: Block;
  /** 項目ごとに文の長さを変える。1 行の字数が変わると、行の数も変わる項目ができる。 */
  varied?: boolean;
}

const paragraph = (id: string, text: string): Block => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const list = (id: string, { listType = "ordered", markerStyle, start, count = 2, indentEm, nested, varied }: ListOptions = {}): Block => ({
  type: "list",
  id,
  listType,
  ...(markerStyle ? { markerStyle } : {}),
  ...(start ? { start } : {}),
  ...(indentEm === undefined ? {} : { indentEm }),
  items: Array.from({ length: count }, (_, index) => ({
    type: "listItem",
    id: `${id}_${index}`,
    children: [{ type: "text", text: varied ? LONG_TEXT.slice(0, 15 + (index * 7) % 70) : LONG_TEXT }],
    ...(nested && index === 0 ? { nested: [nested] } : {}),
  })),
});

const CONTENT: Block[] = [
  paragraph("body", "本文の左端"),
  list("long", { markerStyle: "parenLowerRoman", count: 45, varied: true }),
  list("bullet", { listType: "bullet" }),
  list("decimal", { start: 9 }),
  list("paren", { markerStyle: "paren", start: 9 }),
  list("alpha", { markerStyle: "parenLowerAlpha" }),
  list("upperAlpha", { markerStyle: "parenUpperAlpha" }),
  list("roman", { markerStyle: "parenLowerRoman", start: 7 }),
  list("upperRoman", { markerStyle: "parenUpperRoman" }),
  // ㊾ ㊿ のあとは丸の無い 51。
  list("circled", { markerStyle: "circled", start: 49, count: 3 }),
  list("narrow", { markerStyle: "paren", indentEm: 0.5 }),
  list("deep", { markerStyle: "paren", indentEm: 4 }),
  list("outer", { nested: list("inner", { markerStyle: "parenLowerRoman", nested: list("innermost", { indentEm: 3 }) }) }),
  {
    type: "problem",
    id: "problem",
    tags: [],
    lead: [],
    prompt: [paragraph("framed", "枠の中の本文"), list("framedList", { markerStyle: "parenLowerAlpha" })],
    hints: [],
    solution: [],
    frame: { enabled: true, styleId: "simple" },
  },
  paragraph("last", "最後の段落"),
];
const HEADER: Block[] = [list("header", { markerStyle: "parenLowerRoman", count: 1 }), list("headerDeep", { count: 1, indentEm: 4 })];
const FOOTER: Block[] = [list("footer", { count: 1 }), list("footerDeep", { markerStyle: "paren", count: 1, indentEm: 3 })];

const RUNNING_IDS = ["header_0", "headerDeep_0", "footer_0", "footerDeep_0"];

/** 1 つのブロックが描かれた行。`left` はページ (流す形では本文の箱) の左端から文字の始まりまでの紙面の px。 */
interface Line {
  page: number;
  left: number;
  text: string;
}
type Lines = Record<string, Line[]>;

for (const columnCount of [1, 2]) {
  test(`viewer lists keep the indent, line breaks and page breaks of the exported PDF with ${columnCount} column${columnCount > 1 ? "s" : ""}`, async ({ page }) => {
    // エディタと viewer の 2 つを順に開く。
    test.setTimeout(120_000);
    const material = {
      ...structuredClone(sampleDocument),
      content: CONTENT,
      pageLayout: {
        ...sampleDocument.pageLayout,
        marginsMm: MARGINS_MM,
        flow: { type: "columns", columnCount, columnGapMm: COLUMN_GAP_MM },
        header: { enabled: true, heightMm: 38, offsetMm: 5, showOnFirstPage: true, blocks: HEADER },
        footer: { enabled: true, heightMm: 38, offsetMm: 5, showOnFirstPage: true, blocks: FOOTER },
      },
    } as unknown as SigmaDocument;

    await openExportPreview(page, material);
    const pdf = await readSettledLines(page, ".preview-drawer .paged-surface-page");
    const columnWidth = await page.locator('.preview-drawer .paged-surface-page [data-sigma-doc-id="body"]').first()
      .evaluate((body: HTMLElement) => Number.parseFloat(getComputedStyle(body).width));
    const longList = Object.keys(pdf).filter((id) => id.startsWith("long_"));
    // 何も比べていないこと・1 ページに収まっていることが無いように。
    expect(Object.keys(pdf)).toHaveLength(81);
    expect(longList).toHaveLength(45);
    expect(pdf.long_44[0].page).toBeGreaterThan(1);
    expect(pdf.roman_0.length).toBeGreaterThan(1);

    const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
    const { html } = renderSigmaDocHtml(material);
    await openViewerHost(page, `<div id="paper"></div><div id="flow" style="position:relative;width:${columnWidth}px">${html}</div>`);
    await page.addScriptTag({ content: await bundleViewer() });
    await mountViewer(page, "paper", material);
    const paper = await readSettledLines(page, "#paper .print-a4-page");
    const flow = await readSettledLines(page, "#flow");

    const inPdf = bodyLines(pdf, columnCount);
    expect(bodyLines(paper, columnCount)).toEqual(inPdf);
    expect(bodyLines(flow, columnCount)).toEqual(inPdf);
    expect(firstPage(paper, RUNNING_IDS)).toEqual(firstPage(pdf, RUNNING_IDS));
    expect(pages(paper, longList)).toEqual(pages(pdf, longList));
  });
}

/**
 * ページの下端をまたぐ、1 段に収まるリストを、PDF と同じく行で分ける (次の段へ丸ごと送らない)。前置きの段落の数を
 * 変えて、リストの始まりを下端の近くのいろいろな場所に置く。
 */
for (const fillers of [2, 5, 9]) {
  test(`a list that crosses the bottom of a page splits by lines like the exported PDF after ${fillers} paragraphs`, async ({ page }) => {
    test.setTimeout(120_000);
    const content: Block[] = [
      paragraph("body", "本文の左端"),
      ...Array.from({ length: fillers }, (_, index) => paragraph(`filler_${index}`, LONG_TEXT.slice(0, 40 + index * 3))),
      list("crossing", { markerStyle: "paren", count: 8 }),
      paragraph("last", "最後の段落"),
    ];
    const material = {
      ...structuredClone(sampleDocument),
      content,
      pageLayout: { ...sampleDocument.pageLayout, marginsMm: MARGINS_MM, flow: { type: "columns", columnCount: 1, columnGapMm: COLUMN_GAP_MM } },
    } as unknown as SigmaDocument;

    await openExportPreview(page, material);
    const pdf = await readSettledLines(page, ".preview-drawer .paged-surface-page");
    const ids = Object.keys(pdf).filter((id) => id.startsWith("crossing_"));
    expect(ids).toHaveLength(8);
    // リストが本当にページをまたいでいる。
    expect(new Set(ids.flatMap((id) => pdf[id].map((line) => line.page))).size).toBe(2);

    await openViewerHost(page, '<div id="paper"></div>');
    await page.addScriptTag({ content: await bundleViewer() });
    await mountViewer(page, "paper", material);
    const paper = await readSettledLines(page, "#paper .print-a4-page");
    expect(pages(paper, ids)).toEqual(pages(pdf, ids));
  });
}

/** 本文のブロックごとの行の文。1 段なら、本文か枠の中の段落からの字下げも (段組では段ごとに左端が違う)。 */
function bodyLines(lines: Lines, columnCount: number) {
  return Object.fromEntries(Object.entries(lines).filter(([id]) => !RUNNING_IDS.includes(id)).map(([id, own]) => {
    const edge = lines[id.startsWith("framed") ? "framed" : "body"][0].left;
    return [id, own.map(({ left, text }) => (columnCount === 1 ? { indent: Math.round(left - edge), text } : text))];
  }));
}

/** ヘッダーとフッターはどのページも同じなので、1 ページ目だけを見る。 */
function firstPage(lines: Lines, ids: string[]) {
  return Object.fromEntries(ids.map((id) => [id, lines[id]?.filter((line) => line.page === 1).map(({ left, text }) => ({ left: Math.round(left), text }))]));
}

function pages(lines: Lines, ids: string[]) {
  return Object.fromEntries(ids.map((id) => [id, lines[id]?.map((line) => line.page)]));
}

/** 見本のエディタで教材を開き、書き出しプレビューのページが確定するまで待つ。 */
async function openExportPreview(page: Page, material: SigmaDocument) {
  await page.addInitScript(([key, value]) => {
    if (location.hostname === "127.0.0.1") {
      localStorage.setItem(key, value);
    }
  }, [STORAGE_KEY, JSON.stringify(material)] as const);
  await page.goto("/#/editor/calculus-proof");
  await expect(page.locator('[data-sigma-doc-id="body"]').first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByRole("menuitem", { name: "エクスポート", exact: true }).hover();
  await page.getByRole("menuitem", { name: "PDFを書き出し", exact: true }).click();
  await expect(page.locator('.preview-drawer .paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 30_000 });
}

/** 行の読み取りが 2 回続けて同じになるまで待つ (書体の読み込みとページ割りの後)。 */
async function readSettledLines(page: Page, pageSelector: string): Promise<Lines> {
  await page.evaluate(() => document.fonts.ready);
  let previous = "";
  let lines: Lines = {};
  await expect.poll(async () => {
    lines = await readLines(page, pageSelector);
    const current = JSON.stringify(lines);
    const settled = current === previous && Object.keys(lines).length > 0;
    previous = current;
    return settled;
  }, { intervals: [500], timeout: 20_000 }).toBe(true);
  return lines;
}

function readLines(page: Page, pageSelector: string): Promise<Lines> {
  return page.evaluate((selector) => {
    const result: Record<string, { page: number; left: number; text: string }[]> = {};
    document.querySelectorAll<HTMLElement>(selector).forEach((paper, pageIndex) => {
      const paperRect = paper.getBoundingClientRect();
      const scale = paperRect.width / paper.offsetWidth;
      for (const element of paper.querySelectorAll<HTMLElement>("[data-sigma-doc-id]")) {
        // 編集面は項目の段落に、静的な描画は `li` に ID を置く。どちらも項目自身の文だけを読む。
        const own = element.matches("li") ? element.querySelector("[data-sigma-doc-list-item-text]") : element.matches("p") ? element : null;
        if (!own) {
          continue;
        }
        const lines = new Map<number, { left: number; text: string }>();
        const walker = document.createTreeWalker(own, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (let offset = 0; offset < node.textContent!.length; offset += 1) {
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + 1);
            const rect = range.getBoundingClientRect();
            const middle = (rect.top + rect.bottom) / 2;
            if (!isPainted(node.parentElement!, middle, paper, scale)) {
              continue;
            }
            const top = Math.round((rect.top - paperRect.top) / scale);
            const line = lines.get(top) ?? { left: (rect.left - paperRect.left) / scale, text: "" };
            line.text += node.textContent![offset];
            lines.set(top, line);
          }
        }
        if (lines.size > 0) {
          (result[element.dataset.sigmaDocId!] ??= []).push(...Array.from(lines.values(), (line) => ({ page: pageIndex + 1, ...line })));
        }
      }
    });
    return result;

    /** ページをまたぐブロックは、同じ中身をずらして描いて帯で切る。帯とページの外の字は見えていない。 */
    function isPainted(start: Element, y: number, paper: Element, scale: number): boolean {
      for (let element: Element | null = start; element && paper.contains(element); element = element.parentElement) {
        const { top, bottom } = element.getBoundingClientRect();
        if ((element === paper || getComputedStyle(element).overflowY !== "visible") && (y < top || y > bottom)) {
          return false;
        }
        // 編集面の断片は、箱の高さではなく `clip-path` で下を切る。
        const visibleHeight = element.matches(".text-flow-box-fragment-source")
          ? Number.parseFloat(getComputedStyle(element).getPropertyValue("--text-flow-box-fragment-visible-height"))
          : Number.NaN;
        if (y > top + visibleHeight * scale) {
          return false;
        }
      }
      return true;
    }
  }, pageSelector);
}

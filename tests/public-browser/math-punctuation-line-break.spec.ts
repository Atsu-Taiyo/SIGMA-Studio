import { expect, test, type Page } from "@playwright/test";
import type { SigmaDocument } from "@sigma-studio/viewer";
import sampleDocument from "../../examples/editor-react19/src/sample-document.json";
import { openViewerHostWithPdfFont } from "./pdf-parity";
import { bundleViewer, mountViewer, openViewerHost } from "./viewer-page";

/**
 * 数式の直後の「、」が行頭に来ないこと、そして編集画面・書き出す PDF・viewer が同じ場所で折り返すこと。
 *
 * 数式の外枠は inline-block で、Chromium はその直後を、続く字が行頭禁則の「、」でも折り返す。数式がちょうど行末に
 * 収まり「、」だけが収まらない段落で、「、」が次の行の頭へ送られていた。数式を `inline-math-glue` (nowrap の
 * inline) で包むと、数式と「、」がいっしょに次の行へ移る。
 *
 * 数式の前の字数を 1 字ずつ変えた段落を並べる。どの字もちょうど 1em の漢字なので、そのうちちょうど 1 つの段落で、
 * 数式が行末に収まり「、」が収まらない。編集画面と PDF は同じ紙面エンジンなので段の幅が同じ。viewer の流す形は
 * PDF の段と同じ幅に流す。viewer の紙面は段が PDF より 2〜3px 広い (`paper-list-pdf-parity.spec.ts`) が、
 * その差では折り返しの変わらない字数にしてある。
 */
const MARGINS_MM = { top: 30, right: 20.5, bottom: 30, left: 20 };
const STORAGE_KEY = "sigma-sdk-answer-share-document-v2";
const KANJI = "数式直後読点行頭禁則確認用本文漢字並列折返位置比較対象段落末尾".repeat(3);
/** 1 行の字数 (39) の前後。数式が行末に来る段落が必ずこの中にある。 */
const PREFIX_LENGTHS = Array.from({ length: 8 }, (_, index) => 34 + index);
const MATH_TOKEN = "$";

const paragraphs = PREFIX_LENGTHS.map((length) => ({
  type: "paragraph",
  id: `prefix${length}`,
  children: [
    { type: "text", text: KANJI.slice(0, length) },
    { type: "mathInline", id: `math${length}`, tex: "x^{2}+y", display: "inline" },
    { type: "text", text: `、${KANJI.slice(0, 6)}。` },
  ],
}));

type Lines = Record<string, string[]>;
interface Reading {
  lines: Lines;
  /** 行の頭に来た数式のうち、前の行の残りに数式だけなら収まっていたものがある段落 (「、」ごと次の行へ移った段落)。 */
  movedWithComma: string[];
}

/** 始めの括弧と終わりの括弧・句点で数式を挟んだ段落。始めの括弧が無い組は、数式の直後の閉じ括弧だけを見る。 */
const BRACKET_PAIRS = [["（", "）"], ["「", "」。"], ["[", "]"], ["", "）"]] as const;
const bracketParagraphs = BRACKET_PAIRS.flatMap(([open, close], pair) => PREFIX_LENGTHS.map((length) => ({
  type: "paragraph",
  id: `prefix${pair}_${length}`,
  children: [
    { type: "text", text: `${KANJI.slice(0, length)}${open}` },
    { type: "mathInline", id: `math${pair}_${length}`, tex: "x^{2}+y", display: "inline" },
    { type: "text", text: `${close}${KANJI.slice(0, 6)}。` },
  ],
})));

test("a comma after inline math never starts a line, and the editor, the exported PDF and the viewer break at the same place", async ({ page }) => {
  test.setTimeout(120_000);
  const { editor, pdf, paper, flow, movedWithComma } = await readAllSurfaces(page, paragraphs);

  // 何も比べていないこと・どの段落も 1 行に収まっていることが無いように。
  expect(Object.keys(pdf)).toEqual(paragraphs.map((paragraph) => paragraph.id));
  expect(Object.values(pdf).every((lines) => lines.length > 1)).toBe(true);
  // 数式が行末に収まり「、」が収まらない段落があり、そこでは数式と「、」がいっしょに次の行へ移る。
  expect(movedWithComma).toHaveLength(1);
  expect(pdf[movedWithComma[0]][1].startsWith(`${MATH_TOKEN}、`)).toBe(true);
  for (const lines of [editor, pdf, paper, flow]) {
    expect(Object.values(lines).flat().filter((line) => /^[、。]/.test(line))).toEqual([]);
  }
  expect(editor).toEqual(pdf);
  expect(paper).toEqual(pdf);
  expect(flow).toEqual(pdf);
});

/**
 * 始めの括弧のすぐ後の数式で、括弧だけが行末に残らないこと。数式の直後の閉じ括弧・句点も行頭に来ないこと。
 *
 * Chromium は数式の外枠 (inline-block) の前を、前の字が「（」でも折り返してよい場所として扱う。数式の前の字数を
 * 1 字ずつ変えると、どれかの段落で「（」までが行末に収まり数式が収まらない。そこで「（」が数式といっしょに
 * 次の行へ移ること、編集画面・書き出す PDF・viewer が同じ場所で折り返すことを見る。
 */
test("an opening bracket right before inline math never ends a line, and the editor, the exported PDF and the viewer break at the same place", async ({ page }) => {
  test.setTimeout(120_000);
  // 書体は viewer に入っていない (使う側が決める)。行末の閉じ括弧を半角に詰めるかは書体で変わるので、viewer も
  // PDF と同じ書体で組む。
  const { editor, pdf, paper, flow } = await readAllSurfaces(page, bracketParagraphs, { pdfFont: true });

  expect(Object.keys(pdf)).toEqual(bracketParagraphs.map((paragraph) => paragraph.id));
  expect(Object.values(pdf).every((lines) => lines.length > 1)).toBe(true);
  for (const lines of [editor, pdf, paper, flow]) {
    expect(Object.values(lines).flat().filter((line) => /[（「[]$/.test(line))).toEqual([]);
    expect(Object.values(lines).flat().filter((line) => /^[）」\]、。]/.test(line))).toEqual([]);
  }
  // 括弧ごと次の行へ移った段落が、括弧の組ごとにある。
  for (const [open] of BRACKET_PAIRS.filter(([open]) => open)) {
    expect(Object.values(pdf).flat().filter((line) => line.startsWith(`${open}${MATH_TOKEN}`)).length).toBeGreaterThan(0);
  }
  expect(editor).toEqual(pdf);
  expect(paper).toEqual(pdf);
  expect(flow).toEqual(pdf);
});

async function readAllSurfaces(page: Page, content: typeof paragraphs, options: { pdfFont?: boolean } = {}) {
  const material = {
    ...structuredClone(sampleDocument),
    content,
    pageLayout: {
      ...sampleDocument.pageLayout,
      marginsMm: MARGINS_MM,
      flow: { type: "columns", columnCount: 1, columnGapMm: 10 },
      header: { enabled: false, heightMm: 10, offsetMm: 5, showOnFirstPage: false, blocks: [] },
      footer: { enabled: false, heightMm: 10, offsetMm: 5, showOnFirstPage: false, blocks: [] },
    },
  } as unknown as SigmaDocument;

  await openEditor(page, material, content[0].id);
  const { lines: editor } = await readSettledLines(page, ".page-canvas");
  await openExportPreview(page);
  const { lines: pdf, movedWithComma } = await readSettledLines(page, ".preview-drawer .paged-surface-page");
  const columnWidth = await page.locator(`.preview-drawer .paged-surface-page [data-sigma-doc-id="${content[0].id}"]`).first()
    .evaluate((element: HTMLElement) => Number.parseFloat(getComputedStyle(element).width));

  const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
  const { html } = renderSigmaDocHtml(material);
  const body = `<div id="paper"></div><div id="flow" style="position:relative;width:${columnWidth}px">${html}</div>`;
  if (options.pdfFont) {
    const fontFamily = await page.locator(`.preview-drawer .paged-surface-page [data-sigma-doc-id="${content[0].id}"]`).first()
      .evaluate((element: HTMLElement) => getComputedStyle(element).fontFamily);
    await openViewerHostWithPdfFont(page, body, fontFamily);
    await page.addStyleTag({ content: `#flow [data-sigma-doc-id] { font-family: ${fontFamily} !important; }` });
  } else {
    await openViewerHost(page, body);
  }
  await page.addScriptTag({ content: await bundleViewer() });
  await mountViewer(page, "paper", material);
  const { lines: paper } = await readSettledLines(page, "#paper .print-a4-page");
  const { lines: flow } = await readSettledLines(page, "#flow");
  return { editor, pdf, paper, flow, movedWithComma };
}

/** 見本のエディタで教材を開き、本文が描かれるまで待つ。 */
async function openEditor(page: Page, material: SigmaDocument, firstId: string) {
  await page.addInitScript(([key, value]) => {
    if (location.hostname === "127.0.0.1") {
      localStorage.setItem(key, value);
    }
  }, [STORAGE_KEY, JSON.stringify(material)] as const);
  await page.goto("/#/editor/calculus-proof");
  await expect(page.locator(`[data-sigma-doc-id="${firstId}"]`).first()).toBeVisible({ timeout: 30_000 });
}

/** 書き出しプレビュー (PDF と同じ紙面エンジンが描く、確定したページ) を開く。 */
async function openExportPreview(page: Page) {
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByRole("menuitem", { name: "書き出す", exact: true }).hover();
  await page.getByRole("menuitem", { name: "PDFを書き出す", exact: true }).click();
  await expect(page.locator('.preview-drawer .paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 30_000 });
}

/** 行の読み取りが 2 回続けて同じになるまで待つ (書体と数式の読み込み、ページ割りの後)。 */
async function readSettledLines(page: Page, rootSelector: string): Promise<Reading> {
  await page.evaluate(() => document.fonts.ready);
  let previous = "";
  let reading: Reading = { lines: {}, movedWithComma: [] };
  await expect.poll(async () => {
    reading = await readLines(page, rootSelector);
    const current = JSON.stringify(reading);
    const settled = current === previous && Object.keys(reading.lines).length > 0;
    previous = current;
    return settled;
  }, { intervals: [500], timeout: 20_000 }).toBe(true);
  return reading;
}

/**
 * 段落ごとの行。数式は 1 つの `$` として読む。文書の順に並べた字と数式の左端が前より左へ戻ったところで、
 * 次の行に移ったとみなす (数式と字では行の上端が揃わないので、上端では分けない)。
 */
function readLines(page: Page, rootSelector: string): Promise<Reading> {
  return page.evaluate(([selector, mathToken]) => {
    const result: Record<string, string[]> = {};
    const movedWithComma: string[] = [];
    for (const root of document.querySelectorAll<HTMLElement>(selector)) {
      if (root.closest(".preview-drawer") && !selector.includes(".preview-drawer")) {
        continue;
      }
      for (const paragraph of root.querySelectorAll<HTMLElement>("p[data-sigma-doc-id]")) {
        const id = paragraph.dataset.sigmaDocId!;
        if (!id.startsWith("prefix") || result[id]) {
          continue;
        }
        const items: { left: number; right: number; text: string }[] = [];
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
          acceptNode: (node) => (node instanceof Element && node.parentElement?.closest(".inline-math-node")
            ? NodeFilter.FILTER_REJECT
            : node.nodeType === Node.TEXT_NODE && node.parentElement?.closest(".inline-math-node")
              ? NodeFilter.FILTER_REJECT
              : NodeFilter.FILTER_ACCEPT),
        });
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node instanceof Element) {
            if (node.matches(".inline-math-node")) {
              // 外枠の左右の余白まで含めた幅で、前の行に収まったかを見る。
              const { left, right } = node.getBoundingClientRect();
              const margin = getComputedStyle(node);
              items.push({ left: left - Number.parseFloat(margin.marginLeft), right: right + Number.parseFloat(margin.marginRight), text: mathToken });
            }
            continue;
          }
          for (let offset = 0; offset < node.textContent!.length; offset += 1) {
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + 1);
            const rect = range.getBoundingClientRect();
            if (rect.width > 0) {
              items.push({ left: rect.left, right: rect.right, text: node.textContent![offset] });
            }
          }
        }
        const style = getComputedStyle(paragraph);
        const contentRight = paragraph.getBoundingClientRect().right - Number.parseFloat(style.paddingRight);
        const lines: string[] = [];
        let previous: (typeof items)[number] | undefined;
        for (const item of items) {
          if (!previous || item.left < previous.left - 1) {
            lines.push("");
            if (previous && item.text === mathToken && contentRight - previous.right >= item.right - item.left) {
              movedWithComma.push(id);
            }
          }
          lines[lines.length - 1] += item.text;
          previous = item;
        }
        result[id] = lines;
      }
    }
    return { lines: result, movedWithComma };
  }, [rootSelector, MATH_TOKEN] as const);
}

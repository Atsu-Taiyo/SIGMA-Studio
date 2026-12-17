import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { InlineNode, SigmaDocument } from "@/features/document";
import { inspectPdf } from "./pdf-parity-metrics";
import { openForParity, openPreviewAndExportTwice } from "./pdf-parity-session";

/**
 * 数式の直後の「、」が、デスクトップ版の編集画面でも保存した PDF でも行頭に来ず、両者が同じ場所で折り返すこと。
 *
 * 数式の外枠は inline-block で、Chromium はその直後を「、」の前でも折り返していた。数式を `inline-math-glue`
 * (nowrap の inline) で包んで直した。数式の前の字数を 1 字ずつ変えた段落を並べると、どれかの段落で数式が行末に
 * 収まり「、」が収まらない。viewer との突き合わせは `tests/public-browser/math-punctuation-line-break.spec.ts`。
 */
const KANJI = "数式直後読点行頭禁則確認用本文漢字並列折返位置比較対象段落末尾".repeat(3);
/** 1 行の字数 (39) の前後。数式が行末に来る段落が必ずこの中にある。 */
const PREFIX_LENGTHS = Array.from({ length: 8 }, (_, index) => 35 + index);
const MATH_TOKEN = "$";

function material(): SigmaDocument {
  return {
    version: "2.0",
    docId: "math_punctuation_pdf",
    metadata: { title: "数式の後の読点" },
    content: PREFIX_LENGTHS.map((length) => ({
      type: "paragraph",
      id: `prefix${length}`,
      children: [
        { type: "text", text: KANJI.slice(0, length) },
        { type: "mathInline", id: `math${length}`, tex: "x^{2}+y", display: "inline" },
        { type: "text", text: `、${KANJI.slice(0, 6)}。` },
      ] satisfies InlineNode[],
    })),
    outputProfiles: {
      student: { showSolutions: false },
      teacher: { showSolutions: true },
      answerBook: { showSolutions: true, onlySolutions: true },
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

test("a comma after inline math never starts a line in the desktop editor or the saved PDF, which break at the same place", async () => {
  const session = await openForParity(material(), `prefix${PREFIX_LENGTHS[0]}`);
  const outputDir = mkdtempSync(path.join(tmpdir(), "sigma-math-punctuation-"));
  try {
    const { page, app } = session;
    const editor = await readEditorLines(page);
    const saved = path.join(outputDir, "saved.pdf");
    await openPreviewAndExportTwice(app, page, saved, path.join(outputDir, "again.pdf"));
    const pdf = readPdfLines((await inspectPdf(readFileSync(saved), { renderPageIndices: [] })).pages);

    // 数式が行末に収まり「、」が収まらない段落があり、そこでは数式と「、」がいっしょに次の行へ移る。
    expect(editor.movedWithComma).toHaveLength(1);
    expect(editor.lines.filter((line) => /^[、。]/.test(line))).toEqual([]);
    expect(pdf.filter((line) => /^[、。]/.test(line))).toEqual([]);
    // 行ごとの字 (数式を除く) が同じ。数式は PDF では記号ごとの文字になるので比べない。
    expect(pdf.map(withoutMath)).toEqual(editor.lines.map(withoutMath));
  } finally {
    await session.close();
    rmSync(outputDir, { recursive: true, force: true });
  }
});

function withoutMath(line: string): string {
  return line.replace(/[^　-〿一-鿿]/g, "");
}

/** PDF の行。漢字の基線ごとにまとめ、上付きの字のように基線が少しずれた数式の字も同じ行に入れる。 */
function readPdfLines(pages: Awaited<ReturnType<typeof inspectPdf>>["pages"]): string[] {
  const lines: string[] = [];
  for (const { textItems } of pages) {
    const baselines = [...new Set(textItems.filter((item) => /[一-鿿]/.test(item.str)).map((item) => Math.round(item.baselineY)))]
      .sort((a, b) => a - b)
      .filter((baseline, index, all) => index === 0 || baseline - all[index - 1] > 4);
    for (const baseline of baselines) {
      lines.push(textItems
        .filter((item) => Math.abs(item.baselineY - baseline) < 10)
        .sort((a, b) => a.x - b.x)
        .map((item) => item.str)
        .join(""));
    }
  }
  return lines;
}

/**
 * 編集画面の行。数式は 1 つの `$` として読む。文書の順に並べた字と数式の左端が前より左へ戻ったところで、
 * 次の行に移ったとみなす (数式と字では行の上端が揃わないので、上端では分けない)。
 */
async function readEditorLines(page: Page): Promise<{ lines: string[]; movedWithComma: string[] }> {
  await page.evaluate(() => document.fonts.ready);
  let previous = "";
  let reading = { lines: [] as string[], movedWithComma: [] as string[] };
  await expect.poll(async () => {
    reading = await page.evaluate((mathToken) => {
      const lines: string[] = [];
      const movedWithComma: string[] = [];
      const seen = new Set<string>();
      for (const paragraph of document.querySelectorAll<HTMLElement>(".page-flow p[data-sigma-doc-id]")) {
        const id = paragraph.dataset.sigmaDocId!;
        if (!id.startsWith("prefix") || seen.has(id)) continue;
        seen.add(id);
        const items: { left: number; right: number; text: string }[] = [];
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
          acceptNode: (node) => (node.parentElement?.closest(".inline-math-node") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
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
            if (rect.width > 0) items.push({ left: rect.left, right: rect.right, text: node.textContent![offset] });
          }
        }
        const contentRight = paragraph.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(paragraph).paddingRight);
        let last: (typeof items)[number] | undefined;
        for (const item of items) {
          if (!last || item.left < last.left - 1) {
            lines.push("");
            if (last && item.text === mathToken && contentRight - last.right >= item.right - item.left) movedWithComma.push(id);
          }
          lines[lines.length - 1] += item.text;
          last = item;
        }
      }
      return { lines, movedWithComma };
    }, MATH_TOKEN);
    const current = JSON.stringify(reading);
    const settled = current === previous && reading.lines.length > 0;
    previous = current;
    return settled;
  }, { intervals: [500], timeout: 20_000 }).toBe(true);
  return reading;
}

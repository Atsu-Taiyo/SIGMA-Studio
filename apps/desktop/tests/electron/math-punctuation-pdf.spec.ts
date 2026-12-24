import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { InlineNode } from "@/features/document";
import { BRACKET_PAIRS, bracketParagraphs, KANJI, MATH_TOKEN, mathLineBreakMaterial, PREFIX_LENGTHS, readPdfLines, withBrackets } from "./math-line-break.fixture";
import { inspectPdf } from "./pdf-parity-metrics";
import { openForParity, openPreviewAndExportTwice } from "./pdf-parity-session";

/**
 * 数式の直後の「、」が、デスクトップ版の編集画面でも保存した PDF でも行頭に来ず、両者が同じ場所で折り返すこと。
 *
 * 数式の外枠は inline-block で、Chromium はその直後を「、」の前でも折り返していた。数式を `inline-math-glue`
 * (nowrap の inline) で包んで直した。数式の前の字数を 1 字ずつ変えた段落を並べると、どれかの段落で数式が行末に
 * 収まり「、」が収まらない。viewer との突き合わせは `tests/public-browser/math-punctuation-line-break.spec.ts`。
 */

function commaParagraphs() {
  return PREFIX_LENGTHS.map((length) => ({
    type: "paragraph",
    id: `prefix${length}`,
    children: [
      { type: "text", text: KANJI.slice(0, length) },
      { type: "mathInline", id: `math${length}`, tex: "x^{2}+y", display: "inline" },
      { type: "text", text: `、${KANJI.slice(0, 6)}。` },
    ] satisfies InlineNode[],
  }));
}

test("a comma after inline math never starts a line in the desktop editor or the saved PDF, which break at the same place", async () => {
  const session = await openForParity(mathLineBreakMaterial(commaParagraphs()), `prefix${PREFIX_LENGTHS[0]}`);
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

/**
 * 始めの括弧のすぐ後の数式で、括弧だけが行末に残らないこと。数式の直後の閉じ括弧・句点も行頭に来ないこと。
 *
 * Chromium は数式の外枠 (inline-block) の前を、前の字が「（」でも折り返してよい場所として扱う。数式の前の字数を
 * 1 字ずつ変えると、どれかの段落で「（」までが行末に収まり数式が収まらない。そこで「（」が数式といっしょに
 * 次の行へ移ること、編集画面と保存した PDF が同じ場所で折り返すことを見る。
 */
test("an opening bracket right before inline math never ends a line in the desktop editor or the saved PDF, which break at the same place", async () => {
  const paragraphs = bracketParagraphs();
  const session = await openForParity(mathLineBreakMaterial(paragraphs), paragraphs[0].id);
  const outputDir = mkdtempSync(path.join(tmpdir(), "sigma-math-bracket-"));
  try {
    const { page, app } = session;
    const editor = await readEditorLines(page);
    const saved = path.join(outputDir, "saved.pdf");
    await openPreviewAndExportTwice(app, page, saved, path.join(outputDir, "again.pdf"));
    const pdf = readPdfLines((await inspectPdf(readFileSync(saved), { renderPageIndices: [] })).pages);

    expect(editor.lines.length).toBeGreaterThan(paragraphs.length);
    expect(editor.lines.filter((line) => /[（「[]$/.test(line))).toEqual([]);
    expect(pdf.filter((line) => /[（「[]\u2060?$/.test(line))).toEqual([]);
    expect(editor.lines.filter((line) => /^[）」\]、。]/.test(line))).toEqual([]);
    // 括弧ごと次の行へ移った段落が、括弧の組ごとにある (「（」の前で折り返した行が「（$」で始まる)。
    for (const [open] of BRACKET_PAIRS.filter(([open]) => open)) {
      expect(editor.lines.filter((line) => line.startsWith(`${open}${MATH_TOKEN}`)).length).toBeGreaterThan(0);
    }
    // PDF の行は数式の字を読まないので、括弧と字が編集画面と同じ行に並ぶことで見る。
    expect(pdf.map(withBrackets)).toEqual(editor.lines.map(withBrackets));
  } finally {
    await session.close();
    rmSync(outputDir, { recursive: true, force: true });
  }
});

function withoutMath(line: string): string {
  return line.replace(/[^　-〿一-鿿]/g, "");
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

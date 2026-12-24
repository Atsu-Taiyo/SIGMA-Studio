import type { InlineNode, SigmaDocument } from "@/features/document";
import type { inspectPdf } from "./pdf-parity-metrics";

/**
 * 数式の前後の改行を見る教材 (`math-punctuation-pdf.spec.ts`・`tests/cli/sigma-pdf.spec.ts`)。
 *
 * 数式の前の字数を 1 字ずつ変えた段落を並べる。どの字もちょうど 1em の漢字なので、どれかの段落で数式 (や前の括弧)
 * が行末に来る。
 */
export const KANJI = "数式直後読点行頭禁則確認用本文漢字並列折返位置比較対象段落末尾".repeat(3);
/** 1 行の字数 (39) の前後。数式が行末に来る段落が必ずこの中にある。 */
export const PREFIX_LENGTHS = Array.from({ length: 8 }, (_, index) => 35 + index);
export const MATH_TOKEN = "$";

/** 始めの括弧と終わりの括弧・句点で数式を挟んだ段落。始めの括弧が無い組は、数式の直後の閉じ括弧だけを見る。 */
export const BRACKET_PAIRS = [["（", "）"], ["「", "」。"], ["[", "]"], ["", "）"]] as const;

export function bracketParagraphs() {
  return BRACKET_PAIRS.flatMap(([open, close], pair) => PREFIX_LENGTHS.map((length) => ({
    type: "paragraph",
    id: `prefix${pair}_${length}`,
    children: [
      { type: "text", text: `${KANJI.slice(0, length)}${open}` },
      { type: "mathInline", id: `math${pair}_${length}`, tex: "x^{2}+y", display: "inline" },
      { type: "text", text: `${close}${KANJI.slice(0, 6)}。` },
    ] satisfies InlineNode[],
  })));
}

export function mathLineBreakMaterial(content: Array<{ type: string; id: string; children: InlineNode[] }>): SigmaDocument {
  return {
    version: "2.0",
    docId: "math_punctuation_pdf",
    metadata: { title: "数式の後の読点" },
    content,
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

/** 行の字のうち、漢字・全角の記号と括弧だけを残す (数式は PDF では記号ごとの文字になるので比べない)。 */
export function withBrackets(line: string): string {
  return line.replace(/[^　-〿一-鿿＀-｠[\]]/g, "");
}

/** PDF の行。漢字の基線ごとにまとめ、上付きの字のように基線が少しずれた数式の字も同じ行に入れる。 */
export function readPdfLines(pages: Awaited<ReturnType<typeof inspectPdf>>["pages"]): string[] {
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


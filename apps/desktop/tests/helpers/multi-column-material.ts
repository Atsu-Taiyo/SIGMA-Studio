import type { PageLayout, ParagraphNode, SigmaBlock, SigmaDocument } from "@/features/document";

const SENTENCE = "次の関数について、定義域と値域を求め、グラフの概形をかきなさい。ただし、途中の計算も省略せずに書くこと。";

export interface MultiColumnMaterialOptions {
  paper: "B4-landscape" | "A4-portrait";
  columns: 1 | 2 | 3;
}

/**
 * 段の途中・段の境・明示の改段・2 ページ目以降を含む、合成した問題集。本文は 9pt (`q_9` と `p_17_free` が改段)。
 * ブロックの id は `q_<問題>`・`p_<問題>_<a|b|s0…|free>`。
 */
export function multiColumnMaterial({ paper, columns }: MultiColumnMaterialOptions): SigmaDocument {
  const text = (value: string) => ({ type: "text" as const, text: value, fontSize: 9 });
  const content: SigmaBlock[] = [
    { type: "heading", id: "h_top", level: 1, children: [{ type: "text", text: "合成テスト教材" }] },
  ];
  for (let index = 0; index < 24; index += 1) {
    const paragraph = (suffix: string, children: ParagraphNode["children"]): ParagraphNode => (
      { type: "paragraph", id: `p_${index}_${suffix}`, children }
    );
    content.push({
      type: "problem",
      id: `q_${index}`,
      tags: [],
      lead: [],
      prompt: [
        paragraph("a", [text(`${index + 1}. ${SENTENCE}`)]),
        paragraph("b", [
          text("関数 "),
          { type: "mathInline", id: `m_${index}`, tex: String.raw`f(x)=\frac{x^{2}-2x+3}{\sqrt{x^{2}+1}}`, display: "inline" },
          text(" について考える。"),
        ]),
      ],
      solution: Array.from({ length: 1 + (index % 4) }, (_, line) => (
        paragraph(`s${line}`, [text(line % 2 ? SENTENCE : "両辺を整理すると次のようになる。")])
      )),
      hints: [],
      ...(index === 9 ? { pagination: { break: true } } : {}),
    });
    if (index % 5 === 2) {
      content.push({ ...paragraph("free", [text(SENTENCE + SENTENCE)]), ...(index === 17 ? { pagination: { break: true } } : {}) });
    }
  }
  const pageLayout: PageLayout = {
    preset: paper === "B4-landscape" ? "B4" : "A4",
    orientation: paper === "B4-landscape" ? "landscape" : "portrait",
    pageSize: paper === "B4-landscape" ? { widthMm: 364, heightMm: 257 } : { widthMm: 210, heightMm: 297 },
    marginsMm: { top: 15, right: 15, bottom: 15, left: 15 },
    flow: { type: "columns", columnCount: columns, columnGapMm: 8 },
  };
  return {
    version: "2.0",
    docId: `doc_${paper}_${columns}`,
    metadata: { title: "合成テスト教材", styleUnits: { fontSize: "pt" } },
    content,
    outputProfiles: {
      student: { showSolutions: false, showHints: false },
      teacher: { showSolutions: true, showHints: true },
      answerBook: { onlySolutions: true, includeAnswers: true },
    },
    pageLayout,
  };
}

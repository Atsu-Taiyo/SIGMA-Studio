import { createCanvas } from "@napi-rs/canvas";
import type { InlineNode, OverlayShape, ParagraphNode, ProblemAreaBlock, SigmaDocument } from "@/features/document";

/**
 * Synthetic materials for the PDF regression check. They use only faces bundled with the app, so
 * a baseline image depends on the app and not on the fonts a CI runner happens to have — except
 * the last page of the font material, whose missing font falls back to the OS on purpose.
 */

const outputProfiles: SigmaDocument["outputProfiles"] = {
  student: { showSolutions: false }, teacher: { showSolutions: true }, answerBook: { showSolutions: true, onlySolutions: true },
};
const text = (value: string, extra: Partial<Extract<InlineNode, { type: "text" }>> = {}): InlineNode => ({ type: "text", text: value, ...extra });
const math = (id: string, tex: string, fontSize?: number): InlineNode => ({ type: "mathInline", id, tex, display: "inline", ...(fontSize ? { fontSize } : {}) });
const paragraph = (id: string, children: InlineNode[], extra: Partial<ParagraphNode> = {}): ParagraphNode => ({ type: "paragraph", id, children, ...extra });

/** A small deterministic picture: stripes and a circle drawn the same way on every OS. */
function stripesPng(): string {
  const canvas = createCanvas(320, 160);
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, 320, 160);
  for (let index = 0; index < 16; index += 1) {
    context.fillStyle = `rgb(${(index * 37) % 256}, ${(index * 71) % 256}, ${200 - index * 9})`;
    context.fillRect(index * 20, 20, 14, 120);
  }
  context.fillStyle = "#e11d48";
  context.beginPath();
  context.arc(240, 80, 40, 0, Math.PI * 2);
  context.fill();
  return canvas.toDataURL("image/png");
}

export const A4_TITLE = "PDF回帰見本 A4";

/** A4 portrait, one column, two pages: the kinds of content a typical worksheet mixes. */
export function a4MixedMaterial(): SigmaDocument {
  const png = stripesPng();
  const shapes: OverlayShape[] = [
    {
      id: "image_stripes", type: "image", x: 0, y: 0, anchor: { type: "block", blockId: "a4_figure_anchor", dx: 0, dy: 4 },
      props: { assetId: "stripes", w: 240, h: 120 },
    },
    {
      id: "ellipse_mark", type: "geo", x: 0, y: 0, anchor: { type: "block", blockId: "a4_answer", dx: -6, dy: -4 },
      props: { w: 120, h: 34, geo: "ellipse", fill: "none", color: "#2563eb", labelColor: "#111111", dash: "solid", size: "m" },
    },
    {
      id: "table_values", type: "tableShape", x: 0, y: 0, anchor: { type: "block", blockId: "a4_figure_anchor", dx: 280, dy: 4 },
      props: { w: 210, h: 90, table: {
        version: 1, kind: "plain",
        columns: [0, 1, 2].map(index => ({ id: `col_${index}`, width: { mode: "fixed", value: 70 } })),
        rows: [0, 1, 2].map(index => ({ id: `row_${index}`, height: { mode: "fixed", value: 30 } })),
        cells: ["x", "1", "2", "y", "3", "5", "差", "2", "3"].map((value, index) => ({
          id: `cell_${index}`, rowId: `row_${Math.floor(index / 3)}`, columnId: `col_${index % 3}`,
          content: [paragraph(`cell_text_${index}`, [text(value)])],
        })),
        grid: { borderColor: "#334155", borderWidth: 1 }, defaultCellStyle: { fontSize: 10 },
      } },
    },
  ];
  const problem = (index: number): ProblemAreaBlock[] => [
    paragraph(`a4_problem_${index}_text`, [
      text(`次の関数の最小値を求めよ。`),
      math(`a4_problem_${index}_math`, String.raw`f(x)=x^2-${2 * index}x+${index * index + 3}`),
    ]),
  ];
  return {
    version: "2.0", docId: "pdf_regression_a4", metadata: { title: A4_TITLE, styleUnits: { fontSize: "pt" } },
    content: [
      { type: "heading", id: "a4_heading", level: 1, children: [text("二次関数の確認テスト")] },
      paragraph("a4_lead", [
        text("平方完成すると "), math("a4_complete", String.raw`x^2-4x+7=(x-2)^2+3`),
        text(" となるので、最小値は "), math("a4_min", "3"), text(" である。"),
      ]),
      paragraph("a4_styles", [
        text("太字", { marks: ["bold"] }), text("・"), text("斜体", { marks: ["italic"] }), text("・"),
        text("下線", { marks: ["underline"] }), text("・"), text("赤字", { color: "#dc2626" }), text("・"),
        text("明朝体の本文", { fontFamily: '"Noto Serif JP", "Noto Sans Symbols", "STIX Two Math", serif' }),
      ]),
      paragraph("a4_formulas", [
        math("a4_fraction", String.raw`\frac{a+b}{2}\geqq\sqrt{ab}`), text("　"),
        math("a4_sum", String.raw`\sum_{k=1}^{n}k^2=\frac{n(n+1)(2n+1)}{6}`), text("　"),
        math("a4_integral", String.raw`\int_0^1 x^2\,dx=\frac{1}{3}`),
      ]),
      {
        type: "list", id: "a4_list", listType: "ordered", items: [
          { type: "listItem", id: "a4_item_1", children: [text("軸の方程式を求める。")] },
          { type: "listItem", id: "a4_item_2", children: [text("頂点の座標を求める。")] },
          { type: "listItem", id: "a4_item_3", children: [text("定義域の端の値と比べる。")] },
        ],
      },
      {
        type: "boxBlock", id: "a4_box", styleId: "fancybox", title: [text("ポイント")],
        blocks: [paragraph("a4_box_body", [text("下に凸の放物線は、頂点で最小になる。①②③のような丸数字も使える。")])],
      },
      paragraph("a4_figure_anchor", [text("図と表")]),
      ...Array.from({ length: 6 }, (_, index) => paragraph(`a4_spacer_${index}`, [text("　")])),
      paragraph("a4_answer", [text("答え　最小値 3")]),
      { type: "problem", id: "a4_problem_1", tags: [], lead: [], hints: [], prompt: problem(1), solution: [paragraph("a4_solution_1", [text("x=1 のとき最小値 4")])], pagination: { break: true } },
      { type: "problem", id: "a4_problem_2", tags: [], lead: [], hints: [], prompt: problem(2), solution: [paragraph("a4_solution_2", [text("x=2 のとき最小値 3")])] },
      paragraph("a4_last", [text("最後のページはここで終わる。")]),
    ],
    outputProfiles,
    pageLayout: {
      preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 18, right: 18, bottom: 18, left: 18 }, flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      overlay: { overlaySnapshot: { version: 1, shapes, assets: {
        stripes: { id: "stripes", type: "image", props: { src: png, w: 320, h: 160, mimeType: "image/png", name: "stripes.png", fileSize: png.length, isAnimated: false } },
      } } },
    },
  };
}

export const B4_TITLE = "PDF回帰見本 B4二段";

/** B4 landscape in two columns: problems and their solutions flowing across columns and pages. */
export function b4TwoColumnMaterial(): SigmaDocument {
  const body = (id: string) => paragraph(id, [text("両辺を整理して、途中式を一行ずつ確かめる。".repeat(3))]);
  return {
    version: "2.0", docId: "pdf_regression_b4", metadata: { title: B4_TITLE, styleUnits: { fontSize: "pt" } },
    content: Array.from({ length: 6 }, (_, index) => ({
      type: "problem" as const, id: `b4_problem_${index}`, tags: [], lead: [], hints: [],
      prompt: [
        paragraph(`b4_prompt_${index}`, [text(`第${index + 1}問　次の方程式を解け。`)]),
        paragraph(`b4_math_${index}`, [math(`b4_formula_${index}`, String.raw`${index + 2}x^2-${index + 5}x+${index + 1}=0`)]),
      ],
      solution: [
        paragraph(`b4_solution_${index}`, [text("解の公式より "), math(`b4_root_${index}`, String.raw`x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}`)]),
        body(`b4_body_${index}_a`), body(`b4_body_${index}_b`),
      ],
      // Problems 3 and 5 start a new column, so the two columns and the second page both carry text.
      ...(index === 3 || index === 5 ? { pagination: { break: true } } : {}),
    })),
    outputProfiles,
    pageLayout: {
      preset: "B4", orientation: "landscape", pageSize: { widthMm: 364, heightMm: 257 },
      marginsMm: { top: 15, right: 15, bottom: 15, left: 15 }, flow: { type: "columns", columnCount: 2, columnGapMm: 10 },
    },
  };
}

export const FONT_TITLE = "PDF回帰見本 フォント";
export const ADDED_FONT_ID = "font_0123456789abcdef";
export const ADDED_FONT_FAMILY = `"Sigma Custom Font ${ADDED_FONT_ID}"`;
/** A content-addressed application font this profile does not have, as on a collaborator's PC. */
export const MISSING_FONT_FAMILY = "MS Mincho-0000test";

/** B5 portrait: every bundled face, an added font, and (on page 2) a font this PC does not have. */
export function fontMaterial(): SigmaDocument {
  const line = (id: string, label: string, fontFamily: string | undefined, sample = "あいう漢字ABCabc123") =>
    paragraph(id, [text(`${label}　`), text(sample, fontFamily ? { fontFamily } : {})]);
  return {
    version: "2.0", docId: "pdf_regression_fonts", metadata: { title: FONT_TITLE, styleUnits: { fontSize: "pt" } },
    content: [
      line("font_default", "標準", undefined),
      paragraph("font_bold_run", [text("太字の見本 Bold 123", { marks: ["bold"] })]),
      line("font_serif", "明朝", '"Noto Serif JP", "Noto Sans Symbols", "STIX Two Math", serif'),
      line("font_tex", "TeX風", 'KaTeX_Main, "Noto Serif JP", "Noto Sans Symbols", "STIX Two Math", serif'),
      line("font_symbols", "記号", undefined, "①②③ ℃ ∀ ∈ ≦ √ ■"),
      paragraph("font_math", [text("数式　"), math("font_formula", String.raw`\int_{0}^{\pi}\sin x\,dx=2,\ \vec{a}\cdot\vec{b}=|\vec{a}||\vec{b}|\cos\theta`)]),
      line("font_added", "追加フォント", ADDED_FONT_FAMILY, "Added font sample 2026"),
      paragraph("font_missing", [text("この端末に無いフォント　"), text("試験開始の鐘がなるまで", { fontFamily: MISSING_FONT_FAMILY })], { pagination: { break: true } }),
    ],
    outputProfiles,
    pageLayout: {
      preset: "B5", orientation: "portrait", pageSize: { widthMm: 182, heightMm: 257 },
      marginsMm: { top: 15, right: 15, bottom: 15, left: 15 }, flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [], extensions: {
        "sigma.font-references": [{ family: MISSING_FONT_FAMILY, resourceId: "c".repeat(64) }],
      } } },
    },
  };
}

export const EDITING_TITLE = "PDF回帰見本 編集";

/** A4 with a few short lines that the editing check types into, formats and breaks. */
export function editingMaterial(): SigmaDocument {
  return {
    version: "2.0", docId: "pdf_regression_editing", metadata: { title: EDITING_TITLE, styleUnits: { fontSize: "pt" } },
    content: [
      { type: "heading", id: "edit_heading", level: 2, children: [text("編集の確認")] },
      paragraph("edit_words", [text("この文は")]),
      paragraph("edit_formula", [text("式は")]),
      paragraph("edit_copy", [text("コピー元の文。")]),
      paragraph("edit_next", [text("次のページの文。")]),
    ],
    outputProfiles,
    pageLayout: {
      preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 18, right: 18, bottom: 18, left: 18 }, flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
    },
  };
}

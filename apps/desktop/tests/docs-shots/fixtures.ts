import { createBlankDocument } from "@/lib/blank-document";
import type { SigmaBlock, InlineNode, SigmaDocument, TextInlineNode } from "@/features/document";

/**
 * The guide's sample material, 「二次関数の最大・最小」. Scenes start from a copy of it in the state the
 * step begins with (before the heading is set, before the word is red, …), so every run shows the same.
 * Ids are fixed so nothing in the picture depends on random ids.
 */
export const SAMPLE_TITLE = "二次関数の最大・最小";

export type SampleState = {
  /** The first line is a level-1 heading (otherwise a plain paragraph). */
  heading?: boolean;
  /** 「ポイント」 is boxed with round corners. */
  boxedPoint?: boolean;
  /** 「頂点と端点」 is red. */
  redWords?: boolean;
  /** The three cases are a (1)(2)(3) list (otherwise three plain paragraphs). */
  list?: boolean;
  /** Blocks added after the sample text. */
  extra?: SigmaBlock[];
};

export const text = (value: string, style: Partial<TextInlineNode> = {}): TextInlineNode => ({ type: "text", text: value, ...style });
export const math = (id: string, tex: string): InlineNode => ({ type: "mathInline", id, tex, display: "inline" });
export const paragraph = (id: string, ...children: InlineNode[]): SigmaBlock => ({ type: "paragraph", id, children: children.length ? children : [text("")] });

export const END_LINE = "p_end";

export const CASES = ["軸が定義域の左にあるとき", "軸が定義域の中にあるとき", "軸が定義域の右にあるとき"];

export function sampleDocument(state: SampleState = {}, title = SAMPLE_TITLE): SigmaDocument {
  const document = createBlankDocument(title);
  document.docId = "doc_docs_shots_sample";
  const titleLine: SigmaBlock = state.heading
    ? { type: "heading", id: "h_title", level: 1, children: [text(SAMPLE_TITLE)] }
    : paragraph("h_title", text(SAMPLE_TITLE));
  const cases: SigmaBlock[] = state.list
    ? [{ type: "list", id: "l_cases", listType: "ordered", markerStyle: "paren", items: CASES.map((value, index) => ({ type: "listItem", id: `li_case_${index + 1}`, children: [text(value)] })) }]
    : CASES.map((value, index) => paragraph(`p_case_${index + 1}`, text(value)));
  document.content = [
    titleLine,
    paragraph("p_intro", text("二次関数のグラフは放物線になります。軸と定義域の位置関係に注目して、最大値・最小値を求めましょう。")),
    paragraph(
      "p_point",
      text("ポイント", state.boxedPoint ? { marks: ["boxed"], boxedVariant: "oval" } : {}),
      text("：グラフをかいて、"),
      text("頂点と端点", state.redWords ? { color: "#e53935" } : {}),
      text("の y 座標を比べる"),
    ),
    ...cases,
    ...(state.extra ?? []),
    // An empty last line to write on (`newLineAtEnd`).
    paragraph(END_LINE),
  ];
  return document;
}

/** The finished sample, as the material looks at the end of the text chapter. */
export const finishedSample = (extra: SigmaBlock[] = []) => sampleDocument({ heading: true, boxedPoint: true, redWords: true, list: true, extra });

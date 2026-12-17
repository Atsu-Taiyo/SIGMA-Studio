import { describe, expect, it } from "vitest";

import type { InlineNode } from "@/features/document";

import { buildInlineRichTextDom, type RichTextDomNode } from "./rich-text-dom";

const math = (id: string, marks?: string[]): InlineNode => (
  { type: "mathInline", id, tex: "x^2", display: "inline", ...(marks ? { marks } : {}) } as InlineNode
);
const text = (value: string, marks?: string[]): InlineNode => (
  { type: "text", text: value, ...(marks ? { marks } : {}) } as InlineNode
);

/** 行の並びを、字・改行・`<wbr>`・数式 (`$`) の列にする。 */
function sequence(children: InlineNode[]): string {
  const walk = (nodes: RichTextDomNode[]): string => nodes.map((node) => {
    if (node.kind === "text") return node.text;
    if (node.kind === "lineBreak") return "\n";
    if (node.kind === "mathBody") return "";
    if (node.tag === "wbr") return "|";
    if (node.className === "inline-math-glue") return "$";
    return walk(node.children);
  }).join("");
  return walk(buildInlineRichTextDom(children, { keyPrefix: "t" }));
}

/**
 * Firefox は字と数式の包み (nowrap) の境目で折り返さないので、静的レンダラは文の後の数式の前に `<wbr>` を置く
 * (`mathBreakOpportunity`)。行の先頭の数式の前に置くと、どのエンジンも長い式の前に空の行を作るので置かない。
 */
describe("the line-break hint before inline math", () => {
  it("sits between text and the formula that follows it", () => {
    expect(sequence([text("項目"), math("m"), text("、続き")])).toBe("項目|$、続き");
    expect(sequence([text("a"), math("m1"), math("m2")])).toBe("a|$|$");
    expect(sequence([text("太字の"), math("m", ["bold"])])).toBe("太字の|$");
  });

  it("is left out where the formula starts a line", () => {
    expect(sequence([math("m"), text("、から")])).toBe("$、から");
    expect(sequence([text("項目\n"), math("m")])).toBe("項目\n$");
  });

  it("is left out of boxed and underlined formulas, which are laid out inside their own boxes", () => {
    expect(sequence([text("囲み"), math("m", ["boxed"])])).toBe("囲み$");
    expect(sequence([text("下線"), math("m", ["underline"])])).toBe("下線$");
  });
});

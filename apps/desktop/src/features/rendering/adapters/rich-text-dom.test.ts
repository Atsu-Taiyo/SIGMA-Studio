import { describe, expect, it } from "vitest";

import type { InlineNode } from "@/features/document";

import { buildInlineRichTextDom, type RichTextDomNode } from "./rich-text-dom";

const math = (id: string, marks?: string[]): InlineNode => (
  { type: "mathInline", id, tex: "x^2", display: "inline", ...(marks ? { marks } : {}) } as InlineNode
);
const text = (value: string, marks?: string[]): InlineNode => (
  { type: "text", text: value, ...(marks ? { marks } : {}) } as InlineNode
);

/** 行の並びを、字・改行・`<wbr>`・数式 (`$`。包みの先頭に U+2060 があれば `~$`) の列にする。 */
function sequence(children: InlineNode[]): string {
  const walk = (nodes: RichTextDomNode[]): string => nodes.map((node) => {
    if (node.kind === "text") return node.text;
    if (node.kind === "lineBreak") return "\n";
    if (node.kind === "mathBody") return "";
    if (node.tag === "wbr") return "|";
    if (node.className === "inline-math-glue") return node.children[0]?.kind === "text" ? "~$" : "$";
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

/**
 * Chromium は数式 (inline-block) の前を、前の字が始めの括弧でも折り返すので、括弧だけが行末に残っていた。前の字が
 * 始めの括弧の数式だけ、包みの先頭に U+2060 を置き、`<wbr>` を置かない (`inlineMathJoinsPrecedingText`)。
 */
describe("an opening bracket right before inline math", () => {
  it("is joined to the formula, with no line-break hint between them", () => {
    expect(sequence([text("条件（"), math("m"), text("）、続き")])).toBe("条件（~$）、続き");
    expect(sequence([text("「"), math("m"), text("」")])).toBe("「~$」");
    expect(sequence([text("区間["), math("m"), text("]")])).toBe("区間[~$]");
    expect(sequence([text("太字の（", ["bold"]), math("m")])).toBe("太字の（~$");
    expect(sequence([text("下線（"), math("m", ["underline"])])).toBe("下線（~$");
  });

  it("leaves every other formula as it was", () => {
    expect(sequence([text("条件"), math("m"), text("（")])).toBe("条件|$（");
    expect(sequence([text("（ "), math("m")])).toBe("（ |$");
    expect(sequence([text("閉じ）"), math("m")])).toBe("閉じ）|$");
    expect(sequence([text("（\n"), math("m")])).toBe("（\n$");
    expect(sequence([text("（"), math("m1"), math("m2")])).toBe("（~$|$");
    expect(sequence([text("囲み（"), math("m", ["boxed"])])).toBe("囲み（$");
  });
});

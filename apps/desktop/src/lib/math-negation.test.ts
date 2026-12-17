import { describe, expect, it } from "vitest";
import { createMathRenderEnvironment } from "./math-environment";
import { renderMathHtml } from "@/features/rendering/adapters/math-html";

const environment = createMathRenderEnvironment("", "uniform");
const draw = (tex: string) => renderMathHtml(tex, environment);

describe("printable negated relations", () => {
  it.each([
    [String.raw`1\ne -1`, "≠"],
    [String.raw`x\neq 0`, "≠"],
    [String.raw`1\not= -1`, "≠"],
    ["1≠-1", "≠"],
    [String.raw`\mathbf{x\ne y}`, "≠"],
    [String.raw`a\not\in B`, "∉"],
    [String.raw`a\not\equiv b`, "≢"],
    [String.raw`a\not\subseteq b`, "⊈"],
    [String.raw`a\not\leq b`, "≰"],
    [String.raw`a\not< b`, "≮"],
    [String.raw`a\not> b`, "≯"],
    [String.raw`a\not\parallel b`, "∦"],
    [String.raw`x^{a\ne b}`, "≠"],
  ])("keeps %s in the selected font and in copied text", (tex, relation) => {
    for (const input of [tex, String.raw`\htmlStyle{font-family:'Times New Roman', Times, 'STIX Two Math', serif}{${tex}}`]) {
      const html = draw(input);
      expect(html).toContain(relation);
      expect(html).not.toContain("\uE020");
      expect(html).not.toContain("ML__error");
    }
  });

  it("preserves surrounding formulae and literal equals, including the KaTeX fallback", () => {
    for (const tail of ["", String.raw`,\dots,n`]) {
      const html = draw(String.raw`x\ne y=z\ne 0` + tail);
      expect(html.match(/≠/gu)).toHaveLength(2);
      expect(html.match(/>=</gu)).toHaveLength(1);
      expect(html).not.toContain("\uE020");
    }
  });

  it("keeps the overlay when the relation has no precomposed character", () => {
    const html = draw(String.raw`\not{x}`);
    expect(html).toContain("\uE020");
    expect(html).toContain(">x<");
    expect(draw(String.raw`\rlap{a}=`)).not.toContain("≠");
  });
});

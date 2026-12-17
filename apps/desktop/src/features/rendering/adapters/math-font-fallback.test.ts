import { describe, expect, it } from "vitest";
import { createMathRenderEnvironment } from "@/lib/math-environment";
import { wrapMathWithFont } from "@/lib/math-font-style";
import { trustSigmaKatexPreview } from "@/lib/math-macros";
import { renderMathHtml } from "./math-html";
import { measureTexBoxEm } from "./math-metrics";

const environment = createMathRenderEnvironment("", "uniform");

describe("font choices on KaTeX fallback formulae", () => {
  it.each(["serif", '"Noto Serif JP", serif', '"Times New Roman", Times, "STIX Two Math", serif'])(
    "keeps the operand and chosen font in %s", (font) => {
      const expression = String.raw`1+2+\dots+n`;
      const styled = wrapMathWithFont(expression, font);
      const html = renderMathHtml(styled, environment);
      expect(html).toContain('class="katex"');
      expect(html).not.toContain("\\htmlStyle");
      expect(html).toContain(`font-family:${font.replaceAll('"', "'")}`);
      expect(html.replace(/<[^>]*>/gu, "")).toBe("1+2+⋯+n");
      expect(measureTexBoxEm(styled, environment).widthEm).toBeCloseTo(measureTexBoxEm(expression, environment).widthEm, 10);
    },
  );

  it("keeps the numerator, denominator and rule of a framed array", () => {
    const styled = wrapMathWithFont(String.raw`\begin{array}{c}1\\\hline 2\end{array}`, "serif");
    const html = renderMathHtml(styled, environment);
    expect(html).toContain(">1<");
    expect(html).toContain(">2<");
    expect(html).toContain("hline");
    expect(html).not.toContain("\\htmlStyle");
  });

  it("limits the font to the marked part of a larger expression", () => {
    const marked = wrapMathWithFont(String.raw`1+\dots+n`, "serif");
    const html = renderMathHtml(`a+${marked}+b`, environment);
    expect(html.indexOf("font-family:serif")).toBeGreaterThan(html.indexOf(">a<"));
    expect(html.indexOf(">n<")).toBeGreaterThan(html.indexOf("font-family:serif"));
    expect(html.indexOf(">b<")).toBeGreaterThan(html.indexOf(">n<"));
  });

  it("does not enable non-font styles or introduce transparency on ordinary formulae", () => {
    for (const style of ["", "color:red", "font-family:serif;opacity:0", "font-family:serif;color:transparent"]) {
      expect(trustSigmaKatexPreview({ command: "\\htmlStyle", style })).toBe(false);
    }
    for (const tex of ["1+2+\\dots+n", wrapMathWithFont("1+2+\\dots+n", "serif")]) {
      expect(renderMathHtml(tex, environment)).not.toMatch(/opacity:0|color:transparent/u);
    }
  });
});

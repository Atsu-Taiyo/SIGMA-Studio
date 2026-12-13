import { describe, expect, it } from "vitest";

import { createMathRenderEnvironment } from "@/lib/math-environment";
import { convertLatexToMarkupCached } from "@/lib/math-tex";

import { renderMathHtml } from "./math-html";
import { sanitizeMathMarkup } from "./math-markup";

const raw = String.raw;
const environment = createMathRenderEnvironment([
  raw`\newcommand{\answer}{8675309}`,
  raw`\newcommand{\teacher}[1]{\textcolor{transparent}{#1}}`,
].join("\n"));
const draw = (tex: string) => renderMathHtml(tex, environment);

/** 文字を、PDF に書かれない所 (`opacity:0` の中) と、透明な色の所と、見える所に分けて集める。 */
function textByVisibility(html: string) {
  const found = { hidden: "", transparent: "", shown: "" };
  const stack: (keyof typeof found)[] = [];
  for (const [, closing, attributes, text] of html.matchAll(/<(\/?)\w+([^>]*)>|([^<]+)/g)) {
    if (text !== undefined) found[stack.at(-1) ?? "shown"] += text.replace(/[​\s]/g, "");
    else if (closing) stack.pop();
    else if (!attributes!.endsWith("/")) {
      const outer = stack.at(-1) ?? "shown";
      stack.push(outer === "hidden" || /[";]opacity:0[;"]/.test(attributes!) ? "hidden"
        : /[";]color:transparent[;"]/i.test(attributes!) ? "transparent" : outer);
    }
  }
  return found;
}

describe("\\phantom の中の文字", () => {
  const contents = [
    raw`\answer`, raw`8675309`, raw`\frac{1}{\answer}`, raw`\sqrt{\answer}`, raw`x^{\answer}`, raw`\boxed{\answer}`, raw`\fbox{$\answer$}`,
    raw`\textcolor{red}{\answer}`, raw`\text{答え\textbf{8675309}}`, raw`\begin{pmatrix}1&\answer\end{pmatrix}`, raw`\left(\answer\right)`,
    raw`\phantom{\answer}`, raw`\overline{\answer}`, raw`\verb|x|\answer`, raw`\colorbox{yellow}{8675309}`, raw`\cancel{\answer}`,
  ];
  // 前の \fbox を MathLive は描けないので、式全体が KaTeX で描かれる。
  it.each(["phantom", "hphantom", "vphantom"].flatMap((command) => contents.map((content) => `\\${command}{${content}}`)))("%s は、どちらで描いても PDF に書かれない", (tex) => {
    for (const [source, engine] of [[raw`\fbox{x}=${tex}`, "katex"], [`x=${tex}`, undefined]] as const) {
      const html = draw(source);
      if (engine) expect(html).toContain(`class="${engine}"`);
      const { hidden, transparent, shown } = textByVisibility(html);
      expect(hidden).toContain("8675309");
      expect(transparent).toBe("");
      expect(shown).toBe("x=");
    }
  });

  it("変わるのは隠した文字の色の指定だけで、寸法・枠・背景は変わらない", () => {
    for (const content of contents) {
      const tex = raw`\fbox{x}+\phantom{${content}}`;
      const before = sanitizeMathMarkup(convertLatexToMarkupCached(tex, environment)).html;
      const after = draw(tex);
      expect(after).not.toBe(before);
      expect(after.replaceAll("opacity:0", "color:transparent")).toBe(before);
    }
    expect(draw(raw`\fbox{x}+\phantom{\colorbox{yellow}{8675309}}`)).toContain("background-color:yellow");
  });

  it("KaTeX がマクロの表に定義を書き足す命令 (\\notag) の後の式も描く", () => {
    const own = createMathRenderEnvironment(raw`\newcommand{\later}{8675309}`);
    renderMathHtml(raw`\fbox{x}\notag`, own);
    expect(Object.values(own.macroSet.katexMacros).some((definition) => typeof definition !== "string")).toBe(true);
    const html = renderMathHtml(raw`\fbox{x}\phantom{\later}`, own);
    expect(textByVisibility(html)).toEqual({ hidden: "8675309", transparent: "", shown: "x" });
  });

  it("隠した文字の無い式は、どちらで描いても1文字も変わらない", () => {
    for (const tex of [raw`\frac{1}{2}+\sqrt{x}`, raw`\fbox{x}+\textcolor{red}{y}`, raw`\fbox{x}+\textcolor{white}{\answer}`, raw`\fbox{\text{color:transparent;}}`]) {
      expect(draw(tex)).toBe(sanitizeMathMarkup(convertLatexToMarkupCached(tex, environment)).html);
    }
  });
});

describe("著者が自分で透明にした文字", () => {
  it.each([raw`\fbox{x}+\textcolor{transparent}{\answer}`, raw`\fbox{x}+{\color{transparent}\answer}`, raw`\fbox{x}+\teacher{\answer}`])("%s はそのまま残す", (tex) => {
    expect(draw(tex)).toBe(sanitizeMathMarkup(convertLatexToMarkupCached(tex, environment)).html);
    expect(textByVisibility(draw(tex))).toEqual({ hidden: "", transparent: "8675309", shown: "x+" });
  });

  it("\\phantom と同じ式にあっても見分け、ほかの文字は変えない", () => {
    const html = draw(raw`\fbox{x}+\phantom{\answer}+\teacher{5}+\text{transparent}`);
    expect(textByVisibility(html)).toEqual({ hidden: "8675309", transparent: "5", shown: "x+++transparent" });
  });

  it("\\phantom の中に書いたときは隠す", () => {
    expect(textByVisibility(draw(raw`\fbox{x}\phantom{\teacher{\answer}}`))).toEqual({ hidden: "8675309", transparent: "", shown: "x" });
  });

  it("1つの文字の並びにまとまって見分けられないときは、値を残すより隠す", () => {
    expect(textByVisibility(draw(raw`\fbox{x\textcolor{transparent}{1}\phantom{8675309}}`)).transparent).toBe("");
  });
});

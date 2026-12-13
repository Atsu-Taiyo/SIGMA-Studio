import { afterEach, describe, expect, it, vi } from "vitest";

import { createMathRenderEnvironment } from "@/lib/math-environment";
import { convertLatexToMarkupCached } from "@/lib/math-tex";

import { renderMathHtml } from "./math-html";
import { sanitizeMathMarkup } from "./math-markup";
import { hideTransparentMathText } from "./math-transparent-text";

const raw = String.raw;
const environment = createMathRenderEnvironment([
  raw`\newcommand{\answer}{8675309}`,
  raw`\newcommand{\teacher}[1]{\textcolor{transparent}{#1}}`,
].join("\n"));
const draw = (tex: string) => renderMathHtml(tex, environment);
const drawnBefore = (tex: string) => sanitizeMathMarkup(convertLatexToMarkupCached(tex, environment)).html;

/** 前の \fbox を MathLive は描けないので、式全体が KaTeX で描かれる。 */
const engines = [["KaTeX", raw`\fbox{x}`, 'class="katex"'], ["MathLive", "x", 'class="ML__latex"']] as const;

/** 文字を、PDF に書かれない所 (`opacity:0` の中) と、透明な色で書かれる所と、見える所に分けて集める。 */
function textByVisibility(html: string) {
  const found = { hidden: "", transparent: "", shown: "" };
  const stack = [{ hidden: false, transparent: false }];
  for (const [, closing, attributes, text] of html.matchAll(/<(\/?)\w+([^>]*)>|([^<]+)/g)) {
    const { hidden, transparent } = stack.at(-1)!;
    if (text !== undefined) found[hidden ? "hidden" : transparent ? "transparent" : "shown"] += text.replace(/[​\s]/g, "");
    else if (closing) stack.pop();
    else if (!attributes!.endsWith("/")) {
      const color = /[";]color:([^;"]*)/.exec(attributes!)?.[1];
      stack.push({
        hidden: hidden || /[";]opacity:0[;"]/.test(attributes!),
        transparent: color === undefined ? transparent : /^(transparent|#...0|#.{6}00)$/i.test(color),
      });
    }
  }
  return found;
}

const contents = [
  raw`\answer`, raw`8675309`, raw`\frac{1}{\answer}`, raw`\sqrt{\answer}`, raw`x^{\answer}`, raw`\boxed{\answer}`, raw`\text{答え\textbf{8675309}}`,
  raw`\begin{pmatrix}1&\answer\end{pmatrix}`, raw`\left(\begin{matrix}1\\2\\3\\\answer\end{matrix}\right)`, raw`\phantom{\answer}`, raw`\overline{\answer}`,
  raw`\colorbox{yellow}{8675309}`, raw`\cancel{\answer}`, raw`\fbox{$\answer$}`, raw`\verb|x|\answer`,
];

describe.each(engines)("%s で描いた見えない文字は PDF に書かれない", (_engine, head, mark) => {
  it.each(["\\phantom", "\\hphantom", "\\vphantom", "\\textcolor{transparent}", "\\teacher"].flatMap((command) => contents.map((content) => `${command}{${content}}`)))("%s", (tex) => {
    const html = draw(`${head}=${tex}`);
    if (!/\\(?:fbox|verb)/.test(tex)) expect(html).toContain(mark);
    const { hidden, transparent, shown } = textByVisibility(html);
    expect(hidden).toContain("8675309");
    expect(transparent).toBe("");
    expect(shown).toBe(textByVisibility(drawnBefore(`${head}=${tex}`)).shown);
    expect(shown).not.toMatch(/\d/);
  });

  it("文字を包むだけで、ほかの markup は1文字も変わらない", () => {
    for (const command of ["\\phantom", "\\textcolor{transparent}", "\\textcolor{red}"]) for (const content of contents) {
      const tex = `${head}+${command}{${content}}`;
      expect(draw(tex).replace(/<span style="opacity:0">([^<]+)<\/span>/g, "$1")).toBe(drawnBefore(tex).replace(/<span style="opacity:0">([^<]+)<\/span>/g, "$1"));
    }
    expect(draw(raw`${head}+\colorbox{yellow}{\textcolor{transparent}{\text{8675309}}}`)).toContain("background-color:");
  });

  it.each([
    [raw`\textcolor{transparent}{1\textcolor{red}{2}3}`, "13", "2"],
    [raw`\textcolor{transparent}{1\frac{2}{\textcolor{red}{3}}}`, "12", "3"],
    [raw`\textcolor{transparent}{\boxed{1\textcolor{red}{2}}}`, "1", "2"],
    [raw`\textcolor{red}{1\textcolor{transparent}{2}3}`, "2", "13"],
    [raw`\phantom{1\textcolor{red}{2}}`, "12", ""],
    [raw`\phantom{1\textcolor{transparent}{2}}3`, "12", "3"],
    [raw`\textcolor{transparent}{1\phantom{2}}3`, "12", "3"],
    [raw`{\color{transparent}1\color{red}2}3`, "1", "23"],
  ])("入れ子の色: %s", (tex, hidden, shown) => {
    expect(textByVisibility(draw(head + tex))).toEqual({ hidden, transparent: "", shown: `x${shown}` });
  });

  it.each(["transparent", "Transparent", "TRANSPARENT", "#0000", "#fff0", "#00000000", "#FF000000", "#ff00"])("色 %s は透明", (color) => {
    expect(textByVisibility(draw(`${head}\\textcolor{${color}}{\\answer}`))).toEqual({ hidden: "8675309", transparent: "", shown: "x" });
  });

  it.each(["white", "#fff", "#000f", "#000000", "#00000001", "red"])("色 %s の文字は変えない", (color) => {
    const tex = `${head}\\textcolor{${color}}{\\answer}`;
    expect(draw(tex)).toBe(drawnBefore(tex));
  });
});

it("いくつもの透明な文字が1つの並びにまとまっても、値を残さない", () => {
  const { hidden, transparent, shown } = textByVisibility(draw(raw`\fbox{\textcolor{transparent}{1}\phantom{\answer}}+\fbox{\textcolor{transparent}{2}\textcolor{Transparent}{3}}`));
  expect({ hidden, transparent, shown }).toEqual({ hidden: "1867530923", transparent: "", shown: "+" });
});

it("文字や命令の名前としての transparent は変えない", () => {
  for (const tex of [raw`\fbox{\text{color:transparent;}}`, raw`\text{"color:transparent"}`, raw`\fbox{x}\colorbox{transparent}{8675309}`]) {
    expect(draw(tex)).toBe(drawnBefore(tex));
  }
});

describe("hideTransparentMathText", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("svg の中には何も足さない", () => {
    const html = '<span style="color:transparent"><svg width="1em"><path d="M0 0"/>a</svg>b</span>';
    expect(hideTransparentMathText(html)).toBe('<span style="color:transparent"><svg width="1em"><path d="M0 0"/>a</svg><span style="opacity:0">b</span></span>');
  });

  it("同じ要素の指定は後のものが効き、親から継ぐ指定と CSS にない色は親の色になる", () => {
    vi.stubGlobal("CSS", { supports: (_property: string, value: string) => value !== "foo" });
    for (const style of ["color:inherit", "color:currentColor", "color:transparent;color:inherit", "color:foo", "color:transparent;color:foo", "color:red;color: transparent"]) {
      expect(hideTransparentMathText(`<span style="color:transparent"><span style="${style}">a</span></span>`)).toContain('<span style="opacity:0">a</span>');
    }
    for (const style of ["color:red", "color:transparent;color:red", "color:red;color:foo"]) {
      expect(hideTransparentMathText(`<span style="color:transparent"><span style="${style}">a</span></span>`)).not.toContain("opacity:0");
    }
  });
});

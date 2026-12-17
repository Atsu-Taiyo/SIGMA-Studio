import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import fontMetricsData from "katex/src/fontMetricsData.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMathRenderEnvironment } from "@/lib/math-environment";
import { convertLatexToMarkupCached } from "@/lib/math-tex";

import { renderMathHtml } from "./math-html";
import { sanitizeMathMarkup } from "./math-markup";
import { blankHiddenMathText, MATH_FACE_RULES } from "./math-hidden-text";

const raw = String.raw;
const environment = createMathRenderEnvironment([
  raw`\newcommand{\answer}{8675309}`,
  raw`\newcommand{\teacher}[1]{\textcolor{transparent}{#1}}`,
].join("\n"));
const draw = (tex: string) => renderMathHtml(tex, environment);
const drawnBefore = (tex: string) => sanitizeMathMarkup(convertLatexToMarkupCached(tex, environment)).html;

/** 前の \fbox を MathLive は描けないので、式全体が KaTeX で描かれる。 */
const engines = [["KaTeX", raw`\fbox{x}`, 'class="katex"'], ["MathLive", "x", 'class="ML__latex"']] as const;

const BLANK = /<span style="display:inline-block;width:([0-9.]+)em"><\/span>/g;
const VALUE_CHARACTER = /[^\s​-‍⁠﻿]/gu;

/**
 * 文字を、見えない所 (`opacity:0` の中) と、透明な色で書かれる所と、見える所に分けて集める。描き直す前の markup
 * の見えない字は、`blankHiddenMathText` の代わりに、ここで空白だけ残して消せる (`dropHidden`)。
 */
function walk(html: string, dropHidden = false) {
  const found = { hidden: "", transparent: "", shown: "", html: "" };
  const stack = [{ hidden: false, transparent: false }];
  for (const [token, closing, attributes, text] of html.matchAll(/<(\/?)\w+([^>]*)>|([^<]+)/g)) {
    const { hidden, transparent } = stack.at(-1)!;
    if (text !== undefined) {
      found[hidden ? "hidden" : transparent ? "transparent" : "shown"] += text.replace(/[​\s]/g, "");
      found.html += dropHidden && (hidden || transparent) ? text.replace(VALUE_CHARACTER, "") : text;
      continue;
    }
    found.html += token;
    if (closing) stack.pop();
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
const textByVisibility = (html: string) => {
  const { hidden, transparent, shown } = walk(html);
  return { hidden, transparent, shown };
};
const blankWidths = (html: string) => Array.from(html.matchAll(BLANK), ([, width]) => Number(width));
/** 見えない字の代わりに置いた空きの幅の和。MathLive は字の間の空きも同じ形で書くので、描き直す前の分を引く。 */
const hiddenWidth = (tex: string) => {
  const sum = (widths: number[]) => widths.reduce((total, width) => total + width, 0);
  return Number((sum(blankWidths(draw(tex))) - sum(blankWidths(drawnBefore(tex)))).toFixed(5));
};

const contents = [
  raw`\answer`, raw`8675309`, raw`\frac{1}{\answer}`, raw`\sqrt{\answer}`, raw`x^{\answer}`, raw`\boxed{\answer}`, raw`\text{答え\textbf{8675309}}`,
  raw`\begin{pmatrix}1&\answer\end{pmatrix}`, raw`\left(\begin{matrix}1\\2\\3\\\answer\end{matrix}\right)`, raw`\phantom{\answer}`, raw`\overline{\answer}`,
  raw`\colorbox{yellow}{8675309}`, raw`\cancel{\answer}`, raw`\fbox{$\answer$}`, raw`\verb|x|\answer`,
];

describe.each(engines)("%s で描いた見えない字は markup に残らない", (_engine, head, mark) => {
  it.each(["\\phantom", "\\hphantom", "\\vphantom", "\\textcolor{transparent}", "\\teacher"].flatMap((command) => contents.map((content) => `${command}{${content}}`)))("%s", (tex) => {
    const html = draw(`${head}=${tex}`);
    if (!/\\(?:fbox|verb)/.test(tex)) expect(html).toContain(mark);
    expect(html).not.toContain("8675309");
    const { hidden, transparent, shown } = textByVisibility(html);
    expect({ hidden, transparent }).toEqual({ hidden: "", transparent: "" });
    expect(shown).toBe(textByVisibility(drawnBefore(`${head}=${tex}`)).shown);
    expect(shown).not.toMatch(/\d/);
    expect(hiddenWidth(`${head}=${tex}`)).toBeGreaterThan(0);
  });

  it("字を同じ幅の空きにするだけで、ほかの markup は1文字も変わらない", () => {
    for (const command of ["\\phantom", "\\textcolor{transparent}", "\\textcolor{red}"]) for (const content of contents) {
      const tex = `${head}+${command}{${content}}`;
      expect(draw(tex).replace(BLANK, "")).toBe(walk(drawnBefore(tex), true).html.replace(BLANK, ""));
    }
    expect(draw(raw`${head}+\colorbox{yellow}{\textcolor{transparent}{\text{8675309}}}`)).toContain("background-color:");
  });

  it.each([
    [raw`\textcolor{transparent}{1\textcolor{red}{2}3}`, "2"],
    [raw`\textcolor{transparent}{1\frac{2}{\textcolor{red}{3}}}`, "3"],
    [raw`\textcolor{transparent}{\boxed{1\textcolor{red}{2}}}`, "2"],
    [raw`\textcolor{red}{1\textcolor{transparent}{2}3}`, "13"],
    [raw`\phantom{1\textcolor{red}{2}}`, ""],
    [raw`\phantom{1\textcolor{transparent}{2}}3`, "3"],
    [raw`\textcolor{transparent}{1\phantom{2}}3`, "3"],
    [raw`{\color{transparent}1\color{red}2}3`, "23"],
  ])("入れ子の色: %s", (tex, shown) => {
    expect(textByVisibility(draw(head + tex))).toEqual({ hidden: "", transparent: "", shown: `x${shown}` });
  });

  it.each(["transparent", "Transparent", "TRANSPARENT", "#0000", "#fff0", "#00000000", "#FF000000", "#ff00"])("色 %s は透明", (color) => {
    const tex = `${head}\\textcolor{${color}}{\\answer}`;
    expect(textByVisibility(draw(tex))).toEqual({ hidden: "", transparent: "", shown: "x" });
    expect(hiddenWidth(tex)).toBe(3.5);
  });

  it.each(["white", "#fff", "#000f", "#000000", "#00000001", "red"])("色 %s の字は変えない", (color) => {
    const tex = `${head}\\textcolor{${color}}{\\answer}`;
    expect(draw(tex)).toBe(drawnBefore(tex));
  });
});

const metrics = fontMetricsData as unknown as Record<string, Record<string, number[]>>;
/** 書体の字の送り。KaTeX の書体は TeX の幅を 1/1000 em に丸めて持つ。 */
const widthOf = (font: string, text: string) => Number(Array.from(text, (character) => Math.round(metrics[font]![String(character.codePointAt(0))]![4]! * 1000)).reduce((sum, width) => sum + width, 0)) / 1000;

describe.each(engines)("%s で描いた見えない字の空きは、その字の書体の幅", (_engine, head) => {
  it.each([
    [raw`\phantom{8675309}`, widthOf("Main-Regular", "8675309")],
    [raw`\phantom{abc}`, widthOf("Math-Italic", "abc")],
    [raw`\phantom{\mathbf{2}}`, widthOf("Main-Bold", "2")],
    [raw`\phantom{\mathbb{R}}`, widthOf("AMS-Regular", "R")],
    [raw`\phantom{\mathsf{k}}`, widthOf("SansSerif-Regular", "k")],
    [raw`\phantom{\mathtt{k}}`, widthOf("Typewriter-Regular", "k")],
    [raw`\phantom{\mathcal{A}}`, widthOf("Caligraphic-Regular", "A")],
    [raw`\phantom{\mathfrak{g}}`, widthOf("Fraktur-Regular", "g")],
    [raw`\phantom{\alpha}`, widthOf("Math-Italic", "α")],
    [raw`\phantom{\text{答え}}`, 2],
  ])("%s", (tex, width) => {
    expect(hiddenWidth(`${head}=${tex}`)).toBe(width);
  });
});

it("いくつもの透明な字が1つの並びにまとまっても、値を残さない", () => {
  const html = draw(raw`\fbox{\textcolor{transparent}{1}\phantom{\answer}}+\fbox{\textcolor{transparent}{2}\textcolor{Transparent}{3}}`);
  expect(textByVisibility(html)).toEqual({ hidden: "", transparent: "", shown: "+" });
  expect(html).not.toMatch(/\d<|>\d/);
});

it("字や命令の名前としての transparent は変えない", () => {
  for (const tex of [raw`\fbox{\text{color:transparent;}}`, raw`\text{"color:transparent"}`, raw`\fbox{x}\colorbox{transparent}{8675309}`]) {
    expect(draw(tex)).toBe(drawnBefore(tex));
  }
});

describe("blankHiddenMathText", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("svg の中には何も足さない", () => {
    const html = '<span class="ML__cmr" style="color:transparent"><svg width="1em"><path d="M0 0"/>a</svg>b</span>';
    expect(blankHiddenMathText(html)).toBe('<span class="ML__cmr" style="color:transparent"><svg width="1em"><path d="M0 0"/>a</svg><span style="display:inline-block;width:0.556em"></span></span>');
  });

  it("文字参照は1字に数え、空白と幅の無い字はそのまま残す", () => {
    expect(blankHiddenMathText('<span class="ML__cmr" style="opacity:0">1&lt;2 &#x33;​4</span>')).toBe(
      `<span class="ML__cmr" style="opacity:0"><span style="display:inline-block;width:${widthOf("Main-Regular", "1<2")}em"></span> <span style="display:inline-block;width:0.5em"></span>​<span style="display:inline-block;width:0.5em"></span></span>`,
    );
  });

  it("著者が選んだ書体の中は、字の書体クラスも数式の書体ではない", () => {
    const html = (style: string) => `<span class="ML__latex"><span style="opacity:0${style}"><span class="ML__mathit">a</span><span class="ML__bb">R</span></span></span>`;
    expect(blankWidths(blankHiddenMathText(html("")))).toEqual([widthOf("Math-Italic", "a"), widthOf("AMS-Regular", "R")]);
    expect(blankWidths(blankHiddenMathText(html(";font-family:serif")))).toEqual([widthOf("Main-Regular", "a"), widthOf("AMS-Regular", "R")]);
  });

  it("同じ要素の指定は後のものが効き、親から継ぐ指定と CSS にない色は親の色になる", () => {
    vi.stubGlobal("CSS", { supports: (_property: string, value: string) => value !== "foo" });
    for (const style of ["color:inherit", "color:currentColor", "color:transparent;color:inherit", "color:foo", "color:transparent;color:foo", "color:red;color: transparent"]) {
      expect(blankHiddenMathText(`<span style="color:transparent"><span style="${style}">a</span></span>`)).not.toMatch(/>a</);
    }
    for (const style of ["color:red", "color:transparent;color:red", "color:red;color:foo"]) {
      expect(blankHiddenMathText(`<span style="color:transparent"><span style="${style}">a</span></span>`)).toMatch(/>a</);
    }
    expect(blankHiddenMathText('<span style="opacity:0;opacity:1">a</span>')).toMatch(/>a</);
    expect(blankHiddenMathText('<span style="opacity:0"><span style="opacity:1;color:red">a</span></span>')).not.toMatch(/>a</);
  });
});

/**
 * `MATH_FACE_RULES` は、KaTeX と MathLive の CSS が字の書体を決める規則の写し。どちらかを上げて規則が変われば、
 * ここで落ちる (空きの幅がその書体の字幅で決まるため)。
 */
it("書体の表は、KaTeX と MathLive の CSS と同じ", () => {
  const faceKey = (classes: readonly string[], { family, bold, italic }: { family?: string | null; bold?: boolean; italic?: boolean }) => (
    JSON.stringify({ classes: [...classes].sort(), family, bold, italic })
  );
  const require = createRequire(import.meta.url);
  const fromCss = new Set<string>();
  for (const file of ["katex/dist/katex.min.css", "mathlive/static.css"]) {
    const css = readFileSync(require.resolve(file), "utf8").replace(/@font-face\{[^}]*\}/g, "");
    for (const [, selectors, block] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const face: { family?: string | null; bold?: boolean; italic?: boolean } = {};
      for (const declaration of block!.split(";")) {
        const [property, value = ""] = declaration.split(":").map((part) => part.trim());
        const family = property === "font" ? /[\d.]+(?:em|px|%)\s+([^,]+)/.exec(value)?.[1] : property === "font-family" ? value.split(",")[0] : undefined;
        if (family !== undefined && family !== "inherit") face.family = /^KaTeX_/.test(family) ? family.slice("KaTeX_".length) : null;
        if (property === "font") Object.assign(face, { bold: false, italic: false });
        if (property === "font-weight" && value !== "inherit") face.bold = value === "bold" || Number(value) >= 600;
        if (property === "font-style" && value !== "inherit") face.italic = value !== "normal";
      }
      if (Object.keys(face).length === 0) continue;
      for (const selector of selectors!.split(",")) {
        const target = selector.trim().replace(/>span$/, "").replace(/^\.(?:katex|ML__latex)\s+(?=\S)/, "").split(/\s+/).at(-1)!;
        fromCss.add(faceKey(target.split(".").filter(Boolean), face));
      }
    }
  }
  const fromTable = new Set(MATH_FACE_RULES.map(({ classes, ...face }) => faceKey(classes, face)));
  expect([...fromTable].sort()).toEqual([...fromCss].sort());
});

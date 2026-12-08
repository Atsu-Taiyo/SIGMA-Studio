import { namedColors } from "@csstools/color-helpers";
import { describe, expect, it } from "vitest";
import { createNativeTexMath, TEX_MATH_COMMANDS, texColor } from "./tex-project-math";
import { TEX_MATH_SAMPLES } from "../tests/helpers/tex-math-samples";

const raw = String.raw;
describe("executable math in an editable TeX project", () => {
  it("keeps native arrays and fractions and namespaces document macros", () => {
    const math = createNativeTexMath(raw`\newcommand{\pair}[2]{\frac{#1}{#2}}`);
    expect(math.declarations).toContain(raw`\newcommand{\SigmaUserpair}[2]{\frac{#1}{#2}}`);
    expect(math.formula(raw`\begin{aligned}a&=\pair{1}{2}\\b&=3\end{aligned}`))
      .toBe(raw`\begin{aligned}a&=\SigmaUserpair{1}{2}\\b&=3\end{aligned}`);
  });
  it("keeps non-math input out of runnable snippets and macro declarations", () => {
    const math = createNativeTexMath(raw`\newcommand{\outer}{\inner}\newcommand{\inner}{\input{file}}`);
    expect(math.declarations).toBe("");
    for (const value of [raw`\outer`, raw`\begin{document}x\end{document}`, "x}y{", "x^^41", "x%comment"]) {
      expect(math.formula(value)).toBeNull();
    }
  });
  it("leaves unfinished input to the original appearance, since one stops the whole LuaLaTeX run", () => {
    const math = createNativeTexMath(raw`\newcommand{\pair}[2]{\frac{#1}{#2}}`);
    for (const value of [raw`\frac{1}`, "x^", "x_", raw`\sqrt`, raw`\left(x`, raw`x\right)`, "x^2^3", "x__1", raw`\pair{1}`]) {
      expect(math.formula(value), value).toBeNull();
    }
    for (const value of [raw`\vv{AB}`, raw`\kyoutsuuchoice{1}`, raw`\pair{1}{2}`, raw`\left(\frac{1}{2}\right.`, raw`x^{2^{3}}`]) {
      expect(math.formula(value), value).not.toBeNull();
    }
  });

  it("writes KaTeX's colors in xcolor's HTML model, and leaves colors without one to the original appearance", () => {
    const math = createNativeTexMath("");
    expect(math.formula(raw`\textcolor{royalblue}{x}`)).toBe(raw`\textcolor[HTML]{4169E1}{x}`);
    expect(math.formula(raw`\color{RoyalBlue}x+\color{#f00}y+\textcolor{00ff7f}{z}`))
      .toBe(raw`\color[HTML]{4169E1}x+\color[HTML]{FF0000}y+\textcolor[HTML]{00FF7F}{z}`);
    // CSS green is #008000, not xcolor's green.
    expect(texColor("green")).toBe("008000");
    for (const value of [raw`\color{notacolor}x`, raw`\color{transparent}x`, raw`\color{#ff000080}x`, raw`\color{#f008}x`,
      raw`\textcolor{red!50}{x}`, raw`\color{ red}x`]) {
      expect(math.formula(value), value).toBeNull();
    }
    expect(createNativeTexMath(raw`\newcommand{\paint}[1]{\textcolor{#1}{x}}`).declarations).toBe("");
  });

  it("leaves rows and columns that LuaLaTeX rejects to the original appearance", () => {
    const math = createNativeTexMath(raw`\newcommand{\row}[2]{#1&#2}`);
    expect(math.declarations).toBe("");
    for (const value of [
      raw`\begin{array}{c}1&2\end{array}`, raw`\begin{array}{c:c}a&b\end{array}`, raw`\begin{array}{p{2cm}}a\end{array}`,
      raw`\begin{array}{}a\end{array}`, raw`\begin{array}a\end{array}`, raw`\begin{cases}a&b&c\end{cases}`,
      raw`\begin{gathered}a&b\end{gathered}`, raw`\begin{pmatrix}1&2&3&4&5&6&7&8&9&10&11\end{pmatrix}`,
      raw`\begin{array}{cc}a&b\hline c&d\end{array}`, raw`a\hline b`, raw`\begin{aligned}a\\\hline b\end{aligned}`,
      raw`\begin{array}{cc}a&b\\[2mu]c&d\end{array}`, raw`\begin{array}{cc}a&b\\[a,b]&d\end{array}`, raw`a\\b`, "a&b",
      raw`\begin{array}{cc}{a&b}\end{array}`, raw`\begin{array}{cc}\left(a&b\right)\end{array}`,
      raw`\begin{align}a\end{align}`, raw`\begin{pmatrix*}a\end{pmatrix*}`, raw`\begin{pmatrix}a\end{bmatrix}`,
      raw`\sum_{\substack{a&b}}`,
    ]) {
      expect(math.formula(value), value).toBeNull();
    }
    // KaTeX shows a "[" or "*" after a spaced row break as content; an array would read it as an option.
    expect(math.formula(raw`\begin{array}{cc}a&b\\ [0,1]&c\\*d\end{array}`))
      .toBe(raw`\begin{array}{cc}a&b\\{} [0,1]&c\\{}*d\end{array}`);
    expect(math.formula(raw`\begin{array}{|c|}\hline a\\[2pt]\hline b\end{array}`)).toBe(raw`\begin{array}{|c|}\hline a\\[2pt]\hline b\end{array}`);
  });

  it("keeps text arguments to text, and sets Japanese in math with the text font", () => {
    const math = createNativeTexMath("");
    for (const value of [raw`\text{a_b}`, raw`\text{a^b}`, raw`\textbf{x_1}`, raw`\kyoutsuuchoice{x_1}`, raw`\text{\alpha}`,
      raw`\text{\(x\)}`, raw`\text a`, raw`\text{\kyoutsuuchoice{1}}`, raw`\text{\textcolor{red}{x}}`]) {
      expect(math.formula(value), value).toBeNull();
    }
    expect(math.formula(raw`\text{10\%\textbf{太}}`)).toBe(raw`\text{10\%\textbf{太}}`);
    expect(math.formula(raw`\frac面積`)).toBe(raw`\frac{\text{面}}{\text{積}}`);
    // LuaLaTeX's math fonts drop other characters without an error.
    for (const value of ["α", "a×b", "a≦b", "\u00a0x"]) expect(math.formula(value), value).toBeNull();
  });

  it("accepts only listed commands, and every one of them appears in a sample the export accepts", () => {
    const math = createNativeTexMath("");
    for (const value of [raw`\c{x}`, raw`\i`, raw`\foo`, raw`\lt`, raw`\hdashline`, raw`\genfrac{}{}{0pt}{}{a}{b}`, raw`\href{x}{y}`]) {
      expect(math.formula(value), value).toBeNull();
    }
    const accepted = TEX_MATH_SAMPLES.filter(sample => math.formula(sample) !== null);
    const used = new Set(accepted.flatMap(sample => Array.from(sample.matchAll(/\\([a-zA-Z]+)/g), match => match[1])));
    expect([...TEX_MATH_COMMANDS].filter(name => !used.has(name))).toEqual([]);
    const environments = new Set(accepted.flatMap(sample => Array.from(sample.matchAll(/\\begin\{(\w+)\}/g), match => match[1])));
    expect([...environments].sort()).toEqual(["Bmatrix", "Vmatrix", "aligned", "array", "bmatrix", "cases", "gathered",
      "matrix", "pmatrix", "smallmatrix", "vmatrix"]);
    for (const name of Object.keys(namedColors)) expect(accepted, name).toContain(raw`\textcolor{${name}}{x}`);
    // The reviewer's two findings are in the samples: the color is now written as HTML, the array is not TeX.
    expect(accepted).toContain(raw`\textcolor{royalblue}{x}`);
    expect(TEX_MATH_SAMPLES).toContain(raw`\begin{array}{c}1&2\end{array}`);
    expect(accepted).not.toContain(raw`\begin{array}{c}1&2\end{array}`);
  });
});

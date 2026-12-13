import { rm } from "node:fs/promises";
import { namedColors } from "@csstools/color-helpers";
import katex from "katex";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readTexCharacters } from "./tex-project";
import { FONT_SWITCHES, MATH_CHARACTERS, createNativeTexMath as createMath, TEX_MATH_COMMANDS, texColor,
  type TexCharacters } from "./tex-project-math";
import { CHARACTER_KINDS, TEX_MATH_PREAMBLE, TEX_MATH_SAMPLES } from "../tests/helpers/tex-math-samples";
import { prepareTexProjectFonts } from "../tests/helpers/tex-project-fonts";

const raw = String.raw;
let fonts: string;
let characters: TexCharacters;
const createNativeTexMath = (preamble: string) => createMath(preamble, characters);

beforeAll(async () => {
  fonts = await prepareTexProjectFonts();
  characters = await readTexCharacters(fonts);
});
afterAll(() => rm(fonts, { recursive: true, force: true }));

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
  });

  it("writes whitespace in math as one space, and leaves a blank line in text to the original appearance", () => {
    const math = createNativeTexMath("\\newcommand{\\gap}{a\n\n b}");
    // A blank line ends LuaLaTeX's paragraph: "Missing $ inserted" in math, a runaway argument in text.
    expect(math.formula("x^2 +\n\ny^2 = 1")).toBe("x^2 + y^2 = 1");
    expect(math.formula("a\t+\n b\n \t\n=\\frac{1\n\n}{2}")).toBe(raw`a + b =\frac{1 }{2}`);
    expect(math.declarations).toBe(raw`\newcommand{\SigmaUsergap}[0]{a b}`);
    expect(math.formula("\\text{a\n\tb}+\\text\n\n{c}")).toBe(raw`\text{a b}+\text {c}`);
    for (const value of ["\\text{a\n\nb}", "\\text{a\n \t\nb}", "\\textbf{\\text{a\n\n}}"]) {
      expect(math.formula(value), value).toBeNull();
    }
    // An ideographic space is a character KaTeX draws with the text font.
    expect(math.formula("x\u3000y+\\text{a\u3000b}")).toBe("x{\\text{\u3000}}y+\\text{a\u3000b}");
  });

  it("writes only characters the bundled fonts have, and spells out squared units they lack", () => {
    const math = createNativeTexMath("");
    expect(characters.text.has("面") && characters.text.has("①") && characters.text.has("≦") && characters.text.has("\u3000")).toBe(true);
    expect(characters.text.has("㎝") || characters.text.has("\u00a0") || characters.text.has("\u0301")).toBe(false);
    // The reviewer's finding: LuaLaTeX dropped ㎝ from the text font and printed "10".
    expect(math.formula(raw`\text{10㎝}`)).toBe(raw`\text{10cm}`);
    expect(math.formula("10㎝+3㎡+9.8㎨+5㏀+1㍉+㍻")).toBe(raw`10{\text{cm}}+3{\text{m²}}+9.8{\text{m∕s²}}+5{\text{kΩ}}+1{\text{ミリ}}+{\text{平成}}`);
    expect(math.formula(raw`\frac㎝2`)).toBe(raw`\frac{\text{cm}}2`);
    expect(math.formula(raw`1～3+\text{1～3}`)).toBe(raw`1{\text{〜}}3+\text{1〜3}`);
    // Symbols KaTeX draws as math become their command; LuaLaTeX's math fonts drop the character itself.
    expect(math.formula("α≦β×γ≒δ")).toBe(raw`\alpha \leqq \beta \times \gamma \fallingdotseq \delta `);
    expect(math.formula("x−1∗2")).toBe(raw`x-1\ast 2`);
    // Symbols KaTeX draws with the text font are set as text.
    expect(math.formula("①+∠A=30°+A⊄B")).toBe(raw`{\text{①}}+\angle A=30{\text{°}}+A{\text{⊄}}B`);
    expect(math.formula(raw`\text{①≦α×㎏}`)).toBe(raw`\text{①≦α×kg}`);
    // Characters no bundled font has keep the original appearance.
    for (const value of ["\u00a0x", "가", raw`\text{가}`, raw`\text{\u00a0}`, "e\u0301", "\u{1F600}", raw`\text{\u{1F600}}`, "ℝ"]) {
      expect(math.formula(value), value).toBeNull();
    }
  });

  it("checks the characters of a text argument against the family its font switch selects", () => {
    // The reviewer's finding: LuaLaTeX's default sans and mono fonts dropped 合計 and 入力.
    // main.tex now gives Latin Modern Sans and Mono the bundled Gothic as their fallback.
    const math = createNativeTexMath("");
    expect(math.formula(raw`\textsf{合計}=10`)).toBe(raw`\textsf{合計}=10`);
    expect(math.formula(raw`\text{値を \texttt{入力} する}`)).toBe(raw`\text{値を \texttt{入力} する}`);
    // A family without a character keeps the original appearance, wherever the switch sits.
    const ascii = new Set(Array.from({ length: 95 }, (_, offset) => String.fromCharCode(32 + offset)));
    const latin = createMath("", { ...characters, sans: ascii, mono: ascii });
    for (const value of [raw`\textsf{合計}=10`, raw`\text{値を \texttt{入力} する}`, raw`\textsf{\text{合}}`, raw`\textsf{\textbf{合}}`,
      raw`\texttt{\textit{㎝}}`]) {
      expect(latin.formula(value), value).toBeNull();
    }
    // \textrm and \textnormal return to the body text; math alphabets set Japanese with \text in the run's font.
    for (const value of [raw`\textsf{Ab \textrm{合}}`, raw`\texttt{x\textnormal{計}}`, raw`\mathsf{合}`, raw`\mathtt{入力}`, raw`\textsf{Ab1+}`]) {
      expect(latin.formula(value), value).not.toBeNull();
    }
  });

  it("samples every font switch with every kind of character, directly and through a document macro", () => {
    const math = createNativeTexMath(TEX_MATH_PREAMBLE);
    // Commands that select a font, so a new one without an entry in FONT_SWITCHES fails here.
    const notFonts = ["textcolor", "textstyle", "mathop", "mathrel", "mathord", "mathbin", "mathpunct", "mathinner", "mathopen", "mathclose", "mathring"];
    const fonts = [...TEX_MATH_COMMANDS].filter(name =>
      /^(?:text|math)|^(?:boldsymbol|operatorname|kyoutsuuchoice)$/.test(name) && !notFonts.includes(name));
    expect(fonts.filter(name => !Object.hasOwn(FONT_SWITCHES, name))).toEqual([]);
    expect(Object.keys(FONT_SWITCHES).filter(name => !TEX_MATH_COMMANDS.has(name))).toEqual([]);
    // Math alphabets whose LaTeX font lacks letters KaTeX draws: \mathcal and \mathbb have capitals only,
    // and the text fonts fontspec gives \mathrm and the others have no uppercase Greek where LaTeX looks.
    const lacking: Record<string, string[]> = {
      mathcal: ["ascii", "greek", "units"], mathbb: ["ascii", "greek", "units"],
      ...Object.fromEntries(["mathrm", "mathsf", "mathtt", "mathbf", "mathit", "mathfrak", "operatorname"].map(name => [name, ["greek"]])),
    };
    for (const name of Object.keys(FONT_SWITCHES)) {
      for (const [kind, chars] of Object.entries(CHARACTER_KINDS)) {
        const sample = `\\${name}{${chars}}`;
        const wrapped = `\\wrap${name}{${chars}}`;
        expect(TEX_MATH_SAMPLES, sample).toContain(sample);
        expect(TEX_MATH_SAMPLES, wrapped).toContain(wrapped);
        expect(math.formula(sample) === null, sample).toBe(lacking[name]?.includes(kind) ?? false);
        expect(math.formula(wrapped) === null, wrapped).toBe(math.formula(sample) === null);
      }
    }
    const pair = createNativeTexMath(raw`\newcommand{\pair}[2]{#1#2}`);
    for (const value of [raw`\mathbb R`, raw`\mathbb{R}^2`, raw`\mathcal{F}(x)`, raw`\boldsymbol{\Gamma}`, raw`\operatorname*{arg\,max}`, raw`\mathbb{\pair{A}{B}}`]) {
      expect(pair.formula(value), value).not.toBeNull();
    }
    for (const value of [raw`\mathbb k`, raw`\mathbb{R_n}`, raw`\mathcal{\frac{a}{2}}`, raw`\mathrm Γ`, raw`\mathbf{\Gamma}`, raw`\mathbb{\pair{a}{B}}`, raw`\pair{\mathcal}{1}`]) {
      expect(pair.formula(value), value).toBeNull();
    }
    expect(TEX_MATH_SAMPLES).toContain(raw`\textsf{合計}=10`);
    expect(TEX_MATH_SAMPLES).toContain(raw`\text{値を \texttt{入力} する}`);
  });

  it("checks a formula with its document macros expanded, as LaTeX typesets it, and keeps the calls where they typeset the same", () => {
    const math = createNativeTexMath(TEX_MATH_PREAMBLE + raw`\newcommand{\arrowed}[1]{\vectorbold{#1}}\newcommand{\half}[1]{\frac{#1}{2}}`);
    for (const value of [raw`\vectorbold{\Gamma}`, raw`\vectorbold\Omega`, raw`\arrowed{\Delta}`, raw`\wrapmathcal{x}`, raw`\half{\wrapmathbb{1}}`]) {
      expect(math.formula(value), value).toBeNull();
    }
    expect(math.declarations).toContain(raw`\newcommand{\SigmaUservectorbold}[1]{\mathbf{#1}}`);
    expect(math.formula(raw`\vectorbold{x}`)).toBe(raw`\SigmaUservectorbold{x}`);
    expect(math.formula(raw`\arrowed v+\half{\wrapmathbb{R}}`)).toBe(raw`\SigmaUserarrowed v+\SigmaUserhalf{\SigmaUserwrapmathbb{R}}`);
    expect(math.formula(raw`\wraptextsf{Ab}`)).toBe(raw`\SigmaUserwraptextsf{Ab}`);
    // The call would set 合 in math before LaTeX puts it in text, so the TeX is the expansion.
    expect(math.formula(raw`\wraptextsf{合計}`)).toBe(raw`\textsf{合計}`);
    expect(math.formula(raw`\half{≦}`)).toBe(raw`\SigmaUserhalf{\leqq }`);
    expect(math.formula(raw`\text{\quad合計}`)).toBe(raw`\text{\quad 合計}`);
  });

  it("leaves a macro call it cannot expand as TeX does to the original appearance", () => {
    const math = createNativeTexMath([
      raw`\newcommand{\again}{x\again}`, raw`\newcommand{\ping}{\pong}`, raw`\newcommand{\pong}{\ping}`,
      raw`\newcommand{\pair}[2]{\frac{#1}{#2}}`, raw`\newcommand{\third}[1]{#3}`,
    ].join("\n"));
    for (const value of [raw`\again`, raw`\ping`, raw`\pair{1}`, raw`\pair`, raw`\pair{1}}`, raw`\pair\begin{matrix}a\end{matrix}{2}`, raw`\third{x}`]) {
      expect(math.formula(value), value).toBeNull();
    }
    expect(math.formula(raw`\pair 12`)).toBe(raw`\SigmaUserpair 12`);
  });

  it("declares for a set of formulas every macro their TeX calls, and no macro they do not reach", () => {
    const preamble = TEX_MATH_PREAMBLE + [
      raw`\newcommand{\inner}[1]{\vectorbold{#1}}`, raw`\newcommand{\outer}[1]{\inner{#1}+\inner{y}}`, raw`\newcommand{\unused}{\outer{8675309}}`,
      raw`\newcommand{\ping}{\pong}`, raw`\newcommand{\pong}{\ping}`,
    ].join("\n");
    const math = createNativeTexMath(preamble);
    const names = (tex: string) => Array.from(tex.matchAll(/\\newcommand\{\\SigmaUser([a-zA-Z]+)\}/g), match => match[1]);
    const all = math.declarations.split("\n");
    for (const sample of [...TEX_MATH_SAMPLES, raw`\outer x`, raw`\frac{\outer{\inner 1}}2`]) {
      const declarations = math.declarationsFor([sample]);
      const tex = [math.formula(sample) ?? "", declarations].join("\n");
      for (const [, name] of tex.matchAll(/\\SigmaUser([a-zA-Z]+)/g)) expect(names(declarations), sample).toContain(name);
      // The same lines, in the same order, as the whole material declares.
      expect(all.filter(line => declarations.split("\n").includes(line)).join("\n"), sample).toBe(declarations);
      expect(declarations, sample).not.toContain("8675309");
    }
    expect(names(math.declarationsFor([raw`\outer{x}`]))).toEqual(["vectorbold", "inner", "outer"]);
    expect(names(math.declarationsFor([raw`\ping`]))).toEqual(["ping", "pong"]);
    expect(math.declarationsFor([raw`x+\outers+\sin\\outer`, "outer"])).toBe("");
    expect(math.declarationsFor(names(math.declarations).map(name => `\\${name}`))).toBe(math.declarations);
  });

  it("reads no macro out of a comment, in a formula or a definition", () => {
    const math = createNativeTexMath([
      raw`\newcommand{\answer}{8675309}`, raw`\newcommand{\unit}[1]{\mathrm{#1}}`, raw`\newcommand{\first}[2]{#1}`,
      "\\newcommand{\\noted}{\\unit{m} % \\answer\n}", "\\newcommand{\\firstnoted}{\\first{x}% \\answer\n{y}}",
    ].join("\n"));
    const names = (source: string) =>
      Array.from(math.declarationsFor([source]).matchAll(/\\newcommand\{\\SigmaUser([a-zA-Z]+)\}/g), match => match[1]);
    expect(names(raw`x=1 % \answer`)).toEqual([]);
    expect(names(raw`\noted`)).toEqual(["unit"]);
    // A comment ends with its line, even after a backslash. `\%` starts none, but a percent sign after `\\` does.
    expect(names("x % \\answer \\\n+\\unit{m}")).toEqual(["unit"]);
    expect(names(raw`5\%+\answer`)).toEqual(["answer"]);
    expect(names("\\begin{aligned}a\\\\% \\answer\n\\unit{m}\\end{aligned}")).toEqual(["unit"]);
    // Read as arguments, these comments would leave \answer to typeset.
    for (const value of ["\\first{x}% \\answer\n{y}", "\\first{x}{y % } \\answer {\n}", raw`\firstnoted`]) {
      expect(math.formula(value), value).toBeNull();
      expect(names(value), value).toEqual(["first"]);
    }
    expect(math.formula(raw`\first{5\%}{y}`)).toBe(raw`\SigmaUserfirst{5\%}{y}`);
  });

  it("maps each symbol to a listed command KaTeX draws identically", () => {
    const html = (tex: string) => katex.renderToString(tex, { output: "html", strict: "ignore", throwOnError: true });
    for (const [char, command] of Object.entries(MATH_CHARACTERS)) {
      expect(html(command), char).toBe(html(char));
      for (const [, name] of command.matchAll(/\\([a-zA-Z]+)/g)) expect(TEX_MATH_COMMANDS, char).toContain(name);
    }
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

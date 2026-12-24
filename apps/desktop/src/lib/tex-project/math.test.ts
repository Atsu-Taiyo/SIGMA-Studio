import { execFileSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { namedColors } from "@csstools/color-helpers";
import katex from "katex";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readTexCharacters } from "../../../electron/tex-project";
import { DRAWN_COMMANDS, FONT_SWITCHES, MATH_CHARACTERS, createNativeTexMath as createMath, TEX_MATH_COMMANDS, texColor,
  type TexCharacters } from "./math";
import { CHARACTER_KINDS, TEX_MATH_PREAMBLE, TEX_MATH_SAMPLES } from "../../../tests/helpers/tex-math-samples";
import { prepareTexProjectFonts } from "../../../tests/helpers/tex-project-fonts";
import { applyMathTypesetStyle, resolveMathTypesetStyle } from "@/features/rendering/core/math-typeset-style";
import { createMathRenderEnvironment } from "@/lib/math-environment";
import { convertLatexToMarkupCached } from "@/lib/math-tex";

const raw = String.raw;
let fonts: string;
let characters: TexCharacters;
/** The engine in node-tikzjax lacks the small sizes of the bold math fonts, and main.tex defines \vv. */
const TEX_PREAMBLE = raw`\newcommand{\vv}[1]{\overrightarrow{#1}}\DeclareFontShape{OML}{cmm}{b}{it}{<->cmmib10}{}\DeclareFontShape{OMS}{cmsy}{b}{n}{<->cmbsy10}{}`;
/** What TeX typesets, from a process of its own: a formula that keeps the engine busy forever ends with the limit. */
const tex2svg = (source: string) => execFileSync(process.execPath, ["-e", `require("node-tikzjax").default(require("fs").readFileSync(0, "utf8"), ${
  JSON.stringify({ texPackages: { amsmath: "", amssymb: "" }, addToPreamble: TEX_PREAMBLE })}).then(svg => process.stdout.write(svg))`],
{ input: source, encoding: "utf8", cwd: import.meta.dirname, timeout: 30_000, killSignal: "SIGKILL", maxBuffer: 2 ** 24 }).replace(/ id="[^"]*"/g, "");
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

  it("declares no macro whose name LaTeX reads only up to an @", () => {
    const math = createNativeTexMath([raw`\newcommand{\answer@key}{5}`, raw`\newcommand{\answer}{7}`].join("\n"));
    expect(math.declarations).toBe(raw`\newcommand{\SigmaUseranswer}[0]{7}`);
    expect(math.formula(raw`\answer+1`)).toBe(raw`\SigmaUseranswer+1`);
    // Without \answer, LaTeX has nothing to read for it.
    expect(createNativeTexMath(raw`\newcommand{\answer@key}{5}`).declarations).toBe("");
    expect(createNativeTexMath(raw`\newcommand{\answer@key}{5}`).formula(raw`\answer@key`)).toBeNull();
  });

  it("leaves a call TeX would read only the start of, as an exponent or a command's argument, to the original appearance", () => {
    const math = createNativeTexMath([raw`\newcommand{\two}{12}`, raw`\newcommand{\va}{\boldsymbol{a}}`, raw`\newcommand{\vb}{\mathbf{b}}`,
      raw`\newcommand{\drop}[1]{}`, raw`\newcommand{\k}{k}`].join("\n"));
    for (const value of [raw`x^\two`, raw`x_\two`, raw`\sqrt\two`, raw`\sqrt[3]\two`, raw`\frac\two3`, raw`x^\va`, raw`\sqrt\va`, raw`x^\vb`, raw`\hat\vb`,
      raw`\frac\drop{a}{3}`]) {
      expect(math.formula(value), value).toBeNull();
    }
    // In a group, or where a call is one token, TeX reads all of it.
    expect(math.formula(raw`x^{\two}+\sqrt{\two}`)).toBe(raw`x^{\SigmaUsertwo}+\sqrt{\SigmaUsertwo}`);
    expect(math.formula(raw`x^\k+\hat\k`)).toBe(raw`x^\SigmaUserk+\hat\SigmaUserk`);
    expect(math.formula(raw`\two+\vb`)).toBe(raw`\SigmaUsertwo+\SigmaUservb`);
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

  it("leaves a comment and \\verb to the original appearance, also where expanding a macro would drop the sign of one", () => {
    const math = createNativeTexMath([
      raw`\newcommand{\answer}{8675309}`, raw`\newcommand{\first}[2]{#1}`,
      "\\newcommand{\\noted}{\\first{x}% \\answer\n{y}}", raw`\newcommand{\literal}{\first{x}{\verb|}\answer{|}}`,
    ].join("\n"));
    for (const value of [
      raw`x=1 % \answer`, "x % \\answer\n+1", "\\begin{aligned}a\\\\% \\answer\n\\end{aligned}", raw`\verb|\answer|`, raw`\verb\TAG\% \answer`,
      // Read as commands and braces, the text of these would leave \answer to typeset.
      "\\first{x}% \\answer\n{y}", "\\first{x}{y % } \\answer {\n}", raw`\noted`,
      raw`\first{x}{\verb|}\answer{|}`, raw`\first{x}{\verb*|}\answer{|}`, raw`\literal`,
    ]) expect(math.formula(value), value).toBeNull();
    // `\%` starts no comment.
    expect(math.formula(raw`\first{5\%}{y}`)).toBe(raw`\SigmaUserfirst{5\%}{y}`);
  });

  describe("with its document macros expanded", () => {
    const MACROS: Readonly<Record<string, [args: number, def: string]>> = {
      two: [0, "12"], va: [0, raw`\boldsymbol{a}`], vel: [0, raw`\vec{v}`], half: [0, raw`\frac12`], R: [0, raw`\mathbb{R}`], k: [0, "k"],
      plus: [0, "+"], dx: [0, raw`\,dx`], sumk: [0, raw`\sum_{k=1}^{n}`], limn: [0, raw`\lim_{n\to\infty}`], op: [0, raw`\sum`],
      sq: [1, "#1^2"], size: [1, raw`\left|#1\right|`], pair: [2, raw`\frac{#1}{#2}`], first: [2, "#1"], blankbox: [1, raw`\boxed{\quad}`],
      red: [0, raw`\color{red}`], paint: [1, raw`\color{red}#1`], small: [0, raw`\scriptstyle`], unbraced: [0, raw`\frac\two3`],
      id: [1, "#1"], three: [3, "#1#2"], nil: [0, ""], over: [2, raw`\overset{#1}{#2}`], nest: [0, raw`\blankbox\id\two`], twice: [1, raw`\blankbox{#1}\three{#1} {\two}{#1}`],
    };
    const preamble = Object.entries(MACROS).map(([name, [args, def]]) => `\\newcommand{\\${name}}[${args}]{${def}}`).join("\n");

    it("writes the expansion only where it reads as the call does, and keeps the original appearance elsewhere", () => {
      const math = createNativeTexMath(preamble);
      const expanded = (source: string) => math.formula(source, { expand: true });
      for (const [source, tex] of Object.entries({
        [raw`\hat{\va}+\frac1{\two}`]: raw`\hat{\boldsymbol{a}}+\frac1{12}`, [raw`a\plus\R^2`]: raw`a+\mathbb{R}^2`, [raw`x^\k\sumk\va`]: raw`x^k\sum_{k=1}^{n}\boldsymbol{a}`,
        [raw`\sqrt{2}\half\dx`]: raw`\sqrt{2}\frac12\,dx`,
      })) expect(expanded(source), source).toBe(tex);
      for (const source of [
        // The command would take the start of the text, not all of it. LaTeX stops at the first two.
        raw`\hat\va`, raw`\frac1\va`, raw`\frac\two3`, raw`\sqrt[3]\two`, raw`x^\two`, raw`x_\half`, raw`\phantom\two`, raw`\unbraced`,
        // The color, the size and the limits would differ from the editor's.
        raw`\red x`, raw`\paint{x}+y`, raw`\small x`, raw`\displaystyle\op_{k}^{n}`,
        // Invisible, so the text would be the only place that states it, also where the formula has no macro.
        raw`\phantom{42}`, raw`x+\hphantom{42}`, raw`\vphantom{42}\two`, raw`x+\overset{42}{}`, raw`\phantom{\two}`, raw`\hphantom{\two}`, raw`\vphantom{x\two}`, raw`\phantom{1}\phantom{\two}`,
        // The editor drops \two with the argument it belongs to there, and TeX typesets it.
        raw`\blankbox\id\two`, raw`\blankbox\sqrt{\two}`, raw`\first{x}^{\two}`, raw`\three{a} {\two} {c}`, raw`\first{h}\id{\two}`, raw`\nest`, raw`\twice{x}`,
        raw`\blankbox{}{\two}`, raw`\first{x}{}\two`, raw`\first{\three{a}{}{c}}{y}\two`,
        // Not all of these leak, but every call has the one form both read alike.
        raw`\blankbox\two`, raw`\blankbox {\two}`, raw`\first x{\two}`,
        // The editor draws nothing of \two here.
        raw`x+\overset{\two}{}`, raw`\underset{\two}{ }`, raw`\overset{\two}{\nil}`, raw`\over{\two}{\,}`, raw`\overset{\two}{\boxed{\color{red}}}`, raw`\overset{\vv{}}{\two}`,
        raw`\operatorname{}^{\two}`, raw`\operatorname*{\nil}_{\two}`, raw`\cfrac[\k]{1}{2}`, raw`\smash[\k]{x}`, raw`\begin{array}{|}\two\end{array}`,
        // It takes what follows for the empty argument of its own frames, and may lose the rest.
        raw`\doubleboxed{}=\two`, raw`\frac{\kyoutsuuchoice{}}{\two}`, raw`^{\kyoutsuuchoice{}}\vv{\two\doubleboxed{}}`,
        raw`\substack{x}\underbrace{x}_{\two}^{y}`, raw`\underbrace{x}_{\two}'`,
        // `\not` alone is not counted as drawing, so the label set over it is kept as drawn.
        raw`\overset{\overset{x}{\not}}{\two}`,
      ]) expect(expanded(source), source).toBeNull();
      for (const source of [
        raw`\blankbox{\two}`, raw`\first{x}{\two}`, raw`\three{a}{\two}{c}`, raw`\over{\two}{\va}`, raw`\overset{\two}{=}`, raw`\underset{\two}{\sum}`, raw`\overset{\frown}{\mathrm{AB}}+\two`,
        raw`\underset{x\to0}{\lim}\two`, raw`\overset{f}{\rightarrow}\va`, raw`\overset{(1)}{\iff}\two`, raw`\underset{x}{\max}\two`, raw`\overset{(1)}{\leq}\two`, raw`\overset{(1)}{\not=}\two`,
        raw`\underset{\two}{\boxed{\quad}}`, raw`\two\doubleboxed{}`, raw`\vv {\two}`,
        // The editor draws a long arrow or `\not` in a label too, with the rest of the formula (item 402).
        raw`\overset{\not}{\two}`, raw`\mathbb{\longrightarrow}\two`, raw`\overset{\longrightarrow}{AB}+\two`,
        raw`\operatorname{ab}^{\two}`, raw`\operatorname*{ab}_{\two}`, raw`\cfrac{1}{\two}`, raw`\smash{\two}`, raw`\underbrace{x}_{\two}`, raw`\begin{array}{|c|}\two\end{array}`, raw`\vv{\two}`,
      ]) expect(expanded(source), source).not.toBeNull();
      for (const sample of TEX_MATH_SAMPLES) expect(expanded(sample), sample).toBe(sample.includes("phantom{") ? null : math.formula(sample));
    });

    /** Formulas of calls, commands and characters, the same ones for a seed. */
    function* randomFormulas(seed: number, characters: readonly string[], argument: (nested: () => string, pick: (values: readonly string[]) => string) => string) {
      const pick = (values: readonly string[]) => values[(seed = (seed * 48271) % 2147483647) % values.length];
      const args: Record<string, number> = { ...Object.fromEntries(Object.entries(MACROS).map(([name, [count]]) => [name, count])),
        frac: 2, binom: 2, overset: 2, underset: 2, sqrt: 1, hat: 1, overline: 1, boxed: 1, mathbf: 1, underbrace: 1, operatorname: 1, vv: 1 };
      const formula = (depth: number): string => {
        const kind = pick(["character", "macro", "command"]);
        if (kind === "character") return pick(characters);
        const name = pick(Object.keys(args).filter(name => Object.hasOwn(MACROS, name) === (kind === "macro")));
        return `\\${name}${Array.from({ length: args[name] }, () => argument(() => depth ? formula(depth - 1) : pick(characters), pick)).join("") || " "}`;
      };
      while (true) yield formula(2) + formula(2);
    }

    it("typesets random formulas in TeX exactly as with the calls", () => {
      const math = createNativeTexMath(preamble);
      const formulas: { call: string; text: string }[] = [];
      let pictures = 0;
      for (const source of randomFormulas(11, ["x", "2", "+", "=", raw`\alpha `, raw`\cdot `, "f(x)"],
        (nested, pick) => pick(["", "", "1"]) ? " " + pick(["3", "n", raw`\two`, raw`\va`, raw`\k`, raw`\R`]) : `{${nested()}}`)) {
        const call = math.formula(source);
        const text = math.formula(source, { expand: true });
        if (call === null || call === text) continue;
        if (text === null) pictures++;
        else if (formulas.push({ call, text }) === 80) break;
      }
      const typeset = (form: "call" | "text") => tex2svg([
        raw`\begin{document}\begin{tikzpicture}`, ...(form === "call" ? math.declarations.split("\n") : []),
        ...formulas.map((formula, row) => raw`\node at (0,${row}) {$\displaystyle ${formula[form]}$};`), raw`\end{tikzpicture}\end{document}`,
      ].join("\n"));
      expect(typeset("text")).toBe(typeset("call"));
      expect(pictures).toBeGreaterThan(20);
    }, 90_000);

    it("writes no character the editor does not draw, whichever command it is next to", () => {
      const math = createNativeTexMath("");
      const environment = createMathRenderEnvironment("");
      const count = (text: string) => text.split("7").length - 1;
      const drawn = (source: string) => {
        try {
          return count(convertLatexToMarkupCached(source, environment).replace(/<[^>]*>/g, ""));
        } catch {
          return 0;
        }
      };
      const style = (tex: string) => applyMathTypesetStyle(tex, resolveMathTypesetStyle());
      let stated = 0;
      for (const name of TEX_MATH_COMMANDS) for (const form of [
        "□{7}", "□{x}{7}", "□{7}{x}", "□{7}{}", "□{}{7}", "□[7]{x}", "□{x}_{7}^{y}", "□{x}_{y}^{7}", "□{ }_{7}", "□{red}{7}", "□ x7", "x^{□}7", raw`\overset{□}{7}`, raw`\overset{7}{□}`,
        raw`\underset{x□ x}{7}`, raw`\overset{\boxed{□}}{7}`, raw`\mathbb{□}7`, raw`\hat{□}7`, raw`\sqrt{□}7`, raw`\underbrace{□}_{7}`, raw`\begin{matrix}□&7\end{matrix}`, raw`\left(□\right)7`,
        "[□7]_0^1", "[x]_{□}^{7}", raw`\overset{[x]_0^1}{□}7`, raw`\frac{□{}}{7}`, raw`^{\kyoutsuuchoice{}}□{7}`, raw`\overset{7}{□{\quad}}`,
      ]) {
        const source = form.replace("□", `\\${name}`);
        const written = count(math.formula(source, { expand: true, style }) ?? "");
        if (!written) continue;
        stated++;
        expect(drawn(style(source)), source).toBeGreaterThanOrEqual(written);
      }
      expect(stated).toBeGreaterThan(3000);
    });

    it("writes no value the editor does not draw, however the arguments of a random formula are written", () => {
      const value = "8675309";
      const answer = raw`\newcommand{\answer}{${value}}`;
      const math = createNativeTexMath(`${preamble}\n${answer}`);
      const environment = createMathRenderEnvironment(`${preamble}\n${answer}`);
      const count = (text: string) => text.split(value).length - 1;
      const drawn = (source: string) => count(convertLatexToMarkupCached(source, environment).replace(/<[^>]*>/g, ""));
      for (const name of DRAWN_COMMANDS) for (const source of [`\\overset{\\answer}{\\${name}}`, `\\underset{\\answer}{\\${name}}`, `\\overset{x}{\\${name}}\\answer`]) {
        expect([count(math.formula(source, { expand: true }) ?? ""), drawn(source)], source).toEqual([1, 1]);
      }
      let tried = 0;
      let stated = 0;
      for (const source of randomFormulas(23, ["x", "+", raw`\answer `, raw`\answer `, raw`\nil `, raw`\, `, "^2"], (nested, pick) =>
        pick([`{${nested()}}`, `{${nested()}}`, `{${nested()}}`, `{${nested()}}`, ` {${nested()}}`, nested(), "{}", "{ }"]))) {
        if (++tried > 6000) break;
        const tex = math.formula(source, { expand: true });
        if (!tex?.includes(value)) continue;
        stated++;
        expect(drawn(source), `${source} as ${tex}`).toBeGreaterThanOrEqual(count(tex));
      }
      expect(stated).toBeGreaterThan(300);
    });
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

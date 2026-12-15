import { namedColors } from "@csstools/color-helpers";
import { TEX_COMMAND_REFERENCES } from "@/lib/tex-command-reference";
import { FONT_SWITCHES, MATH_CHARACTERS } from "../../electron/tex-project-math";
import { CHEMISTRY } from "./chemistry";

const raw = String.raw;

/** Kinds of characters in materials. Every font switch the export accepts is sampled with each. */
export const CHARACTER_KINDS: Readonly<Record<string, string>> = {
  capitals: "ABXZ", ascii: "ab19+x", greek: "ΓΔΩ", japanese: "合計を入力", units: "10㎝3㎡", symbols: "≦×α→°",
  circled: "①⑳", fullwidth: "０９ＡＺ（）～",
};

/**
 * Document macros the samples call, as a material's preamble: one around each font switch the export
 * accepts, so that a formula reaches each through a macro, and the Reviewer's \vectorbold.
 */
export const TEX_MATH_PREAMBLE = [
  raw`\newcommand{\vectorbold}[1]{\mathbf{#1}}`,
  ...Object.keys(FONT_SWITCHES).map(name => `\\newcommand{\\wrap${name}}[1]{\\${name}{#1}}`),
].join("\n");

/**
 * Formulas that use every entry of TEX_MATH_COMMANDS and MATH_CHARACTERS, every color name KaTeX draws,
 * every environment shape the export accepts, every font switch directly and through a macro of
 * TEX_MATH_PREAMBLE, and the whitespace and characters of real materials. CI
 * typesets the ones the export accepts in one LuaLaTeX run (electron/tex-project-lualatex.test.ts), so a
 * new entry that LuaLaTeX cannot typeset, or a character it drops, fails there.
 */
export const TEX_MATH_SAMPLES: readonly string[] = [
  ...CHEMISTRY,
  ...TEX_COMMAND_REFERENCES.map(reference => reference.previewTex),
  raw`\lg x+\vec{v}+\overrightarrow{AB}\ne a\neq b\le c\ge d\geq e\in\varnothing\rightarrow f`,
  raw`{\scriptstyle a}{\scriptscriptstyle b}\mathop{x}\mathrel{=}\mathord{+}\mathbin{\times}\mathpunct{,}\mathinner{y}\mathopen{(}\mathclose{)}`,
  raw`\sum\nolimits_{k}a_k+\int\limits_0^1 f+\sum_{\substack{0<i<n\\j\ne i}} a_{ij}`,
  raw`\cfrac{1}{1+\cfrac{1}{2}}+\dbinom{n}{k}+\tbinom{n}{k}`,
  raw`a_1,\dots,a_n,\ldots`,
  raw`\big(\Big(\bigg(\Bigg(x\Bigg)\bigg)\Big)\big)\bigl[\Bigl[\biggl[\Biggl[x\Biggr]\biggr]\Bigr]\bigr]`,
  raw`\lgroup x\rgroup\lbrack x\rbrack\vert x\Vert\lvert x\rvert\lVert x\rVert\left\lbrace x\right\rbrace`,
  raw`a\shortmid b\nparallel c\circledast d\longmapsto e\gets f\iff g\implies h\land i\lor\neg j`,
  raw`\displaystyle\boxed{z}+\doubleboxed{1}+\thickboxed{2}+\outerthickdoubleboxed{3}+\kyoutsuuchoice{1}+\vv{AB}`,
  raw`\text{和}+\textbf{B}+\textit{I}+\textrm{R}+\textsf{S}+\texttt{T}+\textnormal{N}`,
  raw`\text{10\%\&\#\_\$\{\}~a\ b\,c\quad d\qquad e \textbf{太\textit{斜}}}`,
  raw`\kyoutsuuchoice{ア}+\kyoutsuuchoice{12}`,
  raw`面積=\frac{底辺\times高さ}{2},\ x^{２}+\mathrm{面}+\operatorname{角}A`,
  raw`\left\{\begin{array}{l}x+y=1\\x-y=3\end{array}\right.`,
  // Every environment and row shape the export keeps as TeX.
  raw`\begin{aligned}a&=1&b&=2&c&=3\\d&=4\end{aligned}`,
  raw`\begin{gathered}a\\b\end{gathered}`,
  raw`\begin{cases}a&x>0\\b&x\le 0\end{cases}`,
  raw`\begin{matrix}a&b\\c&d\end{matrix}\begin{bmatrix}a\end{bmatrix}\begin{Bmatrix}a\end{Bmatrix}\begin{vmatrix}a\end{vmatrix}\begin{Vmatrix}a\end{Vmatrix}`,
  raw`\begin{pmatrix}1&2&3&4&5&6&7&8&9&10\\\hline 1&2&3&4&5&6&7&8&9&10\end{pmatrix}`,
  raw`\begin{smallmatrix}1&2&3&4&5&6&7&8&9&10&11&12\end{smallmatrix}`,
  raw`\begin{array}{|l|c|r|}\hline a&b&c\\[2pt]d&e\\[-.5em]\hline\hline f\end{array}`,
  raw`\begin{array}{cc}a&b\\ [0,1]&c\\*d&e\end{array}`,
  raw`\begin{aligned}a&=1\\ [0,1]&=2\end{aligned}`,
  // Reviewer findings: KaTeX draws both, LuaLaTeX stopped at both before they were checked.
  raw`\textcolor{royalblue}{x}`,
  raw`\begin{array}{c}1&2\end{array}`,
  raw`\color{RoyalBlue}x+\color{#4169e1}y+\color{#fff}z+\textcolor{4169E1}{w}`,
  ...Object.keys(namedColors).map(name => raw`\textcolor{${name}}{x}`),
  // Reviewer findings: KaTeX draws both. LuaLaTeX stopped at the blank line and dropped the ㎝.
  "x^2 +\n\ny^2 = 1",
  raw`\text{10㎝}`,
  // Line breaks, blank lines, tabs and ideographic spaces in math and in text.
  "a +\nb\t= c\n \n+ d\t\t\n\n\n",
  "\\begin{aligned}a&=1\\\\\n\nb&\n=2\\end{aligned}+\\frac{1\n\n}{\n2}",
  "\\text{a\nb\tc\u3000d \n e}+x\u3000y+\\textbf{\n太\t字\n}",
  "\\text{a\n\nb}",
  "\\text{a\n \t\nb}",
  // Characters of real materials: units, circled numbers, full-width forms, Greek, arrows, symbols.
  "10㎝+5㎏+3㎡+2㎜+1㎞+20℃+1㎖+3㎥+9.8㎨+5㏀+㍉+㌔+㌢+㍍+㍻+㈱",
  raw`\text{10㎝, 5㎏, 3㎡, 2㎜, 1㎞, 20℃, 1㎖, 3㎥, 9.8㎨, 5㏀, ㍉㌔㌢㍍, ㍻, ㈱}`,
  "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳+⑴⑵⑶+ⅠⅡⅢⅣ+ⅰⅱⅲ",
  raw`\text{①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳⑴⑵⑶ⅠⅡⅢⅣⅰⅱⅲ}`,
  "０１２３４５６７８９＋－＝（）［］｛｝＜＞％＆＃＄＿＾～＼",
  raw`\text{ＡＢＣａｂｃ０１２＋－＝（）［］％＆＃＄、。，．「」『』・ー※〒♪々〆ヴ}`,
  "αβγδεζηθικλμνξπρστυφχψω+ΓΔΘΛΞΠΣΥΦΨΩ+→←↑↓⇒⇐⇔↔",
  // KaTeX draws ≠ only in math.
  raw`\text{αβγΩ→←⇒⇔≦≧≒×÷±°′″…∞∴∵√∠△□○■●◎◇◆★☆}`,
  "△ABC∽△DEF,\\ x≒y,\\ ∠A=30°,\\ a·b,\\ f′(x),\\ A⊄B,\\ ☆,\\ ◎,\\ □",
  raw`\triangle ABC\backsim\triangle DEF,\ x\fallingdotseq y,\ a\cdotp b,\ \varpi`,
  ...chunks(Object.keys(MATH_CHARACTERS), 24).map(chunk => chunk.join(" ")),
  // Reviewer findings: KaTeX draws both. LuaLaTeX's default sans and mono fonts had no Japanese.
  raw`\textsf{合計}=10`,
  raw`\text{値を \texttt{入力} する}`,
  ...Object.keys(FONT_SWITCHES).flatMap(name => Object.values(CHARACTER_KINDS).map(chars => `\\${name}{${chars}}`)),
  // Reviewer finding: the macro's \mathbf has no uppercase Greek in LaTeX, as when written out.
  raw`\vectorbold{\Gamma}`,
  raw`\vectorbold{x}`,
  ...Object.keys(FONT_SWITCHES).flatMap(name => Object.values(CHARACTER_KINDS).map(chars => `\\wrap${name}{${chars}}`)),
  // LuaLaTeX reads 合 as a letter, so \quad and 合 need a space between them.
  raw`\text{\quad合計}`,
];

function chunks<T>(values: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(values.length / size) }, (_, index) => values.slice(index * size, (index + 1) * size));
}

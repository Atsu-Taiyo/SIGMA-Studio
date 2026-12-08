import { namedColors } from "@csstools/color-helpers";
import { TEX_COMMAND_REFERENCES } from "@/lib/tex-command-reference";

const raw = String.raw;

/**
 * Formulas that use every entry of TEX_MATH_COMMANDS, every color name KaTeX draws, and every
 * environment shape the export accepts. CI typesets the ones the export accepts in one LuaLaTeX run
 * (electron/tex-project-lualatex.test.ts), so a new entry that LuaLaTeX cannot typeset fails there.
 */
export const TEX_MATH_SAMPLES: readonly string[] = [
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
];

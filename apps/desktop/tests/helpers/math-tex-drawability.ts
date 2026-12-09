/**
 * 画面 (MathLive、描けなければ KaTeX) で描けるかどうかが分かっている TeX。数式の検査 (`validateMathTex`) が
 * 画面と食い違わないことを、vitest と、配布版と同じ設定で束ねた MCP サーバー・Sigma CLI で確かめるのに使う。
 */

/** 画面で赤いエラーになる式。AI が LaTeX の癖で書きがちなもの。 */
export const UNDRAWABLE_TEX: Readonly<Record<string, string>> = {
  "\\tag": String.raw`x+y=3 \tag{1}`,
  "\\tag*": String.raw`x \tag*{(1)}`,
  "\\newcommand": String.raw`\newcommand{\R}{\mathbb{R}}\R`,
  "\\nCr": String.raw`\nCr{5}{2}`,
  "独自マクロ": String.raw`\myvec{a}`,
  "\\begin{tabular}": String.raw`\begin{tabular}{cc}a&b\end{tabular}`,
  "\\label": String.raw`\label{eq:1}x=1`,
  "\\ref": String.raw`\ref{eq:1}`,
  "\\eqref": String.raw`\eqref{eq:1}`,
  "\\DeclareMathOperator": String.raw`\DeclareMathOperator{\Tr}{Tr}\Tr`,
  "\\intertext": String.raw`\intertext{and}`,
};

/** 画面で描ける式。MathLive だけが描くもの、KaTeX だけが描くもの、SIGMA のマクロを含む。 */
export const DRAWABLE_TEX: readonly string[] = [
  String.raw`x^2-4=0`,
  String.raw`\dfrac{1}{2}+\sqrt{3}`,
  String.raw`{}_{5}\mathrm{C}_{2}=10`,
  String.raw`\vec{a}\cdot\vec{b}`,
  String.raw`0 \leqq x \leqq 1`,
  String.raw`a \fallingdotseq b`,
  String.raw`\begin{aligned}x&=1\\y&=2\end{aligned}`,
  String.raw`\begin{cases}1&x>0\\0&x\le0\end{cases}`,
  // SIGMA の式番号の書き方 (公式スキル sigma-hs-math-answers と作風の選択肢が勧めるもの)。
  String.raw`x+y=3 \quad \cdots\cdots ①`,
  String.raw`\textcircled{1}`,
  String.raw`\boxed{1}`,
  String.raw`V'^{2}`,
  String.raw`\operatorname{Tr}A`,
  // LaTeX では使えないが、SIGMA では描けるもの。
  String.raw`\def\R{x}\R`,
  String.raw`\begin{align}x&=1\end{align}`,
  // MathLive だけが描くもの。
  String.raw`\placeholder{}`,
  // KaTeX だけが描くもの (MathLive の検査は拒否する)。
  String.raw`\begin{array}{c}a\\\hline b\end{array}+\dots`,
  // SIGMA の既定マクロ。
  String.raw`\vv{AB}`,
  String.raw`\doubleboxed{x}`,
];

/** 文書の前文 (`metadata.texPreamble`) で定義するマクロと、それを使う式。画面は前文を使って描く。 */
export const PREAMBLE = String.raw`\newcommand{\answerbox}[1]{\boxed{#1}}`;
export const PREAMBLE_TEX = String.raw`\answerbox{ア}`;

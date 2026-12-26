import { validateLatex } from "mathlive";

/**
 * `+_n\mathrm{C}_r` の `_n` を、前の `+` の右下ではなく C の左の添字として組ませる。**描画用の TeX だけ**を
 * 書き換え、保存する TeX は変えない。
 *
 * アプリの nCr ボタンは `{}` の無い `_n\mathrm{C}_r` を書く。MathLive は入れ時の差し替え
 * (`scripts/patch-mathlive.mjs`) で見分けるが、MathLive の知らない `\dots` などを含む式は KaTeX が描き、
 * KaTeX は `+` に添字を付けて、`+` の後の空きを添字と C の間に入れる。間に `{}` を置けば正しく組む。
 *
 * MathLive の差し替えと同じく、右下にも添字のある C・P・H・Π の前の、演算・関係・開き括弧・句読点だけを
 * 見る。`\sum_n\mathrm{C}_r` や `x_n\mathrm{C}_r` の `_n` は前の記号のもの。
 *
 * MathLive が描ける式には触れない。`\leqq` や `(` のように下へ伸びる記号の後では、`{}` を置くと添字の高さが
 * 変わり、編集中の欄 (元の TeX を描く) とずれる。
 */
const BEFORE = String.raw`(?:[-+*=<>,;:(\[]|\\(?:times|cdot|div|pm|mp|ast|le|leq|leqq|leqslant|ge|geq|geqq|geqslant|lt|gt|ne|neq|equiv|approx|fallingdotseq|sim|simeq|cong|iff|Leftrightarrow|Rightarrow|implies)(?![A-Za-z])|\\\{)`;
const SCRIPT = String.raw`(?:\{(?:[^{}]|\{[^{}]*\})*\}|\\[A-Za-z]+|[^\s\\{}])`;
const FACE = String.raw`\\(?:mathrm|mathbf|mathit|mathsf|textrm|text)`;
const LETTER = String.raw`(?:[CPH\u03a0]|\\Pi(?![A-Za-z]))`;
const SYMBOL = String.raw`(?:${LETTER}|${FACE}\s*\{\s*${LETTER}\s*\}|${FACE}\s+${LETTER}|\{\s*(?:\\rm\s*)?${LETTER}\s*\})`;
const LEFT_SCRIPT = new RegExp(String.raw`(${BEFORE}\s*)(?=_\s*${SCRIPT}\s*${SYMBOL}\s*_)`, "g");

export function separateLeftScripts(tex: string): string {
  // 化学式の中の `+` と `_` は mhchem が読む。
  if (!tex.includes("_") || /\\(?:ce|pu)(?![A-Za-z])/.test(tex)) return tex;
  const separated = tex.replace(LEFT_SCRIPT, "$1{}");
  return separated !== tex && validateLatex(tex).length > 0 ? separated : tex;
}

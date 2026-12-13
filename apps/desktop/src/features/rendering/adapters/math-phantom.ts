import type { MathRenderEnvironment } from "@/lib/math-environment";

const KATEX_ROOT = '<span class="katex">';
/** 文字を直接持つ KaTeX の要素のうち、色が透明なもの。枠や線を持つ外側の要素には当てない。 */
const TRANSPARENT_TEXT = /(<span\b[^<>]*[";])color:(transparent)(?=[;"][^<>]*>[^<])/gi;
/** TeX の中の色名 `transparent`。`\transparent` のような命令の名前は除く。 */
const AUTHORED_COLOR = /(?<![\\A-Za-z])transparent(?![A-Za-z])/g;
const AUTHORED_MARK = "Transparent";

/**
 * 数式を描き、KaTeX が `\phantom` の中身として出す文字を、PDF に書かれない形へ替える。
 *
 * KaTeX は隠した文字を `color:transparent` で、MathLive は `opacity:0` で出す。画面と紙面の見え方は
 * 同じだが、Chromium は透明な色の文字を PDF に書くので、隠した解答を選択や検索で取り出せてしまう。
 * 替えるのは文字を持つ要素だけで、寸法・枠・背景は変わらない。
 *
 * 著者が `\textcolor{transparent}{…}` と書いた文字は、KaTeX の出力では `\phantom` と区別できない。
 * 色名の大文字小文字だけを変えた (CSS では同じ色) 式も描いて見分け、そのまま残す。対応が取れない
 * ときは、値を残すより隠すほうを選ぶ。
 */
export function drawMathWithHiddenPhantoms(
  tex: string,
  environment: MathRenderEnvironment,
  draw: (tex: string, environment: MathRenderEnvironment) => string,
): string {
  const markup = draw(tex, environment);
  if (!markup.startsWith(KATEX_ROOT)) return markup;
  const colors = transparentTextColors(markup);
  if (!colors.includes("transparent")) return markup;

  const marked = markAuthoredColor(tex, environment);
  const markedColors = marked ? transparentTextColors(draw(marked.tex, marked.environment)) : [];
  const authored = markedColors.length === colors.length ? markedColors : [];
  let index = 0;
  return markup.replace(TRANSPARENT_TEXT, (match: string, before: string, color: string) => {
    const keep = color !== "transparent" || authored[index] === AUTHORED_MARK;
    index += 1;
    return keep ? match : `${before}opacity:0`;
  });
}

function transparentTextColors(markup: string): string[] {
  return Array.from(markup.matchAll(TRANSPARENT_TEXT), (match) => match[2]!);
}

/** 著者が式か前文で `transparent` と書いていれば、色名に印を付けた式と環境を返す。 */
function markAuthoredColor(tex: string, environment: MathRenderEnvironment) {
  const mark = (value: string) => value.replace(AUTHORED_COLOR, AUTHORED_MARK);
  const { macroSet } = environment;
  const definitions = Object.entries(macroSet.katexMacros);
  // KaTeX は `\gdef` (`\notag` の中でも使う) の定義を、渡した表へ文字列でない形で書き足す。
  const marked = definitions.map(([name, definition]) => [name, typeof definition === "string" ? mark(definition) : definition] as const);
  if (mark(tex) === tex && marked.every(([, definition], index) => definition === definitions[index]![1])) return null;
  return {
    tex: mark(tex),
    environment: {
      ...environment,
      macroSet: { ...macroSet, signature: `${macroSet.signature}:authored-transparent`, katexMacros: Object.fromEntries(marked) },
    },
  };
}

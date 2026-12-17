// KaTeX's own per-character advance table (the same deep import `math-metrics.ts` uses). MathLive
// draws with the same KaTeX fonts, so one table gives the width of either engine's glyphs.
import fontMetricsData from "katex/src/fontMetricsData.js";

/** 透明に描かれる色。KaTeX と MathLive が受け付けるのは、色名と16進の値だけ。 */
const TRANSPARENT = "(?:transparent|#[0-9a-f]{3}0|#[0-9a-f]{6}00)";
const TRANSPARENT_COLOR = new RegExp(`^${TRANSPARENT}$`, "i");
const HIDING_DECLARATION = new RegExp(`[";\\s](?:color:\\s*${TRANSPARENT}|opacity:\\s*0)\\s*[;"]`, "i");
const INHERITING_COLOR = /^(?:currentcolor|inherit|revert|revert-layer|unset)$/i;
const TAG_OR_TEXT = /<(\/?)(\w+)([^<>]*?)(\/?)>|[^<]+/g;
const VOID_ELEMENT = /^(?:br|img)$/i;
/** 文字の1単位。保たれる文字参照 (`math-markup.ts`) か、1つの code point。 */
const TEXT_UNIT = /&(?:amp|lt|gt|quot|apos|#\d{1,7}|#[xX][0-9a-fA-F]{1,6});|[\s\S]/gu;
const NAMED_ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** 幅を持たない字と空白。値ではないので、そのまま残して幅も書体に任せる。 */
const BLANK_CHARACTER = /^[\s​-‍⁠﻿]$/u;
/** 全角の字。数式の書体に無く、どの書体でも 1em で組まれる。 */
const WIDE_CHARACTER = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}　-〿！-｠￠-￦]$/u;

const METRICS = fontMetricsData as unknown as Record<string, Record<string, readonly number[] | undefined> | undefined>;

type Family = "Main" | "Math" | "AMS" | "Caligraphic" | "Fraktur" | "Script" | "SansSerif" | "Typewriter" | "Size1" | "Size2" | "Size3" | "Size4";
interface Face {
  /** null は数式の書体ではない (本文の書体、著者が選んだ書体)。字の幅は分からない。 */
  family: Family | null;
  bold: boolean;
  italic: boolean;
  /** 著者が `\htmlStyle{font-family:…}` で選んだ書体の中。字の書体クラスもその書体を継ぐ。 */
  chosenFamily: boolean;
}
interface FaceRule {
  classes: readonly string[];
  family?: Family | null;
  bold?: boolean;
  italic?: boolean;
}

/**
 * 字の書体を決める KaTeX (`katex.css`) と MathLive (`mathlive-static.css`) のクラス。並びは CSS と同じで、
 * 同じ要素に2つあれば後のものが効く。表と CSS が食い違わないことは `math-hidden-text.test.ts` が確かめる。
 */
export const MATH_FACE_RULES: readonly FaceRule[] = [
  { classes: ["katex"], family: "Main", bold: false, italic: false },
  { classes: ["textbf"], bold: true },
  { classes: ["textit"], italic: true },
  { classes: ["textrm"], family: "Main" },
  { classes: ["textsf"], family: "SansSerif" },
  { classes: ["texttt"], family: "Typewriter" },
  { classes: ["mathnormal"], family: "Math", italic: true },
  { classes: ["mathit"], family: "Main", italic: true },
  { classes: ["mathrm"], italic: false },
  { classes: ["mathbf"], family: "Main", bold: true },
  { classes: ["boldsymbol"], family: "Math", italic: true, bold: true },
  { classes: ["amsrm"], family: "AMS" },
  { classes: ["mathbb"], family: "AMS" },
  { classes: ["textbb"], family: "AMS" },
  { classes: ["mathcal"], family: "Caligraphic" },
  { classes: ["mathfrak"], family: "Fraktur" },
  { classes: ["textfrak"], family: "Fraktur" },
  { classes: ["mathboldfrak"], family: "Fraktur", bold: true },
  { classes: ["textboldfrak"], family: "Fraktur", bold: true },
  { classes: ["mathtt"], family: "Typewriter" },
  { classes: ["mathscr"], family: "Script" },
  { classes: ["textscr"], family: "Script" },
  { classes: ["mathsf"], family: "SansSerif" },
  { classes: ["mathboldsf"], family: "SansSerif", bold: true },
  { classes: ["textboldsf"], family: "SansSerif", bold: true },
  { classes: ["mathitsf"], family: "SansSerif", italic: true },
  { classes: ["mathsfit"], family: "SansSerif", italic: true },
  { classes: ["textitsf"], family: "SansSerif", italic: true },
  { classes: ["mainrm"], family: "Main", italic: false },
  { classes: ["delimsizing", "size1"], family: "Size1" },
  { classes: ["delimsizing", "size2"], family: "Size2" },
  { classes: ["delimsizing", "size3"], family: "Size3" },
  { classes: ["delimsizing", "size4"], family: "Size4" },
  { classes: ["delim-size1"], family: "Size1" },
  { classes: ["delim-size4"], family: "Size4" },
  { classes: ["op-symbol", "small-op"], family: "Size1" },
  { classes: ["op-symbol", "large-op"], family: "Size2" },
  { classes: ["ML__small-delim"], family: "Main" },
  { classes: ["ML__text"], family: null },
  { classes: ["ML__cmr"], family: "Main", italic: false },
  { classes: ["ML__mathit"], family: "Math", italic: true },
  { classes: ["ML__mathbf"], family: "Main", bold: true },
  { classes: ["ML__mathbfit"], family: "Math" },
  { classes: ["lcGreek", "ML__mathbf"], family: "Math" },
  { classes: ["ML__mathbfit"], italic: true, bold: true },
  { classes: ["ML__ams"], family: "AMS" },
  { classes: ["ML__bb"], family: "AMS" },
  { classes: ["ML__cal"], family: "Caligraphic" },
  { classes: ["ML__frak"], family: "Fraktur" },
  { classes: ["ML__tt"], family: "Typewriter" },
  { classes: ["ML__script"], family: "Script" },
  { classes: ["ML__sans"], family: "SansSerif" },
  { classes: ["ML__series_el"], bold: false },
  { classes: ["ML__series_ul"], bold: false },
  { classes: ["ML__series_l"], bold: false },
  { classes: ["ML__series_sl"], bold: false },
  { classes: ["ML__series_sb"], bold: false },
  { classes: ["ML__bold"], bold: true },
  { classes: ["ML__series_eb"], bold: true },
  { classes: ["ML__series_ub"], bold: true },
  { classes: ["ML__it"], italic: true },
  { classes: ["ML__shape_sl"], italic: true },
  { classes: ["ML__delim-size1"], family: "Size1" },
  { classes: ["ML__delim-size2"], family: "Size2" },
  { classes: ["ML__delim-size3"], family: "Size3" },
  { classes: ["ML__delim-size4"], family: "Size4" },
  { classes: ["ML__accent-body"], family: "Main" },
  { classes: ["ML__latex"], italic: false },
  { classes: ["ML__op-symbol", "ML__small-op"], family: "Size1" },
  { classes: ["ML__op-symbol", "ML__large-op"], family: "Size2" },
  { classes: ["ML__placeholder"], family: null },
];
/** 著者が選んだ書体を継ぐ、字の書体クラス (`document-surface.css` の `[style*="font-family"]` の規則)。 */
const CHOSEN_FAMILY_CLASSES = new Set(["ML__text", "ML__cmr", "ML__mathit", "ML__mathbf", "ML__mathbfit"]);

interface Frame { invisible: boolean; transparent: boolean; svg: boolean; face: Face }
const PAGE_FACE: Face = { family: null, bold: false, italic: false, chosenFamily: false };

/**
 * 無害化を終えた数式の markup から、見えない字を消す。字の代わりに、同じ幅の空きを置く。
 *
 * `\phantom` の中身を、MathLive は `opacity:0` の字で、KaTeX は透明な色の字で出す。紙面には見えないが、
 * 字は markup に残るので、公開ビューアの HTML のソースやコピー、PDF の選択や検索から、隠した解答を
 * 取り出せてしまう。`\textcolor{transparent}{…}` の字も同じ。消すのは字だけで、要素とその指定 (寸法・枠・
 * 背景・位置) は変えないので、式の形は変わらない。
 *
 * - 色は字ごとに、いちばん近い指定で決める (`\textcolor{transparent}{a\textcolor{red}{b}}` の b は見える字)。
 *   `opacity:0` の中は、子の指定にかかわらず見えない。
 * - 空きの幅は、その字を組む KaTeX の書体の字の送りの和 (em)。em はその場の字の大きさなので、上付きなどの
 *   縮小もそのまま効く。数式の書体に無い字 (本文の書体の `\text`、著者が選んだ書体) は、全角を 1em、
 *   ほかを KaTeX_Main の幅で空ける。
 * - 空白と幅の無い字は、値ではないのでそのまま残す。
 */
export function blankHiddenMathText(html: string): string {
  if (!HIDING_DECLARATION.test(html)) return html;
  const open: Frame[] = [];
  return html.replace(TAG_OR_TEXT, (token: string, closing: string, name?: string, attributes = "", selfClosing = "") => {
    const parent = open.at(-1);
    if (name === undefined) {
      // svg の直下の文字は描かれない。中に span を置くと、HTML では svg がそこで閉じる。
      return parent && (parent.invisible || parent.transparent) && !parent.svg ? blankText(token, parent.face) : token;
    }
    if (closing) open.pop();
    else if (!selfClosing && !VOID_ELEMENT.test(name)) {
      const declarations = styleDeclarations(attributes);
      const color = ownColor(declarations);
      open.push({
        invisible: (parent?.invisible ?? false) || ownOpacity(declarations) === 0,
        transparent: color === null ? parent?.transparent ?? false : TRANSPARENT_COLOR.test(color),
        svg: name === "svg" || (parent?.svg ?? false),
        face: ownFace(parent?.face ?? PAGE_FACE, attributes, declarations),
      });
    }
    return token;
  });
}

/** 見えない字の並びを、同じ幅の空きにする。空白と幅の無い字は、そのまま残す。 */
function blankText(text: string, face: Face): string {
  const metricFont = metricFontName(face);
  let blanked = "";
  let widthEm = 0;
  const flush = () => {
    if (widthEm > 0) blanked += `<span style="display:inline-block;width:${Number(widthEm.toFixed(3))}em"></span>`;
    widthEm = 0;
  };
  for (const [unit] of text.matchAll(TEXT_UNIT)) {
    const character = decodeUnit(unit);
    if (BLANK_CHARACTER.test(character)) {
      flush();
      blanked += unit;
    } else {
      widthEm += characterWidthEm(character, metricFont);
    }
  }
  flush();
  return blanked;
}

/**
 * 字の送りの幅 (em)。表の値は TeX の寸法で、KaTeX の書体はそれを 1/1000 em (unitsPerEm 1000) に丸めて
 * 持つ。ブラウザが字を送るのは書体の幅なので、同じに丸める。
 */
function characterWidthEm(character: string, metricFont: string | null): number {
  const codePoint = String(character.codePointAt(0));
  const own = metricFont === null ? undefined : METRICS[metricFont]?.[codePoint]?.[4];
  if (own !== undefined) return Math.round(own * 1000) / 1000;
  if (WIDE_CHARACTER.test(character)) return 1;
  return Math.round((METRICS["Main-Regular"]?.[codePoint]?.[4] ?? 0.5) * 1000) / 1000;
}

function metricFontName({ family, bold, italic }: Face): string | null {
  switch (family) {
    case null: return null;
    case "Main": return `Main-${bold ? (italic ? "BoldItalic" : "Bold") : italic ? "Italic" : "Regular"}`;
    case "Math": return bold ? "Math-BoldItalic" : "Math-Italic";
    case "SansSerif": return `SansSerif-${bold ? "Bold" : italic ? "Italic" : "Regular"}`;
    default: return `${family}-Regular`;
  }
}

function ownFace(parent: Face, attributes: string, declarations: readonly [string, string][]): Face {
  const classes = new Set(/\sclass="([^"]*)"/.exec(attributes)?.[1]?.split(/\s+/) ?? []);
  const chosenFamily = parent.chosenFamily || declarations.some(([property]) => property === "font-family");
  const face: Face = { ...parent, chosenFamily };
  for (const rule of MATH_FACE_RULES) {
    if (!rule.classes.every((name) => classes.has(name))) continue;
    if (rule.family !== undefined && !(chosenFamily && rule.classes.some((name) => CHOSEN_FAMILY_CLASSES.has(name)))) face.family = rule.family;
    if (rule.bold !== undefined) face.bold = rule.bold;
    if (rule.italic !== undefined) face.italic = rule.italic;
  }
  if (chosenFamily && !parent.chosenFamily) face.family = null;
  return face;
}

function decodeUnit(unit: string): string {
  if (unit.length === 1 || !unit.startsWith("&")) return unit;
  const body = unit.slice(1, -1);
  if (body.startsWith("#")) {
    const codePoint = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1));
    return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : "�";
  }
  return NAMED_ENTITY[body] ?? unit;
}

/** 要素自身の style の宣言。プロパティ名は小文字にする。 */
function styleDeclarations(attributes: string): [string, string][] {
  const style = /\sstyle="([^"]*)"/.exec(attributes)?.[1] ?? "";
  return style.split(";").flatMap((declaration) => {
    const separator = declaration.indexOf(":");
    return separator < 0 ? [] : [[declaration.slice(0, separator).trim().toLowerCase(), declaration.slice(separator + 1).trim()] as [string, string]];
  });
}

/** 要素自身の不透明度。指定がなければ null。同じ要素の指定は後のものが効く。 */
function ownOpacity(declarations: readonly [string, string][]): number | null {
  let opacity: number | null = null;
  for (const [property, value] of declarations) {
    if (property === "opacity" && value !== "" && Number.isFinite(Number(value))) opacity = Number(value);
  }
  return opacity;
}

/** 要素自身の文字色。指定がない・親から継ぐ・CSS にない色名 (`\textcolor{foo}`) なら null。 */
function ownColor(declarations: readonly [string, string][]): string | null {
  for (let index = declarations.length - 1; index >= 0; index -= 1) {
    const [property, value] = declarations[index]!;
    if (property !== "color") continue;
    if (INHERITING_COLOR.test(value)) return null;
    if (isCssColor(value)) return value;
  }
  return null;
}

/** CSS にない色はブラウザが無視する。ブラウザの外 (流す形の HTML を作る Node) では、あるものとして扱う。 */
function isCssColor(value: string): boolean {
  return typeof CSS === "undefined" || typeof CSS.supports !== "function" || CSS.supports("color", value);
}

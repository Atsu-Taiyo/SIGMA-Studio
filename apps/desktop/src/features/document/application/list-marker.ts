import {
  normalizeListIndentEm,
  normalizeOrderedListMarkerStyle,
  type OrderedListMarkerStyle,
} from "../model/blocks";

/**
 * リストの字下げ (`ListNode.indentEm`) を描く custom property。編集面 (ProseMirror)・静的描画・
 * 印刷/PDF が同じインライン変数を書き、`document-surface.css` の `padding-inline-start` が読む。
 */
export const LIST_INDENT_CSS_VARIABLE = "--sigma-doc-list-indent";

export function listIndentStyleVars(value: unknown): Record<string, string> {
  const em = normalizeListIndentEm(value);
  return em === undefined ? {} : { [LIST_INDENT_CSS_VARIABLE]: `${em}em` };
}

/** Tiptap の `renderHTML` 側。`mergeAttributes` は同じ `style` キーを "; " で繋ぐ。 */
export function listIndentStyleAttr(value: unknown): Record<string, string> {
  const em = normalizeListIndentEm(value);
  return em === undefined ? {} : { style: `${LIST_INDENT_CSS_VARIABLE}: ${em}em` };
}

/** Tiptap の `parseHTML` 側。HTML 貼り付けで運ばれてきたインライン style から読み戻す。 */
export function listIndentFromStyleValue(value: string | null | undefined): number | null {
  return normalizeListIndentEm(Number.parseFloat(value ?? "")) ?? null;
}

/**
 * `ol[data-list-marker]` の値。`document-surface.css` がこの属性で `@counter-style` を選ぶ。
 * 既定の decimal は属性を書かない (UA 既定のまま)。
 */
export function orderedListMarkerDataAttr(value: unknown): Exclude<OrderedListMarkerStyle, "decimal"> | undefined {
  const markerStyle = normalizeOrderedListMarkerStyle(value);
  return markerStyle && markerStyle !== "decimal" ? markerStyle : undefined;
}

/** 書式なしテキスト・Markdown へ書き出すときのマーカー。CSS の `@counter-style` と同じ見た目。 */
export function orderedListMarkerText(markerStyle: OrderedListMarkerStyle | undefined, value: number): string {
  switch (markerStyle) {
    case "paren":
      return `(${value})`;
    case "parenLowerAlpha":
      return `(${alphabeticMarker(value)})`;
    case "parenUpperAlpha":
      return `(${alphabeticMarker(value).toUpperCase()})`;
    case "parenLowerRoman":
      return `(${romanMarker(value)})`;
    case "parenUpperRoman":
      return `(${romanMarker(value).toUpperCase()})`;
    case "circled":
      return circledNumber(value) ?? String(value);
    default:
      return `${value}.`;
  }
}

/** Unicode にある丸数字の最大。`@counter-style sigma-doc-circled-decimal` の記号もここまで。 */
export const CIRCLED_NUMBER_MAX = 50;

/** ①〜⑳・㉑〜㉟・㊱〜㊿ は Unicode の 3 か所に分かれている。[最初の値, 最後の値, 最初の字の符号位置]。 */
const CIRCLED_NUMBER_RANGES: ReadonlyArray<readonly [number, number, number]> = [
  [1, 20, 0x2460],
  [21, 35, 0x3251],
  [36, CIRCLED_NUMBER_MAX, 0x32b1],
];

/** 丸数字 1 字に当たる正規表現の文字クラス。行頭の `① ` 入力と Markdown の貼り付けが使う。 */
export const CIRCLED_NUMBER_CHARACTER_CLASS = "[\\u2460-\\u2473\\u3251-\\u325f\\u32b1-\\u32bf]";

/** 1〜50 の丸数字。範囲外は `null` (描く側は丸の無い数字にする)。 */
export function circledNumber(value: number): string | null {
  const range = CIRCLED_NUMBER_RANGES.find(([first, last]) => Number.isInteger(value) && value >= first && value <= last);
  return range ? String.fromCodePoint(range[2] + value - range[0]) : null;
}

/** 丸数字 1 字の値。丸数字 1 字でなければ `null`。 */
export function circledNumberValue(text: string): number | null {
  const codePoint = text.length === 1 ? text.codePointAt(0)! : -1;
  const range = CIRCLED_NUMBER_RANGES.find(([first, last, start]) => codePoint >= start && codePoint <= start + last - first);
  return range ? range[0] + codePoint - range[2] : null;
}

function alphabeticMarker(value: number): string {
  let rest = Math.max(1, Math.floor(value));
  let text = "";
  while (rest > 0) {
    rest -= 1;
    text = String.fromCharCode(97 + (rest % 26)) + text;
    rest = Math.floor(rest / 26);
  }
  return text;
}

const ROMAN_STEPS: ReadonlyArray<[number, string]> = [
  [1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"],
  [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
];

function romanMarker(value: number): string {
  let rest = Math.floor(value);
  if (rest < 1 || rest > 3999) {
    return String(value);
  }
  let text = "";
  for (const [step, digits] of ROMAN_STEPS) {
    while (rest >= step) {
      text += digits;
      rest -= step;
    }
  }
  return text;
}

import { defaultListIndentEm, mayBeFixedPitchFont, orderedListMarkerText, type ListNode } from "@/features/document";
import {
  resolveListMarkerTypographies,
  type ListMarkerTypography,
} from "@/features/rendering/core";

/**
 * The one attribute `document-surface.css` styles a typography-carrying `li` on.
 *
 * The custom properties below inherit, so the rule is written against this attribute rather than
 * `li` itself: a nested list's items must fall back to their own first run, not the parent's.
 */
export const LIST_MARKER_TYPOGRAPHY_ATTRIBUTE = "data-list-marker-typography";

const FONT_FAMILY_VARIABLE = "--sigma-doc-list-marker-font-family";
const FONT_SIZE_VARIABLE = "--sigma-doc-list-marker-font-size";
const COLOR_VARIABLE = "--sigma-doc-list-marker-color";
const FONT_WEIGHT_VARIABLE = "--sigma-doc-list-marker-font-weight";
const FONT_STYLE_VARIABLE = "--sigma-doc-list-marker-font-style";

/**
 * A document-supplied value that cannot escape the declaration it is written into.
 *
 * The value comes from the document, and every projection puts it in a `style` attribute — the
 * ProseMirror decoration concatenates it into `cssText`, React writes it into the DOM. A `;` or a
 * `}` would let a document add declarations of its own; `<` `>` and comment markers are rejected
 * for the same reason (an unterminated `/*` swallows the declarations after it). Newlines are out
 * because a decoration's `style` is concatenated as one line.
 *
 * Font family and colour are both document strings, so both go through this.
 */
const UNSAFE_CSS_VALUE_PATTERN = /[;{}<>\n\r]|\/\*|\*\//;

/**
 * Browser/CSS projection of {@link ListMarkerTypography}: the custom properties `::marker` reads.
 *
 * Returning `undefined` means "emit nothing", and the marker keeps inheriting the `li` font, so an
 * untouched document's computed values do not change.
 */
export function listMarkerTypographyVars(
  typography: ListMarkerTypography | undefined,
): Record<`--${string}`, string> | undefined {
  if (!typography) {
    return undefined;
  }

  const vars: Record<`--${string}`, string> = {};
  if (typography.fontFamily && !UNSAFE_CSS_VALUE_PATTERN.test(typography.fontFamily)) {
    vars[FONT_FAMILY_VARIABLE] = typography.fontFamily;
  }
  const { fontSizePt } = typography;
  if (fontSizePt !== undefined && Number.isFinite(fontSizePt) && fontSizePt > 0) {
    // pt, matching `inlineTextStyleDeclarations`: the run's own span is sized in pt, and the
    // marker has to land on the same number.
    vars[FONT_SIZE_VARIABLE] = `${fontSizePt}pt`;
  }
  if (typography.color && !UNSAFE_CSS_VALUE_PATTERN.test(typography.color)) {
    vars[COLOR_VARIABLE] = typography.color;
  }
  // 太字・斜体は「付いていれば書く」だけ。既定値 (normal) をわざわざ書くと、リストの
  // 既定書体が太字の面でマーカーだけ細くなる。
  if (typography.bold) {
    vars[FONT_WEIGHT_VARIABLE] = "bold";
  }
  if (typography.italic) {
    vars[FONT_STYLE_VARIABLE] = "italic";
  }
  return Object.keys(vars).length > 0 ? vars : undefined;
}

export interface ListMarkerTypographyDomSpec {
  attrs: Record<string, string>;
  style: Record<`--${string}`, string>;
}

/**
 * The `li` attribute and custom properties for each item of one SigmaDoc list (nested lists
 * included), keyed by item id. Items that ask for nothing are absent.
 *
 * The attribute and the properties are decided together here so no surface can emit one without
 * the other — the CSS rule needs both, and a surface that emitted only the properties would style
 * nothing while looking correct in the markup. It takes the whole list rather than one item because
 * an empty item's marker follows the text written before it.
 */
export function listMarkerTypographyDomSpecs(list: ListNode): Map<string, ListMarkerTypographyDomSpec> {
  const specs = new Map<string, ListMarkerTypographyDomSpec>();
  for (const [itemId, typography] of resolveListMarkerTypographies(list)) {
    const style = listMarkerTypographyVars(typography);
    if (style) {
      specs.set(itemId, { attrs: { [LIST_MARKER_TYPOGRAPHY_ATTRIBUTE]: "" }, style });
    }
  }
  return specs;
}

/** 番号が字下げから左へはみ出す幅。横に送る箱を持つ面 (流す形) が、番号を切らないために読む。 */
export const LIST_MARKER_OVERHANG_VARIABLE = "--sigma-doc-list-marker-overhang";

/**
 * 番号の 1 字の幅 (em)。ヒラギノ・游書体・Times・Arial の標準の太さで測った値のうち広いもの。
 * 載っていない字 (数字とほかの小文字) は {@link DEFAULT_MARKER_GLYPH_WIDTH_EM}。
 */
const MARKER_GLYPH_WIDTHS_EM: ReadonlyArray<readonly [glyphs: string, widthEm: number]> = [
  [".", 0.27],
  ["ijl", 0.3],
  [" ", 0.33],
  ["I()", 0.39],
  ["cvx", 0.57],
  ["mwMW", 1.03],
  ["ABCDEFGHJKLNOPQRSTUVXYZ", 0.84],
];
const DEFAULT_MARKER_GLYPH_WIDTH_EM = 0.68;
const BOLD_MARKER_WIDTH_RATIO = 1.12;
/** 等幅の書体の 1 字の幅 (em)。`.` も空白も同じで、太字でも変わらない。SF Mono・Menlo・Courier New などで測った最大。 */
const FIXED_PITCH_GLYPH_WIDTH_EM = 0.62;
const BULLET_WIDTH_EM = 1;
/** 先頭の字の左の余白。ここには何も描かれない。 */
const MARKER_LEFT_BEARING_EM = 0.05;

/** `em` はリストの字の大きさ、`pt` は番号が自分の大きさを持つときの分。 */
interface MarkerOverhang {
  em: number;
  pt: number;
}

/**
 * 番号が字下げからはみ出すリスト (入れ子を含む) ごとの、はみ出す幅の CSS の値。リストの id で引く。
 *
 * 2 桁の番号・`(viii)`・字下げを狭めたリストの番号は、文字の始まる線から左へぶら下がったまま本文の左へ
 * 出る (`defaultListIndentEm`)。番号の実際の幅は描くまで分からないので、字ごとの幅から見積もる。
 * 入れ子のリストの番号は外側の箱の中にも収まらないと切れるので、外側の幅にも数える。
 *
 * `inheritsFixedPitch` は、書体を持たない文字の番号が、囲む問題や枠から等幅かもしれない書体を継ぐか。
 */
export function listMarkerOverhangs(list: ListNode, inheritsFixedPitch = false): Map<string, string> {
  const typographies = resolveListMarkerTypographies(list);
  const overhangs = new Map<string, string>();
  const visit = (current: ListNode): MarkerOverhang[] => {
    const indentEm = current.indentEm ?? defaultListIndentEm(current.listType, current.markerStyle);
    const reaches = current.items.flatMap((item, index): MarkerOverhang[] => {
      const { bold, fontFamily, fontSizePt } = typographies.get(item.id) ?? {};
      const fixedPitch = fontFamily ? mayBeFixedPitchFont(fontFamily) : inheritsFixedPitch;
      const width = markerWidthEm(current, index, fixedPitch) * (bold && !fixedPitch ? BOLD_MARKER_WIDTH_RATIO : 1);
      return [fontSizePt ? { em: 0, pt: width * fontSizePt } : { em: width, pt: 0 }, ...(item.nested ?? []).flatMap(visit)];
    });
    const own = widestOverhangs(reaches.map(({ em, pt }) => ({ em: em - indentEm, pt })));
    if (own.length > 0) {
      overhangs.set(current.id, `max(0px, ${own.map(overhangCssLength).join(", ")})`);
    }
    return own;
  };
  visit(list);
  return overhangs;
}

function markerWidthEm(list: ListNode, index: number, fixedPitch: boolean): number {
  const ordered = list.listType === "ordered";
  // 番号と文字の間の空きも、番号の一部として描かれる。
  const marker = `${ordered ? orderedListMarkerText(list.markerStyle, (list.start ?? 1) + index) : "•"} `;
  if (fixedPitch) {
    return marker.length * FIXED_PITCH_GLYPH_WIDTH_EM;
  }
  if (!ordered) {
    return BULLET_WIDTH_EM;
  }
  return Array.from(marker).reduce((width, glyph) => (
    width + (MARKER_GLYPH_WIDTHS_EM.find(([glyphs]) => glyphs.includes(glyph))?.[1] ?? DEFAULT_MARKER_GLYPH_WIDTH_EM)
  ), -MARKER_LEFT_BEARING_EM);
}

/** はみ出しうるものだけを残す。`em` も `pt` もほかより小さいものは、いちばん広くはならない。 */
function widestOverhangs(overhangs: MarkerOverhang[]): MarkerOverhang[] {
  return overhangs.filter((overhang, index) => (
    (overhang.pt > 0 || overhang.em > 0.005)
    && !overhangs.some((other, otherIndex) => (
      other.em >= overhang.em && other.pt >= overhang.pt
      && (other.em > overhang.em || other.pt > overhang.pt || otherIndex < index)
    ))
  ));
}

function overhangCssLength({ em, pt }: MarkerOverhang): string {
  const round = (value: number) => Math.round(value * 100) / 100;
  return pt > 0 ? `${round(pt)}pt + ${round(em)}em` : `${round(em)}em`;
}

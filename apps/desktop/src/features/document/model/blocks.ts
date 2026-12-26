import type { ColumnRule } from "./column-rule";
import type { PageBackground } from "./page-layout";
import type { InlineNode, LineHeight, TextAlign } from "./rich-text";
import type { TikzImageSource } from "./tikz";

export type SigmaBlock =
  | SectionNode
  | HeadingNode
  | ParagraphNode
  | ListNode
  | QuoteBlockNode
  | CodeBlockNode
  | DividerNode
  | ProblemNode
  | LayoutSectionNode
  | BoxBlockNode
  | PageSectionBlock;

/**
 * 区間の開始 (SigmaDoc 2.1、docs/sigma-doc-schema.md「区間」)。紙を必ず改める境目に ID と用紙を与える。
 * 置けるのは `content` の最上位だけで、中身を持たない。所属は本文の並び (この開始から次の開始の直前まで) だけで決まる。
 */
export interface PageSectionBlock extends BaseNode {
  type: "pageSection";
  /** この区間の紙の模様。無ければ pageLayout.background。 */
  background?: PageBackground;
}

/** 区間の開始を除いた本文ブロック。入れ物の子はこれだけ。 */
export type SigmaBodyBlock = Exclude<SigmaBlock, PageSectionBlock>;

/**
 * 文章を持つブロック。`divider` は意図的に入れていない — ヘッダー/フッター (`PageRunningRegion`)
 * はこの型で組まれていて、ページごとに複製・採寸される領域に「中身の無いブロック」を通すと
 * `children` を前提にした経路がそこでも分岐を持つ。罫線が要るなら図形で引ける。
 */
export type RichBlock = HeadingNode | ParagraphNode | ListNode;
export type ProblemAreaBlock =
  | RichBlock
  | QuoteBlockNode
  | CodeBlockNode
  | DividerNode
  | LayoutSectionNode
  | BoxBlockNode;
export type LayoutSectionChildBlock =
  | SectionNode
  | HeadingNode
  | ParagraphNode
  | ListNode
  | QuoteBlockNode
  | CodeBlockNode
  | DividerNode
  | BoxBlockNode;
/** 枠は任意の文書ブロック (区間の開始を除く) を包める。改ページも子の pagination で表す。 */
export type BoxBlockChildBlock = SigmaBodyBlock;

/**
 * 引用の中に置けるもの。入れ子の引用と段組・囲み枠は入れていない — 引用は「本文を一段
 * 引き込む」ための入れ物で、その中でページ割りの単位をもう一段作る意味が無い。
 * 必要になったらここに 1 行足す (中身の描画は子ブロックの経路をそのまま通る)。
 */
export type QuoteChildBlock =
  | HeadingNode
  | ParagraphNode
  | ListNode
  | CodeBlockNode
  | DividerNode;

export interface BaseNode {
  type: string;
  id: string;
  pagination?: PaginationHints;
  /**
   * ブロック最終行の下に足す CSS px (0..400 の整数、ズーム非依存の論理 px)。
   * 未指定は 0 と同じ = 従来どおりの間隔。`padding-bottom` として描くので実測の高さに含まれる。
   */
  spaceAfterPx?: number;
}

export interface PaginationHints {
  /** 手動改ページ / 改段。このブロックを次のページ (段組みでは次の段) の先頭から始める。 */
  break?: boolean;
}

export interface SectionNode extends BaseNode {
  type: "section";
  title: string;
  align?: TextAlign;
  lineHeight?: LineHeight;
}

export interface HeadingNode extends BaseNode {
  type: "heading";
  level: 1 | 2 | 3;
  children: InlineNode[];
  align?: TextAlign;
  lineHeight?: LineHeight;
}

export interface ParagraphNode extends BaseNode {
  type: "paragraph";
  children: InlineNode[];
  align?: TextAlign;
  lineHeight?: LineHeight;
  /**
   * 固定行。行ごとに、どの文字から始まり、基準線をどこに置くかを持つ (`FixedLine`)。固定している間は
   * `lines[i].start` の位置で改行し、各行の基準線を `page` ページ・`column` 段の本文上端から
   * `baselinePx` (CSS px、ズーム非依存) の位置に置く。中身 (背の高い数式など) は位置を押し下げない。
   * 未指定は従来どおり自然な流れで組む。計算済みの紙面をそのとおりに置くための指定で、編集した段落と
   * その後ろの段落 (同じ問題の中) からは外れ、普通に折り返す (`releaseEditedFixedLines`)。
   */
  fixedLine?: FixedLine;
}

export interface FixedLine {
  /**
   * 固定したときの段落の中身の長さ (`fixedLineContentLength`: 文字は 1 字 (コードポイント) で 1、
   * 数式は 1 つで 1)。中身と合わなければ、固定は読み込みで外れる (固定を保ったまま本文が変わった)。
   */
  length: number;
  /** 行。1 行目の `start` は 0、`start` は増えていく。 */
  lines: FixedLineEntry[];
}

export interface FixedLineEntry {
  /** 行の最初の文字の位置 (`length` と同じ数え方)。 */
  start: number;
  /** 0 始まりのページ。 */
  page: number;
  /** 0 始まりの段。1 段組では省く。 */
  column?: number;
  /** 段の本文上端から行の基準線までの距離 (CSS px)。 */
  baselinePx: number;
}

/**
 * 引用ブロック。本文ブロックを一段引き込んで見せる入れ物 (HTML の `blockquote` と同じ)。
 *
 * 中身が複数行になっても縦棒は **ブロック 1 つに 1 本** 引く。段落ごとに引くと、チャンク境界・
 * 改ページウィジェット・段組の絶対配置が間に入った瞬間に繋ぎ目が割れる。
 */
export interface QuoteBlockNode extends BaseNode {
  type: "quote";
  blocks: QuoteChildBlock[];
}

/**
 * コードブロック。改行を含む **1 つの** テキストブロック。
 *
 * 段落の連なりではなく 1 ブロックなので、中の行間は常に一定で、箱も 1 つ。改行は他の本文と
 * 同じ規約で text run の中の `\n` として持つ (編集面では hardBreak)。
 * 文字単位の書式は `children` の run が持つので、フォント・大きさ・色はそのまま変えられる。
 */
export interface CodeBlockNode extends BaseNode {
  type: "codeBlock";
  children: InlineNode[];
  /**
   * 色分けに使う言語。未指定は自動判定。
   *
   * 値は highlight.js の登録名そのもの（`features/rendering/adapters/code-highlight.ts` の一覧）。
   * 色そのものは保存しない — トークンは毎回引き直す派生値で、これにより編集中・静的描画・
   * 印刷/PDF・埋め込みビューアが同じ関数から同じ色を出せる。
   */
  language?: string;
  /**
   * コードブロックだけの配色。未指定はライト。
   *
   * アプリ全体のテーマとは独立したブロック設定として保存し、編集面・印刷・ビューアの全てで
   * 同じ背景と構文色を使う。背景色そのものを保存しないので、配色の調整で文書を書き換えずに済む。
   */
  theme?: CodeBlockTheme;
}

export type CodeBlockTheme = "light" | "dark";

export function normalizeCodeBlockTheme(value: unknown): CodeBlockTheme | undefined {
  return value === "light" || value === "dark" ? value : undefined;
}

/** 区切り線。中身を持たない唯一の本文ブロック。 */
export interface DividerNode extends BaseNode {
  type: "divider";
}

/**
 * How an ordered list draws its number. Adding a近い形式 (全角括弧など) means adding one value
 * here plus one input rule and one counter style — `listType` stays `"ordered"` so every existing
 * `listType === "ordered"` branch keeps working.
 */
export const ORDERED_LIST_MARKER_STYLES = [
  "decimal",
  "paren",
  "parenLowerAlpha",
  "parenUpperAlpha",
  "parenLowerRoman",
  "parenUpperRoman",
  /** ①②③…。Unicode の丸数字は ㊿ (50) までなので、51 以降は丸の無い数字 (`51`) で描く。 */
  "circled",
] as const;

export type OrderedListMarkerStyle = typeof ORDERED_LIST_MARKER_STYLES[number];

/**
 * 1 つの項目マーカーの下にぶら下がるブロック。
 *
 * 区切り線も置ける — 項目の中で話題を切りたいことは普通にあり、置けないほうが不自然だから。
 * 入れ物 (引用・囲み枠・段組) は入れない: 項目の中でページ割りの単位を増やすと、リストの
 * マーカー計算と入れ物のページまたぎが同時に効いて手に負えなくなる。
 *
 * `divider` は文章を持たない。項目の中身を読む側は `listItemContinuationInlineNodes` を通すこと。
 */
export type ListItemContinuationNode = HeadingNode | ParagraphNode | DividerNode;

export interface ListNode extends BaseNode {
  type: "list";
  listType: "bullet" | "ordered";
  start?: number;
  /** 番号マーカーの見せ方。未指定は "decimal"。"ordered" 以外では無視する。 */
  markerStyle?: OrderedListMarkerStyle;
  /**
   * 項目の文字が始まる位置 (リストの左端からの字数 = em)。マーカーはこの線の左にぶら下がる。
   * 未指定はマーカー形式ごとの既定 (`defaultListIndentEm`) で、マーカーの左端が本文の左端に揃う。
   */
  indentEm?: number;
  items: ListItemNode[];
}

export interface ListItemNode {
  type: "listItem";
  id: string;
  children: InlineNode[];
  align?: TextAlign;
  /** Extra space after this item. List items are independently draggable blocks in the editor. */
  spaceAfterPx?: number;
  /** Additional text blocks that stay under the same list marker. */
  continuations?: ListItemContinuationNode[];
  nested?: ListNode[];
  /**
   * 入れ子のリストの位置。`nested[i]` は `continuations` の先頭から `nestedAfter[i]` 個の後に置く
   * (入れ子のリストの後にも項目の文を続けられる)。欄が無い・足りない入れ子は、すべての続きの後
   * (この欄ができる前の並び)。読む側は `listItemBody` を通し、書く側は `listItemBodyFields` で作る。
   */
  nestedAfter?: number[];
}

export interface ProblemNode extends BaseNode {
  type: "problem";
  tags: string[];
  lead: ProblemAreaBlock[];
  prompt: ProblemAreaBlock[];
  answer?: AnswerDefinition;
  solution: ProblemAreaBlock[];
  hints: ProblemAreaBlock[];
  areaLayout?: Partial<Record<ProblemAreaKind, ProblemAreaLayout>>;
  numbering?: ProblemNumbering;
  frame?: ProblemFrame;
  /**
   * 問題の文字の書体 (CSS の font-family)。導入文・問題文・コメント・解答の、書体を指定していない
   * 文字と番号がこの書体になる。文字に付けた書体 (`TextInlineNode.fontFamily`) と番号の書体
   * (`numbering.fontFamily`) はこれより優先する。無ければ教材の既定の書体。
   */
  fontFamily?: string;
}

export type ProblemAreaKind = "lead" | "prompt" | "solution" | "hints";

/**
 * The order a problem's areas are laid out in on the page — 導入文 → 問題文 → コメント →
 * 解答. Note this is NOT the field order of `ProblemNode` (`solution` is declared before
 * `hints`), so anything walking areas for rendering, pagination or editing must use this
 * constant rather than iterating the interface.
 */
export const PROBLEM_AREA_ORDER: readonly ProblemAreaKind[] = ["lead", "prompt", "hints", "solution"];

/**
 * Unknown marker styles become `undefined` (= the implicit `"decimal"`) rather than being kept, so
 * an unrecognized value degrades to a plain numbered list instead of losing the list entirely.
 */
export function normalizeOrderedListMarkerStyle(value: unknown): OrderedListMarkerStyle | undefined {
  return ORDERED_LIST_MARKER_STYLES.includes(value as OrderedListMarkerStyle)
    ? value as OrderedListMarkerStyle
    : undefined;
}

export const LIST_INDENT_EM_MIN = 0;
export const LIST_INDENT_EM_MAX = 8;
/** つまみと矢印キーの刻み。0.25字より細かい差は紙面で見分けられない。 */
export const LIST_INDENT_EM_STEP = 0.25;

/**
 * 字下げの既定。マーカーの左端が本文の左端に揃う幅 (`(1) `・`(a) ` が約1.7字、`(iii) ` が約2字、`① ` が約1.3字)。
 * 2桁の番号は LaTeX の enumerate と同じく左へはみ出す (番号の右端と本文の線が揃う)。
 * `document-surface.css` の `--sigma-doc-list-default-indent` と同じ値。
 */
export function defaultListIndentEm(listType: ListNode["listType"], markerStyle?: OrderedListMarkerStyle): number {
  if (listType !== "ordered") {
    return 1;
  }
  switch (markerStyle ?? "decimal") {
    case "decimal":
    // `① ` は丸数字 1 字 (全角) と空白で約 1.3 字。0.25 字刻みで最も近い 1.25 字なら、はみ出しは 0.05 字未満。
    case "circled":
      return 1.25;
    case "parenLowerRoman":
    case "parenUpperAlpha":
      return 2;
    case "parenUpperRoman":
      return 2.25;
    default:
      return 1.75;
  }
}

/** 範囲外・数でない値は `undefined` (= 既定) に落とす。刻みに丸めて保存の揺れを無くす。 */
export function normalizeListIndentEm(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }
  const clamped = Math.min(LIST_INDENT_EM_MAX, Math.max(LIST_INDENT_EM_MIN, value));
  return Math.round(clamped / LIST_INDENT_EM_STEP) * LIST_INDENT_EM_STEP;
}

/** 項目の 1 行目の後に並ぶもの (続きの文と入れ子のリスト) の 1 つ。`index` は元の配列での位置。 */
export type ListItemBodyEntry =
  | { kind: "continuation"; block: ListItemContinuationNode; index: number }
  | { kind: "nested"; block: ListNode; index: number };

/**
 * `nested[i]` の前に来る続きの数。欄が無い・数でない・足りない入れ子は全部の続きの後。範囲を超える値は
 * 続きの数に、前の入れ子より小さい値は前の入れ子と同じ位置に揃える (配列の順は入れ子どうしの順)。
 */
export function listItemNestedPositions(item: Pick<ListItemNode, "continuations" | "nested" | "nestedAfter">): number[] {
  const count = item.continuations?.length ?? 0;
  let floor = 0;
  return (item.nested ?? []).map((_, index) => {
    const raw = item.nestedAfter?.[index];
    const position = typeof raw === "number" && Number.isInteger(raw) ? Math.min(Math.max(raw, floor), count) : count;
    floor = position;
    return position;
  });
}

/** 項目の 1 行目の後に並ぶものを、描く順に返す。順番の決まりは `nestedAfter` の 1 か所だけ。 */
export function listItemBody(item: Pick<ListItemNode, "continuations" | "nested" | "nestedAfter">): ListItemBodyEntry[] {
  const continuations = item.continuations ?? [];
  const nested = item.nested ?? [];
  const positions = listItemNestedPositions(item);
  const body: ListItemBodyEntry[] = [];
  let nestedIndex = 0;
  for (let index = 0; index <= continuations.length; index += 1) {
    while (nestedIndex < nested.length && positions[nestedIndex] === index) {
      body.push({ kind: "nested", block: nested[nestedIndex], index: nestedIndex });
      nestedIndex += 1;
    }
    if (index < continuations.length) {
      body.push({ kind: "continuation", block: continuations[index], index });
    }
  }
  return body;
}

/** `listItemBody` の各ブロックを描く順に返す。 */
export function listItemBodyBlocks(item: Pick<ListItemNode, "continuations" | "nested" | "nestedAfter">): Array<ListItemContinuationNode | ListNode> {
  return listItemBody(item).map((entry) => entry.block);
}

/**
 * 描く順に並べた続きの文と入れ子のリストから、項目の欄を作る。すべての入れ子が続きの後にあるとき
 * (この欄ができる前と同じ並び) は `nestedAfter` を書かない。古い文書と古いアプリの書く形のまま残す。
 */
export function listItemBodyFields(
  body: ReadonlyArray<ListItemContinuationNode | ListNode>,
): Pick<ListItemNode, "continuations" | "nested" | "nestedAfter"> {
  const continuations: ListItemContinuationNode[] = [];
  const nested: ListNode[] = [];
  const positions: number[] = [];
  for (const block of body) {
    if (block.type === "list") {
      nested.push(block);
      positions.push(continuations.length);
    } else {
      continuations.push(block);
    }
  }
  const reordered = positions.some((position) => position < continuations.length);
  return {
    ...(continuations.length > 0 ? { continuations } : {}),
    ...(nested.length > 0 ? { nested } : {}),
    ...(reordered ? { nestedAfter: positions } : {}),
  };
}

/** 項目の続きの文と入れ子のリストを、描く順のまま差し替える (`nestedAfter` も作り直す)。 */
export function withListItemBody<T extends ListItemNode>(item: T, body: ReadonlyArray<ListItemContinuationNode | ListNode>): T {
  const rest: Partial<T> = { ...item };
  delete rest.continuations;
  delete rest.nested;
  delete rest.nestedAfter;
  return { ...rest, ...listItemBodyFields(body) } as T;
}

/** 保存・受信した `nestedAfter`。0 以上の整数の配列だけを残し、それ以外は欄ごと落とす (= この欄ができる前の並び)。 */
export function normalizeListItemNestedAfter(value: unknown): number[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  return value.every((entry) => typeof entry === "number" && Number.isInteger(entry) && entry >= 0)
    ? value as number[]
    : undefined;
}

export type ProblemAreaColumnSpan = "column" | "full";

export interface ProblemAreaLayout {
  minHeightMm?: number;
  /** Explicit content insets; editor hit areas do not add space inside these insets. */
  paddingPx?: { top: number; right: number; bottom: number; left: number };
  marginTopPx?: number;
  marginBottomPx?: number;
  /** Explicit allowance past the column edge, in logical CSS pixels. */
  rightOverhangPx?: number;
  /** Optional area width, capped at the available column width plus explicit overhang. */
  widthMm?: number;
  offsetXPx?: number;
  columnSpan?: ProblemAreaColumnSpan;
  /**
   * 導入文 (`lead`) の行を出さない。導入文は番号の右隣の1行で、ふだんは空でも常に描く。これを立てると、
   * 導入文が空の間だけ行ごと畳み、番号は問題文の先頭へ移る。文字があれば隠さない (見えない文字を作らない)。
   * 問題設定でオフにするときは、導入文の文字を捨ててこれを立てる。
   * `lead` 以外のエリアでは使わない (それらは中身があるときだけ描く)。
   */
  hidden?: boolean;
}

export interface ProblemNumbering {
  enabled?: boolean;
  fontSize?: number;
  value?: number;
  fontFamily?: string;
  fontWeight?: number;
  format?: "decimal" | "fullwidth";
  /** With fullwidth numbering, use full-width digits for １…９ and ASCII from 10 onward. */
  fullwidthSingleDigit?: boolean;
  widthPx?: number;
  heightPx?: number;
  gapPx?: number;
  borderWidthPx?: number;
  borderRadiusPx?: number;
  borderStyle?: "solid" | "double" | "none";
  outlineWidthPx?: number;
  outlineOffsetPx?: number;
  /**
   * `start`: the label starts `textOffsetXPx` inside the box (inner left edge) for any
   * number width; default `center`: `textOffsetXPx` shifts the centred label.
   */
  textAlign?: "center" | "start";
  textOffsetXPx?: number;
  textOffsetYPx?: number;
  offsetXPx?: number;
  offsetYPx?: number;
}

export interface ProblemFrame {
  enabled?: boolean;
  /** Built-in style id, or `"custom"` when `custom` carries the user's own drawing. */
  styleId?: string;
  custom?: CustomFrame;
  borderWidthPx?: number;
  borderRadiusPx?: number;
}

/**
 * A frame the user drew themselves, used by problems (`ProblemFrame.custom`) and boxes
 * (`BoxFrameSpec.custom`). The drawing is one SVG, cut into nine pieces (CSS `border-image`): the
 * four corners keep their shape, the four edges stretch (or repeat) to fit content of any size, and
 * the middle is left empty for the text. `svg` is the canonical artwork; the TikZ source is kept
 * only so the frame can be edited again.
 */
export interface CustomFrame {
  /** SVG markup with a `viewBox`. Never executed: it is only ever drawn as an image. */
  svg: string;
  /** Size of the drawing in SVG units (the `viewBox` width / height). */
  width: number;
  height: number;
  /** Size of each corner piece, in SVG units. */
  slice: number;
  /** How thick the frame is drawn, in CSS px: one corner piece is `borderPx` wide. */
  borderPx: number;
  /** Space between the frame and the text, in CSS px. */
  paddingPx: number;
  tikz?: TikzImageSource;
}

/** @deprecated The same drawing now frames boxes too; use `CustomFrame`. */
export type ProblemCustomFrame = CustomFrame;

export interface LayoutSectionNode extends BaseNode {
  type: "layoutSection";
  layout: LayoutSectionLayout;
  children: LayoutSectionChildBlock[];
}

export interface LayoutSectionLayout {
  columnCount: number;
  columnGapMm?: number;
  columnRule?: ColumnRule;
  /**
   * Independent column ownership. Each entry is the id of the first child in that column,
   * ordered from left to right. Unlike `pagination.break`, this is layout structure rather than
   * pagination state, so editing one column can never cause its blocks to flow into another.
   */
  columnStartIds?: string[];
  /** Relative widths, ordered like `columnStartIds`. Values are normalized at render time. */
  columnWidths?: number[];
}

export interface BoxBlockNode extends BaseNode {
  type: "boxBlock";
  /** Built-in or user-defined style identifier such as `fancybox` or `doublebox`. */
  styleId: string;
  title?: InlineNode[];
  /** 2 つ目のタイトル。`titleSplit` を持つ箱だけが描く。 */
  subtitle?: InlineNode[];
  blocks: BoxBlockChildBlock[];
  frame?: BoxFrameSpec;
}

export interface BoxFrameSpec {
  /** Hide the heading while retaining its text for later use. */
  titleVisible?: boolean;
  borderWidthPx?: number;
  borderColor?: string;
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  backgroundColor?: string;
  titleBackgroundColor?: string;
  titleColor?: string;
  titleAlign?: TextAlign;
  titlePosition?: "l" | "c" | "r";
  titleFontWeight?: "normal" | "bold";
  titleFontFamily?: string;
  titleFontSizePx?: number;
  titleLineHeight?: string;
  bodyColor?: string;
  bodyAlign?: TextAlign;
  bodyFontFamily?: string;
  bodyFontSizePx?: number;
  bodyLineHeight?: string;
  cornerStyle?: "sharp" | "round";
  radiusPx?: number;
  /** Space outside the border: from the edges of the text column, and (default 10px) from the blocks above and below. */
  marginPx?: { left: number; right: number; top?: number; bottom?: number };
  paddingPx?: BoxSpacingPx;
  decorations?: BoxDecorationSpec[];
  /**
   * The user's own drawing. It frames the box only while the box's `styleId` is `"custom"`: the
   * drawing then replaces the border, decorations and padding, and the title is the first line
   * inside it. A box switched to a built-in style keeps the drawing here, so switching back never
   * loses it.
   */
  custom?: CustomFrame;
}

export interface BoxSpacingPx {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type BoxDecorationSpec =
  | { type: "cornerSquares"; sizePx: number; color: string }
  | { type: "doubleRule"; offsetPx: number; widthPx?: number; color?: string }
  | {
      type: "titleDoubleRule";
      ruleWidthPx?: number;
      ruleColor?: string;
      guideColor?: string;
    }
  | {
      type: "titleBand";
      heightPx?: number;
      backgroundColor?: string;
      /** 帯と本文の境に引く罫。TeX の見出し付き枠が持つ「帯の下の 1 本」。 */
      ruleWidthPx?: number;
      ruleColor?: string;
    }
  /**
   * 見出しを 2 つの欄 (タイトルと `subtitle`) に分ける。段組みの列と同じで、欄の幅の比・間隔・
   * 左右の順を自由に変えられる。`titleBand` と一緒に使う (帯の中を分割する)。
   */
  | {
      type: "titleSplit";
      /** サブタイトル欄が見出し幅に占める割合 (0〜1)。残りがタイトル欄。 */
      subtitleShare?: number;
      /** 2 つの欄のあいだの隙間。 */
      gapPx?: number;
      /** 左に置くほう。既定は `subtitleFirst`。 */
      order?: "subtitleFirst" | "titleFirst";
      subtitleBackgroundColor?: string;
      subtitleColor?: string;
      subtitleAlign?: "l" | "c" | "r";
    }
  /**
   * 枠の上辺に載せる見出しタブ (tcolorbox の `attach boxed title to top left` 相当)。
   * `titlePlate` と違って**地色で塗る**ので、タイトルの背景がそのまま見出しになる。
   */
  | {
      type: "titleTab";
      heightPx?: number;
      radiusPx?: number;
      offsetXPx?: number;
      paddingPx?: BoxSpacingPx;
      backgroundColor?: string;
    }
  | {
      type: "titlePlate";
      borderColor?: string;
      radiusPx?: number;
      paddingPx?: BoxSpacingPx;
    }
  | { type: "leftBar"; widthPx: number; color: string }
  | {
      type: "shadow";
      offsetXPx: number;
      offsetYPx: number;
      blurPx?: number;
      spreadPx?: number;
      color: string;
    }
  | { type: "horizontalRules"; widthPx?: number; color?: string }
  | {
      type: "notebookRules";
      baseBodyWidthPx?: number;
      frameLeftPx?: number;
      frameHeightPx?: number;
      frameStrokeOpacity?: number;
      lineColor?: string;
      lineGapPx?: number;
      lineWidthPx?: number;
      lineOffsetPx?: number;
      bindingColor?: string;
      bindingWidthPx?: number;
      bindingXPx?: number;
      bindingStrokeOpacity?: number;
      ringColor?: string;
      ringWidthPx?: number;
      ringHeightPx?: number;
      ringStrokePx?: number;
      ringGapPx?: number;
      ringTopPx?: number;
      ringCount?: number;
      ringLeftOverhangPx?: number;
      minHeightPx?: number;
    };

export interface AnswerDefinition {
  type: "math" | "text";
  expected: string;
}

/**
 * リスト項目の続きブロックが持つ文章。区切り線は持たないので空配列。
 *
 * 項目の中身を読む側 (検索・文字数・コピペ・AI 差分・行の計測) はこれを通す。`children` を
 * 直接触ると、区切り線を 1 つ足しただけで全経路が落ちる。
 */
export function listItemContinuationInlineNodes(block: ListItemContinuationNode): InlineNode[] {
  return block.type === "divider" ? [] : block.children;
}

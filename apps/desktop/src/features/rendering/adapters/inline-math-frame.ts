/**
 * 数式 1 つ分の DOM の**名前の唯一の出典** (クラス名と属性)。
 *
 * 同じ数式を描く面が 4 つある — 編集面の ProseMirror NodeView、静的レンダラ (PDF・印刷・viewer)、
 * React の `InlineMathPreview`、HTML 文字列の連結 — ので、クラス名・属性・入れ子をここに 1 つだけ
 * 置く。どれかが独自に組み立てると「編集中と印刷で見た目が違う」に直結する
 * (`inline-dom-parity.test.ts` / `inline-math-node-view.test.ts` がここを固定する)。
 *
 * 構造:
 *
 * ```html
 * <span class="inline-math-glue">
 *   <span class="inline-math-node …" data-sigma-doc-math-inline data-id data-tex title>
 *     <span class="math-preview math-preview-inline" data-empty="false">…MathLive の markup…</span>
 *   </span>
 * </span>
 * ```
 *
 * 一番外の `inline-math-glue` は行の折り返しのためだけにある (`INLINE_MATH_GLUE_CLASS_NAME`)。
 *
 * このファイルは**葉**にしておく: 無害化 (`math-markup.ts`) は SVG 書き出しの文字列
 * シリアライザや node 環境でも動く必要があり、そこから辿れる依存に MathLive/KaTeX を
 * 混ぜたくない。DOM を実際に組む側 (`innerHTML` を持つ側) は `inline-math-dom.ts`。
 */
import { readMathTextFormat } from "@/lib/math-text-format";

export const INLINE_MATH_FRAME_CLASS_NAME = "inline-math-node";
/**
 * 数式の外枠 (inline-block) を包む、`display: inline; white-space: nowrap` の span。
 *
 * Chromium は inline-block の直後を、続く字が「、」「。」「）」のような行頭禁則の字でも
 * 折り返してよい場所として扱う (U+2060 を挟んでも、段落に `line-break: strict` を掛けても
 * 変わらない)。inline-block の親が nowrap なら、直後で折り返さなくなる。続く字が普通の字なら
 * これまでどおり数式の直後で折り返せる。編集面・紙面 (PDF)・viewer がどれも同じ形で包むので、
 * 折り返す位置が揃う。
 */
export const INLINE_MATH_GLUE_CLASS_NAME = "inline-math-glue";

/**
 * 数式の前の改行の決まり。数式を描くどの面 (編集面・紙面 (PDF)・viewer・CLI の画像) もここだけを読む。
 *
 * Chromium は inline-block の前も、前の字が「（」「「」「[」のような行末禁則の字 (始めの括弧) でも折り返して
 * よい場所として扱う (CSS Text の「atomic inline の前後はいつでも折り返せる」)。数式だけが次の行へ行き、
 * 括弧が行末に残っていた。包み (`INLINE_MATH_GLUE_CLASS_NAME`) の先頭に U+2060 WORD JOINER を置くと、
 * 括弧と U+2060 の間は字どうしの規則 (始めの括弧の後では折り返さない) で決まり、U+2060 と外枠の間は
 * nowrap の中なので、括弧と数式がいっしょに次の行へ移る。
 *
 * U+2060 は前の字との間の折り返しも止めるので、前の字が始めの括弧のときだけ置く (いつも置くと、漢字の後の
 * 数式の前でも折り返さなくなり、既存の教材の改行が変わる)。
 */
export const INLINE_MATH_JOINER = "\u2060";

/** 行末に置かない字 (JIS X 4051 の始め括弧類と、ASCII・半角の始めの括弧)。 */
const LINE_END_PROHIBITED = new Set([..."（［｛〔〈《「『【〘〖〝‘“｟«([{｢"]);

/** 直前の本文がこの字で終わる数式は、その字といっしょに折り返す (`INLINE_MATH_JOINER`)。 */
export function inlineMathJoinsPrecedingText(precedingText: string | null | undefined): boolean {
  return Boolean(precedingText) && LINE_END_PROHIBITED.has(precedingText!.slice(-1));
}
/**
 * 編集面のノードビューだけが持つ印。静的レンダラの数式には付かない。
 *
 * 囲みランの採寸が「1 つの mark span が何個の文書ターゲットを代表しているか」を数えるのに使う
 * (`boxed-text-run-height.ts`)。React ノードビューだった頃に Tiptap が被せていた
 * `.react-renderer` が果たしていた役目。
 */
export const INLINE_MATH_NODE_VIEW_ATTRIBUTE = "data-inline-math-node-view";
export const INLINE_MATH_BODY_CLASS_NAME = "math-preview";

/** A height-only rule has zero advance; its editing hit area must not add width. */
export function isZeroWidthMathRule(tex: string): boolean {
  tex = readMathTextFormat(tex.trim()).tex;
  return /^\s*\\rule(?:\[[-+\d.]+(?:em|ex|pt|px|mm|cm|mu)?\])?\{\s*\+?0(?:\.0+)?(?:em|ex|pt|px|mm|cm|mu)?\s*\}\{[-+\d.]+(?:em|ex|pt|px|mm|cm|mu)?\}\s*$/.test(tex);
}

export interface InlineMathFrameStateOptions {
  className?: string;
  displayMode?: boolean;
  editing?: boolean;
  selected?: boolean;
  textSelected?: boolean;
}

export interface InlineMathFrameDataOptions {
  id?: string;
  tex: string;
  title?: string;
}

/** 外枠のクラス。状態 (選択・テキスト選択・編集中) はここに出る。 */
export function inlineMathNodeClassName({
  className,
  displayMode = false,
  editing = false,
  selected = false,
  textSelected = false,
}: InlineMathFrameStateOptions = {}): string {
  return [
    INLINE_MATH_FRAME_CLASS_NAME,
    displayMode ? "display-math-node" : "",
    selected ? "selected" : "",
    textSelected ? "text-selected" : "",
    editing ? "editing" : "",
    className,
  ].filter(Boolean).join(" ");
}

/** 外枠の属性。`data-tex` は貼り付けの読み戻し (`parseHTML`) が読む。 */
export function inlineMathNodeDataAttributes({ id, tex, title = tex }: InlineMathFrameDataOptions): Record<string, string> {
  return {
    "data-sigma-doc-math-inline": "",
    ...(id ? { "data-id": id } : {}),
    "data-tex": tex,
    ...(isZeroWidthMathRule(tex) ? { "data-zero-width-math-rule": "" } : {}),
    title,
  };
}

/** 中身 (MathLive の markup を載せる箱) のクラス。 */
export function inlineMathBodyClassName(displayMode = false, className?: string): string {
  return [
    INLINE_MATH_BODY_CLASS_NAME,
    displayMode ? "math-preview-display" : "math-preview-inline",
    className,
  ].filter(Boolean).join(" ");
}

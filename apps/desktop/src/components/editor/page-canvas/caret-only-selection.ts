import { AllSelection, TextSelection, type EditorState } from "@tiptap/pm/state";

import { getCaretSurfaces } from "../text-flow/caret-router";
import { resolveTextSelectionBlockId } from "../text-flow/text-selection-block";

/**
 * 編集面の選択が `matches` に合い、`selectedId` と同じ規則 (`TextFlowEditor` の `getSelectedTextBlockId`) で
 * 解いて `blockId` のブロックにあるか。
 *
 * フォーカスがある面があれば、その面だけで決める (選択を持ったままの他の面は見ない)。フォーカスが
 * リボンの入力欄や AI の入力欄へ移っても、カーソルを置いた事実は変わらないので、移った途端に
 * チップが浮かぶことはない。
 */
function someSelectionInBlock(canvas: HTMLElement | null, blockId: string | null, matches: (state: EditorState) => boolean): boolean {
  if (!canvas || !blockId) {
    return false;
  }
  const surfaces = getCaretSurfaces().filter(({ editor }) => canvas.contains(editor.view.dom));
  const focused = surfaces.find(({ editor }) => editor.view.hasFocus());
  return (focused ? [focused] : surfaces).some(({ editor: { state } }) => (
    matches(state) && resolveTextSelectionBlockId(state.doc, state.selection.from, state.selection.to) === blockId
  ));
}

/**
 * 選択中のブロック (`blockId`) の中に、文字のカーソルを置いただけか。
 *
 * `selectedId` は「どのブロックに今いるか」を表すので、カーソルを置いただけでもその段落の id が入る。
 * 画像・表・グラフを丸ごと選んだとき (ノードの選択) や、つまみで選んだブロックと見分けるため、
 * 編集面の ProseMirror の選択そのものを読む: 範囲もノードも持たない (`empty`) 選択のときだけ true。
 */
export function isCaretOnlyInBlock(canvas: HTMLElement | null, blockId: string | null): boolean {
  return someSelectionInBlock(canvas, blockId, ({ selection }) => selection.empty);
}

/** 文字でも空白でもない中身 (数式・改行) を、範囲の文字として数えるための印。 */
const INLINE_LEAF_MARK = "\uFFFC";

/**
 * 選択中のブロック (`blockId`) から、文を範囲で選んでいるか (選んでいる途中も含む)。
 *
 * 選んだのは文で、ブロックではない。書式のカードは選び終えてから出すので、ここで見分けないと、ドラッグの間だけ
 * ブロックのチップが見える。空白だけの範囲には書式のカードが出ないので、数えない。
 */
export function isTextRangeInBlock(canvas: HTMLElement | null, blockId: string | null): boolean {
  return someSelectionInBlock(canvas, blockId, ({ doc, selection }) => (
    (selection instanceof TextSelection || selection instanceof AllSelection)
    && doc.textBetween(selection.from, selection.to, "", INLINE_LEAF_MARK).trim() !== ""
  ));
}

/** `canvas` の本文の編集面のどれかに、いまフォーカスがあるか。 */
export function isCanvasSurfaceFocused(canvas: HTMLElement | null): boolean {
  return getCaretSurfaces().some(({ editor }) => editor.view.hasFocus() && canvas?.contains(editor.view.dom));
}

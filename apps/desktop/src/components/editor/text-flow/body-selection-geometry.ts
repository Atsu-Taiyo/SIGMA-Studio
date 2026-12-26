import type { Editor } from "@tiptap/core";

import { fragmentReplicasOf, getBoxFragmentSelectionPieces, visibleBoxRect } from "./box-fragment-selection";
import { getCaretSurface, getCaretSurfaceByViewDom } from "./caret-router";
import { getTextRunSpanPieces } from "./text-run-span";

export interface BodySelectionGeometry {
  /** 選択の先頭の面の範囲。コメントや AI の対象はここから決める。 */
  range: Range;
  /** 画面に見えている選択の矩形 (文書順)。 */
  rects: DOMRect[];
  /** 選択が終わる位置。測れなければ null。 */
  end: DOMRect | null;
}

interface SelectionPiece {
  editor: Editor | null;
  range: Range;
  /** 枠の続きの写し。同じ範囲は本文の面も持っている。 */
  mirror?: boolean;
}

/**
 * 本文の選択が画面のどこにあるか。
 *
 * ブラウザの選択は焦点のある 1 つの面の分しか持たない。焦点は押し始めた面に残るので、そこから
 * 位置を決めると、同じ範囲でも選び始める向きでカードの出る所と対象が変わる。面をまたぐ選択は
 * 全体から決める。
 */
export function readBodySelectionGeometry(canvas: HTMLElement, native: Range | null): BodySelectionGeometry | null {
  const pieces = selectionPieces(canvas, native);
  const range = (pieces.find((piece) => piece.range.toString().trim().length > 0) ?? pieces[0])?.range;
  if (!range) return null;
  const measured = pieces.flatMap(({ editor, range: piece }, index) => {
    const isVisible = visibilityTest(editor);
    // 間に挟まれた面は外形だけでよい。長い教材の全選択で、行ごとの矩形を数えない。
    const inner = index > 0 && index < pieces.length - 1;
    const rects = inner ? [piece.getBoundingClientRect()] : Array.from(piece.getClientRects());
    const end = rangeEndRect(piece);
    return [{ rects: rects.filter(isVisible), end: end && isVisible(end) ? end : null }];
  });
  return {
    range,
    rects: measured.flatMap(({ rects }) => rects),
    end: lastEnd(measured.filter((_, index) => !pieces[index].mirror)) ?? lastEnd(measured),
  };
}

/** 最後の範囲の終わり。切り抜かれて見えなければ null で、そのときは写しの面から読む。 */
function lastEnd(measured: ReadonlyArray<{ end: DOMRect | null }>): DOMRect | null {
  return measured.at(-1)?.end ?? null;
}

function selectionPieces(canvas: HTMLElement, native: Range | null): SelectionPiece[] {
  const span = getTextRunSpanPieces(canvas);
  if (span.length > 0) return span.flatMap(withMirrors);
  const fragments = getBoxFragmentSelectionPieces().filter(({ editor }) => canvas.contains(editor.view.dom));
  if (fragments.length > 0) {
    return fragments.map((piece) => ({ ...piece, mirror: getCaretSurface(piece.editor)?.surface.kind === "fragmentReplica" }));
  }
  if (!native) return [];
  const container = native.commonAncestorContainer;
  const element = container instanceof Element ? container : container.parentElement;
  const dom = element?.closest(".ProseMirror");
  const editor = dom ? getCaretSurfaceByViewDom(dom)?.editor ?? null : null;
  return editor ? withMirrors({ editor, range: native }) : [{ editor, range: native }];
}

/** ページをまたぐ枠の続きは、正本では切り抜かれている。写しの面の範囲を足す。 */
function withMirrors(piece: { editor: Editor; range: Range }): SelectionPiece[] {
  const surface = getCaretSurface(piece.editor);
  const replicas = surface ? fragmentReplicasOf(surface) : [];
  const mirrors = replicas.flatMap(({ editor }): SelectionPiece[] => {
    const { from, to, empty } = editor.state.selection;
    if (empty || !editor.view.dom.hasAttribute("data-selection-mirror")) return [];
    try {
      const start = editor.view.domAtPos(from);
      const end = editor.view.domAtPos(to);
      const range = editor.view.dom.ownerDocument.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      return [{ editor, range, mirror: true }];
    } catch {
      return [];
    }
  });
  // 本文の面の範囲は写しの分も含む。対象を決める先頭と、終わりの位置は本文の面を先に見る。
  return [piece, ...mirrors];
}

/** 切り抜かれて見えない部分の矩形を外す。 */
function visibilityTest(editor: Editor | null): (rect: DOMRect) => boolean {
  const surface = editor ? getCaretSurface(editor) : null;
  if (!editor || !surface) return () => true;
  if (surface.surface.kind === "fragmentReplica" && surface.surface.blockId) {
    const visible = visibleBoxRect(surface, surface.surface.blockId);
    return (rect) => !visible || overlapsVertically(rect, visible);
  }
  const hidden = Array.from(editor.view.dom.querySelectorAll<HTMLElement>("[data-box-fragment-source-id]")).flatMap((source) => {
    const visible = visibleBoxRect(surface, source.dataset.boxFragmentSourceId!);
    const full = source.getBoundingClientRect();
    return visible && visible.bottom < full.bottom - 1
      ? [{ top: visible.bottom, bottom: full.bottom, left: full.left, right: full.right }]
      : [];
  });
  return (rect) => !hidden.some((area) => (
    centerY(rect) > area.top && centerY(rect) < area.bottom && rect.left >= area.left - 1 && rect.right <= area.right + 1
  ));
}

function overlapsVertically(rect: DOMRect, area: { top: number; bottom: number }): boolean {
  return centerY(rect) >= area.top && centerY(rect) <= area.bottom;
}

function centerY(rect: DOMRect): number {
  return (rect.top + rect.bottom) / 2;
}

/** 範囲の終わりに置いたカーソルの矩形。要素の境目で終わる範囲などで測れなければ null。 */
function rangeEndRect(range: Range): DOMRect | null {
  const end = range.cloneRange();
  end.collapse(false);
  return Array.from(end.getClientRects()).findLast((rect) => rect.height > 0) ?? null;
}

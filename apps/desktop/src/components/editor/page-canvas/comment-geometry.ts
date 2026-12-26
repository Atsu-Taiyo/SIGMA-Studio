import { type SigmaCommentAnchor,type SigmaCommentThread } from "@/features/document";

import { shownClientRects } from "./layout-snapshot";
import { isUndrawnElement } from "./undrawn-blocks";
import { firstVisibleElement, scrollToShownElement, sourceElements } from "./visible-block-pieces";

export function getMathTexFromRange(range: Range): string[] {
  const fragment = range.cloneContents();
  const values = Array.from(fragment.querySelectorAll<HTMLElement>("[data-sigma-doc-math-inline], .inline-math-node"))
    .map((element) => element.getAttribute("data-tex") ?? "")
    .filter(Boolean);
  return Array.from(new Set(values));
}

function blockSelector(blockId: string): string {
  return `#${CSS.escape(blockId)}, [data-sigma-doc-id="${CSS.escape(blockId)}"]`;
}

/** The block in the main flow; a split block's continuation shares its id but comes later. */
export function findBlockElement(root: HTMLElement, blockId: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(blockSelector(blockId));
}

/**
 * `findBlockElement` for many blocks of a flow that does not change in between. A selector list has no fast path in
 * Chromium, so each `querySelector` walks the whole flow: once per figure, that was the largest part of opening a
 * material with 2,200 figures. This walks it once, on the first lookup, and keeps the first element in document order
 * for each id, as `querySelector` returns.
 */
export function blockElementFinder(root: HTMLElement): (blockId: string) => HTMLElement | null {
  let blocks: Map<string, HTMLElement> | undefined;
  return (blockId) => {
    if (!blocks) {
      blocks = new Map();
      for (const element of root.querySelectorAll<HTMLElement>("[id], [data-sigma-doc-id]")) {
        for (const id of [element.id, element.getAttribute("data-sigma-doc-id")]) {
          if (id && !blocks.has(id)) blocks.set(id, element);
        }
      }
    }
    return blocks.get(blockId) ?? null;
  };
}

export function measureCommentThreadTop(canvas: HTMLElement, thread: SigmaCommentThread, zoom: number): number | null {
  const threadElement = findCommentThreadElement(canvas, thread.id);
  if (threadElement) {
    return measureElementTopInCanvas(canvas, threadElement, zoom);
  }
  return measureCommentAnchorTop(canvas, thread.anchor, zoom);
}

export function measureCommentAnchorTop(canvas: HTMLElement, anchor: SigmaCommentAnchor, zoom: number): number | null {
  if (anchor.type === "textRange") {
    return measureElementTopInCanvas(canvas, findBlockElement(canvas, anchor.start.blockId), zoom);
  }

  if (anchor.type === "inlineMath") {
    const mathElement = canvas.querySelector<HTMLElement>(
      `.inline-math-node[data-id="${CSS.escape(anchor.mathInlineId)}"]`,
    );
    return measureElementTopInCanvas(canvas, mathElement ?? findBlockElement(canvas, anchor.blockId), zoom);
  }

  if (anchor.type === "block") {
    return measureElementTopInCanvas(canvas, findBlockElement(canvas, anchor.blockId), zoom);
  }

  if (anchor.type === "overlayShape") {
    const shapeElement = anchor.shapeIds
      .map((shapeId) => findOverlayShapeElement(canvas, shapeId))
      .find((element): element is HTMLElement => Boolean(element)) ?? null;
    return measureElementTopInCanvas(canvas, shapeElement, zoom);
  }

  if (anchor.type === "overlayMath" && anchor.shapeId) {
    return measureElementTopInCanvas(canvas, findOverlayShapeElement(canvas, anchor.shapeId), zoom);
  }

  return null;
}

export function findCommentThreadElement(canvas: HTMLElement, threadId: string): HTMLElement | null {
  return sourceElements(canvas, commentThreadSelector(threadId))[0] ?? null;
}

function commentThreadSelector(threadId: string): string {
  const escaped = CSS.escape(threadId);
  return `[data-comment-thread-id="${escaped}"], [data-comment-thread-ids~="${escaped}"]`;
}

/**
 * コメントの印が見えている矩形 (画面座標) を、スレッドごとに。ページ・段をまたぐ印は帯ごとに分かれる。
 * スクロールの間は毎フレーム測るので、本文をスレッドの数だけ引き直さず、1回だけ辿る。
 */
export function commentMarkRects(canvas: HTMLElement): ReadonlyMap<string, DOMRect[]> {
  const marks = new Map<string, DOMRect[]>();
  for (const element of sourceElements(canvas, "[data-comment-thread-id], [data-comment-thread-ids]")) {
    const { commentThreadId = "", commentThreadIds = "" } = element.dataset;
    const rects = shownClientRects(element);
    for (const threadId of new Set([commentThreadId, ...commentThreadIds.split(" ")])) {
      if (threadId) marks.set(threadId, (marks.get(threadId) ?? []).concat(rects));
    }
  }
  return marks;
}

/** コメントの印の始まりを、本文の窓の中ほどへ送る。見えている印の要素を返す。 */
export function scrollToCommentMark(scroller: HTMLElement, threadId: string): HTMLElement | null {
  const source = findCommentThreadElement(scroller, threadId);
  if (!source) return null;
  scrollToShownElement(source);
  return firstVisibleElement(scroller, commentThreadSelector(threadId));
}

export function findOverlayShapeElement(canvas: HTMLElement, shapeId: string): HTMLElement | null {
  return canvas.querySelector<HTMLElement>(`[data-overlay-shape-id="${CSS.escape(shapeId)}"]`);
}

export function measureElementTopInCanvas(canvas: HTMLElement, element: HTMLElement | null, zoom: number): number | null {
  if (!element) {
    return null;
  }
  const zoomScale = Math.max(0.01, zoom / 100);
  const canvasRect = canvas.getBoundingClientRect();
  const top = drawnTopOf(element);
  return top === null ? null : Math.max(0, (top - canvasRect.top) / zoomScale);
}

const isUndrawn = (element: Element) => isUndrawnElement(element, element.getBoundingClientRect());

/**
 * 要素の上端 (画面座標)。描かれていない要素 (畳んだブロックとその中: `undrawn-blocks.ts`) の 0 の矩形は読まず、
 * 畳んだ一番外の要素があった位置を使う: 後ろで最初に描かれている兄弟の上端 (「適用後だけ」ならカードの先頭)、
 * 無ければ前で最後に描かれている兄弟の下端。どちらも無ければ null。
 */
function drawnTopOf(element: HTMLElement): number | null {
  if (!isUndrawn(element)) {
    return shownClientRects(element)[0].top;
  }
  let folded: Element = element;
  while (folded.parentElement && isUndrawn(folded.parentElement)) {
    folded = folded.parentElement;
  }
  for (let sibling = folded.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
    if (!isUndrawn(sibling)) {
      return sibling.getBoundingClientRect().top;
    }
  }
  for (let sibling = folded.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
    if (!isUndrawn(sibling)) {
      return sibling.getBoundingClientRect().bottom;
    }
  }
  return null;
}

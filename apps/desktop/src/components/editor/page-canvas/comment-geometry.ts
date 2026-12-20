import { type SigmaCommentAnchor,type SigmaCommentThread } from "@/features/document";

import { shownClientTop } from "./layout-snapshot";
import { isUndrawnElement } from "./undrawn-blocks";
import { firstVisibleElement } from "./visible-block-pieces";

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

/** The copy the reader sees: the source, or the continuation once the source is clipped past it. */
export function findVisibleBlockElement(root: HTMLElement, blockId: string): HTMLElement | null {
  return firstVisibleElement(root, blockSelector(blockId));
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
  const escaped = CSS.escape(threadId);
  return canvas.querySelector<HTMLElement>(
    `[data-comment-thread-id="${escaped}"], [data-comment-thread-ids~="${escaped}"]`,
  );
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
    return shownClientTop(element, element.getBoundingClientRect().top);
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

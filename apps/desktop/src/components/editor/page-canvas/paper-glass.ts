/** It stands right after what it lies over: the box around the paper, or a board. */
function glassAfter(paper: Element | null) {
  const next = paper?.nextElementSibling;
  return next instanceof HTMLElement && next.matches(".page-glass, .whiteboard-glass") ? next : undefined;
}

/**
 * The glass over the paper or the board (`.page-glass` in `page-and-selection.css`): a box with the places of `canvas`, for
 * what a hand moves over it. In the paper itself nothing may have a surface of its own at rest.
 */
export function glassOver(canvas: HTMLElement): HTMLElement {
  return glassAfter(canvas) ?? glassAfter(canvas.closest(".page-stack"))?.querySelector<HTMLElement>(":scope > div") ?? canvas;
}

/** What is scaled and moved as one: the box around the paper, or a board, with the glass over it. */
export function withGlass(paper: HTMLElement): HTMLElement[] {
  const glass = glassAfter(paper);
  return glass ? [paper, glass] : [paper];
}

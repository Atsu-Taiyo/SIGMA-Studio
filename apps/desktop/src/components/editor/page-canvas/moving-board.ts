/** How long after its last step a board has come to rest. */
const REST_MS = 160;
const resting = new WeakMap<Element, number>();

/** The board in `viewport` takes a step, by a wheel or a mouse. It is a picture of its own until it rests (`data-moving` in `page-and-selection.css`). */
export function stepBoard(viewport: HTMLElement | null) {
  const board = viewport?.querySelector(":scope > .whiteboard-canvas");
  if (!board) return;
  window.clearTimeout(resting.get(board));
  board.setAttribute("data-moving", "");
  resting.set(board, window.setTimeout(() => board.removeAttribute("data-moving"), REST_MS));
}

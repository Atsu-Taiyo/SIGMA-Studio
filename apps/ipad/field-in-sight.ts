/**
 * The keyboard of the screen makes the page lower, and the page itself does not move for it (`App.swift`). A field low in a dialog
 * or a list may be below what is still seen of that: it is brought back. The paper sees to its own text (`use-text-boxes.ts`).
 * It is what scrolls around the field that is watched, and not the window: a height in `dvh` follows the window some frames later.
 */
const around = new ResizeObserver(() => document.activeElement?.scrollIntoView({ block: "nearest" }));
window.addEventListener("focusout", () => around.disconnect());
window.addEventListener("focusin", ({ target }) => {
  if (!(target instanceof Element) || !target.matches("input, textarea, math-field, [contenteditable=true]") || target.closest(".editor-canvas")) return;
  for (let part = target.parentElement; part; part = part.parentElement) if (getComputedStyle(part).overflowY !== "visible") around.observe(part);
});

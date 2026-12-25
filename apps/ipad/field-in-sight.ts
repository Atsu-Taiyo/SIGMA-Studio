/**
 * The keyboard of the screen makes the page lower, and the page itself does not move for it (`App.swift`). A field low in a dialog
 * or a list may be below what is still seen of that: it is brought back. The paper sees to its own text (`use-text-boxes.ts`).
 */
window.addEventListener("resize", () => requestAnimationFrame(() => {
  const field = document.activeElement;
  if (field?.matches("input, textarea, math-field, [contenteditable=true]") && !field.closest(".editor-canvas")) field.scrollIntoView({ block: "nearest" });
}));

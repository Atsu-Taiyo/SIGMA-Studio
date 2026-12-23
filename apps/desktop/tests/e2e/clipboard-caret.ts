import { expect, type Locator, type Page } from "@playwright/test";

/** Leave overlay mode, then place a real DOM caret after the destination's text. */
export async function placeClipboardCaret(page: Page, block: Locator): Promise<void> {
  await block.scrollIntoViewIfNeeded();
  // The middle of a wrapped paragraph can be a gap between lines over a shape.
  // Aim near the start of the first text run, away from the selection toolbar.
  const point = await block.evaluate(element => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent?.search(/\S/) ?? -1;
      if (start < 0 || node.parentElement?.closest("[contenteditable=false]")) continue;
      range.setStart(node, start);
      range.setEnd(node, start + 1);
      const rect = range.getBoundingClientRect();
      if (rect.width && rect.height) return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
    // Empty and formula-only destinations have no editable text run.
    const box = element.getBoundingClientRect();
    return { x: box.left + 6, y: box.top + box.height / 2 };
  });
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => block.evaluate(element =>
    element.closest(".ProseMirror") === document.activeElement,
  )).toBe(true);
  await block.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

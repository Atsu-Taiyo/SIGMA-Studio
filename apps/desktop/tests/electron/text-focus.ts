import { expect, type Page } from "@playwright/test";

/**
 * Before typing into the text right after a click on it that left the figures: it has its focus two frames
 * after the click (`focusUnderlyingEditorAtPoint`), and a key pressed before that is lost.
 */
export async function expectTextTakesKeys(page: Page, blockId: string): Promise<void> {
  await expect.poll(() => page.evaluate((id) => {
    const focused = document.activeElement;
    return focused?.getAttribute("contenteditable") === "true" && !!focused.querySelector(`[data-sigma-doc-id="${id}"]`);
  }, blockId), { message: "the text has its focus" }).toBe(true);
}

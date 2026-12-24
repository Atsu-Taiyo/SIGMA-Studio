import { expect, type Page } from "@playwright/test";
import { settled } from "./notebook";

/** The island with the format of the text which is written, beside that text (`notebook/TextIsland.tsx`). */
export const island = (page: Page) => page.locator(".notebook-actions[data-text]");

/** What is selected in the text which has the caret, or null when none has it. */
export const selected = (page: Page) => page.evaluate(() => document.activeElement?.closest("[contenteditable=true]") ? getSelection()!.toString() : null);
export const select = async (page: Page, letters: number) => { for (let i = 0; i < letters; i++) await page.keyboard.press("Shift+ArrowLeft"); };

/** The input method begins to convert at the caret. */
export const convert = (page: Page) => page.evaluate(() => {
  const field = document.activeElement!, say = (type: string, data: string) => field.dispatchEvent(new CompositionEvent(type, { data, bubbles: true }));
  say("compositionstart", "");
  document.execCommand("insertText", false, "へん");
  say("compositionupdate", "へん");
  const { startContainer, startOffset } = window.getSelection()!.getRangeAt(0);
  Object.assign(window, { converted: { field, text: startContainer, from: startOffset - 2 } });
});
/** The conversion ends: where it was, at the caret, or as the iPad does it by the source of WebKit (`Editor::setComposition`). */
export type End = "there" | "at the caret" | "selected again";
export const end = (page: Page, how: End) => page.evaluate(how => {
  const { field, text, from } = (window as any).converted as { field: Element; text: Text; from: number }, selection = window.getSelection()!;
  if (how === "selected again") {
    // The text which was converted is selected and written once more. When it has left the page, nothing is selected.
    if (!text.isConnected) { selection.removeAllRanges(); return; }
    // On the iPad the selection is there when the text gets the focus back.
    (field as HTMLElement).focus();
    selection.setBaseAndExtent(text, from, text, from + 2);
    document.execCommand("insertText", false, "へん");
  }
  (how === "there" ? field : document.activeElement!).dispatchEvent(new CompositionEvent("compositionend", { data: "へん", bubbles: true }));
}, how);

const whole = new WeakMap<Page, { width: number; height: number }>();
/**
 * The keyboard of the iPad, which WebKit in the test does not have. The app makes the page lower for it (`App.swift`). `over`: as in
 * a browser it lies over the page, and the part which is seen ends above it. That one is drawn, so that a picture shows it. 0 puts
 * it away.
 */
export async function keyboard(page: Page, height: number, over = false) {
  if (!over) {
    const size = whole.get(page) ?? page.viewportSize()!;
    whole.set(page, size);
    await page.setViewportSize({ ...size, height: size.height - height });
  } else await page.evaluate(height => {
    document.getElementById("test-keyboard")?.remove();
    if (height) {
      const drawn = document.createElement("div");
      drawn.id = "test-keyboard";
      drawn.style.cssText = `position:fixed;left:0;right:0;bottom:0;height:${height}px;background:#d1d3d9;z-index:99999;pointer-events:none`;
      document.body.append(drawn);
    }
    Object.defineProperty(visualViewport!, "height", { value: innerHeight - height, configurable: true });
    visualViewport!.dispatchEvent(new Event("resize"));
  }, height);
  await settled(page);
}

declare global { interface Window { keyboardLost?: string[] } }
/** From now on it is noted when nothing which can be written in has the focus: the keyboard of the iPad would go away. */
export const watchKeyboard = (page: Page) => page.evaluate(() => {
  const lost: string[] = window.keyboardLost = [];
  const writable = (at: Element | null) => !!at?.closest("[contenteditable=true], input, textarea, math-field");
  window.addEventListener("focusout", e => {
    if (writable(e.relatedTarget as Element | null)) return;
    // What takes the focus in the same step keeps the keyboard.
    queueMicrotask(() => { if (!writable(document.activeElement)) lost.push(`${(e.target as Element).className} let go`); });
  }, true);
});
export const expectKeyboard = async (page: Page) => expect(await page.evaluate(() => window.keyboardLost)).toEqual([]);

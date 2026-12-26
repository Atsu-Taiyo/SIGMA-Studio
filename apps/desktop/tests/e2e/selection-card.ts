import { expect, type Page } from "@playwright/test";

/**
 * 選んだ文字のカード (`.selection-action-popover`) が、今の選択のすぐ下に出るまで待つ。
 *
 * カードは選択が落ち着いてから変わる。選び直した直後は、前に選んだ文字や段落のカードがまだ見えていて、
 * そのボタンを押すと、前の所への操作になる。人は選んだ文字の下に出たカードを押すので、同じように待つ。
 */
export async function waitForSelectionCard(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => {
    const card = document.querySelector('.selection-action-popover:has([data-reference-kind="textSelection"])')
      ?.getBoundingClientRect();
    const selection = window.getSelection();
    if (!card || !selection?.rangeCount) return null;
    const text = selection.getRangeAt(0).getBoundingClientRect();
    const gap = card.top - text.bottom;
    const center = (card.left + card.right) / 2;
    return gap >= 0 && gap < 24 && center > text.left && center < text.right;
  })).toBe(true);
}

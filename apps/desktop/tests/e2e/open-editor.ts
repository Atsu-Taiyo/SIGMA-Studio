import { expect, type Page } from "@playwright/test";

/** この間ブロックも図形も動かなければ、組み終わったとみなす。改ページは文字の幅が決まった後にもう一度動く。 */
const STEADY_MS = 300;

/**
 * 教材を開き、紙面を操作できるところまで待つ。
 *
 * 起動画面は教材の用意ができた後も紙面を覆い、その間の `page.mouse` はそこへ吸われる。本文は書体が届くと
 * 行の高さが変わり、改ページごと動く。どちらも終わるまでの時間は機械の速さで変わるので、秒数ではなく終わりを待つ。
 */
export async function openEditor(page: Page, path = "/"): Promise<void> {
  await page.goto(path);
  await expect(page.locator(".startup-splash")).toHaveCount(0);
  await waitForSteadyLayout(page);
}

/** 本文が出て、ブロックと図形の位置と大きさが動かなくなるまで待つ。 */
export async function waitForSteadyLayout(page: Page): Promise<void> {
  await expect(page.locator(".page-flow [data-sigma-doc-id]").first()).toBeVisible();
  await page.evaluate(async (steadyMs) => {
    const read = () => Array.from(document.querySelectorAll(".page-flow [data-sigma-doc-id], [data-overlay-shape-id]"), (element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return [left, top, width, height].map(Math.round).join();
    }).join(";");
    await document.fonts.ready;
    let layout = read();
    let steadySince = performance.now();
    while (performance.now() - steadySince < steadyMs) {
      await new Promise(requestAnimationFrame);
      const next = read();
      if (next === layout) continue;
      layout = next;
      steadySince = performance.now();
    }
  }, STEADY_MS);
}

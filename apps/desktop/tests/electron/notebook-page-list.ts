import { expect, type Page } from "@playwright/test";
import { PAGE_NAVIGATOR_SCROLL_PADDING_PX } from "@/components/editor/editor-shell/constants";

/**
 * 手書きツールを開いた画面で、ページの一覧からそのページへ移り、紙が着くまで待つ。
 *
 * 紙はなめらかに動く。押した直後の表示は「2 / 2」だが、動いている間はもう一度「1 / 2」になる (Mac で約 0.25 秒)。
 * 表示だけを見て次へ進むと、「削除」がその間に入り、選んだページでなく前のページを消す (2026-12-24 CI の Linux)。
 * 着く場所は決まっている: ページの上の端が、見えている範囲の上の端の少し下。紙の端まで来たら、そこまで。
 */
export async function turnToPage(page: Page, number: number) {
  const count = page.locator(".notebook-count");
  await count.click();
  await page.locator('.notebook-pop[data-menu="pages"]').getByRole("button", { name: `${number} ページ`, exact: true }).click();
  await expect.poll(() => page.evaluate(([index, padding]) => {
    const scroller = document.querySelector(".editor-canvas")!;
    const sheet = scroller.querySelectorAll(".a4-page-sheet")[index]!.getBoundingClientRect();
    const to = scroller.scrollTop + sheet.top - scroller.getBoundingClientRect().top - padding;
    return Math.abs(Math.min(Math.max(0, to), scroller.scrollHeight - scroller.clientHeight) - scroller.scrollTop);
  }, [number - 1, PAGE_NAVIGATOR_SCROLL_PADDING_PX] as const), { message: `${number}ページ目に着く` }).toBeLessThanOrEqual(1);
  await expect(count).toHaveText(new RegExp(`^${number} /`));
}

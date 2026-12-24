import { expect, type Page } from "@playwright/test";
import { PAGE_NAVIGATOR_SCROLL_PADDING_PX } from "@/components/editor/editor-shell/constants";

const count = (page: Page) => page.locator(".notebook-count");

/** 手書きツールを開いた画面の、紙の左のページの一覧にある、そのページ。一覧は、閉じていれば開く。 */
async function listed(page: Page, number: number) {
  if (await count(page).getAttribute("aria-expanded") !== "true") await count(page).click();
  return page.locator(".notebook-side[data-open]").getByRole("button", { name: `${number} ページ`, exact: true });
}

/** 一覧のページのメニューから選ぶ。ページを言わなければ、いま見ているページ。`byKeys`: マウスでなく、キーボードだけで。 */
export async function onPage(page: Page, name: string, { number, byKeys }: { number?: number; byKeys?: boolean } = {}) {
  const cell = await listed(page, number ?? parseInt(await count(page).innerText())), item = page.getByRole("menuitem", { name, exact: true });
  if (!byKeys) { await cell.click({ button: "right" }); await item.click(); return; }
  // メニューを開くキー (Mac の Control+Return も、画面にはこのキーで届く) は、焦点のあるページに効く。滑り出ている途中の一覧では、
  // ページがまだ画面の外にある。
  await cell.focus();
  await expect(cell).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("ContextMenu");
  await expect(item).toBeVisible();
  // 焦点がメニューに移る前の矢印は、どこにも効かない。移った後も、効き目は次のタイマーまで遅れる (Radix)。1つ動いたのを見てから、次を押す。
  const at = () => page.evaluate(() => document.activeElement?.textContent), menu = await page.getByRole("menu").elementHandle();
  await expect.poll(() => menu!.evaluate(element => element.contains(document.activeElement))).toBe(true);
  for (let i = await page.getByRole("menuitem").count(); i > 0 && await at() !== name; i--) {
    const before = await at();
    await page.keyboard.press("ArrowDown");
    await expect.poll(at).not.toBe(before);
  }
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
}

/** 一覧のページを引いて、次のページの後ろへ動かす。 */
export async function pullBehindNext(page: Page, number: number) {
  const from = await (await listed(page, number)).boundingBox(), to = await (await listed(page, number + 1)).boundingBox();
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(to!.x + to!.width * 0.8, to!.y + to!.height / 2, { steps: 8 });
  await page.mouse.up();
}

/**
 * ページの一覧からそのページへ移り、紙が着くまで待つ。
 *
 * 紙はなめらかに動く。押した直後の表示は「2 / 2」だが、動いている間はもう一度「1 / 2」になる (Mac で約 0.25 秒)。
 * 表示だけを見て次へ進むと、「削除」がその間に入り、選んだページでなく前のページを消す (2026-12-24 CI の Linux)。
 * 着く場所は決まっている: ページの上の端が、見えている範囲の上の端の少し下。紙の端まで来たら、そこまで。
 */
export async function turnToPage(page: Page, number: number) {
  await (await listed(page, number)).click();
  await expect.poll(() => page.evaluate(([index, padding]) => {
    const scroller = document.querySelector(".editor-canvas")!;
    const sheet = scroller.querySelectorAll(".a4-page-sheet")[index]!.getBoundingClientRect();
    const to = scroller.scrollTop + sheet.top - scroller.getBoundingClientRect().top - padding;
    return Math.abs(Math.min(Math.max(0, to), scroller.scrollHeight - scroller.clientHeight) - scroller.scrollTop);
  }, [number - 1, PAGE_NAVIGATOR_SCROLL_PADDING_PX] as const), { message: `${number}ページ目に着く` }).toBeLessThanOrEqual(1);
  await expect(count(page)).toHaveText(new RegExp(`^${number} /`));
}

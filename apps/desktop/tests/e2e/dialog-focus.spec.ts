import { expect, test, type Locator, type Page } from "@playwright/test";

import { sampleDocument } from "@/lib/sample-document";

import { installDesktopRuntimeMock } from "./desktop-runtime-mock";

/**
 * メニューから開くダイアログ: メニュー・項目・ダイアログの名前。
 * AI設定は `design-system-dialogs.spec.ts`、PDFプレビューは `print-preview-dialogs.spec.ts` で見る。
 */
const MENU_DIALOGS = [
  ["ファイル", "テキストから取り込む", "テキストから取り込む"],
  ["挿入", "実験装置", "素材"],
  ["挿入", "構造式", "化学構造式を挿入"],
  ["設定", "ショートカット設定", "ショートカット設定"],
  ["設定", "数式コマンド確認", "数式コマンド確認"],
  ["設定", "TeX・TikZ環境設定", "TeX環境設定"],
  ["設定", "ページ設定", "ページ設定"],
  ["設定", "アプリ設定", "設定"],
  ["設定", "拡張機能", "拡張機能"],
] as const;

/** 面のいちばん後ろに置く、Tab では止まらない部品。どれも大きさを持っている。`stop` は、その手前で止まる部品。 */
const UNREACHABLE_ENDS = [
  { name: "見えない部品", html: '<button type="button">保存</button><button type="button" style="visibility: hidden">高さ</button>', stop: "保存" },
  { name: "使えないまとまりの中", html: '<button type="button">保存</button><fieldset disabled><button type="button">高さ</button></fieldset>', stop: "保存" },
  { name: "閉じた詳細の中", html: "<details><summary>詳細</summary><button type=\"button\">高さ</button></details>", stop: "詳細" },
  { name: "選んでいないラジオ", html: '<input type="radio" name="e2e-end" aria-label="全部" checked><input type="radio" name="e2e-end" aria-label="一部">', stop: "全部" },
] as const;

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await installDesktopRuntimeMock(page, sampleDocument);
  await page.goto("/");
  await expect(page.locator(".startup-splash")).toBeHidden();
});

for (const [menu, item, name] of MENU_DIALOGS) {
  test(`「${name}」の両端で、Tab と Shift+Tab が面の中へ折り返す`, async ({ page }) => {
    const dialog = await openFromMenu(page, menu, item, name);
    const { first, last } = await shiftTabPastTheTop(page, dialog);
    await page.keyboard.press("Tab");
    expect(await focusedStop(dialog)).toMatchObject({ stop: first });
    await page.keyboard.press("Shift+Tab");
    expect(await focusedStop(dialog)).toMatchObject({ stop: last });
  });
}

for (const { name, html, stop } of UNREACHABLE_ENDS) {
  test(`面の最後が${name}でも、Tab は面の外へ抜けない`, async ({ page }) => {
    const dialog = await openFromMenu(page, "設定", "ページ設定", "ページ設定");
    await dialog.evaluate((element, end) => element.insertAdjacentHTML("beforeend", end), html);
    const first = dialog.locator("button:visible").first();
    await first.focus();
    await page.keyboard.press("Shift+Tab");
    expect(await focusedName(page)).toBe(stop);
    await page.keyboard.press("Tab");
    await expect(first).toBeFocused();
  });
}

async function openFromMenu(page: Page, menu: string, item: string, name: string): Promise<Locator> {
  await page.getByRole("button", { name: menu, exact: true }).click();
  await page.getByRole("menuitem", { name: item }).click();
  const dialog = page.getByRole("dialog", { name, exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(":focus")).toHaveCount(1);
  return dialog;
}

/**
 * 先頭の部品から最後の部品へ折り返すまで Shift+Tab を押し、その2つを返す。部品が300を超える面もあるので、
 * 1周はしない。1回でも焦点が面の外へ出たら落とす。
 */
async function shiftTabPastTheTop(page: Page, dialog: Locator): Promise<{ first: number; last: number }> {
  let first = (await focusedStop(dialog)).stop;
  for (let press = 1; press <= 60; press += 1) {
    await page.keyboard.press("Shift+Tab");
    const { stop, wrapped, name } = await focusedStop(dialog);
    expect(stop, `Shift+Tab の${press}回目で、焦点が面の外 (${name}) へ出た`).not.toBe(OUTSIDE);
    if (wrapped) return { first, last: stop };
    first = stop;
  }
  throw new Error("Shift+Tab を60回押しても折り返さない");
}

const OUTSIDE = -1;

/** 焦点のある部品の番号と、前に見た部品より DOM の後ろ (か同じ部品) にあるか。 */
function focusedStop(dialog: Locator): Promise<{ stop: number; wrapped: boolean; name: string }> {
  return dialog.evaluate((element, outside) => {
    const active = document.activeElement ?? document.body;
    const stops = ((window as Window & { e2eTabStops?: Element[] }).e2eTabStops ??= []);
    const previous = stops.at(-1);
    const wrapped = previous !== undefined && (previous === active || (previous.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
    const name = `${active.tagName} ${active.getAttribute("aria-label") ?? active.textContent?.trim().slice(0, 24) ?? ""}`;
    if (!(element.closest("[data-modal-backdrop]") ?? element).contains(active)) return { stop: outside, wrapped, name };
    if (!stops.includes(active)) stops.push(active);
    return { stop: stops.indexOf(active), wrapped, name };
  }, OUTSIDE);
}

function focusedName(page: Page): Promise<string> {
  return page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim() ?? "");
}

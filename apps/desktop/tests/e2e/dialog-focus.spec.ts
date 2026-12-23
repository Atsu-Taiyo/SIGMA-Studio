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
  test(`「${name}」は、Tab でも Shift+Tab でも面の中だけを1周する`, async ({ page }) => {
    const dialog = await openFromMenu(page, menu, item, name);
    const forward = await tabAround(page, dialog, "Tab");
    const backward = await tabAround(page, dialog, "Shift+Tab");
    expect([...backward].sort()).toEqual([...forward].sort());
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

/** 同じ部品へ戻るまで `key` を押し、止まった部品を順に返す。1回でも面の外へ出たら落とす。 */
async function tabAround(page: Page, dialog: Locator, key: "Tab" | "Shift+Tab"): Promise<string[]> {
  const stops: string[] = [];
  for (let press = 1; press <= 400; press += 1) {
    await page.keyboard.press(key);
    const stop = await dialog.evaluate((element) => {
      const active = document.activeElement;
      const backdrop = element.closest("[data-modal-backdrop]") ?? element;
      if (!active || !backdrop.contains(active)) return null;
      const known = ((window as Window & { e2eTabStops?: Element[] }).e2eTabStops ??= []);
      const index = known.includes(active) ? known.indexOf(active) : known.push(active) - 1;
      return `${index}:${active.tagName}:${active.getAttribute("aria-label") ?? active.textContent?.trim().slice(0, 24) ?? ""}`;
    });
    expect(stop, `${key} の${press}回目 (${stops.at(-1) ?? "開いたところ"} の次) で、焦点が面の外へ出た`).not.toBeNull();
    if (stops.includes(stop!)) {
      expect(stop, `${key} の${press}回目で、途中の部品へ戻った`).toBe(stops[0]);
      return stops;
    }
    stops.push(stop!);
  }
  throw new Error(`${key} を400回押しても1周しない`);
}

function focusedName(page: Page): Promise<string> {
  return page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim() ?? "");
}

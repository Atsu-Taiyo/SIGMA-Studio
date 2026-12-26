import { expect, type Locator, type Page } from "@playwright/test";

/** 編集画面の「教材一覧」を開く。ボタンは無く、入口はコマンドパレットだけ (ワークスペースは別の画面)。 */
export async function openMaterialList(page: Page): Promise<Locator> {
  await page.keyboard.press("ControlOrMeta+p");
  const palette = page.getByRole("dialog", { name: "コマンドパレット", exact: true });
  await palette.getByRole("combobox", { name: "コマンドや設定を検索" }).fill("教材一覧");
  await palette.getByRole("option", { name: "教材一覧を開く" }).click();
  await expect(palette).toHaveCount(0);
  const list = page.getByRole("dialog", { name: "教材一覧", exact: true });
  await expect(list).toBeVisible();
  return list;
}

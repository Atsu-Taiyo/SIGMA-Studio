import { expect, type ElectronApplication, type Page } from "@playwright/test";
import { waitForPagedSurfaceSettled } from "../e2e/paged-surface";

/** File > Export > TeX (or PDF), then save through a stand-in save dialog that answers `output`. */
export async function exportFile(app: ElectronApplication, page: Page, format: "TeX" | "PDF", output: string) {
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByRole("menuitem", { name: "エクスポート" }).hover();
  await page.getByRole("menuitem", { name: `${format}を書き出し` }).click();
  await waitForPagedSurfaceSettled(page);
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
  const preview = page.getByRole("dialog", { name: `${format}プレビュー` });
  await preview.getByRole("button", { name: format === "TeX" ? "TeXを保存（ZIP）" : "PDF保存", exact: true }).click();
  const saved = page.getByRole("dialog", { name: `${format}を保存しました` });
  await expect(saved).toBeVisible({ timeout: 60_000 });
  await saved.getByRole("button", { name: "閉じる" }).click();
  await preview.getByRole("button", { name: "閉じる" }).click();
}

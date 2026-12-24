import { expect, type ElectronApplication, type Page } from "@playwright/test";
import { openOutput, pressOutput, waitForPagedSurfaceSettled } from "../e2e/paged-surface";

/** File > 出力する… > TeX (or PDF), then save through a stand-in save dialog that answers `output`. */
export async function exportFile(app: ElectronApplication, page: Page, format: "TeX" | "PDF", output: string) {
  const preview = await openOutput(page, format);
  await waitForPagedSurfaceSettled(page);
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
  await pressOutput(preview);
  const saved = page.getByRole("dialog", { name: `${format}を保存しました` });
  await expect(saved).toBeVisible({ timeout: 60_000 });
  await saved.getByRole("button", { name: "閉じる" }).click();
  await expect(preview).toHaveCount(0);
}

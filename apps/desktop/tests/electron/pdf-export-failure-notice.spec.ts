import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import type { SigmaDocument } from "@/features/document";

const APP_ROOT = path.resolve(__dirname, "../..");

function fixture(): SigmaDocument {
  return {
    version: "2.0", docId: "doc_pdf_export_failure", metadata: { title: "書き出せなかった教材" },
    content: [{ type: "paragraph", id: "paragraph_body", children: [{ type: "text", text: "次の問いに答えよ。" }] }],
    outputProfiles: { student: { showSolutions: false }, teacher: { showSolutions: true }, answerBook: { showSolutions: true, onlySolutions: true } },
    pageLayout: {
      preset: "B5", orientation: "portrait", pageSize: { widthMm: 182, heightMm: 257 },
      marginsMm: { top: 15, right: 15, bottom: 15, left: 15 }, flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
    },
  };
}

/**
 * #549: "PDF保存" ended at once with no file and no message. The export had failed, but its reason
 * went only to the editor's status badge, which the preview drawer covers. Here the write is refused
 * (the chosen folder does not exist, as a locked or protected file would be on Windows): the preview
 * says why, and the retry in the same notice saves the PDF.
 */
test("a PDF export that fails says why over the preview, and its retry saves the file", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-pdf-export-failure-"));
  const sourceFile = path.join(profile, "書き出せなかった教材.sigma");
  writeFileSync(sourceFile, JSON.stringify(fixture()));
  mkdirSync(path.join(profile, "data"), { recursive: true });
  writeFileSync(path.join(profile, "data/settings.json"), JSON.stringify({ uiLocale: "ja" }));
  const refused = path.join(testInfo.outputPath("missing-folder"), "refused.pdf");
  const output = testInfo.outputPath("retried.pdf");
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  const app = await electron.launch({ args: [APP_ROOT, sourceFile], cwd: APP_ROOT, env });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
    await page.evaluate(() => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
    });
    await expect(page.locator('.page-flow [data-sigma-doc-id="paragraph_body"]').first()).toBeAttached({ timeout: 60_000 });
    await page.reload();
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await expect(page.locator('.page-flow [data-sigma-doc-id="paragraph_body"]').first()).toBeVisible();

    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByRole("menuitem", { name: "書き出す" }).hover();
    await page.getByRole("menuitem", { name: "PDFを書き出す" }).click();
    const preview = page.getByRole("dialog", { name: "PDFプレビュー" });
    await expect(preview.locator('.paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 60_000 });

    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, refused);
    await preview.getByRole("button", { name: "PDF保存", exact: true }).click();
    const notice = preview.getByRole("alert");
    await expect(notice).toBeVisible({ timeout: 60_000 });
    await expect(notice).toContainText("PDFを保存先に書き込めませんでした（ENOENT）。");
    // The sentence the user reads carries no IPC channel name.
    await expect(notice).not.toContainText("Error invoking remote method");
    // On screen, not under the drawer: the notice is the topmost element at its own position.
    expect(await notice.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + 12, box.top + box.height / 2);
      return Boolean(top && element.contains(top));
    })).toBe(true);
    expect(existsSync(refused)).toBe(false);
    await expect(page.getByRole("dialog", { name: "PDFを保存しました" })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("pdf-export-failure-notice.png") });

    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
    await notice.getByRole("button", { name: "もう一度書き出す" }).click();
    const saved = page.getByRole("dialog", { name: "PDFを保存しました" });
    await expect(saved).toBeVisible({ timeout: 60_000 });
    expect(readFileSync(output).subarray(0, 5).toString("latin1")).toBe("%PDF-");
    // The done dialog is a modal on top of the preview and hides it from the accessibility tree;
    // closing it brings the preview back, without the notice.
    await saved.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(preview).toBeVisible();
    await expect(preview.getByRole("alert")).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

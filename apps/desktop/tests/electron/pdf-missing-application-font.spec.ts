import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import type { SigmaDocument } from "@/features/document";

const APP_ROOT = path.resolve(__dirname, "../..");
// A content-addressed application font (as a plugin font such as MS Mincho is referenced) that this
// profile does not have, like a collaborator's PC without that plugin.
const MISSING_FONT_ID = "c".repeat(64);
const FAMILY = "MS Mincho-0000test";

function fixture(): SigmaDocument {
  return {
    version: "2.0", docId: "doc_missing_application_font", metadata: { title: "フォント資源の無い教材" },
    content: [{ type: "paragraph", id: "paragraph_missing_font", children: [{ type: "text", text: "試験開始の鐘がなるまで", fontFamily: FAMILY }] }],
    outputProfiles: { student: { showSolutions: false }, teacher: { showSolutions: true }, answerBook: { showSolutions: true, onlySolutions: true } },
    pageLayout: {
      preset: "B5", orientation: "portrait", pageSize: { widthMm: 182, heightMm: 257 },
      marginsMm: { top: 15, right: 15, bottom: 15, left: 15 }, flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [], extensions: {
        "sigma.font-references": [{ family: FAMILY, resourceId: MISSING_FONT_ID }],
      } } },
    },
  };
}

test("a document whose application font is not on this PC still exports to PDF in the fallback font", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-pdf-missing-font-"));
  const sourceFile = path.join(profile, "フォント資源の無い教材.sigma");
  writeFileSync(sourceFile, JSON.stringify(fixture()));
  mkdirSync(path.join(profile, "data"), { recursive: true });
  writeFileSync(path.join(profile, "data/settings.json"), JSON.stringify({ uiLocale: "ja" }));
  const output = testInfo.outputPath("missing-font.pdf");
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
    await expect(page.locator('.page-flow [data-sigma-doc-id="paragraph_missing_font"]').first()).toBeAttached({ timeout: 60_000 });
    await page.reload();
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await expect(page.locator('.page-flow [data-sigma-doc-id="paragraph_missing_font"]').first()).toBeVisible();
    // Once the PC is known not to have the font, its face is dropped instead of left failed.
    await expect.poll(() => page.evaluate(family => Array.from(document.fonts).filter(face => face.family.replace(/"/g, "") === family).map(face => face.status), FAMILY)).toEqual([]);

    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByRole("menuitem", { name: "エクスポート" }).hover();
    await page.getByRole("menuitem", { name: "PDFを書き出し" }).click();
    const preview = page.getByRole("dialog", { name: "PDFプレビュー" });
    await expect(preview.locator('.paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 60_000 });
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
    await preview.getByRole("button", { name: "PDF保存", exact: true }).click();
    // Before: "フォントの読み込みが終わらないため、PDFの書き出しを中止しました" on every attempt.
    await expect(page.getByRole("dialog", { name: "PDFを保存しました" })).toBeVisible({ timeout: 60_000 });
    expect(existsSync(output)).toBe(true);
    expect(readFileSync(output).subarray(0, 5).toString("latin1")).toBe("%PDF-");
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

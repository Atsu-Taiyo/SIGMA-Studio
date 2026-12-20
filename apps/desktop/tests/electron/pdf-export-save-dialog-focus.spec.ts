import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import type { SigmaDocument } from "@/features/document";

const APP_ROOT = path.resolve(__dirname, "../..");
const FONT_FIXTURE = path.join(
  path.dirname(createRequire(path.join(APP_ROOT, "package.json")).resolve("katex/package.json")),
  "dist/fonts/KaTeX_Main-Regular.ttf",
);
const FONT_ID = "font_0123456789abcdef";
const CSS_FAMILY = `"Sigma Custom Font ${FONT_ID}"`;

function fixture(): SigmaDocument {
  return {
    version: "2.0", docId: "doc_pdf_save_dialog_focus", metadata: { title: "追加フォントの教材" },
    content: [{ type: "paragraph", id: "paragraph_body", children: [{ type: "text", text: "Answer the following questions.", fontFamily: CSS_FAMILY }] }],
    outputProfiles: { student: { showSolutions: false }, teacher: { showSolutions: true }, answerBook: { showSolutions: true, onlySolutions: true } },
    pageLayout: {
      preset: "B5", orientation: "portrait", pageSize: { widthMm: 182, heightMm: 257 },
      marginsMm: { top: 15, right: 15, bottom: 15, left: 15 }, flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
    },
  };
}

/** A profile with one added font, as importing a font or enabling a font plugin leaves it. */
async function openPreview(run: (app: ElectronApplication, page: Page, preview: Locator) => Promise<void>): Promise<void> {
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-pdf-save-dialog-focus-"));
  const sourceFile = path.join(profile, "追加フォントの教材.sigma");
  writeFileSync(sourceFile, JSON.stringify(fixture()));
  mkdirSync(path.join(profile, "data/fonts"), { recursive: true });
  copyFileSync(FONT_FIXTURE, path.join(profile, "data/fonts/added.ttf"));
  writeFileSync(path.join(profile, "data/settings.json"), JSON.stringify({
    uiLocale: "ja",
    customFonts: [{ id: FONT_ID, displayName: "Added", fileName: "added.ttf", cssFamily: CSS_FAMILY, importedAt: new Date(0).toISOString() }],
  }));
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
    await expect.poll(() => page.evaluate(() => Array.from(document.fonts).filter(face => face.family.includes("Sigma Custom Font")).map(face => face.status))).toEqual(["loaded"]);

    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByRole("menuitem", { name: "書き出す" }).hover();
    await page.getByRole("menuitem", { name: "PDFを書き出す" }).click();
    const preview = page.getByRole("dialog", { name: "PDFプレビュー" });
    await expect(preview.locator('.paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 60_000 });
    await run(app, page, preview);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/**
 * #549 (Windows): "PDF保存" ended at once with no file, every time. Closing the native save dialog
 * gives the window its focus back; the window re-reads its added fonts on focus and used to rewrite
 * their @font-face rules even when nothing had changed. The faces loaded again, the settled preview
 * went back to "preparing", and the export stopped. A test that replaces the dialog never sends that
 * focus, so the replacement here sends it. (A macOS save sheet does not take the window's focus.)
 */
test("an added font does not stop the PDF export when the save dialog hands the focus back", async ({}, testInfo) => {
  test.setTimeout(180_000);
  test.skip(!existsSync(FONT_FIXTURE), "The KaTeX font fixture is unavailable.");
  const output = testInfo.outputPath("added-font.pdf");
  await openPreview(async (app, page, preview) => {
    const revision = await preview.locator(".paged-surface").getAttribute("data-paged-surface-revision");
    await app.evaluate(({ dialog, BrowserWindow }, filePath) => {
      dialog.showSaveDialog = (async (...args: unknown[]) => {
        const owner = args[0] instanceof BrowserWindow ? args[0] : BrowserWindow.getAllWindows()[0];
        await owner.webContents.executeJavaScript('window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")); 0');
        return { canceled: false, filePath };
      }) as typeof dialog.showSaveDialog;
    }, output);
    await preview.getByRole("button", { name: "PDF保存", exact: true }).click();
    const saved = page.getByRole("dialog", { name: "PDFを保存しました" });
    await expect(saved).toBeVisible({ timeout: 60_000 });
    expect(readFileSync(output).subarray(0, 5).toString("latin1")).toBe("%PDF-");
    // The done dialog is a modal on top of the preview and hides it from the accessibility tree;
    // closing it brings the preview back.
    await saved.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(preview).toBeVisible();
    await expect(preview.getByRole("alert")).toHaveCount(0);
    // The preview the user approved is the one that was saved: it was never cut again.
    await expect(preview.locator(".paged-surface")).toHaveAttribute("data-paged-surface-revision", revision ?? "");
  });
});

test("a preview that changes while the save dialog is open says so, and its retry saves the file", async ({}, testInfo) => {
  test.setTimeout(180_000);
  test.skip(!existsSync(FONT_FIXTURE), "The KaTeX font fixture is unavailable.");
  const output = testInfo.outputPath("retried.pdf");
  await openPreview(async (app, page, preview) => {
    await app.evaluate(({ dialog, BrowserWindow }, filePath) => {
      let first = true;
      dialog.showSaveDialog = (async (...args: unknown[]) => {
        const owner = args[0] instanceof BrowserWindow ? args[0] : BrowserWindow.getAllWindows()[0];
        // A font really is added while the dialog is open: its faces are rebuilt and the preview prepares again.
        if (first) await owner.webContents.executeJavaScript(`new Promise((resolve) => {
          const style = document.getElementById("sigma-custom-font-faces");
          style.textContent += '@font-face{font-family:"Added During Dialog";src:url("missing.ttf");}';
          const surface = document.querySelector(".paged-surface");
          const wait = () => surface.getAttribute("data-paged-surface-state") === "ready" ? setTimeout(wait, 10) : resolve(0);
          wait();
        })`);
        first = false;
        return { canceled: false, filePath };
      }) as typeof dialog.showSaveDialog;
    }, output);
    await preview.getByRole("button", { name: "PDF保存", exact: true }).click();
    const notice = preview.getByRole("alert");
    await expect(notice).toBeVisible({ timeout: 60_000 });
    // Either answer is the truth, depending on whether the preview had finished preparing again.
    await expect(notice).toContainText(/PDFプレビューのレイアウトが確定していません|PDFプレビューが更新されたため、書き出しを中止しました。/);
    await expect(notice).not.toContainText("Script failed to execute");
    expect(existsSync(output)).toBe(false);

    await expect(preview.locator('.paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 60_000 });
    await notice.getByRole("button", { name: "もう一度書き出す" }).click();
    await expect(page.getByRole("dialog", { name: "PDFを保存しました" })).toBeVisible({ timeout: 60_000 });
    expect(readFileSync(output).subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });
});

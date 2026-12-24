import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, type ElectronApplication, type Page } from "@playwright/test";
import type { SigmaDocument } from "@/features/document";
import { ADDED_FONT_FAMILY, ADDED_FONT_ID } from "./pdf-output-regression.fixture";
import type { PdfProfileRecord } from "./pdf-parity-metrics";
import { openOutput, pressOutput, showPaperAtFullSize } from "../e2e/paged-surface";

/**
 * Opens a material in the real desktop app the way the PDF parity checks need it (96 DPI, 100% zoom,
 * sRGB) and saves its PDF from the preview: `pdf-editor-parity.spec.ts`, and the reference the CLI's
 * PDF is compared with (`cli-pdf-reference.spec.ts`).
 */

const APP_ROOT = path.resolve(__dirname, "../..");
const desktopRequire = createRequire(path.join(APP_ROOT, "package.json"));
const ADDED_FONT_FILE = path.join(path.dirname(desktopRequire.resolve("katex/package.json")), "dist/fonts/KaTeX_Typewriter-Regular.ttf");

function makeEnv(profile: string): Record<string, string> {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  env.SIGMA_STUDIO_PDF_PROFILE = "1";
  env.SIGMA_COLLABORATION_URL = "";
  env.SIGMA_SUPABASE_URL = "";
  env.SIGMA_SUPABASE_ANON_KEY = "";
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  return env;
}

export function parseProfiles(logs: string): PdfProfileRecord[] {
  return logs
    .split("\n")
    .filter((line) => line.includes("[pdf-profile] "))
    .map((line) => JSON.parse(line.slice(line.indexOf("[pdf-profile] ") + 14)) as PdfProfileRecord);
}

export async function openForParity(material: SigmaDocument, readyBlockId: string, options: { addedFont?: boolean } = {}) {
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-pdf-parity-"));
  const sourceFile = path.join(profile, `${material.metadata.title}.sigma`);
  writeFileSync(sourceFile, JSON.stringify(material));
  mkdirSync(path.join(profile, "data/fonts"), { recursive: true });
  const settings: Record<string, unknown> = { uiLocale: "ja" };
  if (options.addedFont) {
    copyFileSync(ADDED_FONT_FILE, path.join(profile, "data/fonts/added.ttf"));
    settings.customFonts = [{
      id: ADDED_FONT_ID,
      displayName: "Added",
      fileName: "added.ttf",
      cssFamily: ADDED_FONT_FAMILY,
      importedAt: new Date(0).toISOString(),
    }];
  }
  writeFileSync(path.join(profile, "data/settings.json"), JSON.stringify(settings));

  const app = await electron.launch({
    args: [APP_ROOT, sourceFile, "--force-device-scale-factor=1", "--force-color-profile=srgb"],
    cwd: APP_ROOT,
    env: makeEnv(profile),
  });
  let logs = "";
  app.process().stdout?.on("data", (chunk) => { logs += chunk.toString(); });
  app.process().stderr?.on("data", (chunk) => { logs += chunk.toString(); });

  const page = await app.firstWindow();
  await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1000));
  await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
  await page.evaluate(() => {
    localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
    localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
    localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
    localStorage.setItem("sigma-studio:inline-math-input-mode", "mathlive");
  });

  const firstBlock = page.locator(`.page-flow [data-sigma-doc-id="${readyBlockId}"]`).first();
  await expect(firstBlock).toBeAttached({ timeout: 60_000 });
  await expect.poll(() => page.evaluate(() => window.desktopAPI!.file!.getPendingOpenDocument!()), { timeout: 30_000 }).toBeNull();
  await page.reload();
  await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  await expect(firstBlock).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  if (options.addedFont) {
    await expect.poll(() => page.evaluate(() =>
      Array.from(document.fonts).filter((f) => f.family.includes("Sigma Custom Font")).map((f) => f.status),
    )).toEqual(["loaded"]);
  }

  return {
    app,
    page,
    getLogs: () => logs,
    close: async () => {
      const proc = app.process();
      const timer = setTimeout(() => {
        if (proc.exitCode === null) proc.kill("SIGKILL");
      }, 15_000);
      try {
        await app.close().catch(() => undefined);
      } finally {
        clearTimeout(timer);
      }
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

/**
 * Opens the output dialog on PDF from the File menu and waits until its pages stop changing. They are shown at 100%,
 * as the editor's are. `previewMs` is the time until the preview is ready, without the wait for late passes.
 */
export async function openPdfPreview(page: Page): Promise<{ previewPages: number; previewMs: number }> {
  await showPaperAtFullSize(page);
  const previewStart = performance.now();
  const preview = await openOutput(page, "PDF");
  await page.waitForFunction(() => document.querySelector('.paged-surface[data-paged-surface-state="ready"]'), null, { timeout: 120_000 });
  const previewMs = performance.now() - previewStart;
  const previewPages = await preview.locator(".paged-surface-page").count();

  // Wait for late decorating passes (revision stability) without polluting previewMs.
  let previous = "";
  let stable = 0;
  const deadline = Date.now() + 60_000;
  while (stable < 4 && Date.now() < deadline) {
    const rev = await preview.locator(".paged-surface").getAttribute("data-paged-surface-revision");
    stable = rev === previous ? stable + 1 : 0;
    previous = rev ?? "";
    await page.waitForTimeout(150);
  }
  return { previewPages, previewMs };
}

/** Saves the open dialog's PDF to `outputPath` (the OS save dialog answers with it) and closes the notice. Saving closes the dialog. */
export async function savePdfFromPreview(app: ElectronApplication, page: Page, outputPath: string): Promise<number> {
  const preview = page.getByRole("dialog", { name: "出力する", exact: true });
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, outputPath);
  const start = performance.now();
  await pressOutput(preview);
  const outcome = await page.waitForFunction(() => {
    if (document.querySelector(".pdf-export-success-dialog")) return { ok: true };
    const reason = document.querySelector('.preview-drawer [role="alert"]:not([data-toast])')?.textContent?.trim();
    if (reason) return { ok: false, error: reason };
    return null;
  }, null, { timeout: 120_000 });
  const outcomeValue = await outcome.jsonValue();
  if (!outcomeValue?.ok) {
    throw new Error(`PDF export failed: ${outcomeValue?.error ?? "unknown"}`);
  }
  const ms = performance.now() - start;
  const saved = page.getByRole("dialog", { name: "PDFを保存しました" });
  await expect(saved).toBeVisible({ timeout: 5_000 });
  await saved.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(saved).toBeHidden({ timeout: 5_000 });
  await expect(preview).toHaveCount(0);
  return ms;
}

/** Saves twice, each time from the menu, and ends with the dialog closed: `openPdfPreview` shows the paper again. */
export async function openPreviewAndExportTwice(
  app: ElectronApplication,
  page: Page,
  coldOutput: string,
  warmOutput: string,
) {
  const { previewPages, previewMs } = await openPdfPreview(page);
  const coldSaveMs = await savePdfFromPreview(app, page, coldOutput);
  await openPdfPreview(page);
  const warmSaveMs = await savePdfFromPreview(app, page, warmOutput);

  return { previewMs, previewPages, coldSaveMs, warmSaveMs };
}

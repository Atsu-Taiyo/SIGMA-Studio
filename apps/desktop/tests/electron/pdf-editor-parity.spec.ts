import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import type { SigmaDocument } from "@/features/document";
import { ADDED_FONT_FAMILY, ADDED_FONT_ID } from "./pdf-output-regression.fixture";
import { mathHeavyParityMaterial, richParityMaterial, shortParityMaterial } from "./pdf-parity-fixtures";
import {
  captureEditorPages,
  comparePageImages,
  comparePageTextPositions,
  inspectPdf,
  summarizeProfileStages,
  waitForEditorSettled,
  type PdfProfileRecord,
} from "./pdf-parity-metrics";

const APP_ROOT = path.resolve(__dirname, "../..");
const KATEX_FONTS = path.join(path.dirname(createRequire(path.join(APP_ROOT, "package.json")).resolve("katex/package.json")), "dist/fonts");
const ADDED_FONT_FILE = path.join(KATEX_FONTS, "KaTeX_Typewriter-Regular.ttf");
const PT_PER_MM = 72 / 25.4;

// Keep tracing off so Playwright ARIA snapshots do not distort export timings.
test.use({ trace: "off", screenshot: "off" });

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

function parseProfiles(logs: string): PdfProfileRecord[] {
  return logs
    .split("\n")
    .filter((line) => line.includes("[pdf-profile] "))
    .map((line) => JSON.parse(line.slice(line.indexOf("[pdf-profile] ") + 14)) as PdfProfileRecord);
}

async function openForParity(material: SigmaDocument, readyBlockId: string, options: { addedFont?: boolean } = {}) {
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
      await app.close();
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

async function openPreviewAndExportTwice(
  app: ElectronApplication,
  page: Page,
  coldOutput: string,
  warmOutput: string,
) {
  const previewStart = performance.now();
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByRole("menuitem", { name: "エクスポート" }).hover();
  await page.getByRole("menuitem", { name: "PDFを書き出し" }).click();
  const preview = page.getByRole("dialog", { name: "PDFプレビュー" });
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

  const runSave = async (outputPath: string): Promise<number> => {
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, outputPath);
    const start = performance.now();
    await preview.getByRole("button", { name: "PDF保存", exact: true }).click();
    const outcome = await page.waitForFunction(() => {
      if (document.querySelector(".pdf-export-success-dialog")) return { ok: true };
      const err = document.querySelector(".print-status-toast.is-error .print-status-toast-message");
      if (err && err.textContent?.trim()) return { ok: false, error: err.textContent.trim() };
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
    return ms;
  };

  const coldSaveMs = await runSave(coldOutput);
  const warmSaveMs = await runSave(warmOutput);

  return { previewMs, previewPages, coldSaveMs, warmSaveMs };
}

interface ParityCase {
  name: string;
  material: () => SigmaDocument;
  readyBlockId: string;
  addedFont?: boolean;
  expectedFonts?: RegExp[];
  /** Upper bound for non-AA pixel diff ratio against editor screen (CI regression guard). */
  maxNonAaDiffRatio: number;
  /** Upper bound for p95 text X/Y position diff in CSS px against editor screen. */
  maxP95TextDxPx: number;
  maxP95TextDyPx: number;
}

const PARITY_CASES: ParityCase[] = [
  {
    name: "short",
    material: shortParityMaterial,
    readyBlockId: "a4_heading",
    expectedFonts: [/^MPLUS1p-Regular$/, /^MPLUS1p-Bold$/, /^NotoSerifJP/, /^KaTeX_Main-Regular$/, /^KaTeX_Math-Italic$/],
    maxNonAaDiffRatio: 0.005,
    maxP95TextDxPx: 1.5,
    maxP95TextDyPx: 2.5,
  },
  {
    name: "rich",
    material: richParityMaterial,
    readyBlockId: "rich_heading",
    addedFont: true,
    expectedFonts: [/^MPLUS1p-Regular$/, /^KaTeX_Typewriter-Regular$/, /^KaTeX_Main-Regular$/],
    maxNonAaDiffRatio: 0.005,
    maxP95TextDxPx: 1.5,
    maxP95TextDyPx: 1.5,
  },
  {
    name: "math-heavy",
    material: () => mathHeavyParityMaterial(8),
    readyBlockId: "mh_lead_0",
    expectedFonts: [/^MPLUS1p-Regular$/, /^MPLUS1p-Bold$/, /^NotoSerifJP/, /^KaTeX_Main-Regular$/, /^KaTeX_Math-Italic$/],
    maxNonAaDiffRatio: 0.005,
    maxP95TextDxPx: 1.5,
    maxP95TextDyPx: 1.5,
  },
];

for (const item of PARITY_CASES) {
  test(`editor-vs-PDF parity (${item.name}): pixel diff, text positions, and cold/warm speed`, async ({}, testInfo) => {
    test.setTimeout(240_000);
    test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Build Electron first");
    test.skip(!process.env.SIGMA_STUDIO_E2E_BASE_URL && !existsSync(path.join(APP_ROOT, "out/index.html")), "Build the renderer first");

    const doc = item.material();
    const coldOutput = testInfo.outputPath(`${item.name}-cold.pdf`);
    const warmOutput = testInfo.outputPath(`${item.name}-warm.pdf`);
    const session = await openForParity(doc, item.readyBlockId, { addedFont: item.addedFont });

    let editorPageCount = 0;
    let editorCapture: Awaited<ReturnType<typeof captureEditorPages>>;
    let timing: Awaited<ReturnType<typeof openPreviewAndExportTwice>>;
    let profiles: PdfProfileRecord[];

    try {
      editorPageCount = await waitForEditorSettled(session.page);
      const pageIndices = Array.from({ length: editorPageCount }, (_, i) => i);
      editorCapture = await captureEditorPages(session.page, pageIndices, { captureImages: true });
      timing = await openPreviewAndExportTwice(session.app, session.page, coldOutput, warmOutput);
      profiles = parseProfiles(session.getLogs());
      // Ensure no leaked hidden windows remain after exports.
      const windowCount = await session.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
      expect(windowCount).toBe(1);
    } finally {
      await session.close();
    }

    const coldBytes = readFileSync(coldOutput);
    const warmBytes = readFileSync(warmOutput);
    const pdfInspection = await inspectPdf(coldBytes);
    expect(pdfInspection.pageCount, "PDF page count matches editor").toBe(editorPageCount);
    expect(timing.previewPages, "preview page count matches editor").toBe(editorPageCount);

    const paper = doc.pageLayout!.pageSize;
    const pageReports = [];
    for (let pageIndex = 0; pageIndex < editorPageCount; pageIndex += 1) {
      const pdfPage = pdfInspection.pages[pageIndex];
      const editorImage = editorCapture.images.get(pageIndex)!;
      const editorRuns = editorCapture.textRuns.get(pageIndex) ?? [];

      expect.soft(pdfPage.widthPt, `page ${pageIndex + 1} width`).toBeCloseTo(paper.widthMm * PT_PER_MM, 0);
      expect.soft(pdfPage.heightPt, `page ${pageIndex + 1} height`).toBeCloseTo(paper.heightMm * PT_PER_MM, 0);

      const imageDiff = comparePageImages(editorImage, pdfPage.image!);
      const textDiff = comparePageTextPositions(pageIndex, editorRuns, pdfPage.textItems);

      writeFileSync(testInfo.outputPath(`${item.name}-page-${pageIndex + 1}-editor.png`), editorImage.png);
      writeFileSync(testInfo.outputPath(`${item.name}-page-${pageIndex + 1}-pdf.png`), pdfPage.image!.png);
      writeFileSync(testInfo.outputPath(`${item.name}-page-${pageIndex + 1}-diff.png`), imageDiff.diffPng);

      pageReports.push({
        page: pageIndex + 1,
        image: {
          width: imageDiff.width,
          height: imageDiff.height,
          rawDiffPixels: imageDiff.rawDiffPixels,
          visibleDiffPixels: imageDiff.visibleDiffPixels,
          nonAaDiffPixels: imageDiff.nonAaDiffPixels,
          nonAaDiffRatio: Number(imageDiff.nonAaDiffRatio.toFixed(6)),
          maxChannelDiff: imageDiff.maxChannelDiff,
        },
        text: textDiff,
      });

      if (process.env.SIGMA_PDF_PARITY_REPORT_ONLY !== "1") {
        expect.soft(imageDiff.nonAaDiffRatio, `${item.name} page ${pageIndex + 1} non-AA pixel diff ratio`).toBeLessThanOrEqual(item.maxNonAaDiffRatio);
        expect.soft(textDiff.p95DxPx, `${item.name} page ${pageIndex + 1} p95 text dx`).toBeLessThanOrEqual(item.maxP95TextDxPx);
        expect.soft(textDiff.p95DyPx, `${item.name} page ${pageIndex + 1} p95 text dy`).toBeLessThanOrEqual(item.maxP95TextDyPx);
      }
    }

    const fonts = pdfInspection.pages.flatMap((p) => p.fonts);
    expect.soft(fonts.filter((f) => !f.embedded), "all fonts embedded").toEqual([]);
    for (const pattern of item.expectedFonts ?? []) {
      expect.soft(fonts.map((f) => f.name), `embedded font ${pattern}`).toContainEqual(expect.stringMatching(pattern));
    }

    // Main process emits 2 profile records per export: renderPdfOutputSession + file:export-pdf wrapper.
    const renderProfiles = profiles.filter((p) => p.entries.some((e) => e.stage === "print-to-pdf"));
    const report = {
      case: item.name,
      pageCount: editorPageCount,
      pdfBytes: { cold: coldBytes.byteLength, warm: warmBytes.byteLength },
      timingMs: {
        previewMs: Number(timing.previewMs.toFixed(1)),
        coldSaveMs: Number(timing.coldSaveMs.toFixed(1)),
        warmSaveMs: Number(timing.warmSaveMs.toFixed(1)),
        coldStages: summarizeProfileStages(renderProfiles[0]),
        warmStages: summarizeProfileStages(renderProfiles[1]),
      },
      pages: pageReports,
    };
    writeFileSync(testInfo.outputPath("parity-report.json"), JSON.stringify(report, null, 2));
    console.log(`[pdf-parity] ${JSON.stringify(report)}`);
  });
}

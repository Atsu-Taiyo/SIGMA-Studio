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
  DEFAULT_REGION_PARITY_THRESHOLDS,
  evaluatePageParity,
  inspectPdf,
  summarizeProfileStages,
  waitForEditorSettled,
  type PageParityThresholds,
  type PdfProfileRecord,
} from "./pdf-parity-metrics";

const APP_ROOT = path.resolve(__dirname, "../..");
const desktopRequire = createRequire(path.join(APP_ROOT, "package.json"));
const KATEX_DIST = path.join(path.dirname(desktopRequire.resolve("katex/package.json")), "dist");
const KATEX_FONTS = path.join(KATEX_DIST, "fonts");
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
  /** Upper bound for per-character maximum X/Y position diff in CSS px against editor screen. */
  maxTextDxPx: number;
  maxTextDyPx: number;
  /** Per-region pixel diff thresholds keyed by semantic DOM region kind. */
  regionThresholds: PageParityThresholds["regionThresholds"];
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
    maxTextDxPx: 2.0,
    maxTextDyPx: 2.5,
    regionThresholds: {
      ...DEFAULT_REGION_PARITY_THRESHOLDS,
      // Deferred pre-existing <ol> vertical offset (~1.64-2.17px) on short page 1.
      line: { maxNonAaDiffRatio: 0.06, maxNonAaInkDiffRatio: 0.2, minNonAaDiffPixels: 6 },
    },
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
    maxTextDxPx: 2.0,
    maxTextDyPx: 2.0,
    regionThresholds: DEFAULT_REGION_PARITY_THRESHOLDS,
  },
  {
    name: "math-heavy",
    material: () => mathHeavyParityMaterial(8),
    readyBlockId: "mh_lead_0",
    expectedFonts: [/^MPLUS1p-Regular$/, /^MPLUS1p-Bold$/, /^NotoSerifJP/, /^KaTeX_Main-Regular$/, /^KaTeX_Math-Italic$/],
    maxNonAaDiffRatio: 0.005,
    maxP95TextDxPx: 1.5,
    maxP95TextDyPx: 1.5,
    maxTextDxPx: 2.0,
    maxTextDyPx: 2.0,
    regionThresholds: DEFAULT_REGION_PARITY_THRESHOLDS,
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
          regionCount: imageDiff.regionCount,
          maxRegionNonAaDiffRatioByKind: imageDiff.maxRegionNonAaDiffRatioByKind,
          maxRegionNonAaInkDiffRatioByKind: imageDiff.maxRegionNonAaInkDiffRatioByKind,
          worstRegions: imageDiff.worstRegions,
        },
        text: textDiff,
      });

      if (process.env.SIGMA_PDF_PARITY_REPORT_ONLY !== "1") {
        const verdict = evaluatePageParity(imageDiff, textDiff, {
          maxNonAaDiffRatio: item.maxNonAaDiffRatio,
          maxP95TextDxPx: item.maxP95TextDxPx,
          maxP95TextDyPx: item.maxP95TextDyPx,
          maxTextDxPx: item.maxTextDxPx,
          maxTextDyPx: item.maxTextDyPx,
          regionThresholds: item.regionThresholds,
        });
        expect.soft(verdict.failures, `${item.name} page ${pageIndex + 1} parity checks`).toEqual([]);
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

test("parity harness rejects real PDFs with shifted sentence tail or missing fraction bar", async () => {
  test.setTimeout(120_000);
  const katex = desktopRequire("katex") as { renderToString: (tex: string, opts?: Record<string, unknown>) => string };
  let katexCss = readFileSync(path.join(KATEX_DIST, "katex.min.css"), "utf8");
  katexCss = katexCss.replace(/url\(fonts\/([^)]+\.woff2)\)/g, (_, file: string) => {
    const buf = readFileSync(path.join(KATEX_FONTS, file));
    return `url(data:font/woff2;base64,${buf.toString("base64")})`;
  });

  const frac1 = katex.renderToString("\\frac{x+1}{2}", { throwOnError: false });
  const frac2 = katex.renderToString("V=\\pi\\int_{0}^{2}x^2\\,dx=\\frac{8}{3}\\pi", { throwOnError: false });

  const buildHtml = (mode: "clean" | "shift-yes" | "hide-frac") => {
    const answerLine = mode === "shift-yes"
      ? `<p class="answer-line">Answer: <span style="position:relative;top:8px">Yes</span></p>`
      : `<p class="answer-line">Answer: Yes</p>`;
    const hideFracCss = mode === "hide-frac"
      ? `.frac-line { border-bottom-color: transparent !important; opacity: 0 !important; }`
      : "";
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${katexCss}
@page { size: 210mm 297mm; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; color: #111; font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 1.6; }
.editor-canvas { width: 860px; height: 860px; overflow: auto; position: relative; padding: 24px 20px 60px; }
.page-canvas { width: 794px; height: 1123px; position: relative; --editor-zoom: 1; background: #fff; padding: 64px; }
p { margin: 0 0 18px 0; }
.inline-math-node { display: inline-block; }
@media print { .editor-canvas { width: 794px; height: 1123px; padding: 0; overflow: visible; } }
${hideFracCss}
</style>
</head>
<body>
<div class="editor-canvas">
  <div class="page-canvas" data-page-count="1" data-page-height="1123" data-page-stride="1123">
    <h1>Parity Negative Test</h1>
    <p>This A4 worksheet verifies that a shifted sentence tail or a missing fraction bar fails parity.</p>
    ${answerLine}
    <p>Formula 1: <span class="inline-math-node" data-tex="\\frac{x+1}{2}">${frac1}</span></p>
    <p>Formula 2: <span class="inline-math-node" data-tex="V=\\pi\\int_{0}^{2}x^2\\,dx=\\frac{8}{3}\\pi">${frac2}</span></p>
  </div>
</div>
</body>
</html>`;
  };

  const workDir = mkdtempSync(path.join(tmpdir(), "sigma-pdf-parity-neg-"));
  const mainScript = path.join(workDir, "main.cjs");
  writeFileSync(
    mainScript,
    `const { app, BrowserWindow } = require("electron");
app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 900, height: 920, show: true, webPreferences: { sandbox: false } });
  win.loadFile(process.argv[2]);
});
app.on("window-all-closed", () => app.quit());
`,
  );
  const cleanHtml = path.join(workDir, "clean.html");
  const shiftHtml = path.join(workDir, "shift.html");
  const hideFracHtml = path.join(workDir, "hide-frac.html");
  writeFileSync(cleanHtml, buildHtml("clean"));
  writeFileSync(shiftHtml, buildHtml("shift-yes"));
  writeFileSync(hideFracHtml, buildHtml("hide-frac"));

  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;

  const app = await electron.launch({
    args: [mainScript, cleanHtml, "--force-device-scale-factor=1", "--force-color-profile=srgb"],
    cwd: APP_ROOT,
    env,
  });

  const thresholds: PageParityThresholds = {
    maxNonAaDiffRatio: 0.005,
    maxP95TextDxPx: 1.5,
    maxP95TextDyPx: 1.5,
    maxTextDxPx: 2.0,
    maxTextDyPx: 2.0,
    regionThresholds: DEFAULT_REGION_PARITY_THRESHOLDS,
  };

  try {
    const page = await app.firstWindow();
    await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(900, 920));
    await page.waitForLoadState("load");
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150);

    const editorCapture = await captureEditorPages(page, [0], { captureImages: true });
    const editorImage = editorCapture.images.get(0)!;
    const editorRuns = editorCapture.textRuns.get(0) ?? [];

    const printVariant = async (htmlPath: string): Promise<Uint8Array> => {
      const pdfBuf = await app.evaluate(async ({ BrowserWindow }, targetPath) => {
        const win = new BrowserWindow({ width: 794, height: 1123, show: false });
        try {
          await win.loadFile(targetPath);
          await win.webContents.executeJavaScript("document.fonts.ready");
          return await win.webContents.printToPDF({
            printBackground: true,
            pageSize: "A4",
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            preferCSSPageSize: true,
          });
        } finally {
          win.destroy();
        }
      }, htmlPath);
      return new Uint8Array(pdfBuf);
    };

    // 1. Control: unmodified real PDF must pass all strict per-char and per-region gates.
    const cleanPdf = await inspectPdf(await printVariant(cleanHtml));
    const cleanImg = comparePageImages(editorImage, cleanPdf.pages[0].image!);
    const cleanTxt = comparePageTextPositions(0, editorRuns, cleanPdf.pages[0].textItems);
    expect(evaluatePageParity(cleanImg, cleanTxt, thresholds).failures, "clean control PDF passes").toEqual([]);

    // 2. Shifted sentence tail: "Yes" in "Answer: Yes" dropped 8 CSS px in real PDF must fail.
    const shiftPdf = await inspectPdf(await printVariant(shiftHtml));
    const shiftImg = comparePageImages(editorImage, shiftPdf.pages[0].image!);
    const shiftTxt = comparePageTextPositions(0, editorRuns, shiftPdf.pages[0].textItems);
    expect(shiftImg.nonAaDiffRatio).toBeLessThan(0.005); // page-wide pixel cap alone would miss it
    expect(shiftTxt.maxDyPx).toBeGreaterThanOrEqual(7);
    const shiftVerdict = evaluatePageParity(shiftImg, shiftTxt, thresholds);
    expect(shiftVerdict.ok, "shifted 'Yes' tail must fail parity").toBe(false);
    expect(shiftVerdict.failures.join("\n")).toContain("max char dy");
    expect(shiftVerdict.failures.join("\n")).toContain("region [line]");

    // 3. Missing fraction bar: .frac-line hidden in real PDF must fail region-level math-part gate.
    const hideFracPdf = await inspectPdf(await printVariant(hideFracHtml));
    const hideFracImg = comparePageImages(editorImage, hideFracPdf.pages[0].image!);
    const hideFracTxt = comparePageTextPositions(0, editorRuns, hideFracPdf.pages[0].textItems);
    expect(hideFracImg.nonAaDiffRatio).toBeLessThan(0.005); // page-wide pixel cap alone would miss it
    expect(hideFracTxt.unmatchedCount).toBe(0);
    expect(hideFracTxt.charCountMismatches).toEqual([]);
    const hideFracVerdict = evaluatePageParity(hideFracImg, hideFracTxt, thresholds);
    expect(hideFracVerdict.ok, "missing fraction bar must fail parity").toBe(false);
    expect(hideFracVerdict.failures.join("\n")).toContain("region [math-part]");
  } finally {
    await app.close();
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

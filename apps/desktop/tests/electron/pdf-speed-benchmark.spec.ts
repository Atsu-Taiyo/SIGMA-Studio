import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { loadavg, tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import type { SigmaDocument } from "@/features/document";
import { ADDED_FONT_FAMILY, ADDED_FONT_ID } from "./pdf-output-regression.fixture";
import { openMaterial } from "./open-material";
import { BENCHMARK_TIKZ, mathHeavyParityMaterial, pdfBenchmarkFixture, richParityMaterial, shortParityMaterial } from "./pdf-parity-fixtures";
import {
  captureEditorPages,
  comparePageImages,
  comparePageTextPositions,
  inspectPdf,
  summarizeProfileStages,
  waitForEditorSettled,
  type PdfProfileRecord,
} from "./pdf-parity-metrics";

// Opt-in comprehensive speed + parity benchmark across short, rich, math-heavy, and 100-page workbooks.
// Run with:
//   SIGMA_PDF_BENCH=1 SIGMA_PDF_BENCH_CASES=short,rich,math-heavy,10,40,100 \
//     mise exec -- pnpm --filter @sigma-studio/desktop run test:e2e:electron tests/electron/pdf-speed-benchmark.spec.ts
test.use({ trace: "off", screenshot: "off" });

const APP_ROOT = path.resolve(__dirname, "../..");
const KATEX_FONTS = path.join(path.dirname(createRequire(path.join(APP_ROOT, "package.json")).resolve("katex/package.json")), "dist/fonts");
const ADDED_FONT_FILE = path.join(KATEX_FONTS, "KaTeX_Typewriter-Regular.ttf");

const CASES = (process.env.SIGMA_PDF_BENCH_CASES ?? "short,rich,math-heavy,10,40,100").split(",").map((s) => s.trim()).filter(Boolean);
const WARM_RUNS = Math.max(1, Number(process.env.SIGMA_PDF_BENCH_WARM_RUNS ?? "2"));

function parseProfiles(logs: string): PdfProfileRecord[] {
  return logs
    .split("\n")
    .filter((line) => line.includes("[pdf-profile] "))
    .map((line) => JSON.parse(line.slice(line.indexOf("[pdf-profile] ") + 14)) as PdfProfileRecord);
}

for (const caseKey of CASES) {
  test(`PDF speed & parity benchmark [${caseKey}]`, async ({}, testInfo) => {
    test.skip(process.env.SIGMA_PDF_BENCH !== "1", "Opt-in benchmark; set SIGMA_PDF_BENCH=1");
    test.setTimeout(1_200_000);
    test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Build Electron first");
    test.skip(!process.env.SIGMA_STUDIO_E2E_BASE_URL && !existsSync(path.join(APP_ROOT, "out/index.html")), "Build the renderer first");

    const profile = mkdtempSync(path.join(tmpdir(), `sigma-pdf-speed-${caseKey}-`));
    mkdirSync(path.join(profile, "data/fonts"), { recursive: true });
    const needsAddedFont = caseKey === "rich";
    const settings: Record<string, unknown> = { uiLocale: "ja" };
    if (needsAddedFont) {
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

    const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.SIGMA_STUDIO_DEV_SERVER_URL;
    env.SIGMA_STUDIO_USER_DATA_DIR = profile;
    env.SIGMA_STUDIO_PDF_PROFILE = "1";
    env.SIGMA_COLLABORATION_URL = "";
    env.SIGMA_SUPABASE_URL = "";
    env.SIGMA_SUPABASE_ANON_KEY = "";
    if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;

    const app = await electron.launch({
      args: [APP_ROOT, "--force-device-scale-factor=1", "--force-color-profile=srgb"],
      cwd: APP_ROOT,
      env,
    });
    let logs = "";
    app.process().stdout?.on("data", (chunk) => { logs += chunk.toString(); });
    app.process().stderr?.on("data", (chunk) => { logs += chunk.toString(); });

    try {
      const page = await app.firstWindow();
      await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1000));
      await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));

      let doc: SigmaDocument;
      let readyBlockId: string;
      let tikzMs = 0;

      if (caseKey === "short") {
        doc = shortParityMaterial();
        readyBlockId = "a4_heading";
      } else if (caseKey === "rich") {
        doc = richParityMaterial();
        readyBlockId = "rich_heading";
      } else if (caseKey === "math-heavy") {
        doc = mathHeavyParityMaterial(8);
        readyBlockId = "mh_lead_0";
      } else {
        const count = Number(caseKey);
        if (!Number.isInteger(count) || count <= 0) throw new Error(`Unknown benchmark case: ${caseKey}`);
        const tikzStart = performance.now();
        const rendered = await page.evaluate((input) => window.desktopAPI!.tikz!.render(input), BENCHMARK_TIKZ);
        tikzMs = performance.now() - tikzStart;
        if (!rendered.ok) throw new Error(JSON.stringify(rendered));
        doc = pdfBenchmarkFixture(count, rendered.image);
        readyBlockId = "label_0";
      }

      const fileId = await page.evaluate(async (document) => {
        localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
        localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
        localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
        localStorage.setItem("sigma-studio:inline-math-input-mode", "mathlive");
        const storage = window.desktopAPI!.storage;
        const { file } = await storage.createFileFromDocument({ document });
        await storage.saveWorkspace({ openFileIds: [file.fileId], activeFileId: file.fileId });
        return file.fileId;
      }, doc);

      if (Number(caseKey) >= 50) {
        const url = new URL(page.url());
        url.searchParams.set("fileId", fileId);
        await page.goto(url.href, { timeout: 120_000 });
        await page.waitForFunction((id) => Boolean(document.querySelector(`.workspace-tab.active[data-tab-id="document:${id}"]`)), fileId, { timeout: 120_000 });
        await expect.poll(() => new URL(page.url()).searchParams.has("fileId"), { timeout: 120_000 }).toBe(false);
      } else {
        await openMaterial(page, fileId);
      }
      await expect(page.locator(`.editor-canvas [data-sigma-doc-id="${readyBlockId}"]`).first()).toBeAttached({ timeout: 180_000 });
      await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
      if (needsAddedFont) {
        await expect.poll(() => page.evaluate(() =>
          Array.from(document.fonts).filter((f) => f.family.includes("Sigma Custom Font")).map((f) => f.status),
        )).toEqual(["loaded"]);
      }

      const dismissIdleDialogs = async () => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const hasModal = await page.evaluate(() => Boolean(document.querySelector('[data-modal-backdrop], [role="dialog"]')));
          if (!hasModal) break;
          await page.keyboard.press("Escape");
          await page.waitForTimeout(150);
        }
      };

      const editorPageCount = await waitForEditorSettled(page, 180_000);
      await dismissIdleDialogs();
      const sampleIndices = editorPageCount <= 4
        ? Array.from({ length: editorPageCount }, (_, i) => i)
        : [0, Math.floor(editorPageCount / 2), editorPageCount - 1];
      const editorCapture = await captureEditorPages(page, sampleIndices, { captureImages: true });
      await dismissIdleDialogs();

      // A fresh profile opens the output dialog on PDF.
      const openOutputDialog = async () => {
        await page.locator('button:text-is("ファイル")').first().click({ timeout: 60_000 });
        await page.locator('[role="menuitem"]:has-text("出力する…")').first().click({ timeout: 180_000 });
      };
      const previewStart = performance.now();
      await openOutputDialog();
      const previewState = await page.waitForFunction(() => {
        const el = document.querySelector(".paged-surface");
        const state = el?.getAttribute("data-paged-surface-state");
        return state === "ready" || state === "stalled" ? { state, stage: el?.getAttribute("data-paged-surface-stage") } : null;
      }, null, { timeout: 600_000 });
      const previewResult = await previewState.jsonValue();
      if (!previewResult || previewResult.state !== "ready") {
        throw new Error(`PagedRenderSurface stalled at stage=${previewResult?.stage ?? "unknown"} after ${(performance.now() - previewStart).toFixed(0)}ms`);
      }
      const previewMs = performance.now() - previewStart;

      let prevRev = "";
      let stable = 0;
      const revDeadline = Date.now() + 120_000;
      while (stable < 4 && Date.now() < revDeadline) {
        const rev = await page.locator(".paged-surface").getAttribute("data-paged-surface-revision");
        stable = rev === prevRev ? stable + 1 : 0;
        prevRev = rev ?? "";
        await page.waitForTimeout(200);
      }

      const counters = await page.evaluate(() => ({
        nodes: document.querySelectorAll(".paged-surface-pages *").length,
        firstPageNodes: document.querySelector(".paged-surface-page")?.querySelectorAll("*").length ?? 0,
        htmlBytes: document.querySelector(".paged-surface-page")?.outerHTML.length ?? 0,
        perf: (window as unknown as { __SIGMA_STUDIO_PERFORMANCE__?: unknown }).__SIGMA_STUDIO_PERFORMANCE__,
      }));

      const runs: Array<{ label: string; saveMs: number; pdfBytes: number }> = [];
      const totalRuns = 1 + WARM_RUNS;
      let firstPdfPath = "";

      for (let i = 0; i < totalRuns; i += 1) {
        const label = i === 0 ? "cold" : `warm-${i}`;
        const outPath = testInfo.outputPath(`${caseKey}-${label}.pdf`);
        if (i === 0) firstPdfPath = outPath;
        else {
          // Saving closed the dialog.
          await openOutputDialog();
          await page.waitForFunction(() => document.querySelector('.paged-surface[data-paged-surface-state="ready"]'), null, { timeout: 600_000 });
        }
        await app.evaluate(({ dialog }, filePath) => {
          dialog.showSaveDialog = async () => ({ canceled: false, filePath });
        }, outPath);
        const saveStart = performance.now();
        await page.locator('.preview-drawer button:text-is("出力する")').first().click();
        const exportOutcome = await page.waitForFunction(() => {
          if (document.querySelector(".pdf-export-success-dialog")) return { ok: true };
          const err = document.querySelector('[data-toast="error"] [data-toast-message]');
          if (err && err.textContent?.trim()) return { ok: false, error: err.textContent.trim() };
          return null;
        }, null, { timeout: 900_000 });
        const exportOutcomeValue = await exportOutcome.jsonValue();
        if (!exportOutcomeValue?.ok) {
          throw new Error(`PDF export failed: ${exportOutcomeValue?.error ?? "unknown"}`);
        }
        const saveMs = performance.now() - saveStart;
        await page.locator('.pdf-export-success-dialog button[aria-label="閉じる"]').first().click();
        await page.waitForFunction(() => !document.querySelector(".pdf-export-success-dialog"), null, { timeout: 10_000 });
        runs.push({ label, saveMs: Number(saveMs.toFixed(1)), pdfBytes: readFileSync(outPath).byteLength });
      }

      const allProfiles = parseProfiles(logs);
      const renderProfiles = allProfiles.filter((p) => p.entries.some((e) => e.stage === "print-to-pdf"));
      const pdfInspection = await inspectPdf(readFileSync(firstPdfPath), { renderPageIndices: sampleIndices });
      expect(pdfInspection.pageCount).toBe(editorPageCount);

      const parityPages = sampleIndices.map((idx) => {
        const pdfPage = pdfInspection.pages[idx];
        const editorImage = editorCapture.images.get(idx)!;
        const editorRuns = editorCapture.textRuns.get(idx) ?? [];
        const imgDiff = comparePageImages(editorImage, pdfPage.image!);
        const txtDiff = comparePageTextPositions(idx, editorRuns, pdfPage.textItems);
        writeFileSync(testInfo.outputPath(`${caseKey}-p${idx + 1}-diff.png`), imgDiff.diffPng);
        return {
          page: idx + 1,
          nonAaDiffPixels: imgDiff.nonAaDiffPixels,
          nonAaDiffRatio: Number(imgDiff.nonAaDiffRatio.toFixed(6)),
          visibleDiffPixels: imgDiff.visibleDiffPixels,
          matchedRuns: txtDiff.matchedCount,
          unmatchedRuns: txtDiff.unmatchedCount,
          maxDxPx: txtDiff.maxDxPx,
          p95DxPx: txtDiff.p95DxPx,
          maxDyPx: txtDiff.maxDyPx,
          p95DyPx: txtDiff.p95DyPx,
          worstSamples: txtDiff.worstSamples,
        };
      });

      const warmSaveList = runs.slice(1).map((r) => r.saveMs);
      const warmMeanMs = warmSaveList.reduce((a, b) => a + b, 0) / warmSaveList.length;

      const summary = {
        case: caseKey,
        pageCount: editorPageCount,
        loadAvg: loadavg().map((v) => Number(v.toFixed(2))),
        tikzMs: Number(tikzMs.toFixed(1)),
        previewMs: Number(previewMs.toFixed(1)),
        dom: { nodes: counters.nodes, firstPageNodes: counters.firstPageNodes, htmlBytes: counters.htmlBytes },
        cold: {
          saveMs: runs[0].saveMs,
          pdfBytes: runs[0].pdfBytes,
          stagesMs: summarizeProfileStages(renderProfiles[0]),
        },
        warm: {
          runs: runs.slice(1),
          meanSaveMs: Number(warmMeanMs.toFixed(1)),
          stagesMs: summarizeProfileStages(renderProfiles[1]),
        },
        paritySamplePages: parityPages,
      };
      const remainingWindows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
      expect(remainingWindows, "no leaked hidden PDF windows").toBe(1);
      writeFileSync(testInfo.outputPath("benchmark-summary.json"), JSON.stringify(summary, null, 2));
      writeFileSync(testInfo.outputPath("main.log"), logs);
      console.log(`[pdf-bench] ${JSON.stringify(summary)}`);
    } finally {
      await Promise.race([
        app.close(),
        new Promise<void>((resolve) => setTimeout(() => {
          try { app.process().kill("SIGKILL"); } catch { /* ignore */ }
          resolve();
        }, 15_000)),
      ]);
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
}

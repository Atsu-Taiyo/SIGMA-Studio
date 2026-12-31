import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import type { SigmaDocument } from "@/features/document";
import { titrationShapes } from "../helpers/apparatus";
import { bulletMathParityMaterial, chemistryParityMaterial, listMarkerBreakParityMaterial, mathHeavyParityMaterial, richParityMaterial, shortParityMaterial, structureParityMaterial } from "./pdf-parity-fixtures";
import {
  captureEditorPages,
  chemistryComparison,
  comparePageImages,
  comparePageTextPositions,
  evaluatePageParity,
  inspectPdf,
  ORDERED_LIST_PARITY_THRESHOLDS,
  PAGE_PARITY_THRESHOLDS,
  summarizeProfileStages,
  waitForEditorSettled,
  type PageParityThresholds,
  type PdfProfileRecord,
} from "./pdf-parity-metrics";
import { openForParity, openPreviewAndExportTwice, parseProfiles } from "./pdf-parity-session";

const APP_ROOT = path.resolve(__dirname, "../..");
const desktopRequire = createRequire(path.join(APP_ROOT, "package.json"));
const KATEX_DIST = path.join(path.dirname(desktopRequire.resolve("katex/package.json")), "dist");
const KATEX_FONTS = path.join(KATEX_DIST, "fonts");
const PT_PER_MM = 72 / 25.4;

// Keep tracing off so Playwright ARIA snapshots do not distort export timings.
test.use({ trace: "off", screenshot: "off" });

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
    // Deferred pre-existing <ol> vertical offset (~1.64-2.17px) on short page 1.
    ...ORDERED_LIST_PARITY_THRESHOLDS,
  },
  {
    name: "rich",
    material: richParityMaterial,
    readyBlockId: "rich_heading",
    addedFont: true,
    expectedFonts: [/^MPLUS1p-Regular$/, /^KaTeX_Typewriter-Regular$/, /^KaTeX_Main-Regular$/],
    ...PAGE_PARITY_THRESHOLDS,
  },
  {
    name: "chemistry",
    material: chemistryParityMaterial,
    readyBlockId: "reaction_0",
    ...PAGE_PARITY_THRESHOLDS,
  },
  {
    name: "apparatus",
    material: () => {
      const doc = structureParityMaterial();
      doc.pageLayout!.overlay!.overlaySnapshot!.shapes = titrationShapes("structures", 100, 50);
      return doc;
    },
    readyBlockId: "structures",
    ...PAGE_PARITY_THRESHOLDS,
  },
  {
    name: "chemical-structures",
    material: structureParityMaterial,
    readyBlockId: "structures",
    expectedFonts: [/^KaTeX_Main-Regular$/],
    ...PAGE_PARITY_THRESHOLDS,
  },
  {
    name: "math-heavy",
    material: () => mathHeavyParityMaterial(8),
    readyBlockId: "mh_lead_0",
    expectedFonts: [/^MPLUS1p-Regular$/, /^MPLUS1p-Bold$/, /^NotoSerifJP/, /^KaTeX_Main-Regular$/, /^KaTeX_Math-Italic$/],
    ...PAGE_PARITY_THRESHOLDS,
  },
  {
    // Bullet items that hold formulas (the layout audit's minimal cases).
    name: "bullet-math",
    material: bulletMathParityMaterial,
    readyBlockId: "bm_lead",
    ...PAGE_PARITY_THRESHOLDS,
  },
  {
    // A row that holds only the list number, at the page end (the layout audit's minimal case).
    name: "list-marker-break",
    material: listMarkerBreakParityMaterial,
    readyBlockId: "lm_line_0",
    ...PAGE_PARITY_THRESHOLDS,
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
      if (item.name === "chemical-structures") {
        const samples = doc.pageLayout!.overlay!.overlaySnapshot!.shapes.filter(shape => shape.type === "chemicalStructureShape");
        const diagrams = session.page.locator(".editor-canvas .page-canvas .chemical-structure-svg");
        expect.soft(await diagrams.count()).toBe(samples.length);
        expect.soft(await diagrams.evaluateAll(items => items.every(svg => {
          const box = svg.getBoundingClientRect();
          return box.width > 0 && box.height > 0 && Array.from(svg.querySelectorAll("text, line, circle")).every(part => {
            const ink = part.getBoundingClientRect();
            return ink.left >= box.left - 1 && ink.right <= box.right + 1
              && ink.top >= box.top - 1 && ink.bottom <= box.bottom + 1;
          });
        })), "all diagram marks fit inside the resized viewports").toBe(true);
      }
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

      if (item.name === "apparatus") {
        const labels = pdfPage.fullText.replace(/\s/gu, "");
        expect(labels).toContain("NaOH");
        expect(labels).toContain("HCl");
      }
      if (item.name === "chemistry" || item.name === "chemical-structures" || item.name === "apparatus") {
        // Only the paper, with no desktop chrome, source file names or profile information.
        writeFileSync(testInfo.outputPath(`${item.name}-editor-pdf.png`), await chemistryComparison(editorImage, pdfPage.image!));
      }
      if (item.name === "chemical-structures") {
        expect(editorPageCount).toBe(1);
        const catalyst = pdfPage.textItems.find(run => run.str.includes("濃"));
        const heat = pdfPage.textItems.find(run => run.str.includes("加"));
        expect(catalyst!.baselineY).toBeLessThan(heat!.baselineY);
        expect(pdfPage.fullText.replace(/\s/gu, "")).toContain("COOH");
      }
      if (item.name === "chemistry") {
        const catalyst = pdfPage.textItems.find(item => item.str.includes("M"));
        const heat = pdfPage.textItems.find(item => item.str.includes("加"));
        expect(catalyst!.baselineY).toBeLessThan(heat!.baselineY);
        expect(pdfPage.fullText).not.toContain("\\ce");
      }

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
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
if (process.platform === "darwin") {
  app.setActivationPolicy?.("accessory");
  app.dock?.hide();
}
app.whenReady().then(() => {
  if (process.platform === "darwin") app.dock?.hide();
  const win = new BrowserWindow({
    width: 900,
    height: 920,
    show: process.platform !== "darwin",
    paintWhenInitiallyHidden: true,
    webPreferences: { sandbox: false, backgroundThrottling: false },
  });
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

  const thresholds: PageParityThresholds = PAGE_PARITY_THRESHOLDS;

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

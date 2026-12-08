import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { CLI_PARITY_MATERIALS, readReference, writeReference } from "../cli/pdf-parity-reference";
import { captureEditorPages, comparePageImages, comparePageTextPositions, evaluatePageParity, inspectPdf, waitForEditorSettled } from "./pdf-parity-metrics";
import { openForParity, openPreviewAndExportTwice } from "./pdf-parity-session";

/**
 * The reference the CLI's PDF is compared with (`tests/cli/pdf-reference`, read by
 * `tests/cli/sigma-pdf.spec.ts`) is the app's editor screen for the same material. Here the app's
 * own saved PDF is held to that reference with the same comparison and the same bar, so the
 * reference stays what the app shows: when the app's pages change, this check fails first.
 *
 * `SIGMA_UPDATE_CLI_PDF_REFERENCE=1` captures the editor screen again (on a Mac, as the reference
 * was captured) and rewrites the reference before checking the app's PDF against it.
 */

const APP_ROOT = path.resolve(__dirname, "../..");
const UPDATE = process.env.SIGMA_UPDATE_CLI_PDF_REFERENCE === "1";

test.use({ trace: "off", screenshot: "off" });

for (const item of CLI_PARITY_MATERIALS) {
  test(`${item.name}: the app's saved PDF matches the reference the CLI's PDF is held to`, async ({}, testInfo) => {
    test.setTimeout(240_000);
    test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Build Electron first");
    test.skip(!process.env.SIGMA_STUDIO_E2E_BASE_URL && !existsSync(path.join(APP_ROOT, "out/index.html")), "Build the renderer first");

    const output = testInfo.outputPath(`${item.name}.pdf`);
    const session = await openForParity(item.material(), item.readyBlockId);
    try {
      const pageCount = await waitForEditorSettled(session.page);
      expect(pageCount, "pages in the editor").toBe(item.pages);
      if (UPDATE) writeReference(item.name, await captureEditorPages(session.page, Array.from({ length: pageCount }, (_, index) => index)));
      await openPreviewAndExportTwice(session.app, session.page, output, testInfo.outputPath(`${item.name}-again.pdf`));
    } finally {
      await session.close();
    }

    const reference = await readReference(item.name);
    const inspection = await inspectPdf(readFileSync(output));
    expect(inspection.pageCount, "pages in the app's PDF").toBe(reference.images.size);
    const report = [];
    for (const [index, image] of reference.images) {
      const page = inspection.pages[index];
      const imageDiff = comparePageImages(image, page.image!);
      const textDiff = comparePageTextPositions(index, reference.textRuns.get(index) ?? [], page.textItems);
      writeFileSync(testInfo.outputPath(`${item.name}-page-${index + 1}-diff.png`), imageDiff.diffPng);
      report.push({ page: index + 1, nonAaDiffRatio: imageDiff.nonAaDiffRatio, worstRegions: imageDiff.worstRegions.slice(0, 3), text: textDiff });
      expect.soft(evaluatePageParity(imageDiff, textDiff, item.thresholds).failures, `${item.name} page ${index + 1}: the app's PDF against the reference`).toEqual([]);
    }
    writeFileSync(testInfo.outputPath("parity.json"), JSON.stringify({ material: item.name, platform: process.platform, pages: report }, null, 2));
  });
}

import { createCanvas } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import {
  comparePageImages,
  comparePageTextPositions,
  evaluatePageParity,
  type EditorTextRun,
  type PageImage,
  type PdfTextItem,
} from "./electron/pdf-parity-metrics";

function renderMockPage(options: { includeFooterPageNumber: boolean }): PageImage {
  const width = 794;
  const height = 1123;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#111111";
  ctx.font = "14px sans-serif";
  ctx.fillText("第2ページ：本文のテキスト", 62, 110);
  ctx.fillText("ページ", 660, 1088);
  if (options.includeFooterPageNumber) {
    // Small ~10x8 ink footprint (~0.009% of A4 page area) matching a missing "2 / 2" footer.
    ctx.fillRect(710, 1078, 10, 8);
  }
  return {
    pageIndex: 1,
    width,
    height,
    rgba: ctx.getImageData(0, 0, width, height).data,
    png: canvas.toBuffer("image/png"),
  };
}

describe("pdf-parity-metrics", () => {
  it("fails parity when footer page number '2 / 2' is missing even if body matches and pixel diff is tiny", () => {
    const editorImage = renderMockPage({ includeFooterPageNumber: true });
    const pdfImage = renderMockPage({ includeFooterPageNumber: false });

    const editorRuns: EditorTextRun[] = [
      {
        pageIndex: 1,
        str: "第2ページ：本文のテキスト",
        x: 62,
        top: 96,
        bottom: 114,
        width: 180,
        height: 18,
        baselineY: 110,
        source: "body",
      },
      {
        pageIndex: 1,
        str: "ページ",
        x: 660,
        top: 1076,
        bottom: 1091,
        width: 36,
        height: 15,
        baselineY: 1088,
        source: "running",
      },
      {
        pageIndex: 1,
        str: "2 / 2",
        x: 702,
        top: 1076,
        bottom: 1091,
        width: 28,
        height: 15,
        baselineY: 1088,
        source: "running",
      },
    ];

    // PDF has identical body and "ページ", but is missing the footer page number "2 / 2".
    const pdfItemsMissingFooter: PdfTextItem[] = [
      { pageIndex: 1, str: "第2ページ：本文のテキスト", x: 62, baselineY: 110, width: 180, height: 18, fontName: "MPLUS1p-Regular" },
      { pageIndex: 1, str: "ページ", x: 660, baselineY: 1088, width: 36, height: 15, fontName: "MPLUS1p-Regular" },
    ];

    const imageDiff = comparePageImages(editorImage, pdfImage);
    const textDiff = comparePageTextPositions(1, editorRuns, pdfItemsMissingFooter);

    // Reproduce reviewer observation: pixel diff alone is far below 0.5% and matched runs have 0px drift.
    expect(imageDiff.nonAaDiffRatio).toBeLessThan(0.005);
    expect(textDiff.p95DxPx).toBe(0);
    expect(textDiff.p95DyPx).toBe(0);

    // New parity gate MUST reject because "2 / 2" is missing from the PDF.
    expect(textDiff.unmatchedCount).toBe(1);
    expect(textDiff.unmatchedSamples).toContain("running:2 / 2");
    const verdict = evaluatePageParity(imageDiff, textDiff, {
      maxNonAaDiffRatio: 0.005,
      maxP95TextDxPx: 1.5,
      maxP95TextDyPx: 1.5,
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.failures.join("\n")).toContain("2 / 2");
  });

  it("fails parity when a footer or body run is partially truncated in the PDF", () => {
    const editorImage = renderMockPage({ includeFooterPageNumber: true });
    const editorRuns: EditorTextRun[] = [
      {
        pageIndex: 1,
        str: "2 / 2",
        x: 702,
        top: 1076,
        bottom: 1091,
        width: 28,
        height: 15,
        baselineY: 1088,
        source: "running",
      },
    ];
    // Leading "2" exists at the same x/y, but "/ 2" was dropped.
    const pdfItemsTruncated: PdfTextItem[] = [
      { pageIndex: 1, str: "2", x: 702, baselineY: 1088, width: 8, height: 15, fontName: "MPLUS1p-Regular" },
    ];
    const imageDiff = comparePageImages(editorImage, editorImage);
    const textDiff = comparePageTextPositions(1, editorRuns, pdfItemsTruncated);
    expect(textDiff.unmatchedCount).toBe(1);
    expect(evaluatePageParity(imageDiff, textDiff, {
      maxNonAaDiffRatio: 0.005,
      maxP95TextDxPx: 1.5,
      maxP95TextDyPx: 1.5,
    }).ok).toBe(false);
  });

  it("passes when PDF splits CJK text into glyph items or coalesces adjacent math items on the same baseline", () => {
    const editorImage = renderMockPage({ includeFooterPageNumber: true });
    const editorRuns: EditorTextRun[] = [
      {
        pageIndex: 1,
        str: "○○高校数学科",
        x: 62,
        top: 20,
        bottom: 34,
        width: 84,
        height: 14,
        baselineY: 31,
        source: "running",
      },
      {
        pageIndex: 1,
        str: "x",
        x: 120,
        top: 100,
        bottom: 114,
        width: 8,
        height: 14,
        baselineY: 111,
        source: "math",
      },
      {
        pageIndex: 1,
        str: "dx",
        x: 132,
        top: 100,
        bottom: 114,
        width: 14,
        height: 14,
        baselineY: 111,
        source: "math",
      },
      {
        pageIndex: 1,
        str: "2 / 2",
        x: 702,
        top: 1076,
        bottom: 1091,
        width: 28,
        height: 15,
        baselineY: 1088,
        source: "running",
      },
    ];
    const pdfItems: PdfTextItem[] = [
      { pageIndex: 1, str: "○○", x: 62, baselineY: 31, width: 24, height: 14, fontName: "MPLUS1p-Regular" },
      { pageIndex: 1, str: "高", x: 86, baselineY: 31, width: 12, height: 14, fontName: "MPLUS1p-Regular" },
      { pageIndex: 1, str: "校", x: 98, baselineY: 31, width: 12, height: 14, fontName: "MPLUS1p-Regular" },
      { pageIndex: 1, str: "数", x: 110, baselineY: 31, width: 12, height: 14, fontName: "MPLUS1p-Regular" },
      { pageIndex: 1, str: "学", x: 122, baselineY: 31, width: 12, height: 14, fontName: "MPLUS1p-Regular" },
      { pageIndex: 1, str: "科", x: 134, baselineY: 31, width: 12, height: 14, fontName: "MPLUS1p-Regular" },
      { pageIndex: 1, str: "x dx", x: 120, baselineY: 111, width: 26, height: 14, fontName: "KaTeX_Math-Italic" },
      { pageIndex: 1, str: "2 / 2", x: 702, baselineY: 1088, width: 28, height: 15, fontName: "MPLUS1p-Regular" },
    ];
    const imageDiff = comparePageImages(editorImage, editorImage);
    const textDiff = comparePageTextPositions(1, editorRuns, pdfItems);
    expect(textDiff.unmatchedCount).toBe(0);
    expect(evaluatePageParity(imageDiff, textDiff, {
      maxNonAaDiffRatio: 0.005,
      maxP95TextDxPx: 1.5,
      maxP95TextDyPx: 1.5,
    }).ok).toBe(true);
  });

  it("matches a wrapped body run inside column 1 without interleaving column 2 text", () => {
    const editorImage = renderMockPage({ includeFooterPageNumber: true });
    const editorRuns: EditorTextRun[] = [
      {
        pageIndex: 0,
        str: "を計算せよ。",
        x: 340,
        top: 288,
        bottom: 304,
        width: 30,
        height: 16,
        baselineY: 300,
        source: "body",
        containerLeft: 62,
        containerRight: 376,
      },
      {
        pageIndex: 0,
        str: "右段の別問題",
        x: 420,
        top: 288,
        bottom: 304,
        width: 90,
        height: 16,
        baselineY: 300,
        source: "body",
        containerLeft: 410,
        containerRight: 730,
      },
    ];
    const pdfItems: PdfTextItem[] = [
      { pageIndex: 0, str: "を計", x: 340, baselineY: 300, width: 28, height: 16, fontName: "MPLUS1p-Regular" },
      // Column 2 text at the exact same baseline Y
      { pageIndex: 0, str: "右段の別問題", x: 420, baselineY: 300, width: 90, height: 16, fontName: "MPLUS1p-Regular" },
      { pageIndex: 0, str: "算せよ。", x: 62, baselineY: 320, width: 56, height: 16, fontName: "MPLUS1p-Regular" },
    ];
    const imageDiff = comparePageImages(editorImage, editorImage);
    const textDiff = comparePageTextPositions(0, editorRuns, pdfItems);
    expect(textDiff.unmatchedCount).toBe(0);
    expect(evaluatePageParity(imageDiff, textDiff, {
      maxNonAaDiffRatio: 0.005,
      maxP95TextDxPx: 1.5,
      maxP95TextDyPx: 1.5,
    }).ok).toBe(true);
  });

  it("fails parity when trailing 'x' in 'x+x' is missing from PDF (1-to-1 matching and char multiset)", () => {
    const editorImage = renderMockPage({ includeFooterPageNumber: true });
    // Editor has "x", "+", "x" close together (second "x" is within 14px of first "x").
    const editorRuns: EditorTextRun[] = [
      { pageIndex: 0, str: "x", x: 100, top: 100, bottom: 114, width: 7, height: 14, baselineY: 111, source: "math" },
      { pageIndex: 0, str: "+", x: 108, top: 100, bottom: 114, width: 8, height: 14, baselineY: 111, source: "math" },
      { pageIndex: 0, str: "x", x: 113, top: 100, bottom: 114, width: 7, height: 14, baselineY: 111, source: "math" },
    ];
    // PDF dropped the trailing "x" — only the first "x" and "+" remain.
    const pdfItemsMissingTrailingX: PdfTextItem[] = [
      { pageIndex: 0, str: "x", x: 100, baselineY: 111, width: 7, height: 14, fontName: "KaTeX_Math-Italic" },
      { pageIndex: 0, str: "+", x: 108, baselineY: 111, width: 8, height: 14, fontName: "KaTeX_Main-Regular" },
    ];
    const imageDiff = comparePageImages(editorImage, editorImage);
    const textDiff = comparePageTextPositions(0, editorRuns, pdfItemsMissingTrailingX);

    expect(textDiff.unmatchedCount).toBe(1);
    expect(textDiff.unmatchedSamples).toContain("math:x");
    expect(textDiff.charCountMismatches.length).toBeGreaterThan(0);
    const verdict = evaluatePageParity(imageDiff, textDiff, {
      maxNonAaDiffRatio: 0.005,
      maxP95TextDxPx: 1.5,
      maxP95TextDyPx: 1.5,
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.failures.join("\n")).toContain("x");
  });

  it("fails parity when one character of a repeated body run ('ああ' -> 'あ') is missing from PDF", () => {
    const editorImage = renderMockPage({ includeFooterPageNumber: true });
    // Case A: single editor run "ああ", PDF has only "あ"
    const singleRunEditor: EditorTextRun[] = [
      { pageIndex: 0, str: "ああ", x: 62, top: 100, bottom: 116, width: 24, height: 16, baselineY: 112, source: "body" },
    ];
    // Case B: two adjacent editor runs "あ", "あ" within 14px, PDF has only one "あ"
    const splitRunEditor: EditorTextRun[] = [
      { pageIndex: 0, str: "あ", x: 62, top: 100, bottom: 116, width: 12, height: 16, baselineY: 112, source: "body" },
      { pageIndex: 0, str: "あ", x: 74, top: 100, bottom: 116, width: 12, height: 16, baselineY: 112, source: "body" },
    ];
    const pdfOnlyOneA: PdfTextItem[] = [
      { pageIndex: 0, str: "あ", x: 62, baselineY: 112, width: 12, height: 16, fontName: "MPLUS1p-Regular" },
    ];
    const imageDiff = comparePageImages(editorImage, editorImage);

    const diffSingle = comparePageTextPositions(0, singleRunEditor, pdfOnlyOneA);
    expect(diffSingle.unmatchedCount).toBe(1);
    expect(diffSingle.charCountMismatches.length).toBeGreaterThan(0);
    expect(evaluatePageParity(imageDiff, diffSingle, {
      maxNonAaDiffRatio: 0.005,
      maxP95TextDxPx: 1.5,
      maxP95TextDyPx: 1.5,
    }).ok).toBe(false);

    const diffSplit = comparePageTextPositions(0, splitRunEditor, pdfOnlyOneA);
    expect(diffSplit.unmatchedCount).toBe(1);
    expect(diffSplit.charCountMismatches.length).toBeGreaterThan(0);
    expect(evaluatePageParity(imageDiff, diffSplit, {
      maxNonAaDiffRatio: 0.005,
      maxP95TextDxPx: 1.5,
      maxP95TextDyPx: 1.5,
    }).ok).toBe(false);
  });
});

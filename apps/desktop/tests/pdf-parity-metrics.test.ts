import { createCanvas } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import {
  comparePageImages,
  comparePageTextPositions,
  DEFAULT_REGION_PARITY_THRESHOLDS,
  evaluatePageParity,
  PAGE_PARITY_THRESHOLDS,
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
        chars: [
          { ch: "を", x: 340, width: 14, baselineY: 300 },
          { ch: "計", x: 354, width: 14, baselineY: 300 },
          { ch: "算", x: 62, width: 14, baselineY: 320 },
          { ch: "せ", x: 76, width: 14, baselineY: 320 },
          { ch: "よ", x: 90, width: 14, baselineY: 320 },
          { ch: "。", x: 104, width: 14, baselineY: 320 },
        ],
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

  it("matches the glyphs of a formula wider than its column where both draw them, past the column's edge", () => {
    // The tail of "… + a_{12}x^{12}" as the editor and the PDF both draw it, sticking out of a block
    // that ends at x=640: the subscript and the superscript "12" sit 9px apart.
    const at = (str: string, x: number, width: number, baselineY: number) => ({ str, x, width, baselineY });
    const glyphs = [at("a", 644.3, 8.5, 206), at("12", 652.8, 11.2, 209), at("x", 664.8, 9.2, 206), at("12", 673.9, 11.2, 200)];
    const editorRuns: EditorTextRun[] = glyphs.map((glyph) => ({
      pageIndex: 0, ...glyph, top: glyph.baselineY - 12, bottom: glyph.baselineY + 4, height: 16, source: "math", containerLeft: 45, containerRight: 640,
    }));
    const pdfItems: PdfTextItem[] = glyphs.map((glyph) => ({ pageIndex: 0, ...glyph, height: 16, fontName: "KaTeX_Main-Regular" }));
    const textDiff = comparePageTextPositions(0, editorRuns, pdfItems);
    expect(textDiff.unmatchedSamples).toEqual([]);
    expect(textDiff.maxDyPx).toBe(0);
    // A glyph the PDF really lacks out there is still missed.
    expect(comparePageTextPositions(0, editorRuns, pdfItems.slice(0, 3)).unmatchedSamples).toEqual(["math:12"]);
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

  it("fails parity when the tail of a continuous sentence ('Yes' in 'Answer: Yes') drops 8px even when p95 dy is 0", () => {
    const editorImage = renderMockPage({ includeFooterPageNumber: true });
    // Add 30 zero-drift filler characters so the 3 shifted chars ('Y','e','s') are < 5% and p95 stays 0.
    const filler = "あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほ";
    const editorRuns: EditorTextRun[] = [
      {
        pageIndex: 0,
        str: filler,
        x: 64,
        top: 100,
        bottom: 116,
        width: 360,
        height: 16,
        baselineY: 112,
        source: "body",
      },
      {
        pageIndex: 0,
        str: "Answer: Yes",
        x: 64,
        top: 210,
        bottom: 226,
        width: 78,
        height: 16,
        baselineY: 225,
        source: "body",
        chars: [
          { ch: "A", x: 64, width: 9, baselineY: 225 },
          { ch: "n", x: 73, width: 8, baselineY: 225 },
          { ch: "s", x: 81, width: 7, baselineY: 225 },
          { ch: "w", x: 88, width: 10, baselineY: 225 },
          { ch: "e", x: 98, width: 7, baselineY: 225 },
          { ch: "r", x: 105, width: 5, baselineY: 225 },
          { ch: ":", x: 110, width: 4, baselineY: 225 },
          { ch: "Y", x: 119, width: 8, baselineY: 225 },
          { ch: "e", x: 127, width: 8, baselineY: 225 },
          { ch: "s", x: 135, width: 7, baselineY: 225 },
        ],
      },
    ];
    // PDF.js splits "Answer:" (y=225) and "Yes" (y=233, dropped 8px).
    const pdfItemsShiftedTail: PdfTextItem[] = [
      { pageIndex: 0, str: filler, x: 64, baselineY: 112, width: 360, height: 16, fontName: "MPLUS1p-Regular" },
      { pageIndex: 0, str: "Answer:", x: 64, baselineY: 225, width: 50, height: 16, fontName: "Helvetica" },
      { pageIndex: 0, str: "Yes", x: 119, baselineY: 233, width: 23, height: 16, fontName: "Helvetica" },
    ];
    const imageDiff = comparePageImages(editorImage, editorImage);
    const textDiff = comparePageTextPositions(0, editorRuns, pdfItemsShiftedTail);

    expect(textDiff.unmatchedCount).toBe(0);
    expect(textDiff.charCountMismatches).toEqual([]);
    expect(textDiff.p95DyPx).toBe(8); // 3/40 = 7.5% > 5%, and maxDyPx catches regardless of page density
    expect(textDiff.maxDyPx).toBe(8);

    // Even with a denser page (100 filler chars -> p95DyPx === 0), maxTextDyPx still rejects the 8px drop.
    const denseFiller = filler.repeat(4);
    const denseTextDiff = comparePageTextPositions(
      0,
      [
        { pageIndex: 0, str: denseFiller, x: 64, top: 100, bottom: 116, width: 600, height: 16, baselineY: 112, source: "body" },
        editorRuns[1],
      ],
      [
        { pageIndex: 0, str: denseFiller, x: 64, baselineY: 112, width: 600, height: 16, fontName: "MPLUS1p-Regular" },
        pdfItemsShiftedTail[1],
        pdfItemsShiftedTail[2],
      ],
    );
    expect(denseTextDiff.p95DyPx).toBe(0);
    expect(denseTextDiff.maxDyPx).toBe(8);
    const verdict = evaluatePageParity(imageDiff, denseTextDiff, {
      maxNonAaDiffRatio: 0.005,
      maxP95TextDxPx: 1.5,
      maxP95TextDyPx: 1.5,
      maxTextDxPx: 2.0,
      maxTextDyPx: 2.0,
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.failures.join("\n")).toContain("max char dy 8px > 2px");
  });

  it("fails parity when a fraction bar disappears even though page-wide pixel diff is tiny and all text matches", () => {
    const drawFractionPage = (withBar: boolean): PageImage => {
      const width = 794;
      const height = 1123;
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "#111111";
      // Numerator and denominator strokes separated from the fraction bar by >= 3px
      ctx.fillRect(140, 248, 12, 8);
      ctx.fillRect(140, 266, 12, 8);
      if (withBar) {
        // 16x1px fraction bar (~0.0018% of A4 area)
        ctx.fillRect(138, 261, 16, 1);
      }
      return {
        pageIndex: 0,
        width,
        height,
        rgba: ctx.getImageData(0, 0, width, height).data,
        png: canvas.toBuffer("image/png"),
        regions: [
          { kind: "math", label: "math:\\frac{x+1}{2}", x: 136, y: 246, w: 20, h: 30 },
          { kind: "math-part", label: "math-part:frac-line", x: 137, y: 259, w: 18, h: 5 },
        ],
      };
    };

    const editorImg = drawFractionPage(true);
    const pdfMissingBar = drawFractionPage(false);
    const imageDiff = comparePageImages(editorImg, pdfMissingBar);
    const textDiff = comparePageTextPositions(0, [], []);

    // Page-wide pixel diff is tiny (~0.0018%), far below the 0.5% page threshold.
    expect(imageDiff.nonAaDiffRatio).toBeLessThan(0.0001);
    expect(imageDiff.maxRegionNonAaInkDiffRatioByKind["math-part"]).toBeGreaterThan(0.5);

    const verdict = evaluatePageParity(imageDiff, textDiff, {
      maxNonAaDiffRatio: 0.005,
      maxP95TextDxPx: 1.5,
      maxP95TextDyPx: 1.5,
      maxTextDxPx: 2.0,
      maxTextDyPx: 2.0,
      regionThresholds: DEFAULT_REGION_PARITY_THRESHOLDS,
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.failures.join("\n")).toContain("math-part:frac-line");
  });

  describe("thin math rules (fraction bars) drawn at the pixel grid on screen and at their true position in the PDF", () => {
    // Case #3 p6 of the layout audit: the editor snaps the 1px fraction bar to y=690, the PDF draws
    // the same bar at about y=689.25 as two blurred rows (luminance 195 at y=688, 76 at y=689).
    // Numerator and denominator glyphs match within 0.5px.
    const BAR_X0 = 341;
    const BAR_X1 = 431;
    const drawBarPage = (bar: "editor" | "pdf" | "none" | "short-pdf" | "pdf-far" | "two-rules" | "one-rule", neighbourLuminance?: number): PageImage => {
      const width = 794;
      const height = 1123;
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "#111111";
      ctx.fillRect(360, 672, 50, 12);
      ctx.fillRect(370, 696, 30, 12);
      const row = (y: number, luminance: number, x1 = BAR_X1) => {
        ctx.fillStyle = `rgb(${luminance}, ${luminance}, ${luminance})`;
        ctx.fillRect(BAR_X0, y, x1 - BAR_X0, 1);
      };
      if (bar === "editor") row(690, 17);
      if (bar === "pdf") {
        row(688, 195);
        row(689, 76);
      }
      if (bar === "short-pdf") {
        row(688, 195, 386);
        row(689, 76, 386);
      }
      if (bar === "pdf-far") row(694, 17);
      if (bar === "two-rules" || bar === "one-rule") row(688, 17);
      if (bar === "two-rules") row(690, 17);
      if (neighbourLuminance !== undefined) {
        ctx.fillStyle = `rgb(${neighbourLuminance}, ${neighbourLuminance}, ${neighbourLuminance})`;
        ctx.fillRect(370, 692, 30, 1);
      }
      return {
        pageIndex: 5,
        width,
        height,
        rgba: ctx.getImageData(0, 0, width, height).data,
        png: canvas.toBuffer("image/png"),
        regions: [
          { kind: "math", label: "math:\\frac{x^2+2x+1}{x-1}", x: 338, y: 668, w: 96, h: 44 },
          { kind: "math-part", label: "math-part:ML__frac-line", x: 340, y: 688, w: 92, h: 5, thinRule: true },
        ],
      };
    };
    const verdictFor = (pdf: PageImage) => {
      const imageDiff = comparePageImages(drawBarPage("editor"), pdf);
      return { imageDiff, verdict: evaluatePageParity(imageDiff, comparePageTextPositions(5, [], []), PAGE_PARITY_THRESHOLDS) };
    };
    const fractionLine = (imageDiff: ReturnType<typeof comparePageImages>) =>
      imageDiff.regions.find((region) => region.label === "math-part:ML__frac-line");

    it("passes when the PDF bar is the same line about 1.25px off the screen's pixel grid", () => {
      const { imageDiff, verdict } = verdictFor(drawBarPage("pdf"));
      expect(fractionLine(imageDiff)?.nonAaDiffPixels).toBe(0);
      expect(verdict.failures).toEqual([]);
    });

    it("still fails when the PDF has no bar", () => {
      const { verdict } = verdictFor(drawBarPage("none"));
      expect(verdict.failures.join("\n")).toContain("math-part:ML__frac-line");
    });

    it("still fails when the PDF bar is only half as long", () => {
      const { imageDiff, verdict } = verdictFor(drawBarPage("short-pdf"));
      expect(fractionLine(imageDiff)?.nonAaDiffPixels).toBeGreaterThan(40);
      expect(verdict.failures.join("\n")).toContain("math-part:ML__frac-line");
    });

    it.each([17, 230])("accepts the blurred bar with an unchanged neighbouring stroke (%i luminance)", (luminance) => {
      const imageDiff = comparePageImages(drawBarPage("editor", luminance), drawBarPage("pdf", luminance));
      const verdict = evaluatePageParity(imageDiff, comparePageTextPositions(5, [], []), PAGE_PARITY_THRESHOLDS);
      expect(fractionLine(imageDiff)?.nonAaDiffPixels).toBe(0);
      expect(verdict.failures).toEqual([]);
    });

    it("still detects a missing bar when another rule shares its padded region", () => {
      const imageDiff = comparePageImages(drawBarPage("two-rules"), drawBarPage("one-rule"));
      const verdict = evaluatePageParity(imageDiff, comparePageTextPositions(5, [], []), PAGE_PARITY_THRESHOLDS);
      expect(fractionLine(imageDiff)?.nonAaDiffPixels).toBeGreaterThan(40);
      expect(verdict.failures.join("\n")).toContain("math-part:ML__frac-line");
    });

    it("still fails when the PDF bar sits more than 2px away", () => {
      const { verdict } = verdictFor(drawBarPage("pdf-far"));
      expect(verdict.failures.join("\n")).toContain("math-part:ML__frac-line");
    });
  });
});

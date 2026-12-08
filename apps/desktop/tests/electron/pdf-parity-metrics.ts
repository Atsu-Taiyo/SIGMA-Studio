import { createCanvas, loadImage } from "@napi-rs/canvas";
import type { Page } from "@playwright/test";

export const CSS_DPI = 96;
export const PDF_PT_PER_INCH = 72;
export const PDF_TO_CSS_SCALE = CSS_DPI / PDF_PT_PER_INCH;

export interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PageImage {
  pageIndex: number;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  png: Buffer;
  /** Page-local boxes of non-printing editor-only chrome (e.g. return marks, page-break guides). */
  editorChromeBoxes?: RectBox[];
}

export interface EditorTextRun {
  pageIndex: number;
  str: string;
  x: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
  baselineY: number;
  source: "body" | "math" | "running" | "overlay";
  /** Horizontal bounds of the containing block/column on the page (used when a text node wraps across lines). */
  containerLeft?: number;
  containerRight?: number;
}

export interface PdfTextItem {
  pageIndex: number;
  str: string;
  x: number;
  baselineY: number;
  width: number;
  height: number;
  fontName: string;
}

export interface PdfFontInfo {
  name: string;
  type3: boolean;
  embedded: boolean;
  sample: string;
}

export interface PdfPageInspection {
  pageIndex: number;
  widthPt: number;
  heightPt: number;
  image?: PageImage;
  textItems: PdfTextItem[];
  fullText: string;
  fonts: PdfFontInfo[];
}

export interface ImageDiffMetrics {
  pageIndex: number;
  width: number;
  height: number;
  interiorPixels: number;
  rawDiffPixels: number;
  visibleDiffPixels: number;
  nonAaDiffPixels: number;
  nonAaDiffRatio: number;
  maxChannelDiff: number;
  diffPng: Buffer;
}

export interface TextMatchSample {
  str: string;
  source: EditorTextRun["source"];
  editorX: number;
  editorBaselineY: number;
  pdfX: number;
  pdfBaselineY: number;
  dxPx: number;
  dyPx: number;
}

export interface CharCountMismatch {
  char: string;
  editorCount: number;
  pdfCount: number;
}

export interface TextDiffMetrics {
  pageIndex: number;
  editorRunCount: number;
  matchedCount: number;
  unmatchedCount: number;
  unmatchedSamples: string[];
  charCountMismatches: CharCountMismatch[];
  maxDxPx: number;
  p95DxPx: number;
  meanDxPx: number;
  maxDyPx: number;
  p95DyPx: number;
  meanDyPx: number;
  worstSamples: TextMatchSample[];
}

export interface ProfileEntry {
  stage: string;
  ms: number;
  pageIndex?: number;
}

export interface PdfProfileRecord {
  pageCount: number;
  success: boolean;
  totalMs: number;
  entries: ProfileEntry[];
}

/** Sums per-stage timings from one `[pdf-profile]` log record. */
export function summarizeProfileStages(record: PdfProfileRecord | undefined): Record<string, number> {
  const totals: Record<string, number> = {};
  if (!record) return totals;
  for (const entry of record.entries) {
    totals[entry.stage] = Number(((totals[entry.stage] ?? 0) + entry.ms).toFixed(3));
  }
  return totals;
}

/**
 * Waits until the editor canvas stops moving and fonts/images settle.
 */
export async function waitForEditorSettled(page: Page, timeoutMs = 60_000): Promise<number> {
  await page.evaluate(() => document.fonts?.ready).catch(() => undefined);
  const deadline = Date.now() + timeoutMs;
  let previous = "";
  let stable = 0;
  while (Date.now() < deadline) {
    const state = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLElement>(".editor-canvas .page-canvas");
      if (!canvas) return null;
      const pageCount = Number(canvas.dataset.pageCount ?? "0");
      const pageHeight = Number(canvas.dataset.pageHeight ?? "0");
      const pageStride = Number(canvas.dataset.pageStride ?? "0");
      if (!pageCount || !pageHeight || !pageStride) return null;
      const rect = canvas.getBoundingClientRect();
      const imagesPending = Array.from(canvas.querySelectorAll("img")).some((img) => !img.complete);
      if (imagesPending || document.fonts?.status === "loading") return null;
      const parts: (number | string)[] = [
        pageCount,
        Math.round(rect.width * 10),
        Math.round(rect.height * 10),
        canvas.querySelectorAll(".boxed-run-measuring").length,
      ];
      for (const el of Array.from(canvas.querySelectorAll<HTMLElement>("[data-sigma-doc-id],[data-overlay-shape-id]")).slice(0, 80)) {
        const r = el.getBoundingClientRect();
        parts.push(Math.round((r.top - rect.top) * 10), Math.round((r.left - rect.left) * 10));
      }
      return { pageCount, sig: parts.join(":") };
    });
    if (state && state.sig === previous) {
      stable += 1;
      if (stable >= 4) return state.pageCount;
    } else {
      stable = 0;
      previous = state?.sig ?? "";
    }
    await page.waitForTimeout(150);
  }
  throw new Error("Editor canvas did not settle before parity capture");
}

/**
 * Captures editor screen page images at 100% zoom (96 DPI, `--force-device-scale-factor=1`)
 * and extracts page-local text positions from the live editor DOM without mutating the document.
 *
 * Because an A4/B4 page can be taller than the editor scroller viewport, each page is captured
 * in unobstructed vertical strips and stitched into an exact page-sized RGBA bitmap.
 */
export async function captureEditorPages(
  page: Page,
  pageIndices: number[],
  options: { captureImages?: boolean } = {},
): Promise<{ images: Map<number, PageImage>; textRuns: Map<number, EditorTextRun[]> }> {
  const captureImages = options.captureImages ?? true;
  // Clear selection/focus and park pointer off-canvas so caret/hover chrome does not show up.
  await page.mouse.move(2, 2);
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    window.getSelection()?.removeAllRanges();
  });
  await page.waitForTimeout(100);

  const metrics = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".editor-canvas");
    const canvas = scroller?.querySelector<HTMLElement>(".page-canvas");
    if (!scroller || !canvas) throw new Error("Missing .editor-canvas or .page-canvas");
    const scale = Number(getComputedStyle(canvas).getPropertyValue("--editor-zoom")) || 1;
    const pageWidthPx = canvas.getBoundingClientRect().width / scale;
    const pageHeightPx = Number(canvas.dataset.pageHeight);
    const pageStridePx = Number(canvas.dataset.pageStride);
    const pageCount = Number(canvas.dataset.pageCount);
    const canvasOffsetInScroller = canvas.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    return { scale, pageWidthPx, pageHeightPx, pageStridePx, pageCount, canvasOffsetInScroller };
  });

  if (Math.abs(metrics.scale - 1) > 0.001) {
    throw new Error(`Expected editor zoom=1 for 96 DPI parity capture, got ${metrics.scale}`);
  }

  const images = new Map<number, PageImage>();
  const textRuns = new Map<number, EditorTextRun[]>();

  for (const pageIndex of pageIndices) {
    const pageTopInScroller = metrics.canvasOffsetInScroller + pageIndex * metrics.pageStridePx;
    const targetWidth = Math.round(metrics.pageWidthPx);
    const targetHeight = Math.round(metrics.pageHeightPx);
    const stitched = captureImages ? createCanvas(targetWidth, targetHeight) : null;
    const ctx = stitched ? stitched.getContext("2d") : null;
    if (ctx && stitched) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, stitched.width, stitched.height);
    }

    // Scroll to the top of this page so virtualized sheets/overlays mount.
    await page.evaluate((top) => {
      const scroller = document.querySelector<HTMLElement>(".editor-canvas");
      if (scroller) scroller.scrollTop = Math.max(0, Math.floor(top) - 16);
    }, pageTopInScroller);
    await page.waitForTimeout(180);

    if (captureImages && ctx && stitched) {
      let coveredY = 0;
      let guard = 0;
      while (coveredY < targetHeight && guard < 12) {
        guard += 1;
        await page.evaluate((top) => {
          const scroller = document.querySelector<HTMLElement>(".editor-canvas");
          if (scroller) scroller.scrollTop = Math.max(0, Math.floor(top));
        }, Math.max(0, pageTopInScroller + coveredY - 8));
        await page.waitForTimeout(120);

        const strip = await page.evaluate(({ index, startY, fullHeight, fullWidth }) => {
          const scroller = document.querySelector<HTMLElement>(".editor-canvas")!;
          const canvas = scroller.querySelector<HTMLElement>(".page-canvas")!;
          const stride = Number(canvas.dataset.pageStride);
          const scrollerRect = scroller.getBoundingClientRect();
          const canvasRect = canvas.getBoundingClientRect();
          const sheetLeftInt = Math.round(canvasRect.left);
          const sheetTopInt = Math.round(canvasRect.top + index * stride);

          // Intersect desired [startY, fullHeight) with unobstructed scroller interior.
          const safeScrollerTop = Math.ceil(scrollerRect.top) + 2;
          const safeScrollerBottom = Math.floor(scrollerRect.bottom) - 2;
          const safeScrollerLeft = Math.ceil(scrollerRect.left) + 1;
          const safeScrollerRight = Math.floor(scrollerRect.right) - 14;

          const desiredTop = sheetTopInt + startY;
          const desiredBottom = sheetTopInt + fullHeight;
          const clipTop = Math.max(safeScrollerTop, desiredTop);
          const clipBottom = Math.min(safeScrollerBottom, desiredBottom);
          const clipLeft = Math.max(safeScrollerLeft, sheetLeftInt);
          const clipRight = Math.min(safeScrollerRight, sheetLeftInt + fullWidth);
          return {
            clip: {
              x: clipLeft,
              y: clipTop,
              width: Math.max(0, clipRight - clipLeft),
              height: Math.max(0, clipBottom - clipTop),
            },
            destX: clipLeft - sheetLeftInt,
            destY: clipTop - sheetTopInt,
          };
        }, { index: pageIndex, startY: coveredY, fullHeight: targetHeight, fullWidth: targetWidth });

        if (strip.clip.width <= 0 || strip.clip.height <= 0) {
          throw new Error(`Unable to capture unobstructed strip for page ${pageIndex + 1} at y=${coveredY}`);
        }
        const rawPng = await page.screenshot({ clip: strip.clip, scale: "css" });
        const img = await loadImage(rawPng);
        ctx.drawImage(img, strip.destX, strip.destY);
        const nextCovered = strip.destY + strip.clip.height;
        if (nextCovered <= coveredY) break;
        coveredY = nextCovered;
      }

      const chromeBoxes = await page.evaluate((index) => {
        const canvas = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!;
        const stride = Number(canvas.dataset.pageStride);
        const pageHeight = Number(canvas.dataset.pageHeight);
        const canvasRect = canvas.getBoundingClientRect();
        const pageLeft = canvasRect.left;
        const pageTop = canvasRect.top + index * stride;
        const pageBottom = pageTop + pageHeight;
        const selector = [
          ".page-column-guides > *",
          ".layout-section-side-note",
          ".layout-section-column-resize-handle",
          ".problem-area-side-note",
          ".page-flow-page-break-marker",
          ".page-break-marker",
          ".overlay-comment-marker",
          ".block-comment-marker",
          ".ai-inline-catcher",
          ".graph2d-visibility-warning",
          ".text-formatting-mark",
        ].join(",");
        const boxes: Array<{ x: number; y: number; w: number; h: number }> = [];
        const maxArea = canvasRect.width * pageHeight * 0.08;
        for (const el of Array.from(canvas.querySelectorAll<HTMLElement>(selector))) {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          if (r.width * r.height > maxArea) continue;
          if (r.bottom < pageTop || r.top > pageBottom) continue;
          boxes.push({
            x: Math.floor(r.left - pageLeft) - 2,
            y: Math.floor(r.top - pageTop) - 2,
            w: Math.ceil(r.width) + 4,
            h: Math.ceil(r.height) + 4,
          });
        }
        return boxes;
      }, pageIndex);

      const rgba = ctx.getImageData(0, 0, targetWidth, targetHeight).data;
      images.set(pageIndex, {
        pageIndex,
        width: targetWidth,
        height: targetHeight,
        rgba,
        png: stitched.toBuffer("image/png"),
        editorChromeBoxes: chromeBoxes,
      });
    }

    // Ensure overlays on this page are mounted, then extract text positions.
    const runs = await page.evaluate((index) => {
      const scroller = document.querySelector<HTMLElement>(".editor-canvas")!;
      const canvas = scroller.querySelector<HTMLElement>(".page-canvas")!;
      const stride = Number(canvas.dataset.pageStride);
      const pageHeight = Number(canvas.dataset.pageHeight);
      const canvasRect = canvas.getBoundingClientRect();
      const pageLeft = canvasRect.left;
      const pageTop = canvasRect.top + index * stride;
      const pageBottom = pageTop + pageHeight;

      // Measure font ascent ratio once per unique (fontFamily, fontSize, fontWeight, fontStyle)
      // on an offscreen 2D canvas so we get baselineY without mutating the editor DOM.
      const measureCanvas = document.createElement("canvas");
      const measureCtx = measureCanvas.getContext("2d");
      const ascentRatioCache = new Map<string, number>();
      const getAscentRatio = (style: CSSStyleDeclaration): number => {
        const key = `${style.fontStyle}|${style.fontWeight}|${style.fontSize}|${style.fontFamily}`;
        const cached = ascentRatioCache.get(key);
        if (cached !== undefined) return cached;
        let ratio = 0.8;
        if (measureCtx) {
          measureCtx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const m = measureCtx.measureText("あAg");
          const ascent = m.fontBoundingBoxAscent || m.actualBoundingBoxAscent;
          const descent = m.fontBoundingBoxDescent || m.actualBoundingBoxDescent;
          if (ascent > 0 && ascent + descent > 0) {
            ratio = ascent / (ascent + descent);
          }
        }
        ascentRatioCache.set(key, ratio);
        return ratio;
      };

      const isHidden = (el: Element): boolean => {
        if (el.closest("[aria-hidden='true']")) {
          // MathLive/KaTeX, running headers/footers/page numbers (.page-running-region inside
          // .page-backdrop), and printed overlay shapes (tables, graphs, diagrams) render visual
          // text inside aria-hidden containers while keeping screen-reader text in .sr-only / .katex-mathml.
          if (!el.closest(".katex-html, .ML__base, .ML__mathlive, .page-running-region, .overlay-shape")) return true;
        }
        if (el.closest([
          ".katex-mathml",
          ".ML__sr-only",
          ".sr-only",
          "button",
          ".text-formatting-mark",
          ".page-running-options",
          ".page-running-edge",
          ".graph2d-visibility-warning",
          ".page-column-guides",
          ".page-content-guide",
          ".page-margin-ruler",
          ".page-layout-controls",
          ".box-layout-section-side-note-layer",
          ".layout-section-side-note",
          ".layout-section-column-resize-handle",
          ".problem-area-side-note",
          ".page-flow-page-break-marker",
          ".page-break-marker",
          ".overlay-comment-marker",
          ".block-comment-marker",
          ".ai-inline-catcher",
        ].join(","))) {
          return true;
        }
        const style = getComputedStyle(el);
        return style.display === "none" || style.visibility === "hidden" || style.opacity === "0";
      };

      const collected: Array<{
        pageIndex: number;
        str: string;
        x: number;
        top: number;
        bottom: number;
        width: number;
        height: number;
        baselineY: number;
        source: "body" | "math" | "running" | "overlay";
        containerLeft?: number;
        containerRight?: number;
      }> = [];

      const walker = document.createTreeWalker(canvas, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const raw = node.textContent ?? "";
        const leadingMatch = raw.match(/^[\s\u200b\u3000]+/);
        const trailingMatch = raw.match(/[\s\u200b\u3000]+$/);
        const startOffset = leadingMatch ? leadingMatch[0].length : 0;
        const endOffset = raw.length - (trailingMatch ? trailingMatch[0].length : 0);
        if (endOffset <= startOffset) continue;
        const trimmed = raw.slice(startOffset, endOffset).replace(/\u200b/g, "");
        if (!trimmed) continue;
        const parent = node.parentElement;
        if (!parent || isHidden(parent)) continue;

        range.setStart(node, startOffset);
        range.setEnd(node, endOffset);
        const isCombiningOnly = /^\p{M}+$/u.test(trimmed);
        let rects = Array.from(range.getClientRects()).filter((r) =>
          isCombiningOnly ? r.height > 0.2 : (r.width > 0.2 && r.height > 0.2),
        );
        if (rects.length === 0 && isCombiningOnly) {
          const pRect = parent.getBoundingClientRect();
          if (pRect.height > 0.2) rects = [pRect];
        }
        if (rects.length === 0) continue;

        const style = getComputedStyle(parent);
        const ascentRatio = getAscentRatio(style);
        const source: "body" | "math" | "running" | "overlay" = parent.closest(".page-running-region")
          ? "running"
          : parent.closest(".inline-math-node, .katex, .ML__mathlive")
            ? "math"
            : parent.closest(".overlay-shape")
              ? "overlay"
              : "body";

        // Keep only rects whose vertical midpoint lies inside this page band.
        const matchingRects = rects.filter((r) => {
          const midY = (r.top + r.bottom) / 2;
          return midY >= pageTop - 1 && midY <= pageBottom + 1;
        });
        if (matchingRects.length === 0) continue;

        const block = parent.closest("p, h1, h2, h3, h4, h5, h6, li, td, th, .overlay-shape, .page-running-region") ?? parent;
        const blockRect = block.getBoundingClientRect();
        const containerLeft = blockRect.left - pageLeft;
        const containerRight = blockRect.right - pageLeft;

        // Fast path: single-line text node.
        if (rects.length === 1) {
          const first = matchingRects[0];
          const top = first.top - pageTop;
          collected.push({
            pageIndex: index,
            str: trimmed,
            x: first.left - pageLeft,
            top,
            bottom: first.bottom - pageTop,
            width: first.width,
            height: first.height,
            baselineY: top + first.height * ascentRatio,
            source,
            containerLeft,
            containerRight,
          });
          continue;
        }

        // Multi-line text node: split into exact visual lines so line-break positions are
        // verified directly and wrapped lines cannot interleave tall inline math or columns.
        interface LineSeg {
          text: string;
          left: number;
          right: number;
          top: number;
          bottom: number;
        }
        const lines: LineSeg[] = [];
        let cur: LineSeg | null = null;
        let pos = startOffset;
        while (pos < endOffset) {
          const cp = raw.codePointAt(pos) ?? 0;
          const step = cp > 0xffff ? 2 : 1;
          const ch = raw.slice(pos, pos + step);
          pos += step;
          if (ch === "\u200b") continue;
          range.setStart(node, pos - step);
          range.setEnd(node, pos);
          const chRect = Array.from(range.getClientRects()).find((r) => r.width > 0.1 && r.height > 0.1);
          if (!chRect) {
            if (cur) cur.text += ch;
            continue;
          }
          if (cur && Math.abs(chRect.top - cur.top) <= Math.max(4, cur.bottom - cur.top) * 0.5) {
            cur.text += ch;
            cur.left = Math.min(cur.left, chRect.left);
            cur.right = Math.max(cur.right, chRect.right);
            cur.top = Math.min(cur.top, chRect.top);
            cur.bottom = Math.max(cur.bottom, chRect.bottom);
          } else {
            if (cur) lines.push(cur);
            cur = { text: ch, left: chRect.left, right: chRect.right, top: chRect.top, bottom: chRect.bottom };
          }
        }
        if (cur) lines.push(cur);

        for (const line of lines) {
          const lineStr = line.text.trim();
          if (!lineStr) continue;
          const midY = (line.top + line.bottom) / 2;
          if (midY < pageTop - 1 || midY > pageBottom + 1) continue;
          const top = line.top - pageTop;
          const height = line.bottom - line.top;
          collected.push({
            pageIndex: index,
            str: lineStr,
            x: line.left - pageLeft,
            top,
            bottom: line.bottom - pageTop,
            width: line.right - line.left,
            height,
            baselineY: top + height * ascentRatio,
            source,
            containerLeft,
            containerRight,
          });
        }
      }

      // Include CSS ::marker numerals for ordered lists (<ol> > li) because Chromium emits them
      // as text in the PDF even though ::marker is not a DOM text node.
      for (const ol of Array.from(canvas.querySelectorAll<HTMLOListElement>("ol"))) {
        if (isHidden(ol)) continue;
        const startNum = Number.isFinite(ol.start) && ol.start > 0 ? ol.start : 1;
        const items = Array.from(ol.children).filter((child): child is HTMLLIElement => child.tagName === "LI");
        items.forEach((li, liIdx) => {
          if (isHidden(li)) return;
          const liStyle = getComputedStyle(li);
          if (liStyle.listStyleType !== "decimal") return;
          const liRect = li.getBoundingClientRect();
          if (liRect.width <= 0 || liRect.height <= 0) return;
          const firstChildRect = li.firstElementChild?.getBoundingClientRect() ?? liRect;
          const midY = (firstChildRect.top + firstChildRect.bottom) / 2;
          if (midY < pageTop - 1 || midY > pageBottom + 1) return;
          const fontSize = parseFloat(liStyle.fontSize) || 16;
          const markerWidth = fontSize * 1.15;
          const top = firstChildRect.top - pageTop;
          const height = firstChildRect.height;
          collected.push({
            pageIndex: index,
            str: `${startNum + liIdx}.`,
            x: firstChildRect.left - pageLeft - markerWidth,
            top,
            bottom: firstChildRect.bottom - pageTop,
            width: markerWidth,
            height,
            baselineY: top + height * getAscentRatio(liStyle),
            source: "body",
          });
        });
      }

      return collected;
    }, pageIndex);

    textRuns.set(pageIndex, runs);
  }

  return { images, textRuns };
}

/**
 * Inspects a saved PDF using pdfjs-dist at exact 96 DPI (`scale = 96 / 72`) so page pixel
 * dimensions and text CSS coordinates match the 100% editor canvas 1:1.
 */
export async function inspectPdf(
  pdfBytes: Uint8Array,
  options: { renderPageIndices?: number[] } = {},
): Promise<{ pageCount: number; pages: PdfPageInspection[] }> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loading = getDocument({ data: Uint8Array.from(pdfBytes), verbosity: 0, fontExtraProperties: true });
  const renderSet = options.renderPageIndices ? new Set(options.renderPageIndices) : null;
  try {
    const pdf = await loading.promise;
    const pages: PdfPageInspection[] = [];
    for (let pageIndex = 0; pageIndex < pdf.numPages; pageIndex += 1) {
      const pdfPage = await pdf.getPage(pageIndex + 1);
      const [left, bottom, right, top] = pdfPage.view;
      const cssViewport = pdfPage.getViewport({ scale: PDF_TO_CSS_SCALE });
      const content = await pdfPage.getTextContent();
      const rawItems = content.items.filter((item): item is Extract<typeof item, { str: string }> => "str" in item);

      let image: PageImage | undefined;
      const shouldRender = renderSet === null || renderSet.has(pageIndex);
      if (shouldRender) {
        const width = Math.round(cssViewport.width);
        const height = Math.round(cssViewport.height);
        const canvas = createCanvas(width, height);
        const context = canvas.getContext("2d");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, width, height);
        await pdfPage.render({
          canvas: null,
          canvasContext: context as unknown as CanvasRenderingContext2D,
          viewport: cssViewport,
        }).promise;
        image = {
          pageIndex,
          width,
          height,
          rgba: context.getImageData(0, 0, width, height).data,
          png: canvas.toBuffer("image/png"),
        };
      }

      const textItems: PdfTextItem[] = [];
      const fonts = new Map<string, PdfFontInfo>();
      for (const item of rawItems) {
        if (shouldRender) {
          try {
            const font = pdfPage.commonObjs.get(item.fontName) as { name?: string; isType3Font?: boolean; missingFile?: boolean };
            const name = (font.name ?? "(unnamed)").replace(/^[A-Z]{6}\+/, "");
            const entry = fonts.get(name) ?? { name, type3: Boolean(font.isType3Font), embedded: !font.missingFile, sample: "" };
            if (entry.sample.length < 24 && item.str.trim()) entry.sample += item.str.trim();
            fonts.set(name, entry);
          } catch {
            // commonObjs may not have font loaded if page was not rendered
          }
        }
        const trimmed = item.str.replace(/\u200b/g, "").trim();
        if (!trimmed) continue;
        const [x, baselineY] = cssViewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        textItems.push({
          pageIndex,
          str: trimmed,
          x,
          baselineY,
          width: item.width * PDF_TO_CSS_SCALE,
          height: item.height * PDF_TO_CSS_SCALE,
          fontName: item.fontName,
        });
      }

      pages.push({
        pageIndex,
        widthPt: right - left,
        heightPt: top - bottom,
        image,
        textItems,
        fullText: rawItems.map((item) => item.str).join(""),
        fonts: [...fonts.values()],
      });
      pdfPage.cleanup();
    }
    return { pageCount: pdf.numPages, pages };
  } finally {
    await loading.destroy();
  }
}

/**
 * Compares an editor page bitmap and a PDF page bitmap at matching 96 DPI.
 *
 * Excludes the outermost `borderInsetPx` (default 2px) where `.a4-page-sheet` draws its
 * screen-only 1px inset paper border box-shadow. Distinguishes subtle Chromium-vs-PDF.js
 * glyph antialiasing/hinting (`visibleDiffPixels`) from genuine positional or content
 * mismatches (`nonAaDiffPixels`, where no pixel within a 1px neighborhood matches).
 */
export function comparePageImages(
  editor: PageImage,
  pdf: PageImage,
  options: { borderInsetPx?: number; channelThreshold?: number } = {},
): ImageDiffMetrics {
  const border = options.borderInsetPx ?? 2;
  const threshold = options.channelThreshold ?? 24;
  const width = Math.min(editor.width, pdf.width);
  const height = Math.min(editor.height, pdf.height);
  const diffCanvas = createCanvas(width, height);
  const diffCtx = diffCanvas.getContext("2d");
  const diffData = diffCtx.createImageData(width, height);

  let interiorPixels = 0;
  let rawDiffPixels = 0;
  let visibleDiffPixels = 0;
  let nonAaDiffPixels = 0;
  let maxChannelDiff = 0;

  const pixelAt = (rgba: Uint8ClampedArray, w: number, x: number, y: number): [number, number, number] => {
    const o = (y * w + x) * 4;
    return [rgba[o], rgba[o + 1], rgba[o + 2]];
  };

  const closeEnough = (a: [number, number, number], b: [number, number, number], tol: number) =>
    Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;

  const chromeBoxes = editor.editorChromeBoxes ?? [];
  const inChrome = (x: number, y: number): boolean => {
    for (let i = 0; i < chromeBoxes.length; i += 1) {
      const b = chromeBoxes[i];
      if (x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) return true;
    }
    return false;
  };

  const luminance = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

  for (let y = 0; y < height; y += 1) {
    const inBorder = y < border || y >= height - border;
    for (let x = 0; x < width; x += 1) {
      const oE = (y * editor.width + x) * 4;
      const oP = (y * pdf.width + x) * 4;
      const oD = (y * width + x) * 4;

      const er = editor.rgba[oE];
      const eg = editor.rgba[oE + 1];
      const eb = editor.rgba[oE + 2];
      const pr = pdf.rgba[oP];
      const pg = pdf.rgba[oP + 1];
      const pb = pdf.rgba[oP + 2];

      if (inBorder || x < border || x >= width - border || inChrome(x, y)) {
        diffData.data[oD] = 240;
        diffData.data[oD + 1] = 240;
        diffData.data[oD + 2] = 240;
        diffData.data[oD + 3] = 255;
        continue;
      }

      interiorPixels += 1;
      const maxDelta = Math.max(Math.abs(er - pr), Math.abs(eg - pg), Math.abs(eb - pb));
      if (maxDelta > maxChannelDiff) maxChannelDiff = maxDelta;
      if (maxDelta > 0) rawDiffPixels += 1;

      if (maxDelta <= threshold) {
        // Dimmed background copy for context.
        diffData.data[oD] = Math.round(255 - (255 - pr) * 0.25);
        diffData.data[oD + 1] = Math.round(255 - (255 - pg) * 0.25);
        diffData.data[oD + 2] = Math.round(255 - (255 - pb) * 0.25);
        diffData.data[oD + 3] = 255;
        continue;
      }

      visibleDiffPixels += 1;

      // Structural ink check: Chromium (CoreText/FreeType) vs PDF.js (@napi-rs/canvas Skia)
      // rasterize thin strokes with different gamma/darkness at identical positions.
      // Flag a pixel as a real structural/positional diff only if ink exists in one image
      // without matching ink/color presence in a 3x3 neighborhood of the other image.
      const inkE = luminance(er, eg, eb) < 235;
      const inkP = luminance(pr, pg, pb) < 235;
      let structuralMatch = false;

      if (inkE && inkP) {
        // Both have ink at this exact pixel; check hue similarity (ignore gamma darkness difference).
        const eMax = Math.max(er, eg, eb);
        const eMin = Math.min(er, eg, eb);
        const pMax = Math.max(pr, pg, pb);
        const pMin = Math.min(pr, pg, pb);
        const eChroma = eMax - eMin;
        const pChroma = pMax - pMin;
        if (eChroma < 45 && pChroma < 45) {
          structuralMatch = true;
        } else {
          const eHueDiff = Math.max(Math.abs((er - eMin) - (pr - pMin)), Math.abs((eg - eMin) - (pg - pMin)), Math.abs((eb - eMin) - (pb - pMin)));
          if (eHueDiff <= 90) structuralMatch = true;
        }
      }

      if (!structuralMatch) {
        let nearEInP = !inkE;
        let nearPInE = !inkP;
        const cE: [number, number, number] = [er, eg, eb];
        const cP: [number, number, number] = [pr, pg, pb];
        for (let dy = -1; dy <= 1 && (!nearEInP || !nearPInE); dy += 1) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            const nP = pixelAt(pdf.rgba, pdf.width, nx, ny);
            const nE = pixelAt(editor.rgba, editor.width, nx, ny);
            if (!nearEInP && (closeEnough(cE, nP, threshold + 25) || (inkE && luminance(nP[0], nP[1], nP[2]) < 225))) {
              nearEInP = true;
            }
            if (!nearPInE && (closeEnough(cP, nE, threshold + 25) || (inkP && luminance(nE[0], nE[1], nE[2]) < 225))) {
              nearPInE = true;
            }
          }
        }
        structuralMatch = nearEInP && nearPInE;
      }

      if (structuralMatch) {
        // Antialiasing / hinting / gamma difference at same location: amber
        diffData.data[oD] = 245;
        diffData.data[oD + 1] = 190;
        diffData.data[oD + 2] = 60;
        diffData.data[oD + 3] = 255;
      } else {
        nonAaDiffPixels += 1;
        // Genuine structural / positional difference: crimson
        diffData.data[oD] = 225;
        diffData.data[oD + 1] = 29;
        diffData.data[oD + 2] = 72;
        diffData.data[oD + 3] = 255;
      }
    }
  }

  diffCtx.putImageData(diffData, 0, 0);
  return {
    pageIndex: editor.pageIndex,
    width,
    height,
    interiorPixels,
    rawDiffPixels,
    visibleDiffPixels,
    nonAaDiffPixels,
    nonAaDiffRatio: interiorPixels > 0 ? nonAaDiffPixels / interiorPixels : 0,
    maxChannelDiff,
    diffPng: diffCanvas.toBuffer("image/png"),
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx];
}

/**
 * Matches editor DOM text runs against PDF extracted text items on the same page.
 * Handles PDF font-subset splitting (where one editor text node is emitted as multiple PDF
 * text items) by matching the leading characters of each editor run to the nearest PDF item.
 */
export interface PageParityThresholds {
  maxNonAaDiffRatio: number;
  maxP95TextDxPx: number;
  maxP95TextDyPx: number;
  /** Defaults to 0 so any missing body, header, footer, page number, math, or overlay text fails parity. */
  maxUnmatchedRuns?: number;
}

export interface PageParityVerdict {
  ok: boolean;
  failures: string[];
}

export function evaluatePageParity(
  imageDiff: ImageDiffMetrics,
  textDiff: TextDiffMetrics,
  thresholds: PageParityThresholds,
): PageParityVerdict {
  const failures: string[] = [];
  const maxUnmatched = thresholds.maxUnmatchedRuns ?? 0;
  if (imageDiff.nonAaDiffRatio > thresholds.maxNonAaDiffRatio) {
    failures.push(
      `page ${imageDiff.pageIndex + 1} non-AA pixel diff ratio ${imageDiff.nonAaDiffRatio.toFixed(6)} > ${thresholds.maxNonAaDiffRatio}`,
    );
  }
  if (textDiff.unmatchedCount > maxUnmatched) {
    failures.push(
      `page ${textDiff.pageIndex + 1} missing/unmatched editor text (${textDiff.unmatchedCount} > ${maxUnmatched}): ${textDiff.unmatchedSamples.join(", ")}`,
    );
  }
  if (textDiff.charCountMismatches.length > 0) {
    const sample = textDiff.charCountMismatches
      .slice(0, 10)
      .map((m) => `'${m.char}'(editor=${m.editorCount},pdf=${m.pdfCount})`)
      .join(", ");
    failures.push(
      `page ${textDiff.pageIndex + 1} character count mismatch (${textDiff.charCountMismatches.length} distinct chars): ${sample}`,
    );
  }
  if (textDiff.p95DxPx > thresholds.maxP95TextDxPx) {
    failures.push(
      `page ${textDiff.pageIndex + 1} p95 text dx ${textDiff.p95DxPx}px > ${thresholds.maxP95TextDxPx}px`,
    );
  }
  if (textDiff.p95DyPx > thresholds.maxP95TextDyPx) {
    failures.push(
      `page ${textDiff.pageIndex + 1} p95 text dy ${textDiff.p95DyPx}px > ${thresholds.maxP95TextDyPx}px`,
    );
  }
  return { ok: failures.length === 0, failures };
}

export function comparePageTextPositions(
  pageIndex: number,
  editorRuns: readonly EditorTextRun[],
  pdfItems: readonly PdfTextItem[],
): TextDiffMetrics {
  const matches: TextMatchSample[] = [];
  const unmatched: string[] = [];

  // Normalize whitespace and minus sign variants without dropping any visible characters.
  const norm = (s: string) => s.replace(/[\s\u200b\u3000]+/g, "").replace(/\u2212/g, "-");

  // 1. Page-level character multiset comparison (independent of PDF.js item coalescing/splitting).
  const editorCharCounts = new Map<string, number>();
  for (const run of editorRuns) {
    for (const ch of Array.from(norm(run.str))) {
      editorCharCounts.set(ch, (editorCharCounts.get(ch) ?? 0) + 1);
    }
  }
  const pdfCharCounts = new Map<string, number>();
  const pdfItemChars = pdfItems.map((item) => Array.from(norm(item.str)));
  for (const chars of pdfItemChars) {
    for (const ch of chars) {
      pdfCharCounts.set(ch, (pdfCharCounts.get(ch) ?? 0) + 1);
    }
  }
  const allChars = new Set([...editorCharCounts.keys(), ...pdfCharCounts.keys()]);
  const charCountMismatches: CharCountMismatch[] = [];
  for (const ch of allChars) {
    const editorCount = editorCharCounts.get(ch) ?? 0;
    const pdfCount = pdfCharCounts.get(ch) ?? 0;
    if (editorCount !== pdfCount) {
      charCountMismatches.push({ char: ch, editorCount, pdfCount });
    }
  }
  charCountMismatches.sort(
    (a, b) => Math.abs(b.editorCount - b.pdfCount) - Math.abs(a.editorCount - a.pdfCount) || a.char.localeCompare(b.char),
  );

  // 2. 1-to-1 character-slot positional matching: each PDF character occurrence can be consumed
  // at most once so missing repeated glyphs (e.g. "x+x" -> "x+" or "ああ" -> "あ") cannot reuse
  // an already-matched occurrence.
  const usedSlots: boolean[][] = pdfItemChars.map((chars) => new Array<boolean>(chars.length).fill(false));
  const pdfIndicesInReadingOrder = pdfItems
    .map((_, idx) => idx)
    .sort((a, b) => Math.round(pdfItems[a].baselineY / 4) - Math.round(pdfItems[b].baselineY / 4) || pdfItems[a].x - pdfItems[b].x);
  const runsInReadingOrder = [...editorRuns].sort(
    (a, b) => Math.round(a.baselineY / 4) - Math.round(b.baselineY / 4) || a.x - b.x,
  );

  interface CharSlot {
    itemIndex: number;
    charOffset: number;
    ch: string;
    item: PdfTextItem;
  }

  const collectUnusedSlots = (itemIndices: number[]): CharSlot[] => {
    const slots: CharSlot[] = [];
    for (const itemIndex of itemIndices) {
      const chars = pdfItemChars[itemIndex];
      const used = usedSlots[itemIndex];
      const item = pdfItems[itemIndex];
      for (let charOffset = 0; charOffset < chars.length; charOffset += 1) {
        if (!used[charOffset]) {
          slots.push({ itemIndex, charOffset, ch: chars[charOffset], item });
        }
      }
    }
    return slots;
  };

  const findBestContiguousMatch = (
    slots: CharSlot[],
    targetChars: string[],
    run: EditorTextRun,
  ): { startIdx: number; firstItem: PdfTextItem; dx: number; dy: number; dist: number } | null => {
    const len = targetChars.length;
    if (len === 0 || slots.length < len) return null;
    let best: { startIdx: number; firstItem: PdfTextItem; dx: number; dy: number; dist: number } | null = null;
    for (let s = 0; s <= slots.length - len; s += 1) {
      let ok = true;
      for (let k = 0; k < len; k += 1) {
        if (slots[s + k].ch !== targetChars[k]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      const first = slots[s];
      const dy = first.item.baselineY - run.baselineY;
      if (Math.abs(dy) > 10) continue;

      let dx: number;
      let dist: number;
      if (first.charOffset === 0) {
        dx = first.item.x - run.x;
        if (Math.abs(dx) > 14) continue;
        dist = Math.hypot(dx, dy);
      } else {
        // Interior substring inside a coalesced PDF.js item (e.g. "x dx", "+ 1)").
        if (run.x < first.item.x - 6 || run.x > first.item.x + Math.max(first.item.width, 4) + 8) continue;
        dx = 0;
        dist = Math.abs(dy) + 0.01;
      }
      if (!best || dist < best.dist) {
        best = { startIdx: s, firstItem: first.item, dx, dy, dist };
      }
    }
    return best;
  };

  for (const run of runsInReadingOrder) {
    const targetChars = Array.from(norm(run.str));
    if (targetChars.length === 0) continue;

    const sameLineIndices = pdfItems
      .map((_, idx) => idx)
      .filter((idx) => {
        const item = pdfItems[idx];
        return Math.abs(item.baselineY - run.baselineY) <= 10
          && item.x + Math.max(item.width, 2) >= run.x - 14
          && item.x <= run.x + Math.max(run.width, 8) + 24;
      })
      .sort((a, b) => pdfItems[a].x - pdfItems[b].x);

    let matchedSlots = collectUnusedSlots(sameLineIndices);
    let found = findBestContiguousMatch(matchedSlots, targetChars, run);

    if (!found && (run.source === "body" || run.source === "overlay")) {
      // Multi-line wrapped paragraphs/labels span multiple lines below run.baselineY within their column/block.
      const minX = run.containerLeft !== undefined ? run.containerLeft - 10 : -Infinity;
      const maxX = run.containerRight !== undefined ? run.containerRight + 10 : Infinity;
      const blockIndices = pdfIndicesInReadingOrder.filter((idx) => {
        const item = pdfItems[idx];
        return item.baselineY >= run.baselineY - 12 && item.x >= minX && item.x <= maxX;
      });
      matchedSlots = collectUnusedSlots(blockIndices);
      found = findBestContiguousMatch(matchedSlots, targetChars, run);
    }

    if (found) {
      for (let k = 0; k < targetChars.length; k += 1) {
        const slot = matchedSlots[found.startIdx + k];
        usedSlots[slot.itemIndex][slot.charOffset] = true;
      }
      matches.push({
        str: run.str.slice(0, 24),
        source: run.source,
        editorX: Number(run.x.toFixed(2)),
        editorBaselineY: Number(run.baselineY.toFixed(2)),
        pdfX: Number(found.firstItem.x.toFixed(2)),
        pdfBaselineY: Number(found.firstItem.baselineY.toFixed(2)),
        dxPx: Number(Math.abs(found.dx).toFixed(2)),
        dyPx: Number(Math.abs(found.dy).toFixed(2)),
      });
    } else {
      unmatched.push(`${run.source}:${run.str.slice(0, 20)}`);
    }
  }

  const dxs = matches.map((m) => m.dxPx).sort((a, b) => a - b);
  const dys = matches.map((m) => m.dyPx).sort((a, b) => a - b);
  const mean = (arr: number[]) => arr.length === 0 ? 0 : arr.reduce((a, b) => a + b, 0) / arr.length;
  const worstSamples = [...matches]
    .sort((a, b) => Math.hypot(b.dxPx, b.dyPx) - Math.hypot(a.dxPx, a.dyPx))
    .slice(0, 5);

  return {
    pageIndex,
    editorRunCount: matches.length + unmatched.length,
    matchedCount: matches.length,
    unmatchedCount: unmatched.length,
    unmatchedSamples: unmatched.slice(0, 10),
    charCountMismatches,
    maxDxPx: Number((dxs[dxs.length - 1] ?? 0).toFixed(2)),
    p95DxPx: Number(percentile(dxs, 0.95).toFixed(2)),
    meanDxPx: Number(mean(dxs).toFixed(2)),
    maxDyPx: Number((dys[dys.length - 1] ?? 0).toFixed(2)),
    p95DyPx: Number(percentile(dys, 0.95).toFixed(2)),
    meanDyPx: Number(mean(dys).toFixed(2)),
    worstSamples,
  };
}

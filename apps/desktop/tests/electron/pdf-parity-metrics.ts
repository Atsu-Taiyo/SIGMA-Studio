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

export type PageRegionKind = "line" | "math" | "math-part" | "figure";

export interface PageRegion extends RectBox {
  kind: PageRegionKind;
  label: string;
  /**
   * A math rule at most 3px tall (fraction bar, radical or over/underline). The screen snaps such a
   * line to the pixel grid while the PDF draws it at its true position, blurred over two rows, so
   * its region is compared by each column's ink (see {@link thinRuleColumnsMatch}), not pixel by pixel.
   */
  thinRule?: boolean;
}

export interface PageImage {
  pageIndex: number;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  png: Buffer;
  /** Page-local boxes of non-printing editor-only chrome (e.g. return marks, page-break guides). */
  editorChromeBoxes?: RectBox[];
  /** Page-local semantic regions extracted from the editor DOM (lines, math, math sub-parts, figures). */
  regions?: PageRegion[];
}

export interface EditorCharPosition {
  ch: string;
  x: number;
  width: number;
  baselineY: number;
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
  /** Per-character (non-whitespace) page-local positions extracted from DOM Range rects. */
  chars?: EditorCharPosition[];
}

export interface PdfTextItem {
  pageIndex: number;
  str: string;
  /** Raw un-trimmed string from PDF.js (excluding zero-width spaces) to track leading/trailing whitespace offsets. */
  rawStr?: string;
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

export interface PageDetail {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  /** Picture pixels per CSS px. */
  scale: number;
}

export interface PdfPageInspection {
  pageIndex: number;
  widthPt: number;
  heightPt: number;
  image?: PageImage;
  /** The same page drawn `scale` times finer, when `inspectPdf` was asked for one (`detailScale`). */
  detail?: PageDetail;
  textItems: PdfTextItem[];
  fullText: string;
  fonts: PdfFontInfo[];
}

export interface RegionImageDiffMetrics {
  kind: PageRegionKind;
  label: string;
  box: RectBox;
  interiorPixels: number;
  inkPixels: number;
  nonAaDiffPixels: number;
  nonAaDiffRatio: number;
  nonAaInkDiffRatio: number;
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
  regionCount: number;
  regions: RegionImageDiffMetrics[];
  worstRegions: RegionImageDiffMetrics[];
  maxRegionNonAaDiffRatioByKind: Partial<Record<PageRegionKind, number>>;
  maxRegionNonAaInkDiffRatioByKind: Partial<Record<PageRegionKind, number>>;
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
  editorCharCount: number;
  matchedCharCount: number;
  unmatchedSamples: string[];
  /** The runs behind {@link unmatchedCount}, with where they are on the page. */
  unmatchedRuns: EditorTextRun[];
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
 * A modal over the editor (an idle invitation such as the GitHub Star prompt opens once a session has
 * been idle long enough) covers the page in the screenshot and hides the whole app shell from the text
 * walk (`aria-hidden`), so a capture under it compares a covered editor with the PDF. Stop instead.
 */
async function assertNoModalOverEditor(page: Page): Promise<void> {
  const modal = await page.evaluate(() => {
    const surface = document.querySelector<HTMLElement>('[aria-modal="true"]');
    return surface ? (surface.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80) || surface.className : null;
  });
  if (modal !== null) throw new Error(`A dialog covers the editor during the parity capture: ${modal}`);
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

    await assertNoModalOverEditor(page);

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

    // Ensure overlays on this page are mounted, then extract per-character text positions and semantic regions.
    const extracted = await page.evaluate((index) => {
      const scroller = document.querySelector<HTMLElement>(".editor-canvas")!;
      const canvas = scroller.querySelector<HTMLElement>(".page-canvas")!;
      const stride = Number(canvas.dataset.pageStride);
      const pageHeight = Number(canvas.dataset.pageHeight);
      const canvasRect = canvas.getBoundingClientRect();
      const pageWidth = canvasRect.width;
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
          if (!el.closest(".katex-html, .ML__base, .ML__mathlive, .ML__latex, .page-running-region, .overlay-shape")) return true;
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

      // The area of an element the paper shows, in client px (as `clipOf` in
      // tests/layout-audit/box-measure.ts, on both axes). A block cut by a page or column break stays
      // whole in the DOM: its source shows only its top (`--text-flow-box-fragment-visible-height` /
      // `--flow-extension-visible-height` and the clip-path inset written from it, which also cuts a
      // formula wider than the column at its right edge), and the continuation shows the rest through
      // a viewport that cuts its content. What is cut away is printed on another page or not at all,
      // so it must not count here. The editor's scroll area only decides what is on screen, so the
      // chain stops there.
      type Sides = { top: number; bottom: number; left: number; right: number };
      // `inkLeft`/`inkRight` are where the cut falls on ink: Chromium's PDF cuts an `overflow` on a whole
      // pixel of the paper, and a `clip-path` exactly where it is written. So an
      // `overflow` ending at 640.5px shows a glyph that starts at 640.8px, and one ending at 640.4px cuts
      // it at 640px. Box edges, which are not rounded, are held to `left`/`right`.
      type Clip = Sides & { inkLeft: number; inkRight: number };
      const onPixel = (x: number) => pageLeft + Math.round(x - pageLeft);
      const insetOf = (clipPath: string, width: number, height: number): Sides | null => {
        const body = clipPath.slice(clipPath.indexOf("(") + 1, clipPath.lastIndexOf(")"));
        const values: string[] = [];
        let depth = 0;
        let current = "";
        for (const char of body) {
          depth += char === "(" ? 1 : char === ")" ? -1 : 0;
          if (depth === 0 && /\s/.test(char)) {
            if (current) values.push(current);
            current = "";
          } else current += char;
        }
        if (current) values.push(current);
        const round = values.indexOf("round");
        const edges = round >= 0 ? values.slice(0, round) : values;
        if (!edges.length) return null;
        const [top, right = top, bottom = top, left = right] = edges as [string, ...string[]];
        // calc()/max() with % only the browser resolves: `top`/`left` take the containing block's
        // height/width for %, and negative values.
        const box = document.createElement("div");
        box.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;visibility:hidden;pointer-events:none`;
        const probe = document.createElement("div");
        probe.style.cssText = "position:absolute;left:0;top:0;width:0;height:0";
        box.append(probe);
        document.body.append(box);
        const resolve = (value: string, axis: "top" | "left") => {
          probe.style[axis] = "";
          probe.style[axis] = value;
          const resolved = probe.style[axis] ? probe.getBoundingClientRect()[axis] - box.getBoundingClientRect()[axis] : Number.NaN;
          probe.style[axis] = "0";
          return resolved;
        };
        const inset = { top: resolve(top, "top"), bottom: resolve(bottom, "top"), left: resolve(left, "left"), right: resolve(right, "left") };
        box.remove();
        return Object.values(inset).every(Number.isFinite) ? inset : null;
      };
      const clipCache = new Map<Element, Clip>();
      const clipOf = (element: Element | null): Clip => {
        if (!element || element === document.body || element === scroller) return { top: -Infinity, bottom: Infinity, left: -Infinity, right: Infinity, inkLeft: -Infinity, inkRight: Infinity };
        const cached = clipCache.get(element);
        if (cached) return cached;
        const style = getComputedStyle(element);
        const clip = { ...clipOf(element.parentElement) };
        const rect = element.getBoundingClientRect();
        if (style.overflowY !== "visible") {
          clip.top = Math.max(clip.top, rect.top);
          clip.bottom = Math.min(clip.bottom, rect.bottom);
        }
        if (style.overflowX !== "visible") {
          clip.left = Math.max(clip.left, rect.left);
          clip.right = Math.min(clip.right, rect.right);
          clip.inkLeft = Math.max(clip.inkLeft, onPixel(rect.left));
          clip.inkRight = Math.min(clip.inkRight, onPixel(rect.right));
        }
        if (style.clipPath.startsWith("inset(")) {
          const inset = insetOf(style.clipPath, rect.width, rect.height);
          if (inset) {
            clip.top = Math.max(clip.top, rect.top + inset.top);
            clip.bottom = Math.min(clip.bottom, rect.bottom - inset.bottom);
            clip.left = Math.max(clip.left, rect.left + inset.left);
            clip.right = Math.min(clip.right, rect.right - inset.right);
            clip.inkLeft = Math.max(clip.inkLeft, rect.left + inset.left);
            clip.inkRight = Math.min(clip.inkRight, rect.right - inset.right);
          }
        }
        const band = element instanceof HTMLElement
          ? element.classList.contains("text-flow-box-fragment-source") ? "--text-flow-box-fragment-visible-height" : element.hasAttribute("data-flow-extension-fragment-source") ? "--flow-extension-visible-height" : null
          : null;
        const visible = band ? Number.parseFloat((element as HTMLElement).style.getPropertyValue(band)) : Number.NaN;
        if (Number.isFinite(visible)) clip.bottom = Math.min(clip.bottom, rect.top + visible);
        clipCache.set(element, clip);
        return clip;
      };
      /**
       * Whether the middle of `rect` is on this page and shown by every ancestor of `element`. Text
       * checks only the vertical middle here: a line cut at the side keeps the characters that show
       * (`pushShown`).
       */
      const shownOnPage = (element: Element, rect: { top: number; bottom: number; left: number; right: number }, axes: "y" | "xy" = "xy"): boolean => {
        const midY = (rect.top + rect.bottom) / 2;
        const midX = (rect.left + rect.right) / 2;
        if (midY < pageTop - 1 || midY > pageBottom + 1) return false;
        const clip = clipOf(element);
        return midY >= clip.top && midY <= clip.bottom && (axes === "y" || (midX >= clip.left && midX <= clip.right));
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
        chars: Array<{ ch: string; x: number; width: number; baselineY: number }>;
      }> = [];

      /** Adds one visual line of `element`'s text without the characters a clip or the paper cuts off at the side. */
      const pushShown = (element: Element, run: (typeof collected)[number]) => {
        // The paper's own sides cut too: a line sticking out of the page is not in the PDF.
        const cut = clipOf(element);
        const clip = { left: Math.max(cut.inkLeft, pageLeft), right: Math.min(cut.inkRight, pageLeft + pageWidth) };
        // The PDF keeps a glyph whose ink reaches into the clip and drops the rest, so a character
        // whose box crosses the clip's edge is decided by the ink of its glyph in this font.
        const style = getComputedStyle(element);
        const isShownX = (left: number, width: number, ch?: string) => {
          const boxLeft = pageLeft + left;
          const boxRight = boxLeft + width;
          if (boxLeft >= clip.left && boxRight <= clip.right) return true;
          if (boxRight <= clip.left || boxLeft >= clip.right) return false;
          if (!ch || !measureCtx) return true;
          measureCtx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const ink = measureCtx.measureText(ch);
          return boxLeft - ink.actualBoundingBoxLeft < clip.right && boxLeft + ink.actualBoundingBoxRight > clip.left;
        };
        if (run.chars.length === 0) {
          if (isShownX(run.x, run.width)) collected.push(run);
          return;
        }
        const chars = run.chars.filter((char) => isShownX(char.x, char.width, char.ch));
        if (chars.length === run.chars.length) {
          collected.push(run);
          return;
        }
        if (chars.length === 0) return;
        const first = chars[0]!;
        const last = chars[chars.length - 1]!;
        collected.push({ ...run, str: chars.map((char) => char.ch).join(""), x: first.x, width: last.x + last.width - first.x, chars });
      };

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
          : parent.closest(".inline-math-node, .katex, .ML__mathlive, .ML__latex")
            ? "math"
            : parent.closest(".overlay-shape")
              ? "overlay"
              : "body";

        // Keep only rects whose vertical midpoint lies inside this page band and is not cut away.
        const matchingRects = rects.filter((r) => shownOnPage(parent, r, "y"));
        if (matchingRects.length === 0) continue;

        const block = parent.closest("p, h1, h2, h3, h4, h5, h6, li, td, th, .overlay-shape, .page-running-region") ?? parent;
        const blockRect = block.getBoundingClientRect();
        const containerLeft = blockRect.left - pageLeft;
        const containerRight = blockRect.right - pageLeft;

        // Fast path: single-line text node.
        if (rects.length === 1) {
          const first = matchingRects[0];
          const top = first.top - pageTop;
          // Structure labels are single-baseline SVG text, scaled by the diagram's
          // viewBox. Read that baseline directly instead of estimating it from an
          // HTML line box that mixes KaTeX and Japanese fallback font metrics.
          const svgText = parent instanceof SVGTextElement && parent.closest(".chemical-structure-svg") ? parent : null;
          const transform = svgText?.getScreenCTM();
          const svgBaseline = svgText && transform && svgText.getNumberOfChars()
            ? svgText.getStartPositionOfChar(0).matrixTransform(transform).y - pageTop
            : undefined;
          const baselineY = svgBaseline ?? top + first.height * ascentRatio;
          const chars: Array<{ ch: string; x: number; width: number; baselineY: number }> = [];
          const visibleCodepoints = Array.from(trimmed.replace(/[\s\u200b\u3000]+/g, ""));
          if (visibleCodepoints.length === 1) {
            chars.push({
              ch: visibleCodepoints[0],
              x: first.left - pageLeft,
              width: first.width,
              baselineY,
            });
          } else if (visibleCodepoints.length > 1) {
            let pos = startOffset;
            while (pos < endOffset) {
              const cp = raw.codePointAt(pos) ?? 0;
              const step = cp > 0xffff ? 2 : 1;
              const ch = raw.slice(pos, pos + step);
              pos += step;
              if (/^[\s\u200b\u3000]+$/.test(ch)) continue;
              range.setStart(node, pos - step);
              range.setEnd(node, pos);
              const chCombining = /^\p{M}+$/u.test(ch);
              const chRect = Array.from(range.getClientRects()).find((r) =>
                chCombining ? r.height > 0.2 : (r.width > 0.1 && r.height > 0.1),
              ) ?? (chCombining ? parent.getBoundingClientRect() : first);
              chars.push({
                ch,
                x: chRect.left - pageLeft,
                width: chRect.width,
                baselineY: svgBaseline ?? (chRect.top - pageTop) + chRect.height * ascentRatio,
              });
            }
          }
          pushShown(parent, {
            pageIndex: index,
            str: trimmed,
            x: first.left - pageLeft,
            top,
            bottom: first.bottom - pageTop,
            width: first.width,
            height: first.height,
            baselineY,
            source,
            containerLeft,
            containerRight,
            chars,
          });
          continue;
        }

        // Multi-line text node: split into exact visual lines with per-character coordinates so
        // line-break positions are verified directly and wrapped lines cannot interleave columns.
        interface LineSeg {
          text: string;
          left: number;
          right: number;
          top: number;
          bottom: number;
          chars: Array<{ ch: string; x: number; width: number; baselineY: number }>;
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
          const isWs = /^[\s\u3000]+$/.test(ch);
          const chCombining = /^\p{M}+$/u.test(ch);
          range.setStart(node, pos - step);
          range.setEnd(node, pos);
          const chRect = Array.from(range.getClientRects()).find((r) =>
            chCombining ? r.height > 0.2 : (r.width > 0.1 && r.height > 0.1),
          );
          if (!chRect) {
            if (cur) {
              cur.text += ch;
              if (!isWs) {
                const fallbackY = (cur.top - pageTop) + (cur.bottom - cur.top) * ascentRatio;
                cur.chars.push({ ch, x: cur.right - pageLeft, width: 0, baselineY: fallbackY });
              }
            }
            continue;
          }
          const chEntry = isWs
            ? null
            : {
                ch,
                x: chRect.left - pageLeft,
                width: chRect.width,
                baselineY: (chRect.top - pageTop) + chRect.height * ascentRatio,
              };
          if (cur && Math.abs(chRect.top - cur.top) <= Math.max(4, cur.bottom - cur.top) * 0.5) {
            cur.text += ch;
            cur.left = Math.min(cur.left, chRect.left);
            cur.right = Math.max(cur.right, chRect.right);
            cur.top = Math.min(cur.top, chRect.top);
            cur.bottom = Math.max(cur.bottom, chRect.bottom);
            if (chEntry) cur.chars.push(chEntry);
          } else {
            if (cur) lines.push(cur);
            cur = {
              text: ch,
              left: chRect.left,
              right: chRect.right,
              top: chRect.top,
              bottom: chRect.bottom,
              chars: chEntry ? [chEntry] : [],
            };
          }
        }
        if (cur) lines.push(cur);

        for (const line of lines) {
          const lineStr = line.text.trim();
          if (!lineStr) continue;
          if (!shownOnPage(parent, line, "y")) continue;
          const top = line.top - pageTop;
          const height = line.bottom - line.top;
          pushShown(parent, {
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
            chars: line.chars,
          });
        }
      }

      /**
       * Where the first line box of `root` sits: its first in-flow piece in document order and that
       * line's baseline, in client px. The ::marker of an outside list item is drawn on this baseline,
       * so it must not be guessed from the first child's whole box, which is taller than its first
       * line when the item wraps, holds a fraction, or leaves its number alone at the foot of a page
       * (a formula wider than the column moves to the next line). A text glyph gives its baseline by
       * the font's ascent as body text does above; a formula gives the baseline its strut stands on
       * (MathLive `.ML__strut`, KaTeX `.strut` lowered by its depth); a zero-size inline image (the
       * `ProseMirror-separator` before an inline node) sits on the baseline itself.
       */
      const firstLineOf = (root: Element): { element: Element; left: number; baselineY: number } | null => {
        for (const child of Array.from(root.childNodes)) {
          if (child.nodeType === Node.TEXT_NODE) {
            if (isHidden(root)) continue;
            const text = child.textContent ?? "";
            for (let at = text.search(/[^\s\u200b\u3000]/); at >= 0 && at < text.length; at += 1) {
              if (/[\s\u200b\u3000]/.test(text[at]!)) continue;
              range.setStart(child, at);
              range.setEnd(child, at + 1);
              const rect = Array.from(range.getClientRects()).find((r) => r.width > 0.1 && r.height > 0.1);
              if (!rect) continue;
              return { element: root, left: rect.left, baselineY: rect.top + rect.height * getAscentRatio(getComputedStyle(root)) };
            }
            continue;
          }
          if (!(child instanceof Element) || isHidden(child)) continue;
          const style = getComputedStyle(child);
          if (style.position === "absolute" || style.position === "fixed" || style.float !== "none") continue;
          // An empty first paragraph still draws its list number on the line occupied by its break.
          if (child.tagName === "BR") {
            const rect = child.getBoundingClientRect();
            if (rect.height > 0.1) {
              return { element: child, left: rect.left, baselineY: rect.top + rect.height * getAscentRatio(style) };
            }
          }
          if (child.matches(".ML__latex, .katex")) {
            const strut = child.querySelector(".ML__strut, .strut");
            if (!strut) continue;
            const rect = child.getBoundingClientRect();
            const lowered = Number.parseFloat(getComputedStyle(strut).verticalAlign);
            return { element: child, left: rect.left, baselineY: strut.getBoundingClientRect().bottom + (Number.isFinite(lowered) ? lowered : 0) };
          }
          if (child instanceof HTMLImageElement && style.verticalAlign === "baseline") {
            const rect = child.getBoundingClientRect();
            return { element: child, left: rect.left, baselineY: rect.bottom };
          }
          const found = firstLineOf(child);
          if (found) return found;
        }
        return null;
      };

      // Include CSS ::marker numerals for ordered lists (<ol> > li) because Chromium emits them
      // as text in the PDF even though ::marker is not a DOM text node. The number is on the page
      // that shows the item's first line.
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
          const line = firstLineOf(li);
          if (!line) return;
          if (!shownOnPage(line.element, { top: line.baselineY, bottom: line.baselineY, left: line.left, right: line.left })) return;
          const fontSize = parseFloat(liStyle.fontSize) || 16;
          const markerWidth = fontSize * 1.15;
          const baselineY = line.baselineY - pageTop;
          const ascent = fontSize * getAscentRatio(liStyle);
          const top = baselineY - ascent;
          const markerStr = `${startNum + liIdx}.`;
          const contentRect = (li.firstElementChild ?? li).getBoundingClientRect();
          const contentLeft = contentRect.left - pageLeft;
          const markerLeft = contentLeft - markerWidth;
          const markerChars = Array.from(markerStr);
          const charW = markerWidth / Math.max(1, markerChars.length);
          collected.push({
            pageIndex: index,
            str: markerStr,
            x: markerLeft,
            top,
            bottom: top + fontSize,
            width: markerWidth,
            height: fontSize,
            baselineY,
            source: "body",
            containerLeft: contentLeft,
            containerRight: contentRect.right - pageLeft,
            chars: markerChars.map((ch, i) => ({
              ch,
              x: markerLeft + i * charW,
              width: charW,
              baselineY,
            })),
          });
        });
      }

      // Extract semantic DOM regions (math formulas, math structural strokes/fractions/radicals,
      // figures/overlays/tables, and visual text lines) for region-level pixel parity checks.
      const regions: Array<{ kind: "line" | "math" | "math-part" | "figure"; label: string; x: number; y: number; w: number; h: number; thinRule?: boolean }> = [];
      const pushClampedRegion = (
        kind: "line" | "math" | "math-part" | "figure",
        label: string,
        left: number,
        top: number,
        right: number,
        bottom: number,
        padX = 2,
        padY = 2,
        thinRule = false,
      ) => {
        const x0 = Math.max(0, Math.floor(left - padX));
        const y0 = Math.max(0, Math.floor(top - padY));
        const x1 = Math.min(Math.round(pageWidth), Math.ceil(right + padX));
        const y1 = Math.min(Math.round(pageHeight), Math.ceil(bottom + padY));
        const w = x1 - x0;
        const h = y1 - y0;
        if (w < 2 || h < 2) return;
        regions.push(thinRule ? { kind, label, x: x0, y: y0, w, h, thinRule } : { kind, label, x: x0, y: y0, w, h });
      };

      // 1. Math formula roots (KaTeX / MathLive / inline-math-node)
      const MATH_ROOT_SELECTOR = ".inline-math-node, .katex, .ML__mathlive, .ML__latex";
      for (const el of Array.from(canvas.querySelectorAll<HTMLElement>(MATH_ROOT_SELECTOR))) {
        if (isHidden(el)) continue;
        if (el.parentElement?.closest(MATH_ROOT_SELECTOR)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || !shownOnPage(el, r)) continue;
        const tex = (el.getAttribute("data-tex") ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 28);
        pushClampedRegion("math", `math:${tex || "expr"}`, r.left - pageLeft, r.top - pageTop, r.right - pageLeft, r.bottom - pageTop, 2, 2);
      }

      // 2. Math structural sub-parts (fractions, fraction bars, radicals, overlines, underlines, rules, math SVGs)
      const MATH_PART_SELECTOR = [
        ".mfrac",
        ".ML__mfrac",
        ".frac-line",
        ".ML__frac-line",
        ".sqrt",
        ".ML__sqrt",
        ".sqrt-line",
        ".ML__sqrt-line",
        ".ML__sqrt-sign",
        ".overline",
        ".ML__overline",
        ".overline-line",
        ".ML__overline-line",
        ".underline",
        ".ML__underline",
        ".underline-line",
        ".ML__underline-line",
        ".rule",
        ".hline",
        ".ML__rule",
        ".katex svg",
        ".ML__mathlive svg",
        ".ML__latex svg",
      ].join(",");
      for (const el of Array.from(canvas.querySelectorAll<Element>(MATH_PART_SELECTOR))) {
        if (isHidden(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 3 || r.height < 0.2 || !shownOnPage(el, r)) continue;
        const cls = typeof el.className === "string"
          ? el.className.split(/\s+/).find((c) => /frac|sqrt|overline|underline/.test(c)) ?? el.tagName.toLowerCase()
          : el.tagName.toLowerCase();
        const isThinRule = r.height <= 3;
        pushClampedRegion(
          "math-part",
          `math-part:${cls}`,
          r.left - pageLeft,
          r.top - pageTop,
          r.right - pageLeft,
          r.bottom - pageTop,
          isThinRule ? 1 : 2,
          2,
          isThinRule,
        );
      }

      // 3. Figures, overlays, tables, canvases, and non-math SVGs / images
      const FIGURE_SELECTOR = ".overlay-shape, .page-flow img:not(.ProseMirror-separator), .page-flow svg, .page-flow canvas, .page-flow table";
      for (const el of Array.from(canvas.querySelectorAll<Element>(FIGURE_SELECTOR))) {
        if (isHidden(el)) continue;
        if (el.closest(MATH_ROOT_SELECTOR)) continue;
        if (el.parentElement?.closest(".overlay-shape")) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4 || !shownOnPage(el, r)) continue;
        const id = el.getAttribute("data-overlay-shape-id")
          ?? el.getAttribute("data-shape-type")
          ?? el.tagName.toLowerCase();
        pushClampedRegion("figure", `figure:${id}`, r.left - pageLeft, r.top - pageTop, r.right - pageLeft, r.bottom - pageTop, 2, 2);
      }

      // 4. Visual text lines grouped from body/running/inline-math runs in the same container/column
      interface LineGroup {
        left: number;
        top: number;
        right: number;
        bottom: number;
        baselineY: number;
        containerKey: string;
        sample: string;
      }
      const lineGroups: LineGroup[] = [];
      const lineCandidates = collected
        .filter((run) => run.source !== "overlay")
        .sort((a, b) => Math.round(a.baselineY / 4) - Math.round(b.baselineY / 4) || a.x - b.x);
      for (const run of lineCandidates) {
        const cLeft = run.containerLeft !== undefined ? Math.round(run.containerLeft / 24) : -1;
        const cRight = run.containerRight !== undefined ? Math.round(run.containerRight / 24) : -1;
        const containerKey = `${run.source === "running" ? "running" : "flow"}:${cLeft}:${cRight}`;
        const existing = lineGroups.find((g) => {
          if (g.containerKey !== containerKey) return false;
          if (Math.abs(run.baselineY - g.baselineY) <= 6) return true;
          const overlap = Math.min(g.bottom, run.bottom) - Math.max(g.top, run.top);
          const minH = Math.max(1, Math.min(g.bottom - g.top, run.bottom - run.top));
          return overlap / minH >= 0.4;
        });
        if (existing) {
          existing.left = Math.min(existing.left, run.x);
          existing.top = Math.min(existing.top, run.top);
          existing.right = Math.max(existing.right, run.x + run.width);
          existing.bottom = Math.max(existing.bottom, run.bottom);
          if (existing.sample.length < 24) existing.sample += run.str;
        } else {
          lineGroups.push({
            left: run.x,
            top: run.top,
            right: run.x + run.width,
            bottom: run.bottom,
            baselineY: run.baselineY,
            containerKey,
            sample: run.str.slice(0, 24),
          });
        }
      }
      for (const g of lineGroups) {
        pushClampedRegion("line", `line:${g.sample.slice(0, 24)}`, g.left, g.top, g.right, g.bottom, 2, 2);
      }

      return { runs: collected, regions };
    }, pageIndex);

    // Also after: the dialog may have opened while this page was read.
    await assertNoModalOverEditor(page);
    textRuns.set(pageIndex, extracted.runs);
    const pageImg = images.get(pageIndex);
    if (pageImg) {
      pageImg.regions = extracted.regions;
    }
  }

  return { images, textRuns };
}

/**
 * Inspects a saved PDF using pdfjs-dist at exact 96 DPI (`scale = 96 / 72`) so page pixel
 * dimensions and text CSS coordinates match the 100% editor canvas 1:1.
 */
export async function inspectPdf(
  pdfBytes: Uint8Array,
  options: { renderPageIndices?: number[]; detailScale?: number } = {},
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

      const draw = async (viewport: typeof cssViewport) => {
        const width = Math.round(viewport.width);
        const height = Math.round(viewport.height);
        const canvas = createCanvas(width, height);
        const context = canvas.getContext("2d");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, width, height);
        await pdfPage.render({
          canvas: null,
          canvasContext: context as unknown as CanvasRenderingContext2D,
          viewport,
        }).promise;
        return { canvas, width, height, rgba: context.getImageData(0, 0, width, height).data };
      };
      let image: PageImage | undefined;
      let detail: PageDetail | undefined;
      const shouldRender = renderSet === null || renderSet.has(pageIndex);
      if (shouldRender) {
        const { canvas, width, height, rgba } = await draw(cssViewport);
        image = { pageIndex, width, height, rgba, png: canvas.toBuffer("image/png") };
        if (options.detailScale) {
          const fine = await draw(pdfPage.getViewport({ scale: PDF_TO_CSS_SCALE * options.detailScale }));
          detail = { width: fine.width, height: fine.height, rgba: fine.rgba, scale: options.detailScale };
        }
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
        const rawStr = item.str.replace(/\u200b/g, "");
        const trimmed = rawStr.trim();
        if (!trimmed) continue;
        const [x, baselineY] = cssViewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        textItems.push({
          pageIndex,
          str: trimmed,
          rawStr,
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
        detail,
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

  const validMask = new Uint8Array(width * height);
  const inkMask = new Uint8Array(width * height);
  const nonAaMask = new Uint8Array(width * height);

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

      const pixIdx = y * width + x;
      validMask[pixIdx] = 1;
      const inkE = luminance(er, eg, eb) < 235;
      const inkP = luminance(pr, pg, pb) < 235;
      if (inkE || inkP) inkMask[pixIdx] = 1;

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
        nonAaMask[pixIdx] = 1;
        // Genuine structural / positional difference: crimson
        diffData.data[oD] = 225;
        diffData.data[oD + 1] = 29;
        diffData.data[oD + 2] = 72;
        diffData.data[oD + 3] = 255;
      }
    }
  }

  // A thin math rule is the same line when each column's ink lines up within the text limit,
  // even though the screen draws it crisp on the pixel grid and the PDF blurred at its true position.
  // Those pixels are antialiasing, for the page and for every region that holds the rule.
  const regionBounds = (region: RectBox) => {
    const x0 = Math.max(border, Math.min(width - border, Math.floor(region.x)));
    const y0 = Math.max(border, Math.min(height - border, Math.floor(region.y)));
    const x1 = Math.max(x0, Math.min(width - border, Math.ceil(region.x + region.w)));
    const y1 = Math.max(y0, Math.min(height - border, Math.ceil(region.y + region.h)));
    return { x0, y0, x1, y1 };
  };
  for (const region of editor.regions ?? []) {
    if (!region.thinRule) continue;
    const { x0, y0, x1, y1 } = regionBounds(region);
    for (let x = x0; x < x1; x += 1) {
      if (!thinRuleColumnsMatch(editor, pdf, x, y0, y1, (y) => validMask[y * width + x] === 1)) continue;
      for (let y = y0; y < y1; y += 1) {
        const idx = y * width + x;
        if (!nonAaMask[idx]) continue;
        nonAaMask[idx] = 0;
        nonAaDiffPixels -= 1;
        const oD = idx * 4;
        diffData.data[oD] = 245;
        diffData.data[oD + 1] = 190;
        diffData.data[oD + 2] = 60;
      }
    }
  }

  // Aggregate non-AA structural diff metrics per semantic editor DOM region.
  const regions: RegionImageDiffMetrics[] = [];
  const maxRegionNonAaDiffRatioByKind: Partial<Record<PageRegionKind, number>> = {};
  const maxRegionNonAaInkDiffRatioByKind: Partial<Record<PageRegionKind, number>> = {};
  for (const region of editor.regions ?? []) {
    const { x0, y0, x1, y1 } = regionBounds(region);
    let rInterior = 0;
    let rInk = 0;
    let rNonAa = 0;
    for (let y = y0; y < y1; y += 1) {
      const rowOffset = y * width;
      for (let x = x0; x < x1; x += 1) {
        const idx = rowOffset + x;
        if (!validMask[idx]) continue;
        rInterior += 1;
        if (inkMask[idx]) rInk += 1;
        if (nonAaMask[idx]) rNonAa += 1;
      }
    }
    if (rInterior === 0) continue;
    const nonAaDiffRatio = rNonAa / rInterior;
    const nonAaInkDiffRatio = rInk > 0 ? rNonAa / rInk : 0;
    const entry: RegionImageDiffMetrics = {
      kind: region.kind,
      label: region.label,
      box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
      interiorPixels: rInterior,
      inkPixels: rInk,
      nonAaDiffPixels: rNonAa,
      nonAaDiffRatio: Number(nonAaDiffRatio.toFixed(6)),
      nonAaInkDiffRatio: Number(nonAaInkDiffRatio.toFixed(6)),
    };
    regions.push(entry);
    const prevArea = maxRegionNonAaDiffRatioByKind[region.kind] ?? 0;
    if (entry.nonAaDiffRatio > prevArea) maxRegionNonAaDiffRatioByKind[region.kind] = entry.nonAaDiffRatio;
    const prevInk = maxRegionNonAaInkDiffRatioByKind[region.kind] ?? 0;
    if (entry.nonAaInkDiffRatio > prevInk) maxRegionNonAaInkDiffRatioByKind[region.kind] = entry.nonAaInkDiffRatio;
  }

  const worstRegions = [...regions]
    .filter((r) => r.nonAaDiffPixels > 0)
    .sort((a, b) => b.nonAaInkDiffRatio - a.nonAaInkDiffRatio || b.nonAaDiffRatio - a.nonAaDiffRatio || b.nonAaDiffPixels - a.nonAaDiffPixels)
    .slice(0, 10);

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
    regionCount: regions.length,
    regions,
    worstRegions,
    maxRegionNonAaDiffRatioByKind,
    maxRegionNonAaInkDiffRatioByKind,
  };
}

/** How far apart (CSS px) a thin rule's ink may sit in one column: the text position limit, `maxTextDyPx`. */
const THIN_RULE_MAX_CENTER_SHIFT_PX = 2;
/** The lighter column's ink must be at least this share of the darker one's. */
const THIN_RULE_MIN_INK_RATIO = 0.5;
/** Ink (255 minus luminance, summed down the column) below a quarter of one black pixel counts as none. */
const THIN_RULE_MIN_COLUMN_INK = 64;

/**
 * Whether one pixel column of a thin math rule's region carries the same line in both images:
 * both blank, or both inked with centers of ink within {@link THIN_RULE_MAX_CENTER_SHIFT_PX} and
 * similar amounts of ink. A crisp 1px bar on screen and the same bar blurred over two rows in the
 * PDF match; a missing, shorter, or displaced bar does not.
 */
function thinRuleColumnsMatch(
  editor: PageImage,
  pdf: PageImage,
  x: number,
  y0: number,
  y1: number,
  isValid: (y: number) => boolean,
): boolean {
  const column = (image: PageImage) => {
    let ink = 0;
    let moment = 0;
    for (let y = y0; y < y1; y += 1) {
      if (!isValid(y)) continue;
      const o = (y * image.width + x) * 4;
      const darkness = 255 - (0.299 * image.rgba[o] + 0.587 * image.rgba[o + 1] + 0.114 * image.rgba[o + 2]);
      if (darkness <= 0) continue;
      ink += darkness;
      moment += darkness * (y + 0.5);
    }
    return { ink, center: ink > 0 ? moment / ink : 0 };
  };
  const e = column(editor);
  const p = column(pdf);
  const eInked = e.ink >= THIN_RULE_MIN_COLUMN_INK;
  const pInked = p.ink >= THIN_RULE_MIN_COLUMN_INK;
  if (!eInked || !pInked) return eInked === pInked;
  return Math.abs(e.center - p.center) <= THIN_RULE_MAX_CENTER_SHIFT_PX
    && Math.min(e.ink, p.ink) / Math.max(e.ink, p.ink) >= THIN_RULE_MIN_INK_RATIO;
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
export interface RegionDiffThreshold {
  /** Max non-AA diff pixels / region interior pixels. */
  maxNonAaDiffRatio?: number;
  /** Max non-AA diff pixels / region ink pixels (editor ∪ pdf ink). */
  maxNonAaInkDiffRatio?: number;
  /** Minimum non-AA diff pixel count before a region is flagged (defaults to 1). */
  minNonAaDiffPixels?: number;
}

export const DEFAULT_REGION_PARITY_THRESHOLDS: Record<PageRegionKind, RegionDiffThreshold> = {
  line: { maxNonAaDiffRatio: 0.03, maxNonAaInkDiffRatio: 0.12, minNonAaDiffPixels: 6 },
  math: { maxNonAaDiffRatio: 0.02, maxNonAaInkDiffRatio: 0.12, minNonAaDiffPixels: 4 },
  "math-part": { maxNonAaDiffRatio: 0.05, maxNonAaInkDiffRatio: 0.2, minNonAaDiffPixels: 4 },
  figure: { maxNonAaDiffRatio: 0.03, maxNonAaInkDiffRatio: 0.12, minNonAaDiffPixels: 8 },
};

export interface PageParityThresholds {
  maxNonAaDiffRatio: number;
  maxP95TextDxPx: number;
  maxP95TextDyPx: number;
  /** Hard ceiling on per-character maximum horizontal drift in CSS px. */
  maxTextDxPx?: number;
  /** Hard ceiling on per-character maximum vertical baseline drift in CSS px. */
  maxTextDyPx?: number;
  /** Defaults to 0 so any missing body, header, footer, page number, math, or overlay text fails parity. */
  maxUnmatchedRuns?: number;
  /** Optional per-region pixel diff ceilings keyed by semantic DOM region kind. */
  regionThresholds?: Partial<Record<PageRegionKind, RegionDiffThreshold>>;
}

/**
 * The bar a saved PDF page meets against the live editor screen. `pdf-editor-parity.spec.ts` holds
 * the app's PDF to it, and `tests/cli/sigma-pdf.spec.ts` holds the CLI's PDF to it.
 */
export const PAGE_PARITY_THRESHOLDS = {
  maxNonAaDiffRatio: 0.005,
  maxP95TextDxPx: 1.5,
  maxP95TextDyPx: 1.5,
  maxTextDxPx: 2.0,
  maxTextDyPx: 2.0,
  regionThresholds: DEFAULT_REGION_PARITY_THRESHOLDS,
} satisfies PageParityThresholds;

/**
 * The bar for a page with an ordered list: the app's PDF draws `<ol>` lines up to about 2.2px
 * lower than the editor screen does (a known, deferred difference), so their lines and baselines
 * get more room. Everything else is held to {@link PAGE_PARITY_THRESHOLDS}.
 */
export const ORDERED_LIST_PARITY_THRESHOLDS = {
  ...PAGE_PARITY_THRESHOLDS,
  maxP95TextDyPx: 2.5,
  maxTextDyPx: 2.5,
  regionThresholds: {
    ...DEFAULT_REGION_PARITY_THRESHOLDS,
    line: { maxNonAaDiffRatio: 0.06, maxNonAaInkDiffRatio: 0.2, minNonAaDiffPixels: 6 },
  },
} satisfies PageParityThresholds;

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
  if (thresholds.regionThresholds) {
    for (const region of imageDiff.regions) {
      const rule = thresholds.regionThresholds[region.kind];
      if (!rule) continue;
      const minPx = rule.minNonAaDiffPixels ?? 1;
      if (region.nonAaDiffPixels < minPx) continue;
      if (rule.maxNonAaDiffRatio !== undefined && region.nonAaDiffRatio > rule.maxNonAaDiffRatio) {
        failures.push(
          `page ${imageDiff.pageIndex + 1} region [${region.kind}] "${region.label}" non-AA area diff ${region.nonAaDiffRatio.toFixed(4)} > ${rule.maxNonAaDiffRatio} (${region.nonAaDiffPixels}/${region.interiorPixels}px, ink=${region.nonAaInkDiffRatio.toFixed(4)})`,
        );
      } else if (rule.maxNonAaInkDiffRatio !== undefined && region.nonAaInkDiffRatio > rule.maxNonAaInkDiffRatio) {
        failures.push(
          `page ${imageDiff.pageIndex + 1} region [${region.kind}] "${region.label}" non-AA ink diff ${region.nonAaInkDiffRatio.toFixed(4)} > ${rule.maxNonAaInkDiffRatio} (${region.nonAaDiffPixels}/${region.inkPixels} ink px, area=${region.nonAaDiffRatio.toFixed(4)})`,
        );
      }
    }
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
  if (thresholds.maxTextDxPx !== undefined && textDiff.maxDxPx > thresholds.maxTextDxPx) {
    const worst = textDiff.worstSamples.find((s) => s.dxPx >= textDiff.maxDxPx - 0.01) ?? textDiff.worstSamples[0];
    failures.push(
      `page ${textDiff.pageIndex + 1} max char dx ${textDiff.maxDxPx}px > ${thresholds.maxTextDxPx}px${worst ? ` (${worst.source}:${worst.str})` : ""}`,
    );
  }
  if (thresholds.maxTextDyPx !== undefined && textDiff.maxDyPx > thresholds.maxTextDyPx) {
    const worst = textDiff.worstSamples.find((s) => s.dyPx >= textDiff.maxDyPx - 0.01) ?? textDiff.worstSamples[0];
    failures.push(
      `page ${textDiff.pageIndex + 1} max char dy ${textDiff.maxDyPx}px > ${thresholds.maxTextDyPx}px${worst ? ` (${worst.source}:${worst.str})` : ""}`,
    );
  }
  return { ok: failures.length === 0, failures };
}

export function comparePageTextPositions(
  pageIndex: number,
  editorRuns: readonly EditorTextRun[],
  pdfItems: readonly PdfTextItem[],
): TextDiffMetrics {
  const charSamples: TextMatchSample[] = [];
  const dxs: number[] = [];
  const dys: number[] = [];
  const unmatched: EditorTextRun[] = [];
  let matchedRunCount = 0;
  let editorCharCount = 0;
  let matchedCharCount = 0;

  // Normalize whitespace and minus sign variants without dropping any visible characters.
  const norm = (s: string) => s.replace(/[\s\u200b\u3000]+/g, "").replace(/\u2212/g, "-");

  const getEditorChars = (run: EditorTextRun): EditorCharPosition[] => {
    const normChars = Array.from(norm(run.str));
    if (run.chars && run.chars.length === normChars.length) {
      return run.chars.map((c, i) => ({
        ch: normChars[i],
        x: c.x,
        width: c.width,
        baselineY: c.baselineY,
      }));
    }
    const count = normChars.length;
    if (count === 0) return [];
    const step = run.width / count;
    return normChars.map((ch, i) => ({
      ch,
      x: run.x + i * step,
      width: step,
      baselineY: run.baselineY,
    }));
  };

  // 1. Page-level character multiset comparison (independent of PDF.js item coalescing/splitting).
  const editorCharCounts = new Map<string, number>();
  for (const run of editorRuns) {
    for (const ch of Array.from(norm(run.str))) {
      editorCharCounts.set(ch, (editorCharCounts.get(ch) ?? 0) + 1);
      editorCharCount += 1;
    }
  }
  const pdfCharCounts = new Map<string, number>();
  const pdfItemChars = pdfItems.map((item) => Array.from(norm(item.str)));
  const pdfItemHasLeadingSpace = pdfItems.map((item) => /^\s/.test(item.rawStr ?? item.str));
  const pdfItemHasTrailingSpace = pdfItems.map((item) => /\s$/.test(item.rawStr ?? item.str));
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

  // 2. 1-to-1 per-character positional matching: every PDF character occurrence can be consumed
  // at most once, and every matched character's position (baseline Y on every character, exact X
  // on every PDF item start) is verified against the editor character's coordinates.
  const usedSlots: boolean[][] = pdfItemChars.map((chars) => new Array<boolean>(chars.length).fill(false));
  const runsInReadingOrder = [...editorRuns].sort(
    (a, b) => Math.round(a.baselineY / 4) - Math.round(b.baselineY / 4) || a.x - b.x,
  );

  interface CharSlot {
    itemIndex: number;
    charOffset: number;
    itemCharCount: number;
    hasLeadingSpace: boolean;
    hasTrailingSpace: boolean;
    ch: string;
    item: PdfTextItem;
  }

  const collectUnusedSlots = (itemIndices: number[]): CharSlot[] => {
    const slots: CharSlot[] = [];
    for (const itemIndex of itemIndices) {
      const chars = pdfItemChars[itemIndex];
      const used = usedSlots[itemIndex];
      const item = pdfItems[itemIndex];
      const hasLeadingSpace = pdfItemHasLeadingSpace[itemIndex];
      const hasTrailingSpace = pdfItemHasTrailingSpace[itemIndex];
      for (let charOffset = 0; charOffset < chars.length; charOffset += 1) {
        if (!used[charOffset]) {
          slots.push({
            itemIndex,
            charOffset,
            itemCharCount: chars.length,
            hasLeadingSpace,
            hasTrailingSpace,
            ch: chars[charOffset],
            item,
          });
        }
      }
    }
    return slots;
  };

  interface MatchCandidate {
    startIdx: number;
    score: number;
    perChar: Array<{ slot: CharSlot; editorChar: EditorCharPosition; dx: number | null; dy: number }>;
  }

  const findBestContiguousMatch = (
    slots: CharSlot[],
    targetChars: EditorCharPosition[],
    maxDyWindow: number,
    maxDxWindow: number,
  ): MatchCandidate | null => {
    const len = targetChars.length;
    if (len === 0 || slots.length < len) return null;
    let best: MatchCandidate | null = null;
    for (let s = 0; s <= slots.length - len; s += 1) {
      let ok = true;
      let score = 0;
      const perChar: MatchCandidate["perChar"] = [];
      for (let k = 0; k < len; k += 1) {
        const slot = slots[s + k];
        const ec = targetChars[k];
        if (slot.ch !== ec.ch) {
          ok = false;
          break;
        }
        const dy = slot.item.baselineY - ec.baselineY;
        if (Math.abs(dy) > maxDyWindow) {
          ok = false;
          break;
        }
        let dx: number | null = null;
        if (slot.charOffset === 0 && !slot.hasLeadingSpace) {
          dx = slot.item.x - ec.x;
          if (Math.abs(dx) > maxDxWindow) {
            ok = false;
            break;
          }
          score += Math.hypot(dx, dy);
        } else {
          // Interior character inside a coalesced PDF.js item (or after stripped leading space):
          // verify editor X falls inside the PDF item's horizontal span, and still check exact baseline Y.
          if (ec.x < slot.item.x - maxDxWindow || ec.x > slot.item.x + Math.max(slot.item.width, 4) + maxDxWindow) {
            ok = false;
            break;
          }
          score += Math.abs(dy) + 0.01;
        }
        perChar.push({ slot, editorChar: ec, dx, dy });
      }
      if (!ok) continue;
      if (!best || score < best.score) {
        best = { startIdx: s, score, perChar };
      }
    }
    return best;
  };

  const searchBand = (
    targetChars: EditorCharPosition[],
    run: EditorTextRun,
    maxDyWindow: number,
    maxDxWindow: number,
  ): { slots: CharSlot[]; found: MatchCandidate | null } => {
    let minBase = Infinity;
    let maxBase = -Infinity;
    let minX = Infinity;
    let maxRight = -Infinity;
    for (const c of targetChars) {
      if (c.baselineY < minBase) minBase = c.baselineY;
      if (c.baselineY > maxBase) maxBase = c.baselineY;
      if (c.x < minX) minX = c.x;
      if (c.x + Math.max(c.width, 2) > maxRight) maxRight = c.x + Math.max(c.width, 2);
    }
    const multiBaseline = maxBase - minBase > 4;
    // The run's block bounds the search so it does not reach into the next column, but never inside
    // the run's own characters: a formula wider than its column is drawn past the block's edge in the
    // editor and the PDF alike, and its last glyphs must be looked for where they are.
    const minContainerX = run.containerLeft !== undefined ? Math.min(run.containerLeft, minX) - maxDxWindow : -Infinity;
    const maxContainerX = run.containerRight !== undefined ? Math.max(run.containerRight, maxRight) + maxDxWindow : Infinity;

    const indices = pdfItems
      .map((_, idx) => idx)
      .filter((idx) => {
        const item = pdfItems[idx];
        if (item.baselineY < minBase - maxDyWindow || item.baselineY > maxBase + maxDyWindow) return false;
        if (item.x + Math.max(item.width, 2) < Math.max(minX - maxDxWindow, minContainerX)) return false;
        if (item.x > Math.min(maxRight + maxDxWindow + 10, maxContainerX)) return false;
        return true;
      })
      .sort((a, b) =>
        multiBaseline
          ? Math.round(pdfItems[a].baselineY / 4) - Math.round(pdfItems[b].baselineY / 4) || pdfItems[a].x - pdfItems[b].x
          : pdfItems[a].x - pdfItems[b].x || Math.abs(pdfItems[a].baselineY - minBase) - Math.abs(pdfItems[b].baselineY - minBase),
      );
    const slots = collectUnusedSlots(indices);
    return { slots, found: findBestContiguousMatch(slots, targetChars, maxDyWindow, maxDxWindow) };
  };

  for (const run of runsInReadingOrder) {
    const targetChars = getEditorChars(run);
    if (targetChars.length === 0) continue;

    // Pass 1: tight baseline window (3.5px) avoids interleaving adjacent superscripts/subscripts/lines.
    let result = searchBand(targetChars, run, 3.5, 14);
    // Pass 2: wider diagnostic window (12px) catches shifted segments (e.g. a word dropped 8px)
    // so their exact per-character dy/dx is measured and rejected by maxTextDyPx/maxTextDxPx.
    if (!result.found) {
      result = searchBand(targetChars, run, 12, 20);
    }

    if (result.found) {
      matchedRunCount += 1;
      for (const entry of result.found.perChar) {
        usedSlots[entry.slot.itemIndex][entry.slot.charOffset] = true;
        matchedCharCount += 1;
        const absDy = Math.abs(entry.dy);
        dys.push(absDy);
        const absDx = entry.dx !== null ? Math.abs(entry.dx) : 0;
        if (entry.dx !== null) dxs.push(absDx);
        charSamples.push({
          str: targetChars.length === 1 ? run.str : `${entry.editorChar.ch} (${run.str.slice(0, 18)})`,
          source: run.source,
          editorX: Number(entry.editorChar.x.toFixed(2)),
          editorBaselineY: Number(entry.editorChar.baselineY.toFixed(2)),
          pdfX: Number((entry.dx !== null ? entry.slot.item.x : entry.editorChar.x).toFixed(2)),
          pdfBaselineY: Number(entry.slot.item.baselineY.toFixed(2)),
          dxPx: Number(absDx.toFixed(2)),
          dyPx: Number(absDy.toFixed(2)),
        });
      }
    } else {
      unmatched.push(run);
    }
  }

  dxs.sort((a, b) => a - b);
  dys.sort((a, b) => a - b);
  const mean = (arr: number[]) => arr.length === 0 ? 0 : arr.reduce((a, b) => a + b, 0) / arr.length;
  const worstSamples = [...charSamples]
    .sort((a, b) => Math.hypot(b.dxPx, b.dyPx) - Math.hypot(a.dxPx, a.dyPx))
    .slice(0, 8);

  return {
    pageIndex,
    editorRunCount: matchedRunCount + unmatched.length,
    matchedCount: matchedRunCount,
    unmatchedCount: unmatched.length,
    editorCharCount,
    matchedCharCount,
    unmatchedSamples: unmatched.slice(0, 10).map((run) => `${run.source}:${run.str.slice(0, 20)}`),
    unmatchedRuns: unmatched,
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

export async function chemistryComparison(editorImage: PageImage, pdfImage: PageImage, caption = "PDF") {
  const [editor, pdf] = await Promise.all([loadImage(editorImage.png), loadImage(pdfImage.png)]);
  const boxes = (editorImage.regions ?? []).filter(region => region.kind === "math");
  const width = boxes.length ? Math.min(editor.width, Math.ceil(Math.max(...boxes.map(box => box.x + box.w))) + 48) : editor.width;
  const height = boxes.length ? Math.min(editor.height, Math.ceil(Math.max(...boxes.map(box => box.y + box.h))) + 48) : editor.height;
  const canvas = createCanvas(width * 2, height + 36);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#edf1f5";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#22334a";
  ctx.font = "bold 18px sans-serif";
  ctx.fillText("SIGMA Studio", 52, 24);
  ctx.fillText(caption, width + 52, 24);
  ctx.drawImage(editor, 0, 0, width, height, 0, 36, width, height);
  ctx.drawImage(pdf, 0, 0, width, height, width, 36, width, height);
  return canvas.toBuffer("image/png");
}

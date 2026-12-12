import os from "node:os";
import { PDFDocument } from "pdf-lib";
import { createCurrentLocaleTranslator } from "@/lib/i18n";

const te = createCurrentLocaleTranslator("error");

import { FREEZE_ANIMATED_IMAGES_SOURCE } from "./pdf-animated-image-freeze";
import { SNAPSHOT_PDF_FLOW_SOURCE } from "./pdf-flow-snapshot";
import { extractTexPageRuns, type TexPageRun } from "./tex-page-runs";
import { PdfExportProfile } from "./pdf-export-profile";
import {
  SETTLE_DOCUMENT_FONTS_MAX_ROUNDS,
  SETTLE_DOCUMENT_FONTS_SOURCE,
  SETTLE_DOCUMENT_FONTS_TIMEOUT_MS,
} from "./pdf-font-settle";

export interface PdfOutputSessionExpectation {
  surfaceId: string;
  revision: number;
  pageCount: number;
  pageWidthMm: number;
  pageHeightMm: number;
}

/**
 * Where the settled preview surface lives and where its pages are printed.
 *
 * The desktop app passes its editor window (`pdf-output-window.ts`); the Sigma CLI passes a page of
 * headless Chromium that shows the same print route (`cli/pdf-export.ts`). Everything that decides
 * what a PDF page contains stays in this file, so the two cannot drift apart.
 */
export interface PdfOutputTarget {
  /** Fallback faces needed before Chromium first shapes the printed text. */
  preloadFonts?: { font: string; text: string }[];
  /** The URL of the page that shows the surface. The print document is resolved next to it. */
  url(): string;
  /** Evaluates a script expression in that page and resolves with its (awaited) value. */
  evaluate<T>(script: string): Promise<T>;
  /** Opens a hidden blank page of one sheet's size, sharing the surface's session. */
  openPrintPage(expectation: PdfOutputSessionExpectation): Promise<PdfPrintPage>;
}

/** A hidden page the pages are printed from (a worker). */
export interface PdfPrintPage {
  /**
   * Loads the print document (`resolveHiddenPdfDocumentUrl`). The session keeps the page before
   * loading it, so an export that stops meanwhile closes a page that is still loading.
   */
  load(url: string): Promise<void>;
  evaluate<T>(script: string): Promise<T>;
  printToPdf(options: PdfPrintOptions): Promise<Uint8Array>;
  isClosed(): boolean;
  close(): void | Promise<void>;
}

/** Electron's `printToPDF` options. The CLI maps the same values onto `Page.printToPDF`. */
export interface PdfPrintOptions {
  displayHeaderFooter: false;
  generateDocumentOutline: false;
  generateTaggedPDF: false;
  margins: { top: 0; bottom: 0; left: 0; right: 0 };
  /** Inches. */
  pageSize: { width: number; height: number };
  preferCSSPageSize: true;
  printBackground: true;
}

interface PreparedPdfPageState extends PdfOutputSessionExpectation {
  pageIndex: number;
}

interface CapturedPdfBatch extends PdfOutputSessionExpectation {
  htmlLang: string;
  htmlClass: string;
  htmlStyle: string;
  cssText: string;
  pageHtmls: string[];
  timings?: Array<{ stage: string; ms: number }>;
}

const MM_PER_INCH = 25.4;
const POINTS_PER_INCH = 72;
const CSS_PX_PER_MM = 96 / MM_PER_INCH;
const PAGE_SIZE_TOLERANCE_POINTS = 0.75;
const PDF_EXPORT_ROOT_ID = "sigma-pdf-export-root";
const PDF_EXPORT_STYLE_ID = "sigma-pdf-export-style";
const SINGLE_WORKER_PAGE_THRESHOLD = 8;
const MAX_PDF_WORKERS = 4;

export function getPdfWorkerCount(pageCount: number, cpuCount = os.cpus()?.length || 4): number {
  if (pageCount <= SINGLE_WORKER_PAGE_THRESHOLD) return 1;
  const cpuCap = Math.max(1, Math.min(MAX_PDF_WORKERS, Math.floor(cpuCount / 2)));
  return Math.min(cpuCap, Math.max(1, Math.ceil(pageCount / SINGLE_WORKER_PAGE_THRESHOLD)));
}

/**
 * Exports the already-settled preview surface of `target`.
 *
 * The surface's page is read-only: CSS and all settled page windows are captured in a
 * single IPC round-trip, private images are resolved once per unique asset, then chunks
 * are printed from hidden blank print pages (`target.openPrintPage`) sharing its session so
 * `@media print` never flashes the editor UI. Every chunk is validated for exact page
 * count and MediaBox and falls back fail-closed to single-page printing on mismatch.
 */
export async function renderPdfOutputSession(
  target: PdfOutputTarget,
  expectation: PdfOutputSessionExpectation,
  resolveImage?: (source: string) => Promise<string>,
): Promise<Buffer> {
  return renderSession(target, expectation, resolveImage);
}

/**
 * The same session for the editable TeX export: the PDF (reference.pdf), and for each page the runs of
 * text and math with their positions and the page printed again without them (artwork.pdf).
 */
export async function renderTexOutputSession(
  target: PdfOutputTarget, expectation: PdfOutputSessionExpectation, resolveImage?: (source: string) => Promise<string>,
) {
  const pages: TexPageRun[][] = [];
  const artwork: PDFDocument[] = [];
  const reference = await renderSession(target, expectation, resolveImage, async (worker, pageIndex) => {
    pages[pageIndex] = await worker.evaluate<TexPageRun[]>(`(${extractTexPageRuns.toString()})()`);
    artwork[pageIndex] = await loadValidatedChunkOrThrow(await printWindowToPdf(worker, expectation), expectation, 1, pageIndex);
  });
  return { reference, artwork: await mergeValidatedPdfChunks(artwork.map(doc => ({ doc, expectedPages: 1 })), expectation), pages };
}

/**
 * `capturePage` runs after each page is printed, with that page alone in the worker's viewport, so a
 * session with it prints every page on its own instead of in batched chunks.
 */
async function renderSession(
  target: PdfOutputTarget,
  expectation: PdfOutputSessionExpectation,
  resolveImage?: (source: string) => Promise<string>,
  capturePage?: (worker: PdfPrintPage, pageIndex: number) => Promise<void>,
): Promise<Buffer> {
  const profile = new PdfExportProfile();
  let success = false;
  const workers: PdfPrintPage[] = [];
  // A worker that finishes loading after the export has stopped is closed as soon as it arrives.
  let finished = false;

  try {
    const useBatchedChunks = expectation.pageCount > 1 && !capturePage;
    const workerCount = getPdfWorkerCount(expectation.pageCount);
    const printDocumentUrl = resolveHiddenPdfDocumentUrl(target.url());
    const spawnAndLoadWorker = async (): Promise<PdfPrintPage> => {
      const page = await target.openPrintPage(expectation);
      workers.push(page);
      if (finished) {
        await closePrintPage(page);
        throw new Error(te("electron.pdf.previewChanged"));
      }
      await profile.measure("window-load", () => page.load(printDocumentUrl));
      return page;
    };

    // Spin up hidden blank worker windows in parallel with capturing CSS & page HTML from renderer.
    // Attach both fulfillment and rejection handlers at creation time so aborting capture/images
    // and closing a loading window in `finally` can never emit an unhandledRejection.
    type WorkerLoadResult =
      | { ok: true; workers: PdfPrintPage[] }
      | { ok: false; error: unknown };
    const workersPromise: Promise<WorkerLoadResult> = Promise.all(
      Array.from({ length: workerCount }, () => spawnAndLoadWorker()),
    ).then(
      (loaded) => ({ ok: true as const, workers: loaded }),
      (error: unknown) => ({ ok: false as const, error }),
    );

    const captured = await profile.measure("capture-ipc", () => capturePdfBatch(target, expectation));
    assertPreparedPageState({ ...captured, pageIndex: 0 }, expectation, 0);
    if (captured.timings) profile.record(captured.timings, 0);

    const resolvedImagesCache = new Map<string, Promise<string>>();
    const cachedResolveImage = resolveImage
      ? (source: string) => {
        let pending = resolvedImagesCache.get(source);
        if (!pending) {
          pending = resolveImage(source);
          resolvedImagesCache.set(source, pending);
        }
        return pending;
      }
      : undefined;

    const pageBodies = await profile.measure(
      "private-images",
      () => Promise.all(captured.pageHtmls.map((html) => inlineSessionImages(html, cachedResolveImage))),
    );

    const workerLoad = await workersPromise;
    if (!workerLoad.ok) {
      throw workerLoad.error;
    }
    const readyWorkers = workerLoad.workers;

    const shellCss = `${captured.cssText}\n${buildHiddenPageCss(expectation, useBatchedChunks)}`;
    const shellHtml = buildShellHtml(captured, shellCss);

    // Initialize CSS and @font-face shell ONCE per worker window.
    await Promise.all(
      readyWorkers.map((worker, workerIndex) =>
        profile.measure("prepare-ipc", () => initWorkerShell(worker, shellHtml, target.preloadFonts), workerIndex),
      ),
    );

    const chunks: Array<{ startIndex: number; bodies: string[] }> = [];
    const baseSize = Math.floor(expectation.pageCount / readyWorkers.length);
    const remainder = expectation.pageCount % readyWorkers.length;
    let cursor = 0;
    for (let w = 0; w < readyWorkers.length; w += 1) {
      const size = baseSize + (w < remainder ? 1 : 0);
      if (size > 0) {
        chunks.push({ startIndex: cursor, bodies: pageBodies.slice(cursor, cursor + size) });
        cursor += size;
      }
    }

    const renderedChunks = await Promise.all(
      chunks.map(async (chunk, workerIndex) => {
        let worker = readyWorkers[workerIndex];

        if (useBatchedChunks) {
          // Unified batched-chunk check: chunk preparation (font/image settle), printToPDF
          // exception, page-count mismatch, or MediaBox mismatch all funnel into the same
          // fail-closed single-page fallback below.
          const validatedDoc = await tryPrintValidatedBatchedChunk(
            worker,
            chunk.bodies.join(""),
            expectation,
            chunk.bodies.length,
            chunk.startIndex,
            profile,
          );
          if (validatedDoc) {
            return [{ doc: validatedDoc, expectedPages: chunk.bodies.length }];
          }

          // Fail-closed fallback: print each page of this chunk individually in a usable window.
          if (!isWorkerUsable(worker)) worker = await spawnAndLoadWorker();
          const singleCss = `${captured.cssText}\n${buildHiddenPageCss(expectation, false)}`;
          await initWorkerShell(worker, buildShellHtml(captured, singleCss), target.preloadFonts);
        }

        // One page at a time: a one-page document, a TeX export, or the fallback above.
        const singlePages: Array<{ doc: PDFDocument; expectedPages: number }> = [];
        for (const [offset, body] of chunk.bodies.entries()) {
          const pageIndex = chunk.startIndex + offset;
          const timings = await profile.measure("prepare-ipc", () => swapWorkerContent(worker, body), pageIndex);
          if (Array.isArray(timings)) profile.record(timings, pageIndex);
          const pdf = await profile.measure("print-to-pdf", () => printWindowToPdf(worker, expectation), pageIndex);
          const singleDoc = await profile.measure(
            "validate-page",
            () => loadValidatedChunkOrThrow(pdf, expectation, 1, pageIndex),
            pageIndex,
          );
          singlePages.push({ doc: singleDoc, expectedPages: 1 });
          if (capturePage) await capturePage(worker, pageIndex);
        }
        return singlePages;
      }),
    );

    const chunkDocs: Array<{ doc: PDFDocument; expectedPages: number }> = [];
    for (const list of renderedChunks) chunkDocs.push(...list);

    const finalState = await readPdfOutputSessionState(target, expectation.surfaceId);
    assertPreparedPageState(
      { ...finalState, pageIndex: expectation.pageCount - 1 },
      expectation,
      expectation.pageCount - 1,
    );

    const merged = await profile.measure("merge", () => mergeValidatedPdfChunks(chunkDocs, expectation));
    success = true;
    return merged;
  } finally {
    finished = true;
    await Promise.allSettled(workers.map(closePrintPage));
    profile.finish(expectation.pageCount, success);
  }
}

function isWorkerUsable(page: PdfPrintPage): boolean {
  return !page.isClosed();
}

async function tryPrintValidatedBatchedChunk(
  worker: PdfPrintPage,
  combinedHtml: string,
  expectation: PdfOutputSessionExpectation,
  expectedPageCount: number,
  startIndex: number,
  profile: PdfExportProfile,
): Promise<PDFDocument | null> {
  try {
    const timings = await profile.measure(
      "prepare-ipc",
      () => swapWorkerContent(worker, combinedHtml),
      startIndex,
    );
    if (Array.isArray(timings)) profile.record(timings, startIndex);
    const pdf = await profile.measure(
      "print-to-pdf",
      () => printWindowToPdf(worker, expectation),
      startIndex,
    );
    return await profile.measure(
      "validate-page",
      () => tryLoadValidatedChunk(pdf, expectation, expectedPageCount),
      startIndex,
    );
  } catch {
    return null;
  }
}

async function printWindowToPdf(
  page: PdfPrintPage,
  expectation: PdfOutputSessionExpectation,
): Promise<Uint8Array> {
  return page.printToPdf(pdfPrintOptions(expectation));
}

export function pdfPrintOptions(expectation: PdfOutputSessionExpectation): PdfPrintOptions {
  return {
    displayHeaderFooter: false,
    generateDocumentOutline: false,
    generateTaggedPDF: false,
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    pageSize: {
      width: expectation.pageWidthMm / MM_PER_INCH,
      height: expectation.pageHeightMm / MM_PER_INCH,
    },
    preferCSSPageSize: true,
    printBackground: true,
  };
}

/** A print page's size in CSS pixels: exactly one sheet. */
export function pdfPrintPageSize(expectation: PdfOutputSessionExpectation): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round(expectation.pageWidthMm * CSS_PX_PER_MM)),
    height: Math.max(1, Math.round(expectation.pageHeightMm * CSS_PX_PER_MM)),
  };
}

/** The settled PageCanvas DOM remains the output source. Only private image references are materialized. */
export async function inlineSessionImages(html: string, resolve?: (source: string) => Promise<string>): Promise<string> {
  const pattern = /\b(?:src|href|xlink:href)="(sigma-doc-storage:\/\/[A-Za-z0-9_-]+\/?)"/g;
  const sources = new Set([...html.matchAll(pattern)].map(match => match[1]));
  if (sources.size === 0) return html;
  const values = new Map<string, string>();
  for (const source of sources) {
    if (!resolve) throw new Error("PDF_IMAGE_UNAVAILABLE");
    const value = await resolve(source);
    if (!/^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(value)) throw new Error("PDF_IMAGE_UNAVAILABLE");
    values.set(source, value);
  }
  return html.replace(pattern, (attribute, source: string) => attribute.replace(source, values.get(source)!));
}

export function resolveHiddenPdfDocumentUrl(sourceUrl: string): string {
  try {
    const url = new URL(sourceUrl);
    url.hash = "";
    url.search = "";
    url.pathname = url.protocol === "http:" || url.protocol === "https:"
      ? "/pdf-blank.html"
      : url.pathname.replace(/[^/]+$/, "pdf-blank.html");
    return url.toString();
  } catch {
    return "about:blank";
  }
}

async function capturePdfBatch(
  target: PdfOutputTarget,
  expectation: PdfOutputSessionExpectation,
): Promise<CapturedPdfBatch> {
  return target.evaluate<CapturedPdfBatch>(buildCaptureBatchScript(expectation));
}

function buildShellHtml(envelope: Pick<CapturedPdfBatch, "htmlLang" | "htmlClass" | "htmlStyle">, cssText: string): string {
  const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return [
    "<!DOCTYPE html>",
    "<html",
    envelope.htmlLang ? ` lang="${esc(envelope.htmlLang)}"` : "",
    envelope.htmlClass ? ` class="${esc(envelope.htmlClass)}"` : "",
    envelope.htmlStyle ? ` style="${esc(envelope.htmlStyle)}"` : "",
    ' data-sigma-pdf-export-page="true">',
    "<head>",
    `<style id="${PDF_EXPORT_STYLE_ID}">`,
    cssText,
    "</style>",
    "</head>",
    '<body style="margin:0">',
    `<div id="${PDF_EXPORT_ROOT_ID}"></div>`,
    "</body></html>",
  ].join("");
}

/** Writes the CSS & FontFace shell ONCE per worker window. */
async function initWorkerShell(page: PdfPrintPage, shellHtml: string, fonts?: PdfOutputTarget["preloadFonts"]): Promise<void> {
  if (page.isClosed()) {
    throw new Error(te("electron.pdf.previewChanged"));
  }
  await page.evaluate<boolean>(
    `(() => {
      const html = ${JSON.stringify(shellHtml)};
      document.open();
      document.write(html);
      document.close();
      ${fonts?.length ? `for (const { font, text } of ${JSON.stringify(fonts)}) {
        document.fonts.load(font, text).catch(() => {});
      }
      return (${SETTLE_DOCUMENT_FONTS_SOURCE})(document, ${SETTLE_DOCUMENT_FONTS_MAX_ROUNDS}, ${SETTLE_DOCUMENT_FONTS_TIMEOUT_MS}, ${JSON.stringify(te("electron.pdf.fontsNotReady"))}).then(() => true);` : ""}
      return true;
    })()`,
  );
}

/** Swaps only the export root contents, keeping parsed stylesheets and loaded fonts warm. */
async function swapWorkerContent(page: PdfPrintPage, pagesHtml: string): Promise<Array<{ stage: string; ms: number }>> {
  if (page.isClosed()) {
    throw new Error(te("electron.pdf.previewChanged"));
  }
  const fontsNotReady = te("electron.pdf.fontsNotReady");
  return page.evaluate<Array<{ stage: string; ms: number }>>(
    `(() => {
      const timings = [];
      const profiling = ${process.env.SIGMA_STUDIO_PDF_PROFILE === "1"};
      let started = profiling ? performance.now() : 0;
      const record = (stage) => { if (!profiling) return; const now = performance.now(); timings.push({stage, ms: now - started}); started = now; };
      const root = document.getElementById(${JSON.stringify(PDF_EXPORT_ROOT_ID)});
      if (!root) throw new Error("Missing export root");
      root.innerHTML = ${JSON.stringify(pagesHtml)};
      record("html-parse");
      const images = Array.from(root.querySelectorAll("img"));
      const imagesReady = Promise.all(images.map((image) => {
        if (image.complete) return Promise.resolve();
        return new Promise((resolve) => {
          image.addEventListener("load", resolve, { once: true });
          image.addEventListener("error", resolve, { once: true });
        });
      }));
      return imagesReady
        .then(() => {
          if (images.some((image) => image.getAttribute("src") && image.naturalWidth === 0)) throw new Error("PDF_IMAGE_UNAVAILABLE");
          record("image-load");
        })
        .then(() => (${SETTLE_DOCUMENT_FONTS_SOURCE})(document, ${SETTLE_DOCUMENT_FONTS_MAX_ROUNDS}, ${SETTLE_DOCUMENT_FONTS_TIMEOUT_MS}, ${JSON.stringify(fontsNotReady)}))
        .then(() => { record("font-layout-settle"); (${SNAPSHOT_PDF_FLOW_SOURCE})(document); record("flow-snapshot"); })
        .then(() => new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => { record("paint-frames"); resolve(timings); }));
        }));
    })()`,
  );
}

async function readPdfOutputSessionState(
  target: PdfOutputTarget,
  surfaceId: string,
): Promise<PdfOutputSessionExpectation> {
  return target.evaluate<PdfOutputSessionExpectation>(buildReadSessionScript(surfaceId));
}

async function closePrintPage(page: PdfPrintPage): Promise<void> {
  if (!page.isClosed()) await page.close();
}

function buildReadSessionScript(surfaceId: string): string {
  const sessionNotFound = te("electron.pdf.sessionNotFound");
  const layoutNotReady = te("electron.pdf.layoutNotReady");
  return `
    (async () => {
      const surfaceId = ${JSON.stringify(surfaceId)};
      const surface = Array.from(document.querySelectorAll(".paged-surface"))
        .find((element) => element.getAttribute("data-paged-surface-id") === surfaceId);
      if (!surface) {
        throw new Error(${JSON.stringify(sessionNotFound)});
      }
      if (surface.getAttribute("data-paged-surface-state") !== "ready") {
        throw new Error(${JSON.stringify(layoutNotReady)});
      }
      const readNumber = (name) => Number(surface.getAttribute(name) ?? "0");
      return {
        surfaceId,
        revision: readNumber("data-paged-surface-revision"),
        pageCount: readNumber("data-paged-surface-page-count"),
        pageWidthMm: readNumber("data-paged-surface-page-width-mm"),
        pageHeightMm: readNumber("data-paged-surface-page-height-mm"),
      };
    })()
  `;
}

function buildCaptureBatchScript(expectation: PdfOutputSessionExpectation): string {
  const sessionNotFound = te("electron.pdf.sessionNotFound");
  const layoutNotReady = te("electron.pdf.layoutNotReady");
  const pageStructureMismatch = te("electron.pdf.pageStructureMismatch");
  return `
    (async () => {
      const pdfCaptureMode = "detached-snapshot";
      const timings = [];
      const profiling = ${process.env.SIGMA_STUDIO_PDF_PROFILE === "1"};
      let started = profiling ? performance.now() : 0;
      const record = (stage) => { if (!profiling) return; const now = performance.now(); timings.push({stage, ms: now - started}); started = now; };
      const expected = ${JSON.stringify(expectation)};
      const surface = Array.from(document.querySelectorAll(".paged-surface"))
        .find((element) => element.getAttribute("data-paged-surface-id") === expected.surfaceId);
      if (!surface) throw new Error(${JSON.stringify(sessionNotFound)});
      if (surface.getAttribute("data-paged-surface-state") !== "ready") throw new Error(${JSON.stringify(layoutNotReady)});
      const readNumber = (name) => Number(surface.getAttribute(name) ?? "0");
      const state = {
        surfaceId: expected.surfaceId,
        revision: readNumber("data-paged-surface-revision"),
        pageCount: readNumber("data-paged-surface-page-count"),
        pageWidthMm: readNumber("data-paged-surface-page-width-mm"),
        pageHeightMm: readNumber("data-paged-surface-page-height-mm"),
      };
      const pages = Array.from(surface.querySelectorAll(
        ".paged-surface-pages > .paged-surface-page-slot > .paged-surface-page",
      ));
      if (pages.length !== state.pageCount || pages.length !== expected.pageCount) {
        throw new Error(${JSON.stringify(pageStructureMismatch)});
      }

      const fontsReady = document.fonts?.ready ?? Promise.resolve();
      await Promise.resolve(fontsReady);
      void pdfCaptureMode;

      const cssText = collectAbsoluteCss();
      record("capture-serialize-css");

      const blobCache = new Map();
      const apngCache = new Map();
      const pageHtmls = new Array(pages.length);

      for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
        const clone = pages[pageIndex].cloneNode(true);
        inlineCanvasBitmaps(pages[pageIndex], clone);
        await inlineBlobUrls(clone, blobCache);
        await freezeAnimatedCached(clone, apngCache);
        pageHtmls[pageIndex] = clone.outerHTML;
      }
      record("capture-clone-and-assets");

      return {
        ...state,
        htmlLang: document.documentElement.getAttribute("lang") ?? "",
        htmlClass: document.documentElement.getAttribute("class") ?? "",
        htmlStyle: document.documentElement.getAttribute("style") ?? "",
        cssText,
        pageHtmls,
        timings,
      };

      function collectAbsoluteCss() {
        const parts = [];
        const fontFaces = new Map();
        for (const sheet of Array.from(document.styleSheets)) {
          const base = sheet.href || document.baseURI;
          try {
            for (const rule of Array.from(sheet.cssRules)) {
              const cssText = absolutizeCssUrls(rule.cssText, base);
              if (rule.type === CSSRule.FONT_FACE_RULE) {
                const source = absolutizeCssUrls(rule.style.getPropertyValue("src"), base);
                const primaryUrl = source.match(/url\\([^)]*\\)/)?.[0];
                if (primaryUrl) {
                  const descriptors = [
                    "font-family", "font-style", "font-weight", "font-stretch", "unicode-range",
                    "font-feature-settings", "font-variation-settings", "font-named-instance",
                    "size-adjust", "ascent-override", "descent-override", "line-gap-override",
                  ].map((name) => rule.style.getPropertyValue(name));
                  const key = JSON.stringify([descriptors, primaryUrl]);
                  const previous = fontFaces.get(key);
                  if (previous !== undefined) parts[previous] = "";
                  fontFaces.set(key, parts.length);
                }
              }
              parts.push(cssText);
            }
          } catch { /* skip unreadable sheets */ }
        }
        return parts.join("\\n");
      }

      function absolutizeCssUrls(cssText, base) {
        return cssText.replace(/url\\((['"]?)([^'")]+)\\1\\)/g, (match, quote, url) => {
          const trimmed = String(url).trim();
          if (!trimmed || /^(data:|blob:|#)/.test(trimmed)) return match;
          try { return "url(" + quote + new URL(trimmed, base).href + quote + ")"; }
          catch { return match; }
        });
      }

      function inlineCanvasBitmaps(sourcePage, clonedPage) {
        const sources = sourcePage.querySelectorAll("canvas");
        const targets = clonedPage.querySelectorAll("canvas");
        sources.forEach((source, index) => {
          const target = targets[index];
          if (!target) return;
          try {
            const image = source.ownerDocument.createElement("img");
            image.setAttribute("src", source.toDataURL("image/png"));
            image.setAttribute("width", String(source.width));
            image.setAttribute("height", String(source.height));
            target.replaceWith(image);
          } catch { /* tainted canvas */ }
        });
      }

      function inlineBlobUrls(root, cache) {
        const nodes = Array.from(root.querySelectorAll("img, image"));
        return Promise.all(nodes.map(async (node) => {
          const hrefName = node.getAttribute("href") ? "href" : (node.getAttribute("xlink:href") ? "xlink:href" : "src");
          const value = node.getAttribute(hrefName) || node.currentSrc || "";
          if (!value.startsWith("blob:")) return;
          try {
            let pending = cache.get(value);
            if (!pending) {
              pending = fetch(value).then((r) => r.blob()).then((blob) => new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result ?? ""));
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(blob);
              }));
              cache.set(value, pending);
            }
            const dataUrl = await pending;
            node.setAttribute(hrefName, dataUrl);
            if (hrefName === "src") node.src = dataUrl;
          } catch { /* leave original url */ }
        }));
      }

      async function freezeAnimatedCached(root, cache) {
        const uncached = [];
        for (const image of Array.from(root.querySelectorAll("img"))) {
          const source = image.getAttribute("src") || "";
          if (!source.startsWith("data:image/png;base64,")) continue;
          if (cache.has(source)) {
            const replacement = cache.get(source);
            if (replacement !== source) image.setAttribute("src", replacement);
          } else {
            uncached.push({ image, source });
          }
        }
        if (uncached.length === 0) return;
        const holder = document.createElement("div");
        const uniqueMap = new Map();
        for (const entry of uncached) {
          if (!uniqueMap.has(entry.source)) {
            const probe = document.createElement("img");
            probe.setAttribute("src", entry.source);
            holder.appendChild(probe);
            uniqueMap.set(entry.source, probe);
          }
        }
        await (${FREEZE_ANIMATED_IMAGES_SOURCE})(holder);
        for (const [src, probe] of uniqueMap.entries()) {
          cache.set(src, probe.getAttribute("src") || src);
        }
        for (const entry of uncached) {
          const frozen = cache.get(entry.source);
          if (frozen && frozen !== entry.source) entry.image.setAttribute("src", frozen);
        }
      }
    })()
  `;
}

function buildHiddenPageCss(expectation: PdfOutputSessionExpectation, batched: boolean): string {
  if (!batched) {
    return `
      @page { size: ${expectation.pageWidthMm}mm ${expectation.pageHeightMm}mm; margin: 0; }
      html[data-sigma-pdf-export-page="true"],
      html[data-sigma-pdf-export-page="true"] body {
        width: ${expectation.pageWidthMm}mm !important;
        min-width: ${expectation.pageWidthMm}mm !important;
        max-width: ${expectation.pageWidthMm}mm !important;
        height: ${expectation.pageHeightMm}mm !important;
        min-height: ${expectation.pageHeightMm}mm !important;
        max-height: ${expectation.pageHeightMm}mm !important;
        margin: 0 !important;
        padding: 0 !important;
        overflow: hidden !important;
        background: #ffffff !important;
      }
      html[data-sigma-pdf-export-page="true"] body > :not(#${PDF_EXPORT_ROOT_ID}) {
        display: none !important;
      }
      #${PDF_EXPORT_ROOT_ID} {
        display: block !important;
        position: relative !important;
        width: ${expectation.pageWidthMm}mm !important;
        height: ${expectation.pageHeightMm}mm !important;
        margin: 0 !important;
        padding: 0 !important;
        overflow: clip !important;
        contain: strict !important;
        background: #ffffff !important;
      }
      #${PDF_EXPORT_ROOT_ID} > .paged-surface-page {
        display: block !important;
        position: relative !important;
        width: 100% !important;
        height: 100% !important;
        margin: 0 !important;
        border: 0 !important;
        overflow: clip !important;
        box-shadow: none !important;
        break-after: auto !important;
        break-inside: avoid !important;
        contain: strict !important;
      }
    `;
  }

  return `
    @page { size: ${expectation.pageWidthMm}mm ${expectation.pageHeightMm}mm; margin: 0; }
    html[data-sigma-pdf-export-page="true"],
    html[data-sigma-pdf-export-page="true"] body {
      width: ${expectation.pageWidthMm}mm !important;
      min-width: ${expectation.pageWidthMm}mm !important;
      max-width: ${expectation.pageWidthMm}mm !important;
      height: auto !important;
      min-height: 0 !important;
      max-height: none !important;
      margin: 0 !important;
      padding: 0 !important;
      overflow: visible !important;
      background: #ffffff !important;
    }
    html[data-sigma-pdf-export-page="true"] body > :not(#${PDF_EXPORT_ROOT_ID}) {
      display: none !important;
    }
    #${PDF_EXPORT_ROOT_ID} {
      display: block !important;
      position: relative !important;
      width: ${expectation.pageWidthMm}mm !important;
      height: auto !important;
      margin: 0 !important;
      padding: 0 !important;
      overflow: visible !important;
      background: #ffffff !important;
    }
    #${PDF_EXPORT_ROOT_ID} > .paged-surface-page {
      display: block !important;
      position: relative !important;
      width: ${expectation.pageWidthMm}mm !important;
      height: ${expectation.pageHeightMm}mm !important;
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      overflow: clip !important;
      box-shadow: none !important;
      break-after: page !important;
      page-break-after: always !important;
      break-inside: avoid !important;
      contain: strict !important;
    }
    #${PDF_EXPORT_ROOT_ID} > .paged-surface-page:last-child {
      break-after: auto !important;
      page-break-after: auto !important;
    }
    /* In screen layout (where SNAPSHOT_PDF_FLOW measures getBoundingClientRect), pin
       every page window to (0, 0) so fractional mm page heights never shift later pages
       onto a different sub-pixel grid than single-page mode. In @media print, pages
       return to normal block flow with break-after: page. */
    @media screen {
      #${PDF_EXPORT_ROOT_ID} > .paged-surface-page {
        position: absolute !important;
        top: 0 !important;
        left: 0 !important;
      }
    }
  `;
}

function assertPreparedPageState(
  actual: PreparedPdfPageState,
  expected: PdfOutputSessionExpectation,
  pageIndex: number,
): void {
  if (
    actual.surfaceId !== expected.surfaceId
    || actual.revision !== expected.revision
    || actual.pageCount !== expected.pageCount
    || !nearlyEqual(actual.pageWidthMm, expected.pageWidthMm)
    || !nearlyEqual(actual.pageHeightMm, expected.pageHeightMm)
    || actual.pageIndex !== pageIndex
  ) {
    throw new Error(te("electron.pdf.previewChanged"));
  }
}

async function tryLoadValidatedChunk(
  pdfBytes: Uint8Array,
  expectation: PdfOutputSessionExpectation,
  expectedPageCount: number,
): Promise<PDFDocument | null> {
  try {
    const pdf = await PDFDocument.load(pdfBytes);
    if (pdf.getPageCount() !== expectedPageCount) return null;
    const expectedWidthPoints = mmToPoints(expectation.pageWidthMm);
    const expectedHeightPoints = mmToPoints(expectation.pageHeightMm);
    for (const page of pdf.getPages()) {
      const { width, height } = page.getMediaBox();
      if (
        Math.abs(width - expectedWidthPoints) > PAGE_SIZE_TOLERANCE_POINTS
        || Math.abs(height - expectedHeightPoints) > PAGE_SIZE_TOLERANCE_POINTS
      ) {
        return null;
      }
    }
    return pdf;
  } catch {
    return null;
  }
}

async function loadValidatedChunkOrThrow(
  pdfBytes: Uint8Array,
  expectation: PdfOutputSessionExpectation,
  expectedPageCount: number,
  pageOffset: number,
): Promise<PDFDocument> {
  const pdf = await PDFDocument.load(pdfBytes);
  if (pdf.getPageCount() !== expectedPageCount) {
    throw new Error(te("electron.pdf.pageCountMismatch", { expected: expectedPageCount, actual: pdf.getPageCount() }));
  }
  const expectedWidthPoints = mmToPoints(expectation.pageWidthMm);
  const expectedHeightPoints = mmToPoints(expectation.pageHeightMm);
  for (const [index, page] of pdf.getPages().entries()) {
    const { width, height } = page.getMediaBox();
    if (
      Math.abs(width - expectedWidthPoints) > PAGE_SIZE_TOLERANCE_POINTS
      || Math.abs(height - expectedHeightPoints) > PAGE_SIZE_TOLERANCE_POINTS
    ) {
      throw new Error(te("electron.pdf.pageSizeMismatch", { page: pageOffset + index + 1 }));
    }
  }
  return pdf;
}

/**
 * Normalizes physical sheet size while preserving top-left content origin,
 * and merges already-validated PDFDocument chunks in a single pass.
 */
async function mergeValidatedPdfChunks(
  chunks: ReadonlyArray<{ doc: PDFDocument; expectedPages: number }>,
  expectation: PdfOutputSessionExpectation,
): Promise<Buffer> {
  const expectedWidthPoints = mmToPoints(expectation.pageWidthMm);
  const expectedHeightPoints = mmToPoints(expectation.pageHeightMm);

  const normalizePage = (page: ReturnType<PDFDocument["getPages"]>[number]) => {
    const oldHeight = page.getHeight();
    if (expectedHeightPoints !== oldHeight) {
      page.translateContent(0, expectedHeightPoints - oldHeight);
    }
    page.setSize(expectedWidthPoints, expectedHeightPoints);
  };

  if (chunks.length === 1) {
    const doc = chunks[0].doc;
    doc.setCreator("Sigma Studio");
    doc.setProducer("Sigma Studio");
    for (const page of doc.getPages()) normalizePage(page);
    return Buffer.from(await doc.save());
  }

  const merged = await PDFDocument.create();
  merged.setCreator("Sigma Studio");
  merged.setProducer("Sigma Studio");

  for (const chunk of chunks) {
    const indices = Array.from({ length: chunk.expectedPages }, (_, i) => i);
    const copiedPages = await merged.copyPages(chunk.doc, indices);
    for (const page of copiedPages) {
      normalizePage(page);
      merged.addPage(page);
    }
  }

  if (merged.getPageCount() !== expectation.pageCount) {
    throw new Error(te("electron.pdf.pageCountMismatch", { expected: expectation.pageCount, actual: merged.getPageCount() }));
  }

  return Buffer.from(await merged.save());
}

function mmToPoints(value: number): number {
  return value / MM_PER_INCH * POINTS_PER_INCH;
}

function nearlyEqual(left: number, right: number): boolean {
  return Math.abs(left - right) <= 0.001;
}

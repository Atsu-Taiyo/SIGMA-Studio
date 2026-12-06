import { BrowserWindow, type WebContents } from "electron";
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

interface PreparedPdfPageState extends PdfOutputSessionExpectation {
  pageIndex: number;
}

interface CapturedPdfPage extends PreparedPdfPageState {
  documentHtml: string;
  timings?: Array<{ stage: string; ms: number }>;
}

const MM_PER_INCH = 25.4;
const POINTS_PER_INCH = 72;
const CSS_PX_PER_MM = 96 / MM_PER_INCH;
const PAGE_SIZE_TOLERANCE_POINTS = 0.75;
const PDF_EXPORT_ROOT_ID = "sigma-pdf-export-root";
const PDF_EXPORT_STYLE_ID = "sigma-pdf-export-style";

/**
 * Exports the already-settled preview surface in the invoking renderer.
 *
 * The visible window is read-only: each page is serialized there, then printed from a
 * hidden BrowserWindow so `printToPDF`'s `@media print` never flashes the editor UI.
 * One-page vector PDFs are merged with pdf-lib. SigmaDoc remains the source of truth.
 */
export async function renderPdfOutputSession(
  webContents: WebContents,
  expectation: PdfOutputSessionExpectation,
  resolveImage?: (source: string) => Promise<string>,
): Promise<Buffer> {
  return renderSession(webContents, expectation, resolveImage);
}

export async function renderTexOutputSession(
  webContents: WebContents, expectation: PdfOutputSessionExpectation, resolveImage?: (source: string) => Promise<string>,
) {
  const pages: TexPageRun[][] = [];
  const artwork: Buffer[] = [];
  const reference = await renderSession(webContents, expectation, resolveImage, async (contents, printPage) => {
    pages.push(await contents.executeJavaScript(`(${extractTexPageRuns.toString()})()`));
    const background = await printPage();
    await assertPdfPages(background, expectation, 1);
    artwork.push(background);
  });
  return { reference, artwork: await mergePdfPages(artwork, expectation), pages };
}

async function renderSession(
  webContents: WebContents, expectation: PdfOutputSessionExpectation,
  resolveImage?: (source: string) => Promise<string>,
  captureArtwork?: (contents: WebContents, printPage: () => Promise<Buffer>) => Promise<void>,
): Promise<Buffer> {
  const pagePdfs: Buffer[] = [];
  let hiddenWindow: BrowserWindow | null = null;
  const profile = new PdfExportProfile();
  let success = false;

  try {
    hiddenWindow = createHiddenPdfWindow(webContents, expectation);
    await profile.measure("window-load", () => loadHiddenPdfDocument(hiddenWindow!, webContents));

    for (let pageIndex = 0; pageIndex < expectation.pageCount; pageIndex += 1) {
      const captured = await profile.measure("capture-ipc", () => capturePdfPage(webContents, expectation, pageIndex), pageIndex);
      assertPreparedPageState(captured, expectation, pageIndex);
      if (captured.timings) profile.record(captured.timings, pageIndex);

      const html = await profile.measure("private-images", () => inlineSessionImages(captured.documentHtml, resolveImage), pageIndex);
      const timings = await profile.measure("prepare-ipc", () => writeHiddenPdfPage(hiddenWindow!, html), pageIndex);
      if (Array.isArray(timings)) profile.record(timings, pageIndex);
      const printPage = () => hiddenWindow!.webContents.printToPDF({
        displayHeaderFooter: false,
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        pageSize: {
          width: expectation.pageWidthMm / MM_PER_INCH,
          height: expectation.pageHeightMm / MM_PER_INCH,
        },
        preferCSSPageSize: true,
        printBackground: true,
      });
      const pdf = await profile.measure("print-to-pdf", printPage, pageIndex);
      await profile.measure("validate-page", () => assertPdfPages(pdf, expectation, 1), pageIndex);
      pagePdfs.push(pdf);
      if (captureArtwork) await captureArtwork(hiddenWindow.webContents, printPage);
    }

    // A late canvas mutation invalidates the revision. Check once more after printing
    // the final page so a mixed-revision document is never written successfully.
    const finalState = await readPdfOutputSessionState(webContents, expectation.surfaceId);
    assertPreparedPageState(
      { ...finalState, pageIndex: expectation.pageCount - 1 },
      expectation,
      expectation.pageCount - 1,
    );

    const merged = await profile.measure("merge", () => mergePdfPages(pagePdfs, expectation));
    await profile.measure("validate-merged", () => assertPdfPages(merged, expectation, expectation.pageCount));
    success = true;
    return merged;
  } finally {
    closeHiddenPdfWindow(hiddenWindow);
    profile.finish(expectation.pageCount, success);
  }
}

/** The settled PageCanvas DOM remains the output source. Only private image references are materialized. */
export async function inlineSessionImages(html: string, resolve?: (source: string) => Promise<string>): Promise<string> {
  const pattern = /\b(?:src|href|xlink:href)="(sigma-doc-storage:\/\/[A-Za-z0-9_-]+\/?)"/g;
  const sources = new Set([...html.matchAll(pattern)].map(match => match[1]));
  const values = new Map<string, string>();
  for (const source of sources) {
    if (!resolve) throw new Error("PDF_IMAGE_UNAVAILABLE");
    const value = await resolve(source);
    if (!/^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(value)) throw new Error("PDF_IMAGE_UNAVAILABLE");
    values.set(source, value);
  }
  return html.replace(pattern, (attribute, source: string) => attribute.replace(source, values.get(source)!));
}

function createHiddenPdfWindow(
  source: WebContents,
  expectation: PdfOutputSessionExpectation,
): BrowserWindow {
  const width = Math.max(1, Math.round(expectation.pageWidthMm * CSS_PX_PER_MM));
  const height = Math.max(1, Math.round(expectation.pageHeightMm * CSS_PX_PER_MM));
  return new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    enableLargerThanScreen: true,
    paintWhenInitiallyHidden: true,
    backgroundColor: "#ffffff",
    webPreferences: {
      ...(source.session ? { session: source.session } : {}),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
}

async function loadHiddenPdfDocument(window: BrowserWindow, source: WebContents): Promise<void> {
  const sourceUrl = typeof source.getURL === "function" ? source.getURL() : "";
  await window.loadURL(resolveHiddenPdfDocumentUrl(sourceUrl));
}

export function resolveHiddenPdfDocumentUrl(sourceUrl: string): string {
  try {
    const url = new URL(sourceUrl);
    url.hash = "";
    url.search = "";
    url.pathname = url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port
      ? "/print"
      : url.pathname.replace(/[^/]+$/, "print.html");
    return url.toString();
  } catch {
    return "about:blank";
  }
}

async function capturePdfPage(
  webContents: WebContents,
  expectation: PdfOutputSessionExpectation,
  pageIndex: number,
): Promise<CapturedPdfPage> {
  return webContents.executeJavaScript(buildCapturePageScript(expectation, pageIndex), true) as Promise<CapturedPdfPage>;
}

async function writeHiddenPdfPage(window: BrowserWindow, documentHtml: string): Promise<Array<{ stage: string; ms: number }>> {
  if (window.isDestroyed() || window.webContents.isDestroyed()) {
    throw new Error(te("electron.pdf.previewChanged"));
  }
  const fontsNotReady = te("electron.pdf.fontsNotReady");
  return window.webContents.executeJavaScript(
    `(() => {
      const timings = [];
      const profiling = ${process.env.SIGMA_STUDIO_PDF_PROFILE === "1"};
      let started = profiling ? performance.now() : 0;
      const record = (stage) => { if (!profiling) return; const now = performance.now(); timings.push({stage, ms: now - started}); started = now; };
      const html = ${JSON.stringify(documentHtml)};
      document.open();
      document.write(html);
      document.close();
      record("html-parse");
      const images = Array.from(document.images ?? []);
      const imagesReady = Promise.all(images.map((image) => {
        if (image.complete) {
          return Promise.resolve();
        }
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
    true,
  );
}

async function readPdfOutputSessionState(
  webContents: WebContents,
  surfaceId: string,
): Promise<PdfOutputSessionExpectation> {
  return webContents.executeJavaScript(buildReadSessionScript(surfaceId), true) as Promise<PdfOutputSessionExpectation>;
}

function closeHiddenPdfWindow(window: BrowserWindow | null): void {
  if (!window || window.isDestroyed()) {
    return;
  }
  window.close();
}

function buildReadSessionScript(surfaceId: string): string {
  const sessionNotFound = te("electron.pdf.sessionNotFound");
  const layoutNotReady = te("electron.pdf.layoutNotReady");
  // async: a synchronous throw reaches the main process as Electron's generic "Script failed to
  // execute", so the reason below would never be the one the user reads. A rejection keeps it.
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

function buildCapturePageScript(
  expectation: PdfOutputSessionExpectation,
  pageIndex: number,
): string {
  const sessionNotFound = te("electron.pdf.sessionNotFound");
  const layoutNotReady = te("electron.pdf.layoutNotReady");
  const pageStructureMismatch = te("electron.pdf.pageStructureMismatch");
  const pageCss = buildHiddenPageCss(expectation);

  // async for the same reason as the session read: its throws must arrive with their message.
  return `
    (async () => {
      const pdfCaptureMode = "detached-snapshot";
      const timings = [];
      const profiling = ${process.env.SIGMA_STUDIO_PDF_PROFILE === "1"};
      let started = profiling ? performance.now() : 0;
      const record = (stage) => { if (!profiling) return; const now = performance.now(); timings.push({stage, ms: now - started}); started = now; };
      const expected = ${JSON.stringify(expectation)};
      const pageIndex = ${JSON.stringify(pageIndex)};
      const exportRootId = ${JSON.stringify(PDF_EXPORT_ROOT_ID)};
      const exportStyleId = ${JSON.stringify(PDF_EXPORT_STYLE_ID)};
      const pageCss = ${JSON.stringify(pageCss)};
      const surface = Array.from(document.querySelectorAll(".paged-surface"))
        .find((element) => element.getAttribute("data-paged-surface-id") === expected.surfaceId);
      if (!surface) {
        throw new Error(${JSON.stringify(sessionNotFound)});
      }
      if (surface.getAttribute("data-paged-surface-state") !== "ready") {
        throw new Error(${JSON.stringify(layoutNotReady)});
      }
      const readNumber = (name) => Number(surface.getAttribute(name) ?? "0");
      const state = {
        surfaceId: expected.surfaceId,
        revision: readNumber("data-paged-surface-revision"),
        pageCount: readNumber("data-paged-surface-page-count"),
        pageWidthMm: readNumber("data-paged-surface-page-width-mm"),
        pageHeightMm: readNumber("data-paged-surface-page-height-mm"),
        pageIndex,
      };
      const pages = Array.from(surface.querySelectorAll(
        ".paged-surface-pages > .paged-surface-page-slot > .paged-surface-page",
      ));
      if (pages.length !== state.pageCount || !pages[pageIndex]) {
        throw new Error(${JSON.stringify(pageStructureMismatch)});
      }

      const clone = pages[pageIndex].cloneNode(true);
      inlineCanvasBitmaps(pages[pageIndex], clone);
      record("capture-clone");

      const htmlLang = document.documentElement.getAttribute("lang") ?? "";
      const htmlClass = document.documentElement.getAttribute("class") ?? "";
      const htmlStyle = document.documentElement.getAttribute("style") ?? "";
      const fontsReady = document.fonts?.ready ?? Promise.resolve();
      return Promise.resolve(fontsReady)
        // A moving 3D material would otherwise print whichever frame its loop had reached, giving
        // a different picture on every export. Pin every animated image to its first frame.
        .then(() => inlineBlobUrls(clone))
        .then(() => (${FREEZE_ANIMATED_IMAGES_SOURCE})(clone))
        .then(() => {
          record("capture-assets");
          void pdfCaptureMode;
          const result = {
            ...state,
            documentHtml: [
              "<!DOCTYPE html>",
              "<html",
              htmlLang ? " lang=\\"" + escapeHtml(htmlLang) + "\\"" : "",
              htmlClass ? " class=\\"" + escapeHtml(htmlClass) + "\\"" : "",
              htmlStyle ? " style=\\"" + escapeHtml(htmlStyle) + "\\"" : "",
              " data-sigma-pdf-export-page=\\"true\\">",
              "<head>",
              "<style id=\\"" + exportStyleId + "\\">",
              collectAbsoluteCss(),
              pageCss,
              "</style>",
              "</head>",
              "<body style=\\"margin:0\\">",
              "<div id=\\"" + exportRootId + "\\">",
              clone.outerHTML,
              "</div>",
              "</body></html>",
            ].join(""),
          };
          record("capture-serialize-css");
          return { ...result, timings };
        });

      function collectAbsoluteCss() {
        const parts = [];
        const fontFaces = new Map();
        for (const sheet of Array.from(document.styleSheets)) {
          const base = sheet.href || document.baseURI;
          try {
            for (const rule of Array.from(sheet.cssRules)) {
              const cssText = absolutizeCssUrls(rule.cssText, base);
              // KaTeX and MathLive declare the same faces. In Chromium's detached
              // print document, duplicate faces can omit glyphs even after fonts.ready.
              // Keep the last declaration only when its descriptors AND primary font
              // URL match; distinct unicode subsets, metrics and fallback fonts survive.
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
          } catch {
            /* skip unreadable sheets */
          }
        }
        return parts.join("\\n");
      }

      function absolutizeCssUrls(cssText, base) {
        return cssText.replace(/url\\((['"]?)([^'")]+)\\1\\)/g, (match, quote, url) => {
          const trimmed = String(url).trim();
          if (!trimmed || /^(data:|blob:|#)/.test(trimmed)) {
            return match;
          }
          try {
            return "url(" + quote + new URL(trimmed, base).href + quote + ")";
          } catch {
            return match;
          }
        });
      }

      function inlineCanvasBitmaps(sourcePage, clonedPage) {
        const sources = sourcePage.querySelectorAll("canvas");
        const targets = clonedPage.querySelectorAll("canvas");
        sources.forEach((source, index) => {
          const target = targets[index];
          if (!target) {
            return;
          }
          try {
            const image = source.ownerDocument.createElement("img");
            image.setAttribute("src", source.toDataURL("image/png"));
            image.setAttribute("width", String(source.width));
            image.setAttribute("height", String(source.height));
            target.replaceWith(image);
          } catch {
            /* tainted canvas */
          }
        });
      }

      function inlineBlobUrls(root) {
        const nodes = Array.from(root.querySelectorAll("img, image"));
        return Promise.all(nodes.map(async (node) => {
          const hrefName = node.getAttribute("href") ? "href" : (node.getAttribute("xlink:href") ? "xlink:href" : "src");
          const value = node.getAttribute(hrefName) || node.currentSrc || "";
          if (!value.startsWith("blob:")) {
            return;
          }
          try {
            const response = await fetch(value);
            const blob = await response.blob();
            const dataUrl = await blobToDataUrl(blob);
            node.setAttribute(hrefName, dataUrl);
            if (hrefName === "src") {
              node.src = dataUrl;
            }
          } catch {
            /* leave original url */
          }
        }));
      }

      function blobToDataUrl(blob) {
        return new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result ?? ""));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
      }

      function escapeHtml(value) {
        return value
          .replace(/&/g, "&amp;")
          .replace(/"/g, "&quot;")
          .replace(/</g, "&lt;");
      }
    })()
  `;
}

function buildHiddenPageCss(expectation: PdfOutputSessionExpectation): string {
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

async function assertPdfPages(
  pdfBytes: Uint8Array,
  expectation: PdfOutputSessionExpectation,
  expectedPageCount: number,
): Promise<void> {
  const pdf = await PDFDocument.load(pdfBytes);
  if (pdf.getPageCount() !== expectedPageCount) {
    throw new Error(
      te("electron.pdf.pageCountMismatch", { expected: expectedPageCount, actual: pdf.getPageCount() }),
    );
  }

  const expectedWidthPoints = mmToPoints(expectation.pageWidthMm);
  const expectedHeightPoints = mmToPoints(expectation.pageHeightMm);
  for (const [index, page] of pdf.getPages().entries()) {
    const { width, height } = page.getMediaBox();
    if (
      Math.abs(width - expectedWidthPoints) > PAGE_SIZE_TOLERANCE_POINTS
      || Math.abs(height - expectedHeightPoints) > PAGE_SIZE_TOLERANCE_POINTS
    ) {
      throw new Error(te("electron.pdf.pageSizeMismatch", { page: index + 1 }));
    }
  }
}

async function mergePdfPages(pagePdfs: readonly Uint8Array[], expectation: PdfOutputSessionExpectation): Promise<Buffer> {
  const merged = await PDFDocument.create();
  merged.setCreator("Sigma Studio");
  merged.setProducer("Sigma Studio");
  for (const pagePdf of pagePdfs) {
    const source = await PDFDocument.load(pagePdf);
    const [page] = await merged.copyPages(source, [0]);
    // Chromium rounds the physical sheet to its print device grid. Restore
    // the document's exact paper size without scaling or relaying out content.
    // PDF coordinates start at the bottom; retain the settled top-left origin.
    const width = mmToPoints(expectation.pageWidthMm);
    const height = mmToPoints(expectation.pageHeightMm);
    const oldHeight = page.getHeight();
    if (height !== oldHeight) page.translateContent(0, height - oldHeight);
    page.setSize(width, height);
    merged.addPage(page);
  }
  return Buffer.from(await merged.save());
}

function mmToPoints(value: number): number {
  return value / MM_PER_INCH * POINTS_PER_INCH;
}

function nearlyEqual(left: number, right: number): boolean {
  return Math.abs(left - right) <= 0.001;
}

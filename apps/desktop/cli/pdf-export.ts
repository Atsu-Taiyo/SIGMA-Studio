import { mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { SigmaDocument } from "@/features/document";
import { createCurrentLocaleTranslator, type AppLocale } from "@/lib/i18n";
import { PRINT_PREVIEW_TIMEOUT_MS } from "@/lib/print-preparation";
import {
  pdfPrintPageSize,
  renderPdfOutputSession,
  type PdfOutputSessionExpectation,
  type PdfOutputTarget,
  type PdfPrintOptions,
  type PdfPrintPage,
} from "../electron/pdf-output-session";
import { AgentCliError } from "./agent-client";
import { Chromium, findChromium } from "./chromium";
import { loadPrintAssets, type PrintAssets } from "./print-assets";

/**
 * The origin the bundled renderer is served from. Requests to it are answered from the CLI's own
 * bundle through `Fetch.requestPaused`; Chromium resolves no host names at all (`chromium.ts`).
 * HTTPS so the page is a secure context, as the app's `file://` renderer is.
 */
const ORIGIN = "https://sigma-print.invalid";
const RENDER_ID = "sigma-cli";
const RENDER_DOCUMENT_PATH = "/__sigma-cli/render-document.json";
/** The app's print preview is laid out at 100% in any window; this is only the stage's size. */
const SOURCE_VIEWPORT = { width: 1280, height: 960 };
/** The surface's revision must hold this long: a late decorating pass re-cuts the pages. */
const STABLE_REVISION_MS = 500;
const POLL_MS = 100;
const STORAGE_REFERENCE = /^sigma-doc-storage:\/\/[0-9a-f]{64}$/u;

export interface PdfExportRequest {
  output: string;
  locale: AppLocale;
  /** Reads the material, once the output path is known to be usable. */
  load: () => Promise<{
    document: SigmaDocument;
    /** Resolves a `sigma-doc-storage://` image to a data URL, or undefined when it cannot. */
    readImage: (source: string) => Promise<string | undefined>;
  }>;
}

export interface PdfExportResult {
  file: string;
  pageCount: number;
  pageWidthMm: number;
  pageHeightMm: number;
  bytes: number;
}

/**
 * Prints a material to PDF the way the desktop app does: its own `/print` route lays the material
 * out in a PagedRenderSurface, and `renderPdfOutputSession` prints the settled pages. Only the
 * browser differs: an installed headless Chromium instead of Electron's.
 */
export async function exportPdf(request: PdfExportRequest): Promise<PdfExportResult> {
  const output = await outputPath(request.output);
  const material = await request.load();
  const document = await inlineStoredImages(material.document, material.readImage);
  const executable = findChromium();
  const assets = loadPrintAssets();
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "sigma-pdf-"));
  let browser: Chromium | undefined;
  try {
    browser = await Chromium.launch(executable, userDataDir);
    const documentJson = Buffer.from(JSON.stringify(document));
    const source = await ChromiumPage.open(browser, assets, SOURCE_VIEWPORT, documentJson);
    await source.addInitScript(renderBridgeScript(request.locale));
    await source.addInitScript(FRACTIONAL_GLYPH_ADVANCES_SCRIPT);
    await source.navigate(`${ORIGIN}/print.html?renderId=${RENDER_ID}&profile=teacher`);
    const expectation = await waitForSettledSurface(source);
    const pdf = await renderPdfOutputSession(source.target(browser, assets), expectation).catch((error: unknown) => {
      if (error instanceof AgentCliError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("PDF_IMAGE_UNAVAILABLE")) {
        throw new AgentCliError("PDF_IMAGE_UNAVAILABLE", createCurrentLocaleTranslator("error")("electron.pdf.imageUnavailable"));
      }
      // The output session stops when the pages are re-cut while printing or a printed page is not the expected one.
      throw new AgentCliError("PDF_LAYOUT_FAILED", message);
    });
    const temporary = `${output}.${process.pid}.tmp`;
    try {
      await writeFile(temporary, pdf, { mode: 0o644 });
      await rename(temporary, output);
    } catch (error) {
      await rm(temporary, { force: true });
      throw new AgentCliError("INVALID_OUTPUT", `PDF を書き込めませんでした: ${output}（${(error as NodeJS.ErrnoException).code ?? "UNKNOWN"}）`);
    }
    return { file: output, pageCount: expectation.pageCount, pageWidthMm: expectation.pageWidthMm, pageHeightMm: expectation.pageHeightMm, bytes: pdf.length };
  } finally {
    await browser?.close();
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

async function outputPath(file: string): Promise<string> {
  const resolved = path.resolve(file);
  if (path.extname(resolved).toLowerCase() !== ".pdf") {
    throw new AgentCliError("INVALID_OUTPUT", "出力先には .pdf で終わるファイル名を指定してください。");
  }
  const directory = await stat(path.dirname(resolved)).catch(() => null);
  if (!directory?.isDirectory()) throw new AgentCliError("INVALID_OUTPUT", `出力先のフォルダがありません: ${path.dirname(resolved)}`);
  const existing = await stat(resolved).catch(() => null);
  if (existing && !existing.isFile()) throw new AgentCliError("INVALID_OUTPUT", `出力先がファイルではありません: ${resolved}`);
  return resolved;
}

/**
 * The app draws a shared material's images from its own store (`sigma-doc-storage://`). Here each
 * one is fetched from the sharing server, checked against its hash, and put in the material as the
 * data URL the renderer accepts for any image. One that cannot be resolved stays as it is, and the
 * export stops at it (`PDF_IMAGE_UNAVAILABLE`) instead of printing the page without it.
 */
export async function inlineStoredImages(
  document: SigmaDocument,
  readImage: (source: string) => Promise<string | undefined>,
): Promise<SigmaDocument> {
  const sources = new Set<string>();
  const collect = (value: unknown): void => {
    if (typeof value === "string") {
      if (STORAGE_REFERENCE.test(value)) sources.add(value);
    } else if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === "object") Object.values(value).forEach(collect);
  };
  collect(document);
  if (!sources.size) return document;
  const resolved = new Map<string, string>();
  for (const source of sources) {
    const image = await readImage(source);
    if (image) resolved.set(source, image);
  }
  return JSON.parse(JSON.stringify(document), (_key, value: unknown) => typeof value === "string" ? resolved.get(value) ?? value : value) as SigmaDocument;
}

/**
 * Lays text out with the fractional glyph advances the app gets on macOS and Windows. Chromium on
 * Linux uses them only above screen scale 1, and otherwise rounds each advance to a whole pixel
 * (`ShouldUseSubpixelPositioning` in ui/gfx/font_render_params_linux.cc, `setLinearMetrics` in
 * Blink's web_font_render_style.cc), which moved Linux glyphs off the app's by a fraction of a pixel and could
 * move a long line's break. `text-rendering: geometricPrecision` is Blink's switch for the
 * fractional advances (it changes them only on Linux, where it also turns hinting off). It goes on
 * the root's `style` attribute, which the output session copies onto every printed page.
 */
const FRACTIONAL_GLYPH_ADVANCES_SCRIPT = `(() => {
  const apply = () => {
    const root = document.documentElement;
    if (!root) return false;
    root.style.setProperty("text-rendering", "geometricPrecision");
    return true;
  };
  if (!apply()) new MutationObserver((_records, observer) => { if (apply()) observer.disconnect(); }).observe(document, { childList: true });
})()`;

/** What the desktop app's preview preload provides to its hidden render pages (`preview-preload.ts`). */
function renderBridgeScript(locale: AppLocale): string {
  return `(() => {
    try { localStorage.setItem("sigma-studio:ui-locale", ${JSON.stringify(locale)}); } catch {}
    const renderId = ${JSON.stringify(RENDER_ID)};
    window.sigmaPreviewAPI = {
      getRenderDocument: async (id) => id === renderId ? (await fetch(${JSON.stringify(RENDER_DOCUMENT_PATH)})).json() : null,
    };
  })()`;
}

interface SurfaceState extends PdfOutputSessionExpectation {
  state: string | null;
  stage: string | null;
  message: string | null;
}

/** Waits like the app's export button does: a ready surface whose revision no longer changes. */
async function waitForSettledSurface(page: ChromiumPage): Promise<PdfOutputSessionExpectation> {
  const deadline = Date.now() + PRINT_PREVIEW_TIMEOUT_MS;
  let stable: { revision: number; since: number } | undefined;
  for (;;) {
    const surface = await page.evaluate<SurfaceState | null>(`(() => {
      const failed = document.querySelector('[data-print-load-state="error"]');
      if (failed) return { state: "error", stage: null, message: failed.textContent, surfaceId: "", revision: 0, pageCount: 0, pageWidthMm: 0, pageHeightMm: 0 };
      const surface = document.querySelector(".paged-surface");
      if (!surface) return null;
      const number = (name) => Number(surface.getAttribute(name) ?? "0");
      const stalled = surface.querySelector(".paged-surface-stalled");
      return {
        state: surface.getAttribute("data-paged-surface-state"),
        stage: surface.getAttribute("data-paged-surface-stage"),
        message: stalled ? stalled.textContent : null,
        surfaceId: surface.getAttribute("data-paged-surface-id") ?? "",
        revision: number("data-paged-surface-revision"),
        pageCount: number("data-paged-surface-page-count"),
        pageWidthMm: number("data-paged-surface-page-width-mm"),
        pageHeightMm: number("data-paged-surface-page-height-mm"),
      };
    })()`);
    if (surface?.state === "error") {
      throw new AgentCliError("PDF_LAYOUT_FAILED", `教材を表示できませんでした: ${surface.message?.trim() ?? ""}`);
    }
    if (surface?.state === "stalled") {
      throw new AgentCliError("PDF_LAYOUT_FAILED", `教材のレイアウトが確定しませんでした（${surface.stage}）。${surface.message?.trim() ?? ""}`);
    }
    const now = Date.now();
    if (surface?.state === "ready" && surface.pageCount > 0) {
      if (stable?.revision !== surface.revision) stable = { revision: surface.revision, since: now };
      else if (now - stable.since >= STABLE_REVISION_MS) {
        const { surfaceId, revision, pageCount, pageWidthMm, pageHeightMm } = surface;
        return { surfaceId, revision, pageCount, pageWidthMm, pageHeightMm };
      }
    } else {
      stable = undefined;
    }
    if (now >= deadline) {
      throw new AgentCliError("PDF_LAYOUT_FAILED", `教材のレイアウトが ${Math.round(PRINT_PREVIEW_TIMEOUT_MS / 1000)} 秒以内に確定しませんでした（${surface?.stage ?? "load"}）。`);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/** One page target of the CLI's Chromium, serving only the bundled renderer. */
class ChromiumPage implements PdfPrintPage {
  private closed = false;
  private url = "about:blank";
  private readonly unsubscribe: Array<() => void> = [];
  private readonly encoded = new Map<string, string>();

  private constructor(
    private readonly browser: Chromium,
    private readonly targetId: string,
    private readonly sessionId: string,
    private readonly assets: PrintAssets,
    private readonly documentJson?: Buffer,
  ) {}

  static async open(browser: Chromium, assets: PrintAssets, viewport: { width: number; height: number }, documentJson?: Buffer): Promise<ChromiumPage> {
    const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" }) as { targetId: string };
    const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true }) as { sessionId: string };
    const page = new ChromiumPage(browser, targetId, sessionId, assets, documentJson);
    page.unsubscribe.push(browser.on("Fetch.requestPaused", (params, session) => {
      if (session === sessionId) void page.answer(params as { requestId: string; request: { url: string; method: string } });
    }));
    page.unsubscribe.push(browser.on("Target.detachedFromTarget", (params) => {
      if (params.sessionId === sessionId) page.closed = true;
    }));
    await page.send("Page.enable");
    await page.send("Emulation.setDeviceMetricsOverride", { ...viewport, deviceScaleFactor: 1, mobile: false });
    await page.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    return page;
  }

  target(browser: Chromium, assets: PrintAssets): PdfOutputTarget {
    return {
      url: () => this.url,
      evaluate: (script) => this.evaluate(script),
      openPrintPage: async (url, expectation) => {
        const page = await ChromiumPage.open(browser, assets, pdfPrintPageSize(expectation));
        try {
          await page.navigate(url);
        } catch (error) {
          await page.close();
          throw error;
        }
        return page;
      },
    };
  }

  async addInitScript(source: string): Promise<void> {
    await this.send("Page.addScriptToEvaluateOnNewDocument", { source });
  }

  async navigate(url: string): Promise<void> {
    const loaded = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        stop();
        reject(new AgentCliError("PDF_LAYOUT_FAILED", "PDF 用の表示部品を読み込めませんでした。"));
      }, 60_000);
      const stop = this.browser.on("Page.loadEventFired", (_params, session) => {
        if (session !== this.sessionId) return;
        clearTimeout(timer);
        stop();
        resolve();
      });
    });
    const result = await this.send("Page.navigate", { url }) as { errorText?: string };
    if (result.errorText) throw new AgentCliError("PDF_LAYOUT_FAILED", `PDF 用の表示部品を読み込めませんでした（${result.errorText}）。`);
    await loaded;
    this.url = url;
  }

  /** Electron's `executeJavaScript`: the awaited value of an expression, or its error's message. */
  async evaluate<T>(script: string): Promise<T> {
    const expression = `(async () => {
      try { return { ok: true, value: await (${script}\n) }; }
      catch (error) { return { ok: false, message: error instanceof Error ? error.message : String(error) }; }
    })()`;
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }) as {
      result?: { value?: { ok: boolean; value?: T; message?: string } };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    };
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text ?? "Script failed");
    const outcome = result?.value;
    if (!outcome?.ok) throw new Error(outcome?.message ?? "Script failed");
    return outcome.value as T;
  }

  async printToPdf(options: PdfPrintOptions): Promise<Uint8Array> {
    const { data } = await this.send("Page.printToPDF", {
      displayHeaderFooter: options.displayHeaderFooter,
      generateDocumentOutline: options.generateDocumentOutline,
      generateTaggedPDF: options.generateTaggedPDF,
      landscape: false,
      marginBottom: options.margins.bottom,
      marginLeft: options.margins.left,
      marginRight: options.margins.right,
      marginTop: options.margins.top,
      paperHeight: options.pageSize.height,
      paperWidth: options.pageSize.width,
      preferCSSPageSize: options.preferCSSPageSize,
      printBackground: options.printBackground,
      scale: 1,
    }) as { data: string };
    return Buffer.from(data, "base64");
  }

  isClosed(): boolean {
    return this.closed;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe.forEach((stop) => stop());
    await this.browser.send("Target.closeTarget", { targetId: this.targetId }).catch(() => undefined);
  }

  private send(method: string, params: Record<string, unknown> = {}) {
    return this.browser.send(method, params, this.sessionId);
  }

  private async answer({ requestId, request }: { requestId: string; request: { url: string; method: string } }): Promise<void> {
    const url = new URL(request.url);
    const file = url.origin === ORIGIN && request.method === "GET" ? decodeURIComponent(url.pathname.slice(1)) : undefined;
    const body = file === RENDER_DOCUMENT_PATH.slice(1) ? this.documentJson : file === undefined ? undefined : this.assets.get(file)?.bytes;
    const type = file === RENDER_DOCUMENT_PATH.slice(1) ? "application/json" : file === undefined ? undefined : this.assets.get(file)?.type;
    try {
      if (!body || !type) {
        await this.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
        return;
      }
      let encoded = this.encoded.get(file!);
      if (!encoded) this.encoded.set(file!, encoded = body.toString("base64"));
      await this.send("Fetch.fulfillRequest", {
        requestId,
        responseCode: 200,
        responseHeaders: [{ name: "Content-Type", value: type }, { name: "Cache-Control", value: "no-store" }],
        body: encoded,
      });
    } catch {
      // The page navigated away or closed while this request was paused.
    }
  }
}

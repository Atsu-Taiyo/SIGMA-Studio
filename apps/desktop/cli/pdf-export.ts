import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, rmdir, stat, writeFile, type FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_BODY_FONT_FAMILY, isWhiteboardPageLayout, type SigmaDocument } from "@/features/document";
import { walkDocumentBlocks } from "@/lib/document-tree";
import { resolveOutputProfile, shouldRenderAnswer } from "@/lib/print-renderer";
import { inspectSurface, type SurfaceGraph, type SurfaceInspection } from "@/components/print/paged-render/inspect-surface";
import { createCurrentLocaleTranslator, type AppLocale } from "@/lib/i18n";
import { getPrintableDocument } from "@/lib/print-renderer";
import { PRINT_PREVIEW_TIMEOUT_MS } from "@/lib/print-preparation";
import {
  pdfPrintPageSize,
  renderPdfOutputSession,
  type PdfOutputSessionExpectation,
  type PdfOutputTarget,
  type PdfPrintOptions,
  type PdfPrintPage,
} from "../electron/pdf-output-session";
import { storageAssetIds } from "../electron/collaboration/shared-assets";
import { tryLockFileDescriptor } from "../electron/file-lock-native";
import { AgentCliError } from "./agent-client";
import { Chromium, findChromium, pdfLoadTimeoutMs } from "./chromium";
import { interruptible } from "./interruption";
import { designReport, measurePageInk, type DesignReport } from "./design-report";
import { drawMarks, drawSheet, reviewMarks, sheetGrid, type PageMark, type ReviewPage, type ReviewResult } from "./review";
import { comparePagePixels, comparisonReport, measureTargets, pageDifference, pairPages, type ComparisonBase, type Difference } from "./preview-diff";
import { loadPrintAssets, type PrintAssets } from "./print-assets";
import { fillMissing, inspectPrintFonts, withAbsentGlyph, type CopyInspection, type FontReport } from "./print-fonts";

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

export type PrintOutputProfile = "teacher" | "student" | "answerBook";

export interface PdfExportRequest {
  output: string;
  noClobber?: boolean;
  locale: AppLocale;
  profile?: PrintOutputProfile;
  /** Reads the material, once the output path is known to be usable. */
  load: () => Promise<{
    document: SigmaDocument;
    /** Shared PDF exports recheck the pinned revision just before publishing the staged PDF. */
    beforeCommit?: () => Promise<void>;
    /** Resolves a `sigma-doc-storage://` image to a data URL, or undefined when it cannot. */
    readImage: (source: string) => Promise<string | undefined>;
  }>;
}

interface ShortAnswerReport {
  /** Teacher pages only. Never include the answer text itself, even in diagnostics. */
  omittedShortAnswers?: { count: number; problemIds: string[] };
}

export function shortAnswerReport(document: SigmaDocument, profile: PrintOutputProfile): ShortAnswerReport {
  if (profile !== "teacher") return {};
  const settings = resolveOutputProfile(document, profile);
  // The page canvas draws problem areas, not the answer metadata. Only the answer-book
  // projection turns a short answer into a visible paragraph, even if includeAnswers is set.
  const printsShortAnswers = settings.onlySolutions && shouldRenderAnswer(settings) && !isWhiteboardPageLayout(document.pageLayout);
  const problemIds: string[] = [];
  if (!printsShortAnswers) {
    for (const block of walkDocumentBlocks(document)) {
      if (block.type === "problem" && block.answer?.expected) problemIds.push(block.id);
    }
  }
  return { omittedShortAnswers: { count: problemIds.length, problemIds } };
}

export interface PdfExportResult extends FontReport, ShortAnswerReport {
  file: string;
  sha256: string;
  pageCount: number;
  pageWidthMm: number;
  pageHeightMm: number;
  bytes: number;
  /** Figures that are not in the pages as authored; absent when every one is. */
  warnings?: string[];
}

export interface DocumentPreviewRequest {
  timings?: boolean;
  inspect?: boolean;
  compareDir?: string;
  compareWith?: ComparisonBase;
  /** One round of a review (`review.ts`): the images go to this new folder, compared with the round before. */
  review?: { directory: string; baseline?: ComparisonBase };
  flowWidth?: number;
  pdfPath?: string;
  noClobber?: boolean;
  pngDir?: string;
  locale: AppLocale;
  profile?: PrintOutputProfile;
  load: PdfExportRequest["load"];
}

export interface DocumentPreviewResult extends FontReport, ShortAnswerReport {
  timingsMs?: { setup: number; launch: number; baseline?: number; load: number; layout: number; output: number };
  inspection?: SurfaceInspection;
  removedPages?: number[];
  comparison?: ReturnType<typeof comparisonReport>;
  /** Counted on the same settled pages as `inspection`. */
  design?: DesignReport & { previousNotes?: number };
  review?: ReviewResult;
  pageCount: number;
  pageWidthMm: number;
  pageHeightMm: number;
  pdf?: string;
  sha256?: string;
  bytes?: number;
  pngDir?: string;
  pngFiles?: string[];
  /** Figures that are not in the pages as authored; absent when every one is. */
  warnings?: string[];
}

/** What is not in the pages as authored, as a command returns it: only the lists that have something in them. */
export function drawingReport({ warnings, missingGlyphs, fontFallbacks }: FontReport & { warnings?: string[] }): FontReport & { warnings?: string[] } {
  return { ...(warnings ? { warnings } : {}), ...(missingGlyphs ? { missingGlyphs } : {}), ...(fontFallbacks ? { fontFallbacks } : {}) };
}

/**
 * Prints a material to PDF the way the desktop app does: its own `/print` route lays the material
 * out in a PagedRenderSurface, and `renderPdfOutputSession` prints the settled pages. Only the
 * browser differs: an installed headless Chromium instead of Electron's.
 */
export async function exportPdf(request: PdfExportRequest): Promise<PdfExportResult> {
  const result = await renderDocumentPreview({
    pdfPath: request.output,
    noClobber: request.noClobber,
    locale: request.locale,
    profile: request.profile,
    load: request.load,
  });
  return {
    file: result.pdf!,
    sha256: result.sha256!,
    pageCount: result.pageCount,
    pageWidthMm: result.pageWidthMm,
    pageHeightMm: result.pageHeightMm,
    bytes: result.bytes!,
    ...(result.omittedShortAnswers ? { omittedShortAnswers: result.omittedShortAnswers } : {}),
    ...drawingReport(result),
  };
}

/**
 * Renders a material (either live or an in-memory dry-run draft) through the exact same `/print`
 * surface and `renderPdfOutputSession` used by the desktop app, optionally writing PDF and/or
 * per-page PNG images for visual inspection.
 */
export async function renderDocumentPreview(request: DocumentPreviewRequest): Promise<DocumentPreviewResult> {
  const started = performance.now();
  if (!request.pdfPath && !request.pngDir && !request.inspect && !request.review) {
    throw new AgentCliError("INVALID_OUTPUT", "--pdf または --png-dir の少なくとも一方を指定してください。");
  }
  if (request.compareWith && (!request.pngDir || request.compareDir || request.flowWidth)) {
    throw new AgentCliError("INVALID_INPUT", "--compare-with は --png-dir と一緒に使い、--compare-dir・--flow-width は外してください。");
  }
  const reviewDirectory = request.review ? await preparePngDirectory(request.review.directory) : undefined;
  const compareWith = request.compareWith ?? request.review?.baseline;
  const output = request.pdfPath ? await outputPath(request.pdfPath, request.noClobber) : undefined;
  const pngDirectory = request.pngDir ? await preparePngDirectory(request.pngDir) : undefined;
  const previous = request.compareDir ? await previousPages(request.compareDir) : undefined;
  const material = await request.load();
  const profile = request.profile ?? "teacher";
  // The paper renderer applies the profile itself. The flow viewer deliberately shows
  // all input, so remove excluded areas and their anchored figures before it sees them.
  const sourceDocument = request.flowWidth ? getPrintableDocument(material.document, profile) : material.document;
  const document = await inlineStoredImages(sourceDocument, material.readImage);
  const executable = findChromium();
  const assets = withAbsentGlyph(loadPrintAssets());
  // Nothing is written before this point. From here a signal lets the export take back what it wrote.
  return interruptible(async (signal) => {
    const userDataDir = await mkdtemp(path.join(os.tmpdir(), "sigma-pdf-"));
    let browser: Chromium | undefined;
    // Ends a print or a capture in progress; the export then stops at its next check.
    const stopBrowser = () => void browser?.close();
    signal.addEventListener("abort", stopBrowser, { once: true });
    try {
      const launch = performance.now();
      browser = await Chromium.launch(executable, userDataDir, signal);
      signal.throwIfAborted();
      const slots = reservedBlocks(document);
      if (request.flowWidth && pngDirectory) {
        return await captureFlow(browser, assets, Buffer.from(JSON.stringify(document)), request.flowWidth, pngDirectory, slots, signal);
      }
      const answers = shortAnswerReport(document, profile);
      const url = `${ORIGIN}/print.html?renderId=${RENDER_ID}&profile=${encodeURIComponent(profile)}`;
      const baselineStart = performance.now();
      let before: CapturedBaseline | undefined;
      let previousNotes: number | undefined;
      if (compareWith) {
        const baseline = await inlineStoredImages(compareWith.document, material.readImage);
        const base = await settleDocument(browser, assets, baseline, url, request.locale, signal, true);
        try {
          if (request.review) previousNotes = (await readDesign(base.source, baseline))?.design?.notes.length;
          before = await captureBaseline(base.source, base.expectation, userDataDir, signal);
          before.warnings.push(...base.problems);
          if (base.fontReport.missingGlyphs?.length) before.warnings.push("一部の文字が□のままです。");
        } finally {
          await base.source.close();
        }
      }
      const baselineMs = before ? performance.now() - baselineStart : 0;
      const { source, expectation, problems, missing, fontReport, load, layout } =
        await settleDocument(browser, assets, document, url, request.locale, signal, !!compareWith);
      const settled = performance.now();
      const measured = request.inspect || request.review ? await readDesign(source, document) : undefined;
      const inspection = measured?.inspection;

      // Inspection still reports the page and block. Never publish a page
      // where a missing negation glyph could turn an inequality into equality.
      const negation = missing.find(glyph => glyph.mathNegation);
      if (negation && (output || pngDirectory || reviewDirectory)) {
        const code = "U+" + negation.character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
        throw new AgentCliError("PDF_MATH_NEGATION_MISSING",
          `${negation.page}ページの数式（${negation.id ?? "IDなし"}）で否定記号 ${code} を描画できないため、出力を中止しました。`);
      }
      const pdf = output
        ? await renderPdfOutputSession(source.target(browser, assets), expectation).catch((error: unknown) => {
          if (error instanceof AgentCliError) throw error;
          const message = error instanceof Error ? error.message : String(error);
          if (message.includes("PDF_IMAGE_UNAVAILABLE")) {
            throw new AgentCliError("PDF_IMAGE_UNAVAILABLE", createCurrentLocaleTranslator("error")("electron.pdf.imageUnavailable"));
          }
          // The output session stops when the pages are re-cut while printing or a printed page is not the expected one.
          throw new AgentCliError("PDF_LAYOUT_FAILED", message);
        })
        : undefined;
      signal.throwIfAborted();

      // The PDF is written into a folder of this run's own before the page images go out, and published in
      // place only after they are published: a PDF that cannot be saved, or a signal before then, takes
      // back this export's images, so the same command can run again.
      const pdfStage = output && pdf ? await stagePdf(output, pdf, request.noClobber) : undefined;
      try {
        signal.throwIfAborted();
        const commitPdf = async () => {
          signal.throwIfAborted();
          if (pdfStage && material.beforeCommit) {
            await material.beforeCommit();
            signal.throwIfAborted();
          }
          await pdfStage?.commit();
        };
        let pngFiles: string[] | undefined;
        let comparison: DocumentPreviewResult["comparison"];
        let review: ReviewResult | undefined;
        if (before && request.compareWith && pngDirectory) {
          const result = await captureDifferences(source, expectation, pngDirectory, signal, commitPdf, before, request.locale);
          comparison = comparisonReport(request.compareWith, document, profile, before.expectation, expectation,
            result.fontsChanged, result.pages);
          comparison.warnings.push(...before.warnings.map(message => "基準版: " + message));
          pngFiles = result.files;
        } else if (reviewDirectory && measured) {
          const targets = await readTargets(source, expectation);
          const marks = reviewMarks(document, targets.pages, measured.ink, measured.inspection);
          review = await captureReview(source, expectation, reviewDirectory, signal, marks, targets, before, request.locale);
        } else if (pngDirectory) {
          pngFiles = await captureSettledPagePngs(source, expectation, pngDirectory, signal, commitPdf, previous);
        } else {
          await commitPdf();
        }
        return {
          pageCount: expectation.pageCount,
          ...answers,
          ...(request.timings ? { timingsMs: {
            setup: Math.round(launch - started), launch: Math.round(load - launch - baselineMs), load: Math.round(layout - load),
            ...(before ? { baseline: Math.round(baselineMs) } : {}),
            layout: Math.round(settled - layout), output: Math.round(performance.now() - settled),
          } } : {}),
          ...(inspection ? { inspection } : {}),
          ...(measured?.design ? { design: { ...measured.design, ...(previousNotes === undefined ? {} : { previousNotes }) } } : {}),
          ...(review ? { review } : {}),
          ...(problems.length ? { warnings: problems } : {}),
          ...fontReport,
          ...(comparison ? { comparison } : {}),
          ...(previous ? { removedPages: [...previous.keys()].filter(n => n > expectation.pageCount).sort((a, b) => a - b) } : {}),
          pageWidthMm: expectation.pageWidthMm,
          pageHeightMm: expectation.pageHeightMm,
          ...(output && pdf ? { pdf: output, bytes: pdf.length, sha256: createHash("sha256").update(pdf).digest("hex") } : {}),
          ...(pngDirectory ? { pngDir: pngDirectory, pngFiles } : {}),
        };
      } finally {
        await pdfStage?.discard();
      }
    } finally {
      signal.removeEventListener("abort", stopBrowser);
      await browser?.close();
      await rm(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  });
}

/** Both sides of a comparison use the same browser, bundled assets, locale and profile. */
async function settleDocument(browser: Chromium, assets: PrintAssets, document: SigmaDocument, url: string, locale: AppLocale, signal: AbortSignal, comparing: boolean) {
  signal.throwIfAborted();
  const open = async (browser: Chromium, assets: PrintAssets, bytes: Buffer) => {
    const page = await ChromiumPage.open(browser, assets, SOURCE_VIEWPORT, bytes);
    await page.addInitScript(renderBridgeScript(locale));
    return page;
  };
  let source = await open(browser, assets, Buffer.from(JSON.stringify(document)));
  const load = performance.now();
  const settle = async (source: ChromiumPage) => {
    // Load the comparison labels before the stability check. Loading a font during capture can
    // invalidate the entire settled revision, especially when the document does not use this face.
    if (comparing && locale === "ja") {
      await source.evaluate(`document.fonts.load('bold 28px "M PLUS 1p"', '変更前後追加削除なし0123456789/').then(() => true)`);
    }
    return waitForSettledSurface(source);
  };
  await source.navigate(url);
  const layout = performance.now();
  let { expectation, missing, problems } = await settle(source);
  const { fill, report } = await fillMissing(document, missing, assets, async (assets, file, script) => {
    signal.throwIfAborted();
    const page = await ChromiumPage.open(browser, assets, SOURCE_VIEWPORT);
    await page.navigate(`${ORIGIN}/${file}`);
    const result = await page.evaluate<CopyInspection>(script);
    await page.close();
    return result;
  });
  if (fill) {
    await source.close();
    signal.throwIfAborted();
    source = await open(browser, fill.assets, fill.bytes);
    await source.navigate(url);
    ({ expectation, missing, problems } = await settle(source));
  }
  return { source, expectation, problems, missing, fontReport: report(missing), load, layout };
}

/**
 * What an export is still writing next to its output starts with this: the folder a preview builds its
 * page images in, and the folder a PDF is written in before it is renamed into place.
 */
const PENDING_OUTPUT_PREFIX = ".sigma-pending-";

/** What a PNG folder holds, apart from what exports are still writing into it. */
async function publishedPngEntries(directory: string): Promise<string[]> {
  return (await readdir(directory)).filter((name) => !name.startsWith(PENDING_OUTPUT_PREFIX));
}

async function currentPngLock(lock: FileHandle, file: string) {
  const opened = await lock.stat({ bigint: true });
  const current = await lstat(file, { bigint: true });
  return opened.isFile() && opened.dev === current.dev && opened.ino === current.ino;
}

function pdfNotWritten(output: string, error: unknown): AgentCliError {
  return new AgentCliError("INVALID_OUTPUT", `PDF を書き込めませんでした: ${output}（${(error as NodeJS.ErrnoException).code ?? "UNKNOWN"}）`);
}

function pdfAlreadyExists(output: string): AgentCliError {
  return new AgentCliError("ALREADY_EXISTS", `--no-clobber: 保存先がすでにあります: ${output}`,
    "出力プロファイルごとに別のファイル名を指定してください。上書きする場合だけ --no-clobber を --overwrite に替えてください。");
}

interface PdfStage {
  /** Puts the PDF in place of the output. */
  commit(): Promise<void>;
  /** Removes what this run wrote and did not put in place. */
  discard(): Promise<void>;
}

/**
 * Writes the PDF under a short name in a folder of this run's own next to the output (`mkdtemp`), so it
 * never meets a file already there, nor makes the output's name longer.
 */
export async function stagePdf(output: string, pdf: Uint8Array, noClobber = false): Promise<PdfStage> {
  let folder: string | undefined;
  try {
    folder = await mkdtemp(path.join(path.dirname(output), PENDING_OUTPUT_PREFIX));
    const file = path.join(folder, "output.pdf");
    await writeFile(file, pdf, { mode: 0o644 });
    const staged = folder;
    return {
      commit: async () => {
        try {
          // Another job may have published after the preflight. Link the complete file
          // exclusively; never fall back to replacement or exposing a partial copy.
          if (noClobber) await link(file, output);
          else await rename(file, output);
        } catch (error) {
          if (noClobber && (error as NodeJS.ErrnoException).code === "EEXIST") throw pdfAlreadyExists(output);
          throw pdfNotWritten(output, error);
        }
      },
      discard: () => rm(staged, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }),
    };
  } catch (error) {
    if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    throw pdfNotWritten(output, error);
  }
}

async function pngDirectoryNotEmpty(directory: string): Promise<AgentCliError> {
  const entries = await publishedPngEntries(directory).catch(() => []);
  const listed = entries.slice(0, 5).join("、") + (entries.length > 5 ? ` ほか ${entries.length - 5} 件` : "");
  return new AgentCliError(
    "INVALID_OUTPUT",
    `PNG 出力先フォルダが空ではありません（前回の画像や、同じフォルダへ同時に書き出した別の画像が混ざるのを防ぐため、空のフォルダまたは新しいフォルダを指定してください）: ${directory}`,
    `--png-dir にまだ無いフォルダか空のフォルダを指定して、同じコマンドを実行し直してください。${directory} の中身${listed ? `（${listed}）` : ""}が要らなければ、それを消してからでも実行できます。`,
  );
}

export async function preparePngDirectory(directory: string): Promise<string> {
  const resolved = path.resolve(directory);
  const existing = await stat(resolved).catch(() => null);
  if (existing) {
    if (!existing.isDirectory()) {
      throw new AgentCliError("INVALID_OUTPUT", `PNG 出力先がフォルダではありません: ${resolved}`);
    }
    if ((await publishedPngEntries(resolved)).length > 0) throw await pngDirectoryNotEmpty(resolved);
  }
  return resolved;
}

/**
 * Writes `count` page images to `directory` (checked by `preparePngDirectory`) as `page-1.png` (or `diff-1.png`), … all
 * or nothing. The pages are built in a staging folder inside `directory`, on the same filesystem, and
 * published only once all of them are written and the folder still holds nothing else. Each page is
 * linked in without replacing a file of the same name. Comparisons can have no page names in common,
 * so lock the folder from the final check through commit or rollback.
 * `commit` finishes the rest of the export once the pages are out
 * (the PDF's publication). A failed export, `commit` included, takes back what it published and the folder it
 * created, so the same command can run again.
 */
export async function writePngPages(
  directory: string,
  count: number,
  capture: (index: number) => Promise<Buffer | undefined>,
  commit?: () => Promise<void>,
  nameOf: (index: number) => string = index => `page-${index + 1}.png`,
): Promise<string[]> {
  // A filesystem error is the output's; a page that could not be captured keeps its own error.
  const failure = (error: unknown) => !(error instanceof AgentCliError) && typeof (error as NodeJS.ErrnoException | null)?.code === "string"
    ? new AgentCliError("INVALID_OUTPUT", `PNG を書き込めませんでした: ${directory}（${(error as NodeJS.ErrnoException).code}）`)
    : error;
  const created = await mkdir(directory, { recursive: true }).catch((error: unknown) => { throw failure(error); });
  const published: string[] = [];
  const lockPath = path.join(directory, PENDING_OUTPUT_PREFIX + "publish.lock");
  let lock: FileHandle | undefined;
  let ownsLock = false;
  let staging: string | undefined;
  try {
    staging = await mkdtemp(path.join(directory, PENDING_OUTPUT_PREFIX));
    const names: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const name = nameOf(index);
      const png = await capture(index);
      if (!png) continue;
      await writeFile(path.join(staging, name), png, { mode: 0o644 });
      names.push(name);
    }
    // A killed writer leaves the file but loses its OS lock. A previous owner may
    // also have unlinked our open file before we locked it, so check its identity.
    try {
      lock = await open(lockPath, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
      ownsLock = tryLockFileDescriptor(lock.fd) && await currentPngLock(lock, lockPath);
      if (!ownsLock) throw new Error("busy");
    } catch {
      throw new AgentCliError("INVALID_OUTPUT", `PNG 出力先を確保できませんでした: ${directory}`,
        "ほかの書き出しが終わるのを待つか、ロックを使える保存先の新しいフォルダを --png-dir に指定してください。");
    }
    if ((await publishedPngEntries(directory)).length > 0) throw await pngDirectoryNotEmpty(directory);
    for (const name of names) {
      const source = path.join(staging, name);
      const target = path.join(directory, name);
      await link(source, target).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code === "EEXIST") throw await pngDirectoryNotEmpty(directory);
        // A filesystem without hard links (FAT, some network shares): an exclusive copy refuses an existing name too.
        return copyFile(source, target, constants.COPYFILE_EXCL).catch(async (copyError: NodeJS.ErrnoException) => {
          throw copyError.code === "EEXIST" ? await pngDirectoryNotEmpty(directory) : copyError;
        });
      });
      published.push(target);
    }
    await commit?.();
    return published;
  } catch (error) {
    await Promise.all(published.map((file) => rm(file, { force: true })));
    published.length = 0;
    throw failure(error);
  } finally {
    if (lock) {
      // Unlink while still holding the lock. A contender must never unlink the owner's file.
      try {
        if (ownsLock && await currentPngLock(lock, lockPath)) await rm(lockPath, { force: true });
      } finally {
        await lock.close();
      }
    }
    if (staging) await rm(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    // Only an empty folder goes: another export may be publishing into the one this export created.
    if (created && !published.length) await rmdir(directory).catch(() => undefined);
  }
}

interface PageClipRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Applies the exact same image-availability checks used by `renderPdfOutputSession`
 * (`inlineSessionImages` and `swapWorkerContent` in `pdf-output-session.ts`) so PNG-only
 * previews never succeed with missing or broken images.
 */
async function assertSettledSurfaceImagesReady(
  page: ChromiumPage,
  expectation: PdfOutputSessionExpectation,
): Promise<void> {
  try {
    await page.evaluate<boolean>(`(async () => {
      const surface = Array.from(document.querySelectorAll(".paged-surface"))
        .find((el) => el.getAttribute("data-paged-surface-id") === ${JSON.stringify(expectation.surfaceId)});
      if (!surface) throw new Error("プレビューの紙面が見つかりません。");
      const pages = Array.from(surface.querySelectorAll(".paged-surface-pages > .paged-surface-page-slot > .paged-surface-page"));
      const unresolvedPattern = /\\b(?:src|href|xlink:href)="(sigma-doc-storage:\\/\\/[A-Za-z0-9_-]+\\/?)"/;
      for (const pageEl of pages) {
        if (unresolvedPattern.test(pageEl.innerHTML)) throw new Error("PDF_IMAGE_UNAVAILABLE");
      }
      const images = pages.flatMap((pageEl) => Array.from(pageEl.querySelectorAll("img")));
      await Promise.all(images.map((image) => {
        if (image.complete) return Promise.resolve();
        return new Promise((resolve) => {
          image.addEventListener("load", resolve, { once: true });
          image.addEventListener("error", resolve, { once: true });
        });
      }));
      if (images.some((image) => image.getAttribute("src") && image.naturalWidth === 0)) {
        throw new Error("PDF_IMAGE_UNAVAILABLE");
      }
      return true;
    })()`);
  } catch (error) {
    if (error instanceof AgentCliError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("PDF_IMAGE_UNAVAILABLE")) {
      throw new AgentCliError("PDF_IMAGE_UNAVAILABLE", createCurrentLocaleTranslator("error")("electron.pdf.imageUnavailable"));
    }
    throw new AgentCliError("PDF_LAYOUT_FAILED", message);
  }
}

async function captureFlow(browser: Chromium, assets: PrintAssets, documentJson: Buffer, width: number, pngDir: string,
  slots: string[], signal: AbortSignal): Promise<DocumentPreviewResult> {
  if (!assets.has("flow/flow.js")) throw new AgentCliError("PDF_ASSETS_MISSING", "流し表示の部品がありません。", "表示部品を同梱した CLI を使ってください。");
  const files = new Map(assets);
  files.set("flow/index.html", {
    type: "text/html; charset=utf-8",
    bytes: Buffer.from(`<!doctype html><html lang="ja"><meta charset="utf-8"><link rel="stylesheet" href="styles.css">
      <style>.sigma-viewer--flow { --editor-body-font-family: ${DEFAULT_BODY_FONT_FAMILY}; font-family: var(--editor-body-font-family); }</style>
      <script src="flow.js"></script><body style="margin:0"></body></html>`),
  });
  const page = await ChromiumPage.open(browser, files, { width, height: 900 }, documentJson);
  await page.navigate(`${ORIGIN}/flow/index.html`);
  const { height, omittedShapeIds, errors } = await page.evaluate<{ height: number; omittedShapeIds: string[]; errors: { assetId?: string; message: string }[] }>(`(async () => {
    const input = await (await fetch("${RENDER_DOCUMENT_PATH}")).json();
    const { html, errors, omittedShapeIds } = SigmaFlow.renderSigmaDocHtml(input);
    document.body.innerHTML = html;
    await Promise.all(Array.from(document.images, image => image.decode().catch(() => {})));
    // Start loading faces used by the inserted runs before reading the ready promise.
    document.body.getBoundingClientRect();
    await document.fonts.ready;
    return { height: Math.ceil(document.body.getBoundingClientRect().height), omittedShapeIds, errors };
  })()`);
  if (height < 1) throw new AgentCliError("PDF_LAYOUT_FAILED", "流し表示の高さがありません。");
  const inspection = await readSurface(page, ".sigma-viewer--flow", slots);
  for (const id of omittedShapeIds) inspection.issues.push({ code: "reference", page: null, id });
  for (const error of errors) inspection.issues.push({ code: error.assetId ? "image" : "schema", page: null, id: error.assetId ?? null, message: error.message });
  const pngFiles = await writePngPages(pngDir, 1, async () => {
    signal.throwIfAborted();
    return page.capturePng({ x: 0, y: 0, width, height }, 1);
  }, async () => signal.throwIfAborted());
  return { pageCount: 1, pageWidthMm: width * 25.4 / 96, pageHeightMm: height * 25.4 / 96, pngDir, pngFiles, inspection };
}

export function reservedBlocks(document: SigmaDocument) {
  const slots = document.pageLayout?.overlay?.overlaySnapshot?.shapes.flatMap(shape =>
    shape.anchor?.type === "block" ? [shape.anchor.blockId] : []) ?? [];
  // createBlankDocument and ensureBodyBlockAfterProblem both insert editor cursor paragraphs.
  for (const [index, block] of document.content.entries()) {
    if (index === 0 ? document.content.length === 1 : document.content[index - 1].type !== "problem") continue;
    if (block.type === "paragraph" && block.id.startsWith("p_") && block.children.length === 1 &&
        block.children[0].type === "text" && block.children[0].text === "") slots.push(block.id);
  }
  return slots;
}

async function previousPages(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const files = new Map<number, string>();
  for (const entry of entries) {
    const match = /^page-([1-9]\d*)\.png$/.exec(entry.name);
    if (match && entry.isFile()) files.set(Number(match[1]), path.join(directory, entry.name));
  }
  if (!files.size) throw new AgentCliError("INVALID_INPUT", "比較するページ画像がありません。", "前回の全ページの PNG フォルダを --compare-dir に指定してください。");
  return files;
}

function graphTargets(document: SigmaDocument): SurfaceGraph[] {
  const shapes = document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  const graphs = new Map<string, SurfaceGraph>();
  for (const { type, id, anchor } of shapes) {
    if (type === "graph2dShape") graphs.set(id, { id, blockId: anchor?.type === "block" ? anchor.blockId : undefined, labels: [] });
  }
  for (const { type, id, anchor } of shapes) {
    if (type === "text" && anchor?.type === "shape") graphs.get(anchor.shapeId)?.labels.push(id);
  }
  return [...graphs.values()];
}

async function readSurface(page: ChromiumPage, selector: string, slots: string[], graphs: SurfaceGraph[] = []) {
  return page.evaluate<SurfaceInspection>(`(${inspectSurface.toString()})(document.querySelector(${JSON.stringify(selector)}),${JSON.stringify(slots)},${JSON.stringify(graphs)})`);
}

async function readDesign(page: ChromiumPage, document: SigmaDocument) {
  const inspection = await readSurface(page, ".paged-surface", reservedBlocks(document), graphTargets(document));
  const ink = await page.evaluate<ReturnType<typeof measurePageInk>>(`(${measurePageInk.toString()})(document.querySelector(".paged-surface"))`);
  return { inspection, ink, design: designReport(document, inspection, ink) };
}

async function pageRects(page: ChromiumPage, expectation: PdfOutputSessionExpectation) {
  await assertSettledSurfaceImagesReady(page, expectation);
  const rects = await page.evaluate<PageClipRect[]>(`(() => {
    const surface = Array.from(document.querySelectorAll(".paged-surface"))
      .find((el) => el.getAttribute("data-paged-surface-id") === ${JSON.stringify(expectation.surfaceId)});
    if (!surface) throw new Error("プレビューの紙面が見つかりません。");
    const pages = Array.from(surface.querySelectorAll(".paged-surface-pages > .paged-surface-page-slot > .paged-surface-page"));
    return pages.map((el) => {
      const rect = el.getBoundingClientRect();
      return {
        x: rect.left + window.scrollX,
        y: rect.top + window.scrollY,
        width: rect.width,
        height: rect.height,
      };
    });
  })()`);
  if (rects.length !== expectation.pageCount || rects.some((rect) => rect.width <= 0 || rect.height <= 0)) {
    throw new AgentCliError("PDF_LAYOUT_FAILED", `ページ画像を取得できませんでした（検出 ${rects.length} / 期待 ${expectation.pageCount}）。`);
  }
  return rects;
}

const DIFF_SCALE = 2;
type CapturedBaseline = {
  expectation: PdfOutputSessionExpectation;
  targets: ReturnType<typeof measureTargets>;
  files: string[];
  warnings: string[];
};

async function readTargets(page: ChromiumPage, expectation: PdfOutputSessionExpectation) {
  const targets = await page.evaluate<ReturnType<typeof measureTargets>>(
    `(${measureTargets.toString()})(Array.from(document.querySelectorAll(".paged-surface")).find(el =>
      el.getAttribute("data-paged-surface-id") === ${JSON.stringify(expectation.surfaceId)}))`);
  if (targets.pages.length !== expectation.pageCount) throw new AgentCliError("PDF_LAYOUT_FAILED", "比較中にページ数が変わりました。");
  return targets;
}

async function assertComparisonStable(page: ChromiumPage, expectation: PdfOutputSessionExpectation) {
  const stable = await page.evaluate<boolean>(`Array.from(document.querySelectorAll(".paged-surface")).some(el =>
    el.getAttribute("data-paged-surface-id") === ${JSON.stringify(expectation.surfaceId)} &&
    el.getAttribute("data-paged-surface-state") === "ready" &&
    Number(el.getAttribute("data-paged-surface-revision")) === ${expectation.revision})`);
  if (!stable) throw new AgentCliError("PDF_LAYOUT_FAILED", "比較中に紙面が変わりました。");
}

/** Keep the baseline in the private per-render temporary folder. Never publish raw baseline pages
 * as part of a student handout, and never keep a whole workbook of full-size bitmaps in memory. */
async function captureBaseline(page: ChromiumPage, expectation: PdfOutputSessionExpectation, folder: string, signal: AbortSignal): Promise<CapturedBaseline> {
  const rects = await pageRects(page, expectation);
  const targets = await readTargets(page, expectation);
  const files: string[] = [];
  for (const rect of rects) {
    signal.throwIfAborted();
    const file = path.join(folder, `before-${files.length + 1}.png`);
    await writeFile(file, await page.capturePng(rect, DIFF_SCALE), { flag: "wx", mode: 0o600 });
    files.push(file);
  }
  await assertComparisonStable(page, expectation);
  return { expectation, targets, files, warnings: [] };
}

async function captureDifferences(page: ChromiumPage, expectation: PdfOutputSessionExpectation, directory: string,
  signal: AbortSignal, commit: () => Promise<void>, baseline: CapturedBaseline, locale: AppLocale) {
  const rects = await pageRects(page, expectation);
  const targets = await readTargets(page, expectation);
  const pairs = pairPages(baseline.targets.pages, targets.pages);
  const pages: Difference[] = [];
  const files = await writePngPages(directory, pairs.length, async index => {
    signal.throwIfAborted();
    const pair = pairs[index];
    const { beforePage: a, afterPage: b } = pair;
    const before = a && await readFile(baseline.files[a - 1]);
    const after = b && await page.capturePng(rects[b - 1], DIFF_SCALE);
    const labels = [...(a ? baseline.targets.pages[a - 1] : []), ...(b ? targets.pages[b - 1] : [])];
    let diff: Awaited<ReturnType<typeof comparePagePixels>> = null;
    if (!before || !after || !before.equals(after)) {
      const args = [before ? before.toString("base64") : null, after ? after.toString("base64") : null, pair, DIFF_SCALE, locale];
      diff = await page.evaluate<Awaited<ReturnType<typeof comparePagePixels>>>(
        `(${comparePagePixels.toString()})(...${JSON.stringify(args)})`).catch((error: unknown) => {
          if (error instanceof AgentCliError) throw error;
          throw new AgentCliError("PDF_LAYOUT_FAILED", "差分画像を生成できませんでした。");
        });
    }
    pages.push(pageDifference(pair, diff?.regions ?? [], labels, path.join(directory, `diff-${index + 1}.png`)));
    return diff ? Buffer.from(diff.png, "base64") : undefined;
  }, async () => {
    await assertComparisonStable(page, expectation);
    await commit();
  }, index => `diff-${index + 1}.png`);
  return { files, pages, fontsChanged: JSON.stringify(targets.fonts) !== JSON.stringify(baseline.targets.fonts) };
}

/** The first round shows every page; later ones show a page only where it differs from the round before. */
async function captureReview(page: ChromiumPage, expectation: PdfOutputSessionExpectation, directory: string, signal: AbortSignal,
  marks: PageMark[], targets: ReturnType<typeof measureTargets>, baseline: CapturedBaseline | undefined, locale: AppLocale): Promise<ReviewResult> {
  const rects = await pageRects(page, expectation);
  const pairs = baseline ? pairPages(baseline.targets.pages, targets.pages)
    : rects.map((_, index) => ({ beforePage: null, afterPage: index + 1 }));
  const pages: ReviewPage[] = [];
  const draw = async (script: string) => Buffer.from(await page.evaluate<string>(script).catch((error: unknown) => {
    if (error instanceof AgentCliError) throw error;
    throw new AgentCliError("PDF_LAYOUT_FAILED", "確認用の画像を生成できませんでした。");
  }), "base64");
  let diffImage: Buffer | undefined;
  const names = [...pairs.flatMap((pair, index) => [`page-${pair.afterPage ?? `removed-${index + 1}`}.png`, `diff-${index + 1}.png`]), "sheet.png"];
  await writePngPages(directory, names.length, async index => {
    signal.throwIfAborted();
    if (index === names.length - 1) {
      const { columns, width } = sheetGrid(rects.length);
      const thumbnails: string[] = [];
      for (const rect of rects) thumbnails.push((await page.capturePng(rect, width / rect.width)).toString("base64"));
      return draw(`(${drawSheet.toString()})(${JSON.stringify(thumbnails)}, ${columns})`);
    }
    if (index % 2) return diffImage;
    diffImage = undefined;
    const pair = pairs[index / 2]!;
    const { beforePage, afterPage } = pair;
    const after = afterPage ? await page.capturePng(rects[afterPage - 1]!, DIFF_SCALE) : null;
    const image = after && path.join(directory, names[index]!);
    const marked = () => draw(`(${drawMarks.toString()})(${JSON.stringify(after!.toString("base64"))}, ${JSON.stringify(marks.filter(mark => mark.page === afterPage))}, ${DIFF_SCALE})`);
    if (!baseline) {
      pages.push({ page: afterPage, kind: "first", image: image! });
      return marked();
    }
    const before = beforePage ? await readFile(baseline.files[beforePage - 1]!) : null;
    const same = before && after && before.equals(after);
    const diff = same ? null : await page.evaluate<Awaited<ReturnType<typeof comparePagePixels>>>(
      `(${comparePagePixels.toString()})(...${JSON.stringify([before?.toString("base64") ?? null, after?.toString("base64") ?? null, pair, DIFF_SCALE, locale])})`);
    const labels = [...(beforePage ? baseline.targets.pages[beforePage - 1]! : []), ...(afterPage ? targets.pages[afterPage - 1]! : [])];
    const diffPath = path.join(directory, names[index + 1]!);
    const difference = pageDifference(pair, diff?.regions ?? [], labels, diffPath);
    const changed = difference.kind !== "unchanged";
    // A whole sheet that came or went needs no second copy beside an empty half.
    if (diff && before && after) diffImage = Buffer.from(diff.png, "base64");
    pages.push({ page: afterPage, previousPage: beforePage, kind: difference.kind,
      ...(changed && image ? { image } : {}), ...(diffImage ? { diff: diffPath } : {}),
      ...(changed && before && after ? { changedIds: [...new Set(difference.regions.flatMap(region => region.targetIds))] } : {}) });
    return changed && after ? marked() : undefined;
  }, () => assertComparisonStable(page, expectation), index => names[index]!);
  return { sheet: path.join(directory, "sheet.png"), pages,
    marks: marks.map(({ mark, page, id, type, text }) => ({ mark, page, id, type, ...(text ? { text } : {}) })) };
}

async function captureSettledPagePngs(
  page: ChromiumPage,
  expectation: PdfOutputSessionExpectation,
  pngDirectory: string,
  signal: AbortSignal,
  commit: () => Promise<void>,
  previous?: Map<number, string>,
): Promise<string[]> {
  const rects = await pageRects(page, expectation);
  return writePngPages(pngDirectory, rects.length, async (index) => {
    signal.throwIfAborted();
    const png = await page.capturePng(rects[index]!);
    const file = previous?.get(index + 1);
    return file && png.equals(await readFile(file)) ? undefined : png;
  }, commit);
}

async function outputPath(file: string, noClobber = false): Promise<string> {
  const resolved = path.resolve(file);
  if (path.extname(resolved).toLowerCase() !== ".pdf") {
    throw new AgentCliError("INVALID_OUTPUT", "出力先には .pdf で終わるファイル名を指定してください。");
  }
  const directory = await stat(path.dirname(resolved)).catch(() => null);
  if (!directory?.isDirectory()) throw new AgentCliError("INVALID_OUTPUT", `出力先のフォルダがありません: ${path.dirname(resolved)}`);
  if (noClobber) {
    // A dangling symlink is an occupied name too. Refuse before loading the document or launching Chromium.
    const entry = await lstat(resolved).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw pdfNotWritten(resolved, error);
    });
    if (entry) throw pdfAlreadyExists(resolved);
    return resolved;
  }
  const existing = await stat(resolved).catch(() => null);
  if (existing && !existing.isFile()) throw new AgentCliError("INVALID_OUTPUT", `出力先がファイルではありません: ${resolved}`);
  return resolved;
}

/**
 * The app draws a shared material's images from its own store (`sigma-doc-storage://`). Here each
 * one the app would find (`storageAssetIds`: content hashes and the UUIDs of images added while
 * shared) is fetched from the sharing server and put in the material as the data URL the renderer
 * accepts for any image. One that cannot be resolved stays as it is, and the export stops at it
 * (`PDF_IMAGE_UNAVAILABLE`) instead of printing the page without it.
 */
export async function inlineStoredImages(
  document: SigmaDocument,
  readImage: (source: string) => Promise<string | undefined>,
): Promise<SigmaDocument> {
  const sources = storageAssetIds(document).map((id) => `sigma-doc-storage://${id}`);
  if (!sources.length) return document;
  const resolved = new Map<string, string>();
  for (const source of sources) {
    const image = await readImage(source);
    if (image) resolved.set(source, image);
  }
  return JSON.parse(JSON.stringify(document), (_key, value: unknown) => typeof value === "string" ? resolved.get(value) ?? value : value) as SigmaDocument;
}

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
  fontsLoading: boolean;
  problems: string[];
}

/** Waits like the app's export button does: a ready surface whose revision no longer changes. */
async function waitForSettledSurface(page: ChromiumPage) {
  const deadline = Date.now() + PRINT_PREVIEW_TIMEOUT_MS;
  let stable: { revision: number; since: number; missing: ReturnType<typeof inspectPrintFonts> } | undefined;
  for (;;) {
    const surface = await page.evaluate<SurfaceState | null>(`(() => {
      const failed = document.querySelector('[data-print-load-state="error"]');
      if (failed) return { state: "error", stage: null, message: failed.textContent, surfaceId: "", revision: 0, pageCount: 0, pageWidthMm: 0, pageHeightMm: 0, fontsLoading: false, problems: [] };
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
        fontsLoading: document.fonts.status === "loading",
        problems: JSON.parse(surface.getAttribute("data-paged-surface-problems") ?? "[]").map(({ text }) => text),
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
      if (stable?.revision !== surface.revision) {
        // A glyph probe may load another face. Only use its findings if the same revision
        // stays ready through the normal settling interval, counted from when no face is loading.
        const missing = await page.evaluate<ReturnType<typeof inspectPrintFonts>>(`(${inspectPrintFonts.toString()})()`);
        stable = { revision: surface.revision, since: now, missing };
      } else if (surface.fontsLoading) {
        stable.since = now;
      } else if (now - stable.since >= STABLE_REVISION_MS) {
        const { surfaceId, revision, pageCount, pageWidthMm, pageHeightMm, problems } = surface;
        return { expectation: { surfaceId, revision, pageCount, pageWidthMm, pageHeightMm }, missing: stable.missing, problems };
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

export async function navigatePrintPage(browser: Pick<Chromium, "send" | "on" | "onExit">, sessionId: string, url: string) {
  const timeoutMs = pdfLoadTimeoutMs();
  let timer: NodeJS.Timeout | undefined;
  const stops: (() => void)[] = [];
  const loaded = new Promise<void>((resolve, reject) => {
    timer = setTimeout(() => reject(new AgentCliError("PDF_LAYOUT_FAILED",
      `PDF 用の表示部品を ${timeoutMs} ミリ秒以内に読み込めませんでした。`,
      "実行環境の負荷を確認してください。必要なら SIGMA_PDF_LOAD_TIMEOUT_MS を最大 900000 まで増やして再試行してください。")), timeoutMs);
    stops.push(browser.on("Page.loadEventFired", (_params, session) => {
      if (session === sessionId) resolve();
    }));
    // A Chromium that ends (or is stopped) sends no load event: the wait ends with it, as a request would,
    // and fails as a load that did not finish does. A stop by a signal ends the run as INTERRUPTED instead.
    stops.push(browser.onExit((error) => reject(new AgentCliError("PDF_LAYOUT_FAILED", `PDF 用の表示部品を読み込めませんでした。${error.message}`))));
  });
  try {
    await Promise.all([
      loaded,
      browser.send("Page.navigate", { url }, sessionId, timeoutMs).then(result => {
        if (result.errorText) throw new AgentCliError("PDF_LAYOUT_FAILED", `PDF 用の表示部品を読み込めませんでした（${result.errorText}）。`);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    for (const stop of stops) stop();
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
      openPrintPage: (expectation) => ChromiumPage.open(browser, assets, pdfPrintPageSize(expectation)),
    };
  }

  async addInitScript(source: string): Promise<void> {
    await this.send("Page.addScriptToEvaluateOnNewDocument", { source });
  }

  async navigate(url: string): Promise<void> {
    await navigatePrintPage(this.browser, this.sessionId, url);
    this.url = url;
  }

  /** The output session's print page: loads the print document. */
  load(url: string): Promise<void> {
    return this.navigate(url);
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

  async capturePng(clip: PageClipRect, scale = 2): Promise<Buffer> {
    const { data } = await this.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      fromSurface: true,
      clip: { ...clip, scale },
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

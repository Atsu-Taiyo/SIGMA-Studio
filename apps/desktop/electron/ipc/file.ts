import { exportPortableDocument, ImportSources } from "../portable-document";
import { createTexProject } from "../tex-project";
import { PdfExportProfile } from "../pdf-export-profile";
import { ensurePdfFilePath } from "../pdf-file-path";
import { ensureTexZipFilePath } from "../tex-file-path";
import { normalizeNewFileName } from "@/lib/file-name";
import { ipcMain } from "../trusted-ipc";
import { app, dialog, BrowserWindow, shell, type WebContents } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import type { ExternalDocumentOpenQueue } from "../external-document-open";

import {
  renderPdfOutputSession,
  renderTexOutputSession,
  type PdfOutputSessionExpectation,
} from "../pdf-output-session";
import { electronPdfOutputTarget } from "../pdf-output-window";

const te = createCurrentLocaleTranslator("error");

interface ExportPdfPayload {
  suggestedName?: unknown;
  texPreamble?: unknown;
  texExpandMacros?: unknown;
  surfaceId?: unknown;
  revision?: unknown;
  pageCount?: unknown;
  pageWidthMm?: unknown;
  pageHeightMm?: unknown;
}

function parsePdfOutputSession(payload: ExportPdfPayload): PdfOutputSessionExpectation {
  const surfaceId = typeof payload.surfaceId === "string" ? payload.surfaceId.trim() : "";
  const revision = Number(payload.revision);
  const pageCount = Number(payload.pageCount);
  const pageWidthMm = Number(payload.pageWidthMm);
  const pageHeightMm = Number(payload.pageHeightMm);
  if (!surfaceId) {
    throw new Error(te("electron.file.pdfSessionMissing"));
  }
  if (!Number.isInteger(revision) || revision <= 0) {
    throw new Error(te("electron.file.pdfRevisionInvalid"));
  }
  if (!Number.isInteger(pageCount) || pageCount <= 0) {
    throw new Error(te("electron.file.pdfPageCountInvalid"));
  }
  if (!Number.isFinite(pageWidthMm) || pageWidthMm <= 0 || !Number.isFinite(pageHeightMm) || pageHeightMm <= 0) {
    throw new Error(te("electron.file.pdfPageSizeInvalid"));
  }
  return { surfaceId, revision, pageCount, pageWidthMm, pageHeightMm };
}

/**
 * Extensions the renderer may drop into the download folder without a save dialog.
 *
 * The channel writes bytes the renderer produced to a fixed, user-visible directory, so what it
 * may write is pinned here rather than taken from the caller: an executable or a script would be
 * a very different thing to leave in someone's Downloads.
 */
const DOWNLOADABLE_EXTENSIONS = new Set(["mp4", "webm", "png"]);
/** 名前が png なら中身も PNG であること (範囲スクリーンショットの保存)。拡張子だけの偽装を通さない。 */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Well past any figure animation; a bound, not a target. */
const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024;
/** 取り込む前に見せるだけの絵を、これより長くは待たない。 */
const PDF_FIRST_PAGE_TIMEOUT_MS = 15_000;

interface SaveToDownloadsPayload {
  fileName?: unknown;
  dataBase64?: unknown;
}

/**
 * File name the renderer asked for, reduced to a leaf name this process is willing to create.
 *
 * Directory separators, `..`, control characters and the leading dot of a hidden file are all
 * removed rather than rejected: the caller's name is a suggestion drawn from a document title,
 * and a title with a slash in it should still export.
 */
function sanitizeDownloadFileName(rawName: string): { base: string; extension: string } {
  const leaf = normalizeNewFileName(rawName.split(/[\\/]/).pop() ?? "");
  const cleaned = leaf
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/gu, "")
    .replace(/^\.+/u, "")
    .trim();
  const dot = cleaned.lastIndexOf(".");
  const extension = dot > 0 ? cleaned.slice(dot + 1).toLowerCase() : "";
  if (!DOWNLOADABLE_EXTENSIONS.has(extension)) {
    throw new Error(te("electron.file.downloadFormatUnsupported"));
  }
  const base = cleaned.slice(0, dot).slice(0, 120).trim();
  return { base: base || "export", extension };
}

/** `name.mp4`, then `name-2.mp4`… — an export never silently replaces an earlier one. */
async function reserveDownloadPath(base: string, extension: string): Promise<string> {
  const directory = app.getPath("downloads");
  await fs.mkdir(directory, { recursive: true });
  for (let index = 1; index < 1_000; index += 1) {
    const candidate = path.join(directory, `${base}${index === 1 ? "" : `-${index}`}.${extension}`);
    try {
      // `wx` fails when the path exists, so the name is taken by creating it, not by checking it.
      const handle = await fs.open(candidate, "wx");
      await handle.close();
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error(te("electron.file.downloadNameUnavailable"));
}

export interface RegisterFileIpcDeps {
  getMainWindow: () => BrowserWindow | null;
  resolveSessionImage?: (source: string) => Promise<string>;
  externalDocumentOpenQueue?: Pick<ExternalDocumentOpenQueue, "readNext" | "acknowledge">;
  /** A public material from a link, created by main on this PC only (`createLinkedMaterialFile`). */
  createLinkedMaterial?: (id: number) => Promise<unknown>;
}

export function registerFileIpc(deps: RegisterFileIpcDeps): void {
  const imports = new WeakMap<WebContents, ImportSources>();
  function readSource(sender: WebContents, file: string) {
    let sources = imports.get(sender);
    if (!sources) {
      sources = new ImportSources();
      imports.set(sender, sources);
      const retained = sources;
      sender.once("destroyed", () => { void retained.close().catch(console.warn); });
    }
    return sources.read(file);
  }
  const { getMainWindow } = deps;

  ipcMain.handle("file:get-pending-open-document", (event) => {
    if (event.sender !== getMainWindow()?.webContents) return null;
    return deps.externalDocumentOpenQueue?.readNext(file => readSource(event.sender, file)) ?? null;
  });
  ipcMain.handle("file:acknowledge-open-document", (event, id: number) => {
    if (event.sender !== getMainWindow()?.webContents) return;
    deps.externalDocumentOpenQueue?.acknowledge(id);
  });
  ipcMain.handle("file:create-linked-material", async (event, id: unknown) => {
    if (event.sender !== getMainWindow()?.webContents) throw new Error("FORBIDDEN");
    if (typeof id !== "number" || !Number.isInteger(id) || !deps.createLinkedMaterial) throw new Error("MATERIAL_UNAVAILABLE");
    return deps.createLinkedMaterial(id);
  });

  async function exportDocument(
    sender: WebContents,
    payload: ExportPdfPayload,
    format: "pdf" | "tex",
  ): Promise<{ filePath: string; pageCount: number } | null> {
    const outputSession = parsePdfOutputSession(payload);
    const extension = format === "tex" ? "zip" : "pdf";
    const saveDialogOptions = {
      title: te(format === "tex" ? "electron.file.exportTex" : "electron.file.exportPdf"),
      defaultPath: typeof payload.suggestedName === "string" && payload.suggestedName.trim()
        ? normalizeNewFileName(payload.suggestedName)
        : `document.${extension}`,
      filters: [{ name: format === "tex" ? "TeX (ZIP)" : "PDF", extensions: [extension] }],
    };
    const senderWindow = BrowserWindow.fromWebContents(sender);
    const fallbackWindow = getMainWindow();
    const parentWindow = senderWindow && !senderWindow.isDestroyed() ? senderWindow : fallbackWindow;
    const result = parentWindow && !parentWindow.isDestroyed()
      ? await dialog.showSaveDialog(parentWindow, saveDialogOptions)
      : await dialog.showSaveDialog(saveDialogOptions);
    if (result.canceled || !result.filePath) {
      return null;
    }
    const outputFilePath = format === "tex" ? ensureTexZipFilePath(result.filePath) : ensurePdfFilePath(result.filePath);
    const profile = new PdfExportProfile();
    // Each failure reaches the preview as the sentence the user reads (#549): an internal code or a
    // bare errno there says nothing about what to do next.
    const target = electronPdfOutputTarget(sender);
    const output = await (format === "tex"
      ? renderTexOutputSession(target, outputSession, deps.resolveSessionImage).then(pages =>
        createTexProject(pages, outputSession, typeof payload.texPreamble === "string" ? payload.texPreamble : "",
          { expandMacros: payload.texExpandMacros === true }))
      : renderPdfOutputSession(target, outputSession, deps.resolveSessionImage)).catch((error: unknown) => {
      if (error instanceof Error && error.message.includes("PDF_IMAGE_UNAVAILABLE")) {
        throw new Error(te("electron.pdf.imageUnavailable"));
      }
      throw error;
    });
    try {
      await profile.measure("file-write", () => fs.writeFile(outputFilePath, output));
    } catch (error) {
      // On Windows a PDF open in a viewer is locked (EBUSY / EPERM), and a protected folder refuses the write.
      const code = (error as NodeJS.ErrnoException | null)?.code;
      throw new Error(te(format === "tex" ? "electron.file.texWriteFailed" : "electron.file.pdfWriteFailed", { code: typeof code === "string" && code ? code : "UNKNOWN" }));
    }
    profile.finish(outputSession.pageCount, true);
    return { filePath: outputFilePath, pageCount: outputSession.pageCount };
  }

  ipcMain.handle("file:open-sigma-doc", async (event) => {
    const result = await dialog.showOpenDialog({
      title: te("electron.file.openSigmaDoc"),
      filters: [
        { name: "SigmaDoc", extensions: ["sigma", "json"] },
      ],
      properties: ["openFile"],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const filePath = result.filePaths[0];
    const data = (await readSource(event.sender, filePath)).toString("utf8");
    return { filePath, data };
  });

  ipcMain.handle("file:open-import-document", async (event) => {
    const result = await dialog.showOpenDialog({
      title: te("electron.file.importDocument"),
      filters: [
        { name: te("electron.file.documentFiles"), extensions: ["sigma", "json", "tex", "latex"] },
        { name: "SigmaDoc", extensions: ["sigma", "json"] },
        { name: "TeX", extensions: ["tex", "latex"] },
      ],
      properties: ["openFile"],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const filePath = result.filePaths[0];
    const dataBase64 = (await readSource(event.sender, filePath)).toString("base64");
    return { filePath, dataBase64 };
  });

  ipcMain.handle("file:open-import-other-document", async () => {
    const result = await dialog.showOpenDialog({
      title: te("electron.file.importOtherDocument"),
      filters: [
        { name: te("electron.file.documentFiles"), extensions: ["pptx", "pdf"] },
        { name: te("electron.file.powerPoint"), extensions: ["pptx"] },
        { name: te("electron.file.pdf"), extensions: ["pdf"] },
      ],
      properties: ["openFile"],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const filePath = result.filePaths[0];
    const dataBase64 = (await fs.readFile(filePath)).toString("base64");
    return { filePath, dataBase64 };
  });

  // PDF の読み込みは 1 件ずつ、別プロセス (Electron を Node として起動) で行う。pdf.js と画像の符号化は
  // Node の canvas (ネイティブ) を使い、大きな PDF では 1GB を超えるメモリを使う。主プロセスで
  // 走らせると、そこでの異常終了やメモリ不足がアプリごと落とす。
  let pdfImportRunning = false;
  // 取り込む前に見せる1ページ目。見せるだけなので、描けなければ null にして、理由は取り込むときに伝える。
  // 別の PDF を選び直したときと取り込みを始めたときは、描きかけを止める (読むプロセスを2つ走らせない)。
  let firstPage: AbortController | null = null;
  ipcMain.handle("file:pdf-first-page", async (_event, payload: unknown) => {
    if (!(payload instanceof Uint8Array) || payload.byteLength === 0 || pdfImportRunning) return null;
    firstPage?.abort();
    const controller = firstPage = new AbortController();
    try {
      const { drawPdfFirstPageInChildProcess } = await import("../pdf-reader-client");
      return await drawPdfFirstPageInChildProcess(payload, { signal: controller.signal, timeoutMs: PDF_FIRST_PAGE_TIMEOUT_MS });
    } catch {
      return null;
    } finally {
      if (firstPage === controller) firstPage = null;
    }
  });

  ipcMain.handle("file:import-pdf", async (event, payload: unknown) => {
    const bytes = payload instanceof Uint8Array ? payload : null;
    if (!bytes || bytes.byteLength === 0) {
      throw new Error(te("electron.pdfImport.unreadable"));
    }
    if (pdfImportRunning) {
      throw new Error(te("electron.pdfImport.busy"));
    }
    pdfImportRunning = true;
    firstPage?.abort();
    const sender = event.sender;
    const controller = new AbortController();
    const abort = () => controller.abort();
    sender.once("destroyed", abort);
    try {
      const { extractPdfInChildProcess } = await import("../pdf-reader-client");
      return await extractPdfInChildProcess(bytes, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (!sender.isDestroyed()) sender.send("file:import-pdf-progress", progress);
        },
      });
    } finally {
      sender.removeListener("destroyed", abort);
      pdfImportRunning = false;
    }
  });

  ipcMain.handle("file:save-sigma-doc", async (_event, payload: { suggestedName?: string; data: string }) => {
    const result = await dialog.showSaveDialog({
      title: te("electron.file.saveSigmaDoc"),
      defaultPath: normalizeNewFileName(payload.suggestedName ?? "document.sigma"),
      filters: [{ name: "SigmaDoc", extensions: ["sigma"] }, { name: "JSON", extensions: ["json"] }],
    });
    if (result.canceled || !result.filePath) {
      return null;
    }
    await exportPortableDocument(result.filePath, payload.data);
    return { filePath: result.filePath };
  });

  ipcMain.handle("file:save-to-downloads", async (_event, payload: SaveToDownloadsPayload) => {
    const fileName = typeof payload?.fileName === "string" ? payload.fileName : "";
    const dataBase64 = typeof payload?.dataBase64 === "string" ? payload.dataBase64 : "";
    if (!fileName || !dataBase64) {
      throw new Error(te("electron.file.downloadContentMissing"));
    }
    const { base, extension } = sanitizeDownloadFileName(fileName);
    const data = Buffer.from(dataBase64, "base64");
    if (data.byteLength === 0) {
      throw new Error(te("electron.file.downloadContentEmpty"));
    }
    if (extension === "png" && !data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
      throw new Error(te("electron.file.downloadFormatUnsupported"));
    }
    if (data.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new Error(te("electron.file.downloadFileTooLarge"));
    }
    const filePath = await reserveDownloadPath(base, extension);
    await fs.writeFile(filePath, data);
    return { filePath };
  });

  ipcMain.handle("file:show-in-folder", async (_event, filePath: unknown) => {
    if (typeof filePath !== "string" || !filePath) return { ok: false };
    shell.showItemInFolder(filePath);
    return { ok: true };
  });

  ipcMain.handle("file:export-pdf", async (event, payload: ExportPdfPayload) => {
    return exportDocument(event.sender, payload, "pdf");
  });
  ipcMain.handle("file:export-tex", async (event, payload: ExportPdfPayload) => {
    return exportDocument(event.sender, payload, "tex");
  });
}

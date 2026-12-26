import path from "node:path";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import type { PdfImportProgress, PdfImportResult } from "@/lib/pdf-import/types";
import type { AttachedPdfPages } from "./ai-edit-pdf";
import { forkBundledNodeScript } from "./cli-spawn";
import { reportChildProcessExit } from "./diagnostics-log";
import type { PdfAttachmentErrorCode, PdfPagePicture, PdfPagePreview, PdfReaderRequest, PdfReaderResponse } from "./pdf-reader-protocol";

const te = createCurrentLocaleTranslator("error");

/** 子プロセスのうち、ここで使う部分。テストでは差し替える。 */
export interface PdfReaderChild {
  send(message: PdfReaderRequest): unknown;
  on(event: "message", listener: (message: unknown) => void): unknown;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  kill(): boolean;
}

export type PdfReaderLauncher = () => PdfReaderChild;

/**
 * 読めなかった理由。
 * - `reported`: 子プロセスが理由を返した (`code` があれば利用者が直せるもの)。
 * - `stopped`: 結果を返さずに終わった (ネイティブの異常終了・メモリ不足)、または起動できなかった。
 * - `timeout` / `cancelled`: こちらから止めた。
 */
export class PdfReaderError extends Error {
  constructor(
    readonly reason: "reported" | "stopped" | "timeout" | "cancelled",
    readonly detail: string,
    readonly code?: PdfAttachmentErrorCode,
  ) {
    super(detail);
    this.name = "PdfReaderError";
  }
}

/**
 * Electron を Node として起動し、main.cjs と同じ dist-electron/ に束ねた読み取り処理を走らせる
 * (generated-image-decoder.ts と同じ起動の仕方)。
 */
export function defaultPdfReaderLauncher(): PdfReaderChild {
  return forkBundledNodeScript(path.join(__dirname, "pdf-reader-process.cjs"));
}

interface PdfReaderOptions {
  onProgress?: (progress: PdfImportProgress) => void;
  signal?: AbortSignal;
  /** この時間で終わらなければ子プロセスを止める。省略時は待ち続ける。 */
  timeoutMs?: number;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 子プロセスを 1 つ起こし、依頼を 1 件だけ渡して結果を待つ。失敗は必ず PdfReaderError にする。 */
function requestPdfReader(
  request: PdfReaderRequest,
  options: PdfReaderOptions,
  launch: PdfReaderLauncher,
): Promise<PdfReaderResponse> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new PdfReaderError("cancelled", "cancelled"));
      return;
    }
    let child: PdfReaderChild;
    try {
      child = launch();
    } catch (error) {
      reject(new PdfReaderError("stopped", messageOf(error)));
      return;
    }
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const stop = () => {
      try {
        child.kill();
      } catch {
        // 既に終わっている。
      }
    };
    const settle = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      stop();
      action();
    };
    const fail = (error: PdfReaderError) => settle(() => reject(error));
    const onAbort = () => fail(new PdfReaderError("cancelled", "cancelled"));
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.timeoutMs) {
      const { timeoutMs } = options;
      timer = setTimeout(() => fail(new PdfReaderError("timeout", `${timeoutMs}ms`)), timeoutMs);
    }

    child.on("message", (raw) => {
      const message = raw as PdfReaderResponse | null;
      if (!message || typeof message !== "object") return;
      if (message.type === "progress") {
        if (!settled) options.onProgress?.(message.progress);
      } else if (message.type === "error") {
        fail(new PdfReaderError("reported", message.message, message.code));
      } else if (message.type === "result" || message.type === "first-page-result" || message.type === "page-picture-result" || message.type === "attachment-pages-result") {
        settle(() => resolve(message));
      }
    });
    child.on("error", (error) => fail(new PdfReaderError("stopped", error.message)));
    child.on("exit", (code, signal) => {
      reportChildProcessExit("pdf-reader", { code, signal, unexpected: !settled });
      fail(new PdfReaderError("stopped", signal ?? `exit ${code}`));
    });
    try {
      child.send(request);
    } catch (error) {
      fail(new PdfReaderError("stopped", messageOf(error)));
    }
  });
}

/**
 * PDF の取り込みを別プロセスで走らせる。そのプロセスが結果を返さずに終わったら
 * (ネイティブの異常終了・メモリ不足を含む)、理由を付けて失敗させる。メインプロセスは落ちない。
 */
export async function extractPdfInChildProcess(
  bytes: Uint8Array,
  options: Omit<PdfReaderOptions, "timeoutMs"> = {},
  launch: PdfReaderLauncher = defaultPdfReaderLauncher,
): Promise<PdfImportResult> {
  try {
    const response = await requestPdfReader({ type: "extract", bytes }, options, launch);
    if (response.type === "result") return response.result;
    throw new PdfReaderError("stopped", "unexpected response");
  } catch (error) {
    if (!(error instanceof PdfReaderError)) throw error;
    throw new Error(error.reason === "reported"
      ? error.message
      : error.reason === "cancelled"
        ? te("electron.pdfImport.cancelled")
        : te("electron.pdfImport.readerStopped", { detail: error.detail }));
  }
}

/** 取り込む前に見せる1ページ目を、別プロセスで描く。失敗は PdfReaderError。 */
export async function drawPdfFirstPageInChildProcess(
  bytes: Uint8Array,
  options: Pick<PdfReaderOptions, "signal" | "timeoutMs"> = {},
  launch: PdfReaderLauncher = defaultPdfReaderLauncher,
): Promise<PdfPagePicture> {
  const response = await requestPdfReader({ type: "first-page", bytes }, options, launch);
  if (response.type === "first-page-result") return response.picture;
  throw new PdfReaderError("stopped", "unexpected response");
}

/** 画面で見せる 1 ページを、別プロセスで描く。失敗は PdfReaderError。 */
export async function drawPdfPageInChildProcess(
  request: Omit<Extract<PdfReaderRequest, { type: "page-picture" }>, "type">,
  options: Pick<PdfReaderOptions, "signal" | "timeoutMs"> = {},
  launch: PdfReaderLauncher = defaultPdfReaderLauncher,
): Promise<PdfPagePreview> {
  const response = await requestPdfReader({ type: "page-picture", ...request }, options, launch);
  if (response.type === "page-picture-result") return response.preview;
  throw new PdfReaderError("stopped", "unexpected response");
}

/** AI に添付した PDF のページを、別プロセスで文字と画像にする。失敗は PdfReaderError。 */
export async function renderPdfAttachmentInChildProcess(
  request: Omit<Extract<PdfReaderRequest, { type: "attachment-pages" }>, "type">,
  options: Pick<PdfReaderOptions, "signal" | "timeoutMs"> = {},
  launch: PdfReaderLauncher = defaultPdfReaderLauncher,
): Promise<AttachedPdfPages> {
  const response = await requestPdfReader({ type: "attachment-pages", ...request }, options, launch);
  if (response.type === "attachment-pages-result") return response.result;
  throw new PdfReaderError("stopped", "unexpected response");
}

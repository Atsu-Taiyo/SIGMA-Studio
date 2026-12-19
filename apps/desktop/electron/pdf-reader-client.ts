import path from "node:path";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import type { PdfImportProgress, PdfImportResult } from "@/lib/pdf-import/types";
import { forkBundledNodeScript } from "./cli-spawn";
import { reportChildProcessExit } from "./diagnostics-log";
import type { PdfReaderRequest, PdfReaderResponse } from "./pdf-reader-protocol";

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
 * Electron を Node として起動し、main.cjs と同じ dist-electron/ に束ねた読み取り処理を走らせる
 * (generated-image-decoder.ts と同じ起動の仕方)。
 */
export function defaultPdfReaderLauncher(): PdfReaderChild {
  return forkBundledNodeScript(path.join(__dirname, "pdf-reader-process.cjs"));
}

/**
 * PDF の取り込みを別プロセスで走らせる。そのプロセスが結果を返さずに終わったら
 * (ネイティブの異常終了・メモリ不足を含む)、理由を付けて失敗させる。メインプロセスは落ちない。
 */
export function extractPdfInChildProcess(
  bytes: Uint8Array,
  options: { onProgress?: (progress: PdfImportProgress) => void; signal?: AbortSignal } = {},
  launch: PdfReaderLauncher = defaultPdfReaderLauncher,
): Promise<PdfImportResult> {
  return new Promise<PdfImportResult>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error(te("electron.pdfImport.cancelled")));
      return;
    }
    let child: PdfReaderChild;
    try {
      child = launch();
    } catch (error) {
      reject(new Error(te("electron.pdfImport.readerStopped", { detail: error instanceof Error ? error.message : String(error) })));
      return;
    }
    let settled = false;
    const settle = (action: () => void) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener("abort", onAbort);
      action();
    };
    const stop = () => {
      try {
        child.kill();
      } catch {
        // 既に終わっている。
      }
    };
    const onAbort = () => settle(() => {
      stop();
      reject(new Error(te("electron.pdfImport.cancelled")));
    });
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.on("message", (raw) => {
      const message = raw as PdfReaderResponse | null;
      if (!message || typeof message !== "object") return;
      if (message.type === "progress") {
        if (!settled) options.onProgress?.(message.progress);
        return;
      }
      if (message.type === "result") {
        settle(() => resolve(message.result));
      } else if (message.type === "error") {
        settle(() => reject(new Error(message.message)));
      } else {
        return;
      }
      stop();
    });
    child.on("error", (error) => {
      settle(() => {
        stop();
        reject(new Error(te("electron.pdfImport.readerStopped", { detail: error.message })));
      });
    });
    child.on("exit", (code, signal) => {
      reportChildProcessExit("pdf-reader", { code, signal, unexpected: !settled });
      settle(() => reject(new Error(te("electron.pdfImport.readerStopped", { detail: signal ?? `exit ${code}` }))));
    });
    try {
      child.send({ type: "extract", bytes });
    } catch (error) {
      settle(() => {
        stop();
        reject(new Error(te("electron.pdfImport.readerStopped", { detail: error instanceof Error ? error.message : String(error) })));
      });
    }
  });
}

import type { PdfImportProgress, PdfImportResult } from "@/lib/pdf-import/types";
import type { AttachedPdfPages } from "./ai-edit-pdf";

/** メインプロセス → PDF を読むプロセス。1 つのプロセスは 1 件だけ処理する。 */
export type PdfReaderRequest =
  /** 教材への取り込み。 */
  | { type: "extract"; bytes: Uint8Array }
  /**
   * AI の添付を、ページの文字と画像にする。PDF はこのプロセスが自分で `filePath` から読み、画像は
   * `outputDir` に書く (大きなファイルをメインプロセスに載せず、IPC でも送らない)。
   * `pageLimit` が 0 なら、開けることとページ数だけを確かめる。
   */
  | { type: "attachment-pages"; filePath: string; outputDir: string; filePrefix: string; pageStart: number; pageLimit: number };

/** 開けなかった理由のうち、利用者が直せるもの。 */
export type PdfAttachmentErrorCode = "password" | "invalid" | "failed";

/** PDF を読むプロセス → メインプロセス。 */
export type PdfReaderResponse =
  | { type: "progress"; progress: PdfImportProgress }
  | { type: "result"; result: PdfImportResult }
  | { type: "attachment-pages-result"; result: AttachedPdfPages }
  | { type: "error"; message: string; code?: PdfAttachmentErrorCode };

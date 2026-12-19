import type { PdfImportProgress, PdfImportResult } from "@/lib/pdf-import/types";

/** メインプロセス → PDF 取り込みプロセス。 */
export type PdfReaderRequest = { type: "extract"; bytes: Uint8Array };

/** PDF 取り込みプロセス → メインプロセス。 */
export type PdfReaderResponse =
  | { type: "progress"; progress: PdfImportProgress }
  | { type: "result"; result: PdfImportResult }
  | { type: "error"; message: string };

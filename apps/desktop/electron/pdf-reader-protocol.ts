import type { PdfImportProgress, PdfImportResult } from "@/lib/pdf-import/types";
import type { AttachedPdfPages } from "./ai-edit-pdf";

/** メインプロセス → PDF を読むプロセス。1 つのプロセスは 1 件だけ処理する。 */
export type PdfReaderRequest =
  /** 教材への取り込み。 */
  | { type: "extract"; bytes: Uint8Array }
  /** 取り込む前に見せる、1ページ目の絵。 */
  | { type: "first-page"; bytes: Uint8Array }
  /** 画面で見せる 1 ページの絵。PDF はこのプロセスが自分で `filePath` から読む。 */
  | { type: "page-picture"; filePath: string; pageNumber: number; maxPixels: number }
  /**
   * AI の添付を、ページの文字と画像にする。PDF はこのプロセスが自分で `filePath` から読み、画像は
   * `outputDir` に書く (大きなファイルをメインプロセスに載せず、IPC でも送らない)。
   * `pageLimit` が 0 なら、開けることとページ数だけを確かめる。
   */
  | { type: "attachment-pages"; filePath: string; outputDir: string; filePrefix: string; pageStart: number; pageLimit: number };

/** 1ページを描いた画像ファイルの中身。 */
export interface PdfPagePicture { bytes: Uint8Array; mimeType: string }

/** 画面で見せる 1 ページの絵と、PDF のページ数。 */
export interface PdfPagePreview extends PdfPagePicture { pageCount: number }

/** 開けなかった理由のうち、利用者が直せるもの。 */
export type PdfAttachmentErrorCode = "password" | "invalid" | "failed";

/** PDF を読むプロセス → メインプロセス。 */
export type PdfReaderResponse =
  | { type: "progress"; progress: PdfImportProgress }
  | { type: "result"; result: PdfImportResult }
  | { type: "first-page-result"; picture: PdfPagePicture }
  | { type: "page-picture-result"; preview: PdfPagePreview }
  | { type: "attachment-pages-result"; result: AttachedPdfPages }
  | { type: "error"; message: string; code?: PdfAttachmentErrorCode };

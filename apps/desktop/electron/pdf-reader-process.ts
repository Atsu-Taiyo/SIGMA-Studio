/**
 * PDF を読む処理 (pdf.js と @napi-rs/canvas) を走らせる子プロセス (Electron を Node として起動)。
 * 教材への取り込み、取り込む前に見せる1ページ目の絵、AI に添付した PDF のページを文字と画像にする処理を受け持つ。
 *
 * どちらもネイティブの描画と大きなメモリを使う。メインプロセスの中で走らせると、ネイティブの
 * 異常終了やメモリ不足がアプリごと (ウィンドウごと) 落とす (generated-image-decoder.ts と同じ理由)。
 * ここで落ちてもメインプロセスは残り、画面には読み込めなかった理由が出る。
 *
 * 受け取るのは PDF のバイト列か、メインプロセスが自分で書いたファイルの場所だけで、コードは受け取らない。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { pdfAttachmentErrorCode, renderAttachedPdfPages } from "./ai-edit-pdf";
import { extractPdfForImport } from "./pdf-import";
import type { PdfPagePicture, PdfReaderRequest, PdfReaderResponse } from "./pdf-reader-protocol";

// メインプロセスが `ELECTRON_RUN_AS_NODE=1` の Node として fork する (IPC は advanced serialization)。
// utility process にしないのは、pdf.js が `process.type` のある Electron の子プロセスを Node と
// 見なさず、`document` を探して失敗するため。
const send = (message: PdfReaderResponse) => process.send?.(message);

async function handle(request: PdfReaderRequest): Promise<void> {
  if (request.type === "extract") {
    const result = await extractPdfForImport(request.bytes, {
      onProgress: (progress) => send({ type: "progress", progress }),
    });
    send({ type: "result", result });
    return;
  }
  if (request.type === "first-page") {
    await renderAttachedPdfPages(request.bytes, {
      pageStart: 1,
      pageLimit: 1,
      writePage: async () => "",
      onPageImage: (_pageNumber, { bytes, mimeType }) => send({ type: "first-page-result", picture: { bytes, mimeType } }),
    });
    return;
  }
  if (request.type === "page-picture") {
    let picture: PdfPagePicture | null = null;
    const { pageCount } = await renderAttachedPdfPages(await fs.readFile(request.filePath), {
      pageStart: request.pageNumber,
      pageLimit: 1,
      maxPixels: request.maxPixels,
      pictureOnly: true,
      writePage: async () => "",
      onPageImage: (_pageNumber, { bytes, mimeType }) => { picture = { bytes, mimeType }; },
    });
    if (picture) send({ type: "page-picture-result", preview: { ...(picture as PdfPagePicture), pageCount } });
    return;
  }
  await fs.mkdir(request.outputDir, { recursive: true });
  const result = await renderAttachedPdfPages(await fs.readFile(request.filePath), {
    pageStart: request.pageStart,
    pageLimit: request.pageLimit,
    writePage: async (pageNumber, image) => {
      const file = path.join(request.outputDir, `${request.filePrefix}-page-${pageNumber}${image.extension}`);
      await fs.writeFile(file, image.bytes);
      return file;
    },
  });
  send({ type: "attachment-pages-result", result });
}

function isRequest(value: unknown): value is PdfReaderRequest {
  const request = value as PdfReaderRequest | null;
  if (request?.type === "page-picture") {
    return typeof request.filePath === "string" && Number.isSafeInteger(request.pageNumber) && request.maxPixels > 0;
  }
  return request?.type === "extract" || request?.type === "first-page"
    ? request.bytes instanceof Uint8Array
    : request?.type === "attachment-pages" && typeof request.filePath === "string" && typeof request.outputDir === "string";
}

if (process.send) {
  let started = false;
  process.on("message", (raw: unknown) => {
    if (started || !isRequest(raw)) {
      return;
    }
    started = true;
    void handle(raw).catch((error: unknown) => send({
      type: "error",
      message: error instanceof Error ? error.message : String(error),
      code: pdfAttachmentErrorCode(error),
    }));
  });
  // 親が居なくなったら (メインプロセスの終了) 自分も終わる。
  process.on("disconnect", () => process.exit(0));
}

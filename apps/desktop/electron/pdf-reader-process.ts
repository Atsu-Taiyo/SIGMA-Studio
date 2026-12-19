/**
 * PDF の取り込み (pdf.js と @napi-rs/canvas) を走らせる子プロセス (Electron を Node として起動)。
 *
 * 取り込みはネイティブの描画と大きなメモリを使う。メインプロセスの中で走らせると、ネイティブの
 * 異常終了やメモリ不足がアプリごと (ウィンドウごと) 落とす (generated-image-decoder.ts と同じ理由)。
 * ここで落ちてもメインプロセスは残り、画面には読み込めなかった理由が出る。
 *
 * 受け取るのは PDF のバイト列だけで、コードや経路は受け取らない。
 */
import { extractPdfForImport } from "./pdf-import";
import type { PdfReaderRequest, PdfReaderResponse } from "./pdf-reader-protocol";

// メインプロセスが `ELECTRON_RUN_AS_NODE=1` の Node として fork する (IPC は advanced serialization)。
// utility process にしないのは、pdf.js が `process.type` のある Electron の子プロセスを Node と
// 見なさず、`document` を探して失敗するため。
const send = (message: PdfReaderResponse) => process.send?.(message);

if (process.send) {
  let started = false;
  process.on("message", (raw: unknown) => {
    const request = raw as PdfReaderRequest | null;
    if (started || !request || request.type !== "extract" || !(request.bytes instanceof Uint8Array)) {
      return;
    }
    started = true;
    void extractPdfForImport(request.bytes, {
      onProgress: (progress) => send({ type: "progress", progress }),
    }).then(
      (result) => send({ type: "result", result }),
      (error: unknown) => send({ type: "error", message: error instanceof Error ? error.message : String(error) }),
    );
  });
  // 親が居なくなったら (メインプロセスの終了) 自分も終わる。
  process.on("disconnect", () => process.exit(0));
}

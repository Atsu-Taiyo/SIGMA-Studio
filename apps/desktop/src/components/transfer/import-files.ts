import { fileFromDesktopImport, planDocumentFileImport, prepareDocumentFileImport, type PreparedDocumentImport } from "@/components/editor/editor-shell/document-file-import";
import type { DocumentBlockClock, DocumentBlockIdFactory } from "@/features/document";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import type { Translate } from "@/lib/i18n";
import { createId } from "@/lib/id";

/**
 * ファイルを選ぶ OS の画面。無い種類とブラウザでは null (`<input type="file">` で選ぶ)。
 * 主プロセスが読むと、開いた教材の元のファイルを外部の道具にも伝えられる (`electron/ipc/file.ts` の `readSource`)。
 */
export function pickImportFile(kind: string): Promise<File | null> | null {
  const file = getDesktopBridge()?.file;
  if (!file) return null;
  if (kind === "sigma") {
    return file.openSigmaDoc().then((picked) => picked && new File([picked.data], picked.filePath.split(/[\\/]/).pop()!, { type: "application/json" }));
  }
  const open = kind === "tex" ? file.openImportDocument : kind === "pdf" || kind === "powerPoint" ? file.openImportOtherDocument : undefined;
  return open?.().then((picked) => picked && fileFromDesktopImport(picked)) ?? null;
}

/** PDF の1ページ目の絵。描けない PDF と、PDF を読まない版では null。 */
export async function drawPdfFirstPage(file: File): Promise<Blob | null> {
  const picture = await getDesktopBridge()?.file.pdfFirstPage?.(new Uint8Array(await file.arrayBuffer()));
  return picture ? new Blob([new Uint8Array(picture.bytes)], { type: picture.mimeType }) : null;
}

/** ファイルを教材へ変換する。開いている教材と保存先はまだ変えない。`report` は、PDF の変換の進みを受け取る。 */
export function convertImportFile(
  file: File,
  ports: DocumentBlockClock & DocumentBlockIdFactory,
  tEditor: Translate<"editor">,
  report: (progress: string) => void,
): Promise<PreparedDocumentImport> {
  const importPdf = getDesktopBridge()?.file.importPdf;
  return prepareDocumentFileImport(planDocumentFileImport(file), {
    ...ports,
    createDocumentId: () => createId("doc"),
    defaultTitle: () => tEditor("status.importedDocumentTitle"),
    ...(importPdf ? {
      pdfImporter: { importPdf: (bytes, onProgress) => importPdf(bytes, onProgress) },
      onPdfProgress: (progress) => report(tEditor("status.pdfConverting", { page: progress.page, pageCount: progress.pageCount })),
    } : {}),
  });
}

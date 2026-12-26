import { getDesktopBridge } from "@/lib/desktop-bridge";
import type { DesktopPdfPreviewFailure, DesktopPdfPreviewSource } from "@/types/desktop";

/** チャットに添付した PDF の在りか。送る前は中身、送った後は会話に残した PDF。 */
export type PdfAttachmentRef =
  | { kind: "draft"; name: string; dataUrl: string }
  | { kind: "sent"; name: string; roomId: string; attachmentId: string; fileSize: number | null };

export interface PdfPageImage { url: string; pageCount: number }

/** 先に見たページの絵を残す数。戻ったときに描き直さないため。 */
const MAX_CACHED_PAGES = 6;

export class PdfPreviewError extends Error {
  constructor(readonly reason: DesktopPdfPreviewFailure) {
    super(reason);
    this.name = "PdfPreviewError";
  }
}

export function isPdfAttachment(attachment: { name: string; mimeType?: string | null }): boolean {
  return attachment.mimeType === "application/pdf" || (!attachment.mimeType && /\.pdf$/i.test(attachment.name));
}

/** PDF を読めるのはデスクトップ版だけ。読めない所では、押せる見た目にしない。 */
export function canPreviewPdf(): boolean {
  return typeof getDesktopBridge()?.aiEdit?.openPdfPreview === "function";
}

/** 1 つの PDF を開いている間の読み取り口。閉じると、作った画像と主プロセス側の写しをすべて手放す。 */
export class PdfPreviewSession {
  private readonly pages = new Map<number, Promise<PdfPageImage>>();
  private readonly opened: Promise<string>;
  private closed = false;

  constructor(ref: PdfAttachmentRef) {
    this.opened = openPreview(ref);
    this.opened.catch(() => undefined);
  }

  page(pageNumber: number): Promise<PdfPageImage> {
    const cached = this.pages.get(pageNumber);
    if (cached) {
      this.pages.delete(pageNumber);
      this.pages.set(pageNumber, cached);
      return cached;
    }
    const loading = this.load(pageNumber);
    this.pages.set(pageNumber, loading);
    // 失敗は残さない。もう一度開けば読み直せる。
    loading.catch(() => this.pages.delete(pageNumber));
    for (const [number, page] of [...this.pages].slice(0, -MAX_CACHED_PAGES)) {
      this.pages.delete(number);
      revoke(page);
    }
    return loading;
  }

  async openExternally(): Promise<boolean> {
    const previewId = await this.opened;
    return (await getDesktopBridge()?.aiEdit.openPdfPreviewExternally?.(previewId))?.ok === true;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const page of this.pages.values()) revoke(page);
    this.pages.clear();
    this.opened.then((previewId) => getDesktopBridge()?.aiEdit.closePdfPreview?.(previewId)).catch(() => undefined);
  }

  private async load(pageNumber: number): Promise<PdfPageImage> {
    const previewId = await this.opened;
    const result = await getDesktopBridge()?.aiEdit.getPdfPreviewPage?.(previewId, pageNumber);
    if (!result?.ok) throw new PdfPreviewError(result?.reason ?? "failed");
    const url = URL.createObjectURL(new Blob([new Uint8Array(result.bytes)], { type: result.mimeType }));
    if (this.closed) {
      URL.revokeObjectURL(url);
      throw new PdfPreviewError("failed");
    }
    return { url, pageCount: result.pageCount };
  }
}

function revoke(page: Promise<PdfPageImage>): void {
  page.then(({ url }) => URL.revokeObjectURL(url)).catch(() => undefined);
}

async function openPreview(ref: PdfAttachmentRef): Promise<string> {
  const open = getDesktopBridge()?.aiEdit.openPdfPreview;
  if (!open) throw new PdfPreviewError("failed");
  const source: DesktopPdfPreviewSource = ref.kind === "sent"
    ? ref
    : { kind: "draft", name: ref.name, bytes: dataUrlBytes(ref.dataUrl) };
  const result = await open(source);
  if (!result.ok) throw new PdfPreviewError(result.reason);
  return result.previewId;
}

function dataUrlBytes(dataUrl: string): Uint8Array {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

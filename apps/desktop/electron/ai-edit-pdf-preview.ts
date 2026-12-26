import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { MAX_AI_EDIT_PDF_BYTES } from "@/lib/ai/ai-edit-attachment-limits";
import type { AiEditPdfStore } from "./ai-edit-pdf-store";
import { drawPdfPageInChildProcess, PdfReaderError } from "./pdf-reader-client";
import type { PdfPagePreview } from "./pdf-reader-protocol";

/** 1 ページの描画を待つ上限。 */
const PAGE_TIMEOUT_MS = 30_000;
/** 画面で見せる絵の長辺。拡大しても小さな添字が読める細かさにする。 */
const PAGE_MAX_PIXELS = 3000;
/** 閉じ忘れても増え続けないよう、古いものから閉じる。 */
const MAX_OPEN_PREVIEWS = 4;

export type AiEditPdfPreviewFailure = "missing" | "password" | "invalid" | "failed";

/** 送る前は中身 (`bytes`)、送った後は会話に残した PDF を指す。場所 (パス) は renderer から受け取らない。 */
export type AiEditPdfPreviewSource =
  | { kind: "draft"; name: string; bytes: Uint8Array }
  | { kind: "sent"; name: string; roomId: string; attachmentId: string; fileSize: number | null };

interface OpenPreview {
  filePath: string;
  name: string;
  /** この画面のためだけに作ったフォルダ。 */
  temporaryDir: string | null;
  controller: AbortController;
}

export interface AiEditPdfPreviewDeps {
  store: Pick<AiEditPdfStore, "list">;
  temporaryRoot: string;
  /** OS の既定のアプリで開く。失敗したら理由の文字列を返す (`shell.openPath` と同じ)。 */
  openPath: (filePath: string) => Promise<string>;
  drawPage?: typeof drawPdfPageInChildProcess;
}

/** チャットに添付した PDF を、アプリの中でページごとに見せるための読み取り口。 */
export class AiEditPdfPreviews {
  private readonly open = new Map<string, OpenPreview>();

  constructor(private readonly deps: AiEditPdfPreviewDeps) {}

  async openPreview(payload: unknown): Promise<{ ok: true; previewId: string } | { ok: false; reason: AiEditPdfPreviewFailure }> {
    const source = parseSource(payload);
    if (!source) return { ok: false, reason: "failed" };
    let filePath: string;
    let temporaryDir: string | null = null;
    const previewId = randomUUID();
    if (source.kind === "draft") {
      temporaryDir = path.join(this.deps.temporaryRoot, previewId);
      filePath = path.join(temporaryDir, "attachment.pdf");
      await fs.mkdir(temporaryDir, { recursive: true });
      await fs.writeFile(filePath, source.bytes);
    } else {
      const stored = await this.deps.store.list(source.roomId);
      // 同じ PDF を付け直すと、置き場の id は新しいほうだけになる。前の発言からも開けるよう、名前と大きさでも探す。
      const found = stored.find((item) => item.attachmentId === source.attachmentId)
        ?? stored.find((item) => item.name === source.name && item.fileSize === source.fileSize);
      if (!found) return { ok: false, reason: "missing" };
      filePath = found.filePath;
    }
    this.open.set(previewId, { filePath, name: source.name, temporaryDir, controller: new AbortController() });
    for (const id of [...this.open.keys()].slice(0, -MAX_OPEN_PREVIEWS)) await this.closePreview(id);
    return { ok: true, previewId };
  }

  async page(previewId: unknown, pageNumber: unknown): Promise<({ ok: true } & PdfPagePreview) | { ok: false; reason: AiEditPdfPreviewFailure }> {
    const preview = typeof previewId === "string" ? this.open.get(previewId) : undefined;
    if (!preview || typeof pageNumber !== "number" || !Number.isSafeInteger(pageNumber) || pageNumber < 1) {
      return { ok: false, reason: "failed" };
    }
    try {
      const draw = this.deps.drawPage ?? drawPdfPageInChildProcess;
      const picture = await draw(
        { filePath: preview.filePath, pageNumber, maxPixels: PAGE_MAX_PIXELS },
        { signal: preview.controller.signal, timeoutMs: PAGE_TIMEOUT_MS },
      );
      return { ok: true, ...picture };
    } catch (error) {
      const code = error instanceof PdfReaderError ? error.code : undefined;
      if (code === "password" || code === "invalid") return { ok: false, reason: code };
      const exists = await fs.stat(preview.filePath).catch(() => null);
      return { ok: false, reason: exists ? "failed" : "missing" };
    }
  }

  /** 元の名前を付けた写しを、OS の既定のアプリで開く。会話に残した PDF そのものは渡さない (書き換えられるため)。 */
  async openExternally(previewId: unknown): Promise<{ ok: boolean }> {
    const preview = typeof previewId === "string" ? this.open.get(previewId) : undefined;
    if (!preview) return { ok: false };
    try {
      const dir = path.join(this.deps.temporaryRoot, `external-${randomUUID()}`);
      await fs.mkdir(dir, { recursive: true });
      const copy = path.join(dir, pdfFileName(preview.name));
      await fs.copyFile(preview.filePath, copy);
      return { ok: (await this.deps.openPath(copy)) === "" };
    } catch {
      return { ok: false };
    }
  }

  async closePreview(previewId: unknown): Promise<void> {
    const preview = typeof previewId === "string" ? this.open.get(previewId) : undefined;
    if (!preview) return;
    this.open.delete(previewId as string);
    preview.controller.abort();
    if (preview.temporaryDir) await fs.rm(preview.temporaryDir, { recursive: true, force: true }).catch(() => {});
  }

  /** 起動時に呼ぶ。前回の写しを消す (外のアプリが開いている間は消さないため、閉じるときではなくここで消す)。 */
  async sweep(): Promise<void> {
    await fs.rm(this.deps.temporaryRoot, { recursive: true, force: true }).catch(() => {});
  }
}

/** ファイル名に使えない文字を除き、必ず `.pdf` で終わらせる (ほかの種類として開かせない)。 */
export function pdfFileName(name: string): string {
  const base = name.replace(/\.pdf$/i, "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^[. ]+|[. ]+$/g, "").slice(0, 100);
  return `${base || "attachment"}.pdf`;
}

function parseSource(value: unknown): AiEditPdfPreviewSource | null {
  const source = value as Partial<Record<"kind" | "name" | "bytes" | "roomId" | "attachmentId" | "fileSize", unknown>> | null;
  if (typeof source !== "object" || source === null || typeof source.name !== "string") return null;
  if (source.kind === "draft") {
    return source.bytes instanceof Uint8Array && source.bytes.byteLength > 0 && source.bytes.byteLength <= MAX_AI_EDIT_PDF_BYTES
      ? { kind: "draft", name: source.name, bytes: source.bytes }
      : null;
  }
  return source.kind === "sent" && typeof source.roomId === "string" && source.roomId !== "" && typeof source.attachmentId === "string"
    ? {
        kind: "sent",
        name: source.name,
        roomId: source.roomId,
        attachmentId: source.attachmentId,
        fileSize: typeof source.fileSize === "number" ? source.fileSize : null,
      }
    : null;
}

import fs from "node:fs/promises";
import path from "node:path";
import { MAX_AI_EDIT_PDF_BYTES } from "@/lib/ai/ai-edit-attachment-limits";
import type { AiEditRunEvent } from "@/lib/ai/ai-edit-runtime";
import { asksToReproducePage } from "@/lib/ai/page-reproduction";
import type { AiEditAttachment, AiEditPdfAttachmentInfo } from "@/lib/ai/sigma-doc-agent-tools";
import { createTranslator, type AppLocale } from "@/lib/i18n";
import { ATTACHED_PDF_PAGES_PER_READ, type AttachedPdfPages } from "./ai-edit-pdf";
import type { AiEditPdfStore, StoredAiEditPdf } from "./ai-edit-pdf-store";
import type { AiEditProvider } from "./ai-edit-provider";
import { runContextDirPath } from "./ai-edit-run-context";
import { PdfReaderError, renderPdfAttachmentInChildProcess } from "./pdf-reader-client";

const PDF_DATA_URL_PREFIX = /^data:application\/pdf(?:;[^,]*)?;base64,/i;
const EMPTY_PDF_DATA_URL = "data:application/pdf;base64,";
/** 1 つの PDF を待つ上限。4 ページの変換は普通 1〜2 秒で終わる。 */
const RENDER_TIMEOUT_MS = 60_000;
/** Claude へそのまま送る前の、開けるかだけの確かめ。長く待たせない。 */
const CHECK_TIMEOUT_MS = 10_000;
const MAX_CONVERSATION_PDFS = 4;

export class AiEditPdfPreparationCancelledError extends Error {
  constructor() {
    super("cancelled");
    this.name = "AiEditPdfPreparationCancelledError";
  }
}

export interface PreparedAiEditPdfs {
  /** 依頼が最後まで届いた後に呼ぶ。同じ会話の次の依頼で、同じ PDF を付け直さないため。 */
  recordDelivered(agentThreadId: string | undefined): Promise<void>;
  /** この依頼のためだけに作ったものを消す。 */
  cleanup(): Promise<void>;
}

interface PreparablePayload {
  roomId?: unknown;
  agentThreadId?: unknown;
  attachments?: unknown;
  instruction?: unknown;
  conversationPdfs?: AiEditAttachment[];
}

/**
 * 送る直前に、依頼の PDF をファイルへ移し、AI に合わせた渡し方を決める。**`payload` を書き換える**:
 * PDF の `dataUrl` の中身を空にし、`filePath` と `pdf` を付ける。大きな base64 の文字列を、
 * 実行の間ずっと・実行コンテキストの JSON にまで、メインプロセスで持ち回らないため。
 *
 * - Claude は PDF をそのまま読めるので `document`。開けるかだけ先に確かめる (開けない PDF を送ると、
 *   会話の履歴に残って後の依頼まで失敗する)。
 * - ほかの AI は PDF を受け取れないので、最初の数ページを別プロセスで文字と画像にする。
 *   続きは AI が get_attached_media で読む。
 *
 * 読めなければ、次にどうすればよいかが分かる文で例外を投げる (AI にはまだ何も送っていない)。
 */
export async function prepareAiEditPdfAttachments(args: {
  payload: unknown;
  provider: AiEditProvider;
  runId: string;
  userDataPath: string;
  locale: AppLocale;
  store: AiEditPdfStore;
  signal: AbortSignal;
  onEvent: (event: AiEditRunEvent) => void;
  render?: typeof renderPdfAttachmentInChildProcess;
}): Promise<PreparedAiEditPdfs> {
  const payload = args.payload as PreparablePayload | null;
  const nothing: PreparedAiEditPdfs = { recordDelivered: async () => {}, cleanup: async () => {} };
  if (typeof payload !== "object" || payload === null) return nothing;
  delete payload.conversationPdfs;
  const attachments = (Array.isArray(payload.attachments) ? payload.attachments : [])
    .filter((item): item is AiEditAttachment => typeof item === "object" && item !== null);
  for (const attachment of attachments) {
    // 場所と渡し方を決めるのはメインプロセスだけ。renderer が書いてきても使わない。
    delete attachment.filePath;
    delete attachment.pdf;
  }

  const requestedRoomId = typeof payload.roomId === "string" ? payload.roomId.trim() : "";
  const measuresPages = typeof payload.instruction === "string" && asksToReproducePage(payload.instruction);
  const roomId = requestedRoomId || `run:${args.runId}`;
  const agentThreadId = typeof payload.agentThreadId === "string" ? payload.agentThreadId.trim() : "";
  const pagesDir = path.join(runContextDirPath(args.userDataPath), "previews", `${args.provider}-${args.runId.replace(/[^\w-]/g, "_")}-pdf-pages`);
  const cleanup = async () => {
    await fs.rm(pagesDir, { recursive: true, force: true }).catch(() => {});
    if (!requestedRoomId) await args.store.deleteRoom(roomId).catch(() => {});
  };
  const given: StoredAiEditPdf[] = [];

  try {
    const stored: StoredAiEditPdf[] = [];
    for (const attachment of attachments) {
      const prefix = typeof attachment.dataUrl === "string" ? PDF_DATA_URL_PREFIX.exec(attachment.dataUrl) : null;
      if (!prefix) continue;
      throwIfCancelled(args.signal);
      const pdf = await prepareOne(attachment, prefix[0].length, stored.length);
      stored.push(pdf);
    }
    const current = new Set(stored.map((pdf) => pdf.sha256));
    const earlier = requestedRoomId
      ? (await args.store.list(roomId)).filter((pdf) => !current.has(pdf.sha256)).slice(0, MAX_CONVERSATION_PDFS)
      : [];
    if (earlier.length > 0) {
      payload.conversationPdfs = earlier.map((pdf) => ({
        id: pdf.attachmentId,
        name: pdf.name,
        mimeType: "application/pdf",
        dataUrl: EMPTY_PDF_DATA_URL,
        fileSize: pdf.fileSize,
        filePath: pdf.filePath,
        pdf: { delivery: isDelivered(pdf) ? "conversation" : "available", pageCount: pdf.pageCount },
      }));
    }
    throwIfCancelled(args.signal);
  } catch (error) {
    await cleanup();
    throw error;
  }

  return {
    cleanup,
    recordDelivered: async (threadId) => {
      if (!threadId || !requestedRoomId) return;
      for (const pdf of given) await args.store.update(roomId, pdf.sha256, { deliveredThreadId: threadId });
    },
  };

  function isDelivered(pdf: StoredAiEditPdf): boolean {
    return agentThreadId !== "" && pdf.deliveredThreadIds.includes(agentThreadId);
  }

  async function prepareOne(attachment: AiEditAttachment, bodyStart: number, index: number): Promise<StoredAiEditPdf> {
    const te = createTranslator(args.locale, "error");
    const ta = createTranslator(args.locale, "ai");
    const { name } = attachment;
    const bytes = Math.floor((attachment.dataUrl.length - bodyStart) * 0.75);
    if (bytes > MAX_AI_EDIT_PDF_BYTES) {
      throw new Error(te("electron.pdfAttachment.tooLarge", { name, max: Math.round(MAX_AI_EDIT_PDF_BYTES / 1024 / 1024) }));
    }
    const progress = (itemStatus: "started" | "completed", message: string) => args.onEvent({
      kind: "activity", phase: "preparing", itemType: "other", itemId: `pdf-attachment-${index}`,
      itemStatus, message, timestamp: Date.now(),
    });
    progress("started", ta("run.pdfReading", { replace: { name } }));

    const { pdf, prepared: info } = await args.store.save(roomId, attachment, attachment.dataUrl.slice(bodyStart), async (staged) => {
      attachment.dataUrl = EMPTY_PDF_DATA_URL;
      throwIfCancelled(args.signal);
      const result = await deliver(staged, index).catch((error: unknown) => {
        if (args.signal.aborted) throw new AiEditPdfPreparationCancelledError();
        if (!(error instanceof PdfReaderError)) throw error;
        throw new Error(error.code === "password"
          ? te("electron.pdfAttachment.password", { name })
          : error.code === "invalid"
            ? te("electron.pdfAttachment.invalid", { name })
            : error.reason === "timeout"
              ? te("electron.pdfAttachment.timeout", { name, seconds: RENDER_TIMEOUT_MS / 1000 })
              : te("electron.pdfAttachment.failed", { name, detail: error.detail }));
      });
      throwIfCancelled(args.signal);
      return result;
    });
    attachment.filePath = pdf.filePath;
    attachment.pdf = info;
    if (info.delivery !== "conversation") given.push(pdf);
    progress("completed", info.delivery === "pages"
      ? ta("run.pdfReadPages", { replace: { name, pages: info.pages?.length ?? 0, count: info.pageCount ?? 0 } })
      : ta("run.pdfReady", { replace: { name } }));
    return pdf;
  }

  async function deliver(pdf: StoredAiEditPdf, index: number): Promise<AiEditPdfAttachmentInfo> {
    if (isDelivered(pdf)) return { delivery: "conversation", pageCount: pdf.pageCount };
    const render = args.render ?? renderPdfAttachmentInChildProcess;
    const request = { filePath: pdf.filePath, outputDir: pagesDir, filePrefix: `pdf-${index + 1}`, pageStart: 1 };
    if (args.provider === "claude") {
      try {
        // 再現の依頼では、文書では伝わらない紙面の寸法も測って付ける。
        const { pageCount, pages } = await render(
          { ...request, pageLimit: measuresPages ? ATTACHED_PDF_PAGES_PER_READ : 0 },
          { signal: args.signal, timeoutMs: measuresPages ? RENDER_TIMEOUT_MS : CHECK_TIMEOUT_MS },
        );
        return { delivery: "document", pageCount, ...geometryOf(pages) };
      } catch (error) {
        // 開けないと分かったものだけ断る。確かめる側の都合 (時間切れ・異常終了) では止めない。
        if (args.signal.aborted || (error instanceof PdfReaderError && (error.code === "password" || error.code === "invalid"))) throw error;
        return { delivery: "document", pageCount: null };
      }
    }
    const { pageCount, pages } = await render(
      { ...request, pageLimit: ATTACHED_PDF_PAGES_PER_READ },
      { signal: args.signal, timeoutMs: RENDER_TIMEOUT_MS },
    );
    return {
      delivery: "pages",
      pageCount,
      pages: pages.map(({ pageNumber, text, previewFile }) => ({ pageNumber, text, previewFile })),
      ...(measuresPages ? geometryOf(pages) : {}),
    };
  }
}

function geometryOf(pages: AttachedPdfPages["pages"]): Pick<AiEditPdfAttachmentInfo, "pageGeometry"> {
  const pageGeometry = pages.flatMap(({ pageNumber, geometry }) => geometry ? [{ pageNumber, geometry }] : []);
  return pageGeometry.length > 0 ? { pageGeometry } : {};
}

function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new AiEditPdfPreparationCancelledError();
}

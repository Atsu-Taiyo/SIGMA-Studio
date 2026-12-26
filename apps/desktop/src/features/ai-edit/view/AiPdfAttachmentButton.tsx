"use client";
import { File as FileIcon } from "lucide-react";
import { useState } from "react";
import { useT } from "@/lib/i18n/react";
import type { PdfAttachmentRef } from "../application/pdf-attachment-preview";
import { AiPdfPreviewDialog } from "./AiPdfPreviewDialog";

/** 添付した PDF の名前。押すとアプリの中で開く。入力欄の札と、送った発言の両方で使う。 */
export function AiPdfAttachmentButton({ pdf }: { pdf: PdfAttachmentRef }) {
  const t = useT("ai");
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="ai-chat-file-open"
        aria-label={t("pdfPreview.open", { replace: { name: pdf.name } })}
        title={t("pdfPreview.open", { replace: { name: pdf.name } })}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <FileIcon size={14} aria-hidden="true" />
        <span className="ai-chat-chip-label">{pdf.name}</span>
      </button>
      {open ? <AiPdfPreviewDialog pdf={pdf} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

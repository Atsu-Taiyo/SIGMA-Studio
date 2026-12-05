"use client";

import { AlertTriangle, RotateCcw, X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";

interface PdfExportErrorToastProps {
  message: string;
  /** The preview is re-paginating or an export is running: retrying now would fail the same way. */
  retryDisabled: boolean;
  onRetry: () => void;
  onClose: () => void;
}

/**
 * Why a PDF was not saved, shown over the preview that the export was started from.
 *
 * The editor's own status badge sits under the preview drawer, so a failed export there used to end
 * with nothing on screen and no file (#549). Same toast as the standalone print page.
 */
export function PdfExportErrorToast({ message, retryDisabled, onRetry, onClose }: PdfExportErrorToastProps) {
  const t = useT("print");
  return (
    <div className="print-status-toast is-error" role="alert">
      <AlertTriangle size={16} aria-hidden="true" />
      <span className="print-status-toast-message">{message}</span>
      <Button
        className="print-status-toast-retry"
        disabled={retryDisabled}
        size="sm"
        title={retryDisabled ? t("export.retryAfterReady") : undefined}
        tone="secondary"
        onClick={onRetry}
      >
        <RotateCcw size={14} aria-hidden="true" />
        {t("export.retry")}
      </Button>
      <IconButton
        className="print-status-toast-close"
        label={t("export.closeError")}
        tooltip={{ label: t("export.closeError") }}
        size="sm"
        tone="ghost"
        onClick={onClose}
      >
        <X size={14} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

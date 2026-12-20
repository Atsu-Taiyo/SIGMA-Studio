"use client";

import { RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { Toast } from "@/components/ui/Toast";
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
    <Toast
      kind="error"
      closeLabel={t("export.closeError")}
      onClose={onClose}
      action={(
        <Button
          disabled={retryDisabled}
          size="sm"
          title={retryDisabled ? t("export.retryAfterReady") : undefined}
          onClick={onRetry}
        >
          <RotateCcw size={14} aria-hidden="true" />
          {t("export.retry")}
        </Button>
      )}
    >
      {message}
    </Toast>
  );
}

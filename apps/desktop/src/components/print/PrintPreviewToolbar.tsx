"use client";

import { Download, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { Inline, Stack } from "@/components/ui/layout";
import { Shimmer } from "@/components/ui/Shimmer";
import { useT } from "@/lib/i18n/react";

import type { PagedRenderState } from "./paged-render/PagedRenderSurface";

interface PrintPreviewToolbarProps {
  documentUnavailable?: boolean;
  exportUnavailableReason?: string;
  isExporting: boolean;
  onExport: () => void;
  pageCount: number;
  renderState: PagedRenderState;
}

/** 紙面だけのページ (`/print`) の上の帯。編集画面では「出力する」のダイアログ (`OutputDialog`) を使う。 */
export function PrintPreviewToolbar({
  documentUnavailable = false,
  exportUnavailableReason,
  isExporting,
  onExport,
  pageCount,
  renderState,
}: PrintPreviewToolbarProps) {
  const t = useT("print");
  const exportDisabled = isExporting || renderState !== "ready" || Boolean(exportUnavailableReason);

  return (
    <header className="print-preview-toolbar">
      <Stack className="print-preview-toolbar-heading" gap="xs">
        <h1>{t("toolbar.title")}</h1>
        {!documentUnavailable && (
          <span className="print-preview-toolbar-meta" aria-live="polite">
            {renderState === "ready" ? t("toolbar.pageCount", { count: pageCount }) : renderState === "stalled" ? (
              t("toolbar.stalled")
            ) : (
              <Shimmer variant="text" className="print-preview-toolbar-meta-shimmer" />
            )}
          </span>
        )}
      </Stack>

      <Inline className="print-preview-toolbar-actions" gap="sm" justify="end" wrap>
        <Button
          tone="primary"
          disabled={exportDisabled}
          title={exportUnavailableReason ?? (renderState !== "ready" ? t("toolbar.saveAfterReady") : undefined)}
          onClick={onExport}
        >
          {isExporting ? (
            <Loader2 className="save-state-spinner" size={16} aria-hidden="true" />
          ) : (
            <Download size={16} aria-hidden="true" />
          )}
          {isExporting ? t("toolbar.saving") : t("toolbar.save")}
        </Button>
      </Inline>
    </header>
  );
}

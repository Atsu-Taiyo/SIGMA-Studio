"use client";

import { FigureProblemsToast } from "@/components/print/FigureProblems";
import { PdfExportErrorToast } from "@/components/print/PdfExportErrorToast";
import { ModalFrame } from "@/components/ui/Modal";
import { PrintPreviewToolbar,resolveDrawerExportUnavailableReason,shouldOfferExternalPrintWindow } from "@/components/print/PrintPreviewToolbar";
import { PagedRenderSurface, type PagedRenderStateSnapshot } from "@/components/print/paged-render/PagedRenderSurface";
import { type SigmaDocument } from "@/features/document";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { type Translate } from "@/lib/i18n";
import type { ComponentProps } from "react";

interface EditorPrintPreviewProps {
  format: "pdf" | "tex";
  previewOpen: boolean;
  document: SigmaDocument;
  /** Which parts of the problems show, where the editor offers the choice for its output: the desktop app and the iPad app, not a host's page. */
  problemDisplay?: ComponentProps<typeof PagedRenderSurface>["problemDisplay"];
  renderState: Pick<PagedRenderStateSnapshot, "state" | "pageCount" | "problems">;
  pdfExporting: boolean;
  exportError: string | null;
  onDismissExportError: () => void;
  isDesktopApp: boolean;
  isEmbedded: boolean;
  onRenderStateChange: ComponentProps<typeof PagedRenderSurface>["onRenderStateChange"];
  onExport: () => void;
  onOpenExternal: () => void;
  onClose: () => void;
  tE: Translate<"editor">;
}
/**
 * 編集画面の印刷プレビュー。画面全体を覆う `ModalFrame` (`fullscreen`) で、開くと閉じるボタンへ焦点を移し、
 * Tab はプレビューの中だけを巡り、閉じると開く前の焦点へ戻す。Esc では閉じない (閉じるのは右上のボタンだけ)。
 * body へは移さず `.app-shell` の中に置く (`portal={false}`)。埋め込み (`@sigma-studio/editor`) の印刷
 * (`window.print()`) では紙面がアプリの位置に流れ、ホストのページの前後の要素との並びが変わらない。
 * プレビューから開くダイアログ (書き出しの完了など) は body に置く `ModalFrame` なのでこの上に出る。
 * `preview-drawer` は印刷の CSS と、文書のコマンドを止める面の判定 (`command-shortcut-targets`) が使う目印。
 */
export function EditorPrintPreview({ format, previewOpen, document, problemDisplay, renderState, pdfExporting, exportError, onDismissExportError, isDesktopApp, isEmbedded, onRenderStateChange, onExport, onOpenExternal, onClose, tE }: EditorPrintPreviewProps) {
  return (
    <ModalFrame
      open={previewOpen}
      onDismiss={onClose}
      size="fullscreen"
      portal={false}
      closeOnEscape={false}
      ariaLabel={tE(format === "tex" ? "aria.texPreview" : "aria.pdfPreview")}
      surfaceClassName="preview-drawer"
    >
      <PrintPreviewToolbar
        format={format}
        renderState={renderState.state}
        pageCount={renderState.pageCount}
        isExporting={pdfExporting}
        exportUnavailableReason={resolveDrawerExportUnavailableReason({
          isDesktopApp,
          isEmbedded,
          hasDesktopExportBridge: Boolean(getDesktopBridge()?.file[format === "tex" ? "exportTex" : "exportPdf"]),
        })}
        onOpenExternal={shouldOfferExternalPrintWindow({ isDesktopApp, isEmbedded })
          ? onOpenExternal
          : undefined}
        onExport={onExport}
        onClose={onClose}
      />
      <div className="preview-scroll">
        <PagedRenderSurface
          document={document}
          profile="teacher"
          problemDisplay={problemDisplay}
          onRenderStateChange={onRenderStateChange}
        />
      </div>
      {exportError && !pdfExporting ? (
        <PdfExportErrorToast
          message={exportError}
          retryDisabled={renderState.state !== "ready"}
          onRetry={onExport}
          onClose={onDismissExportError}
        />
      ) : <FigureProblemsToast problems={renderState.problems} />}
    </ModalFrame>
  );
}

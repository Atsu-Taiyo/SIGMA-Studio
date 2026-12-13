"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { suggestedPdfFileName } from "@/components/editor/editor-shell/formatting-icons";
import type { OverlaySelectionSummary } from "@/components/editor/page-overlay-types";
import type { ExportedFile } from "@/components/print/PdfExportSuccessDialog";
import { PagedRenderSurface, type PagedRenderStateSnapshot } from "@/components/print/paged-render/PagedRenderSurface";
import type { SigmaDocument } from "@/features/document";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { resolveDocumentTitle } from "@/lib/document-title";
import { ipcFailureReason } from "@/lib/ipc-failure-reason";
import { getShapeSelectionDocument } from "@/lib/print-renderer";
import { tEditor } from "./editor-translations";

/** 確定後の装飾で紙面が作り直されることがあるので、落ち着いてから書き出す (`PagedThumbnailRenderer` と同じ)。 */
const QUIET_AFTER_READY_MS = 350;
const ERROR_VISIBLE_MS = 8_000;

interface Ports {
  isDesktopApp: boolean;
  isEmbedded: boolean;
  selection: OverlaySelectionSummary;
  getDocument: () => SigmaDocument;
  onExported: (file: ExportedFile) => void;
}

/**
 * 選択中の図形だけを PDF に書き出す。
 *
 * 図形だけを載せた 1 枚紙の文書を画面外の `PagedRenderSurface` で描き、教材の PDF と同じ保存処理へ渡す。
 * 教材そのものは変更も保存もしない。
 */
export function useShapeSelectionPdfExport({ isDesktopApp, isEmbedded, selection, getDocument, onExported }: Ports) {
  const [source, setSource] = useState<SigmaDocument | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => setError(null), ERROR_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [error]);

  const available = isDesktopApp && !isEmbedded && Boolean(getDesktopBridge()?.file.exportPdf);
  // メモ化されたキャンバスへ渡るので関数は固定し、そのときの選択は ref から読む。
  const currentRef = useRef({ selection, getDocument });
  useLayoutEffect(() => {
    currentRef.current = { selection, getDocument };
  });
  const exportSelectionPdf = useCallback(() => {
    const { selection, getDocument } = currentRef.current;
    if (selection.selectedShapes.length === 0) return;
    setError(null);
    const next = getShapeSelectionDocument(
      getDocument(),
      selection.previewShapes ?? selection.selectedShapes,
      selection.selectedAssets,
    );
    // 書き出し中に押し直しても、進行中のものを差し替えない。
    setSource((current) => current ?? next);
  }, []);

  const finish = useCallback((result: { file?: ExportedFile; error?: string }) => {
    setSource(null);
    if (result.error) setError(result.error);
    if (result.file) onExported(result.file);
  }, [onExported]);

  const message = source ? tEditor("status.pdfExporting") : error;
  return {
    exportSelectionPdf: available ? exportSelectionPdf : undefined,
    selectionPdfExport: (source || message) && typeof window !== "undefined" ? createPortal(
      <>
        {source && <ShapeSelectionPdfSurface document={source} onFinish={finish} />}
        {message && <div className="overlay-drawing-hint" role="status" data-testid="shape-pdf-message">{message}</div>}
      </>,
      window.document.body,
    ) : null,
  };
}

function ShapeSelectionPdfSurface({ document, onFinish }: {
  document: SigmaDocument;
  onFinish: (result: { file?: ExportedFile; error?: string }) => void;
}) {
  const timerRef = useRef(0);
  const startedRef = useRef(false);
  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const handleRenderState = useCallback((snapshot: PagedRenderStateSnapshot) => {
    if (startedRef.current) return;
    window.clearTimeout(timerRef.current);
    if (snapshot.state === "stalled") {
      onFinish({ error: tEditor("status.pdfExportFailed") });
      return;
    }
    if (snapshot.state !== "ready") return;
    timerRef.current = window.setTimeout(async () => {
      startedRef.current = true;
      try {
        const result = await getDesktopBridge()?.file.exportPdf?.({
          suggestedName: suggestedPdfFileName(tEditor("status.shapePdfName", { title: resolveDocumentTitle(document) })),
          surfaceId: snapshot.surfaceId,
          revision: snapshot.revision,
          pageCount: snapshot.pageCount,
          pageWidthMm: snapshot.pageWidthMm,
          pageHeightMm: snapshot.pageHeightMm,
        });
        onFinish({ file: result ? { filePath: result.filePath, problems: snapshot.problems } : undefined });
      } catch (error) {
        onFinish({ error: ipcFailureReason(error) || tEditor("status.pdfExportFailed") });
      }
    }, QUIET_AFTER_READY_MS);
  }, [document, onFinish]);

  return (
    <div className="paged-thumbnail-host" aria-hidden="true" inert>
      <PagedRenderSurface document={document} profile="teacher" onRenderStateChange={handleRenderState} />
    </div>
  );
}

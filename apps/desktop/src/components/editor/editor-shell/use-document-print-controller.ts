"use client";

import { suggestedPdfFileName } from "@/components/editor/editor-shell/formatting-icons";
import { type ExportedFile } from "@/components/print/PdfExportSuccessDialog";
import { type PagedRenderStateSnapshot } from "@/components/print/paged-render/PagedRenderSurface";
import { type SigmaDocument } from "@/features/document";
import { getAppRouteHref } from "@/lib/app-navigation";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { ipcFailureReason } from "@/lib/ipc-failure-reason";
import { resolveDocumentTitle } from "@/lib/document-title";
import { areStructurallyEqual } from "@/lib/structural-equality";
import { useLayoutEffect, useRef, useState } from "react";
import { tEditor } from "./editor-translations";
import type { EmbeddedEditorHost } from "./document-lifecycle-types";
import type { SaveState } from "./types";

import { useEditorOwnerLifetime } from "./use-editor-owner-lifetime";

/** How long the app around the editor waits for the pages of the saved document. */
const PAGES_WAIT_MS = 20_000;
const PAGES_LOOK_MS = 100;

interface PrintPorts {
  figureWarning?: string | null;
  isDesktopApp: boolean;
  isEmbedded: boolean;
  /** The app around the editor: the name it has for the document, and its way to write a TeX project. */
  host?: Pick<EmbeddedEditorHost, "name" | "exportTex">;
  getDocument: () => SigmaDocument;
  getActiveFileId: () => string;
  hasDocumentOpenFailed: () => boolean;
  flushOverlayChanges: () => void;
  inFlightSavePromiseRef: { readonly current: Promise<unknown> | null };
  saveCurrentDocumentRecord: () => Promise<{ ok: boolean; error?: string; skippedReason?: "document-open-failed" }>;
  setSaveState: (state: SaveState) => void;
  setStatusMessage: (message: string) => void;
}
export function useDocumentPrintController({
  figureWarning, isDesktopApp, isEmbedded, host, getDocument, getActiveFileId, hasDocumentOpenFailed,
  flushOverlayChanges, inFlightSavePromiseRef, saveCurrentDocumentRecord, setSaveState, setStatusMessage,
}: PrintPorts) {
  const captureLifetime = useEditorOwnerLifetime();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [format, setFormat] = useState<"pdf" | "tex">("pdf");
  const [pdfExporting, setPdfExporting] = useState(false);
  const [exportedFile, setExportedFile] = useState<ExportedFile | null>(null);
  // The reason the last export from the preview drawer produced no file. The status badge is under
  // the drawer, so the drawer shows this itself (#549).
  const [pdfExportError, setPdfExportError] = useState<string | null>(null);
  const [renderState, setPrintPreviewRenderState] = useState<PagedRenderStateSnapshot>({
    state: "pending",
    surfaceId: "",
    revision: 0,
    pageCount: 0,
    pageWidthMm: 0,
    pageHeightMm: 0,
    problems: [],
    hidesContent: false,
  });
  const latest = useRef({ renderState, getDocument });
  useLayoutEffect(() => { latest.current = { renderState, getDocument }; });
  const printPreviewRenderState = figureWarning
    ? { ...renderState, problems: [figureWarning, ...renderState.problems] }
    : renderState;
  const reportUnavailableDocument = (skippedReason?: "document-open-failed") => {
    if (skippedReason !== "document-open-failed" && !hasDocumentOpenFailed()) return false;
    setSaveState("error");
    setStatusMessage(tEditor("status.openFailedWithReason"));
    return true;
  };

  const failExport = (message: string) => {
    setSaveState("error");
    setStatusMessage(message);
    setPdfExportError(message);
  };

  /**
   * 保存した文書のページが揃うのを待つ。保存を待つ間に字体が届くなどしてプレビューが割り直されると、押したときの
   * 版番号ではもう書き出せない。待つ間に文書が変わったら `changed` (保存からやり直す)、間に合わなければ `null`。
   */
  const pagesOfSaved = async (saved: SigmaDocument, until: number, pressed: number, isCurrent: () => boolean) => {
    for (;;) {
      const { renderState: now, getDocument } = latest.current;
      if (!isCurrent()) return null;
      if (now.state === "ready" && (!now.document || areStructurallyEqual(now.document, saved))) return now;
      if (!areStructurallyEqual(getDocument(), saved)) return "changed";
      if (now.state === "stalled" || Date.now() >= until) {
        // 教材の中身は記録に入れない。
        console.warn("The pages of the saved document were not ready to be written", { pressed, revision: now.revision, state: now.state, otherDocument: now.state === "ready" });
        return null;
      }
      await new Promise(done => window.setTimeout(done, PAGES_LOOK_MS));
    }
  };

  const openPrintPreview = (format: "pdf" | "tex" = "pdf") => {
    if (reportUnavailableDocument()) return;
    flushOverlayChanges();
    setPdfExportError(null);
    setFormat(format);
    setPreviewOpen(true);
  };

  const printEmbeddedPreview = async () => {
    const isCurrent = captureLifetime();
    if (!isCurrent()) return;
    try {
      setSaveState("saving");
      setStatusMessage(tEditor("status.preparingPrint"));
      const saveResult = await saveCurrentDocumentRecord();
      if (!isCurrent()) return;
      if (reportUnavailableDocument(saveResult.skippedReason)) return;
      if (!saveResult.ok) {
        setSaveState("error");
        setStatusMessage(saveResult.error ?? tEditor("status.saveFailed"));
        return;
      }
      setSaveState("saved");
      setStatusMessage(tEditor("status.browserPrintOpened"));
      window.print();
    } catch (error) {
      if (!isCurrent()) return;
      setSaveState("error");
      setStatusMessage(error instanceof Error ? error.message : tEditor("status.printOpenFailed"));
    }
  };

  const exportPdf = async () => {
    const alive = captureLifetime();
    const fileId = getActiveFileId();
    const isCurrent = () => alive() && getActiveFileId() === fileId;
    if (!isCurrent()) return;
    setPdfExportError(null);
    if (reportUnavailableDocument()) {
      setPdfExportError(tEditor("status.openFailedWithReason"));
      return;
    }
    setPdfExporting(true);
    const hostExportTex = format === "tex" ? host?.exportTex : undefined;
    if (isEmbedded && !hostExportTex) {
      await printEmbeddedPreview();
      if (alive()) setPdfExporting(false);
      return;
    }

    const bridge = getDesktopBridge();
    const exportFile = hostExportTex ?? (format === "tex" ? bridge?.file.exportTex : bridge?.file.exportPdf);
    if (!exportFile || !isDesktopApp && !hostExportTex) {
      openPrintPreview();
      setStatusMessage(tEditor("status.pdfDesktopOnly"));
      setPdfExporting(false);
      return;
    }

    try {
      if (printPreviewRenderState.state !== "ready") {
        setStatusMessage(tEditor("status.pdfPreviewNotReady"));
        setPdfExportError(tEditor("status.pdfPreviewNotReady"));
        return;
      }
      // An autosave may still be publishing the revision needed by the export save.
      while (inFlightSavePromiseRef.current) {
        await inFlightSavePromiseRef.current;
        if (!isCurrent()) return;
      }
      setSaveState("saving");
      setStatusMessage(tEditor(format === "tex" ? "status.texExporting" : "status.pdfExporting"));
      let pages: PagedRenderStateSnapshot = printPreviewRenderState;
      const until = Date.now() + PAGES_WAIT_MS;
      for (;;) {
        const saved = latest.current.getDocument();
        const saveResult = await saveCurrentDocumentRecord();
        if (!isCurrent()) return;
        if (reportUnavailableDocument(saveResult.skippedReason)) {
          setPdfExportError(tEditor("status.openFailedWithReason"));
          return;
        }
        if (!saveResult.ok) {
          failExport(saveResult.error ?? tEditor("status.saveFailed"));
          return;
        }
        if (!hostExportTex) break;
        const settled = await pagesOfSaved(saved, until, printPreviewRenderState.revision, isCurrent);
        if (!isCurrent()) return;
        if (!settled) {
          failExport(tEditor("status.texExportFailed"));
          return;
        }
        if (settled === "changed") continue;
        pages = settled;
        break;
      }

      const result = await exportFile({
        suggestedName: suggestedPdfFileName(host?.name ?? resolveDocumentTitle(getDocument()), format === "tex" ? "zip" : "pdf"),
        // プレビューに出していない内容があるなら、そこだけが使うマクロの定義も TeX に書かない。
        ...(format === "tex" ? { texPreamble: getDocument().metadata.texPreamble, texExpandMacros: pages.hidesContent } : {}),
        surfaceId: pages.surfaceId,
        revision: pages.revision,
        pageCount: pages.pageCount,
        pageWidthMm: pages.pageWidthMm,
        pageHeightMm: pages.pageHeightMm,
      });
      if (!isCurrent()) return;
      // The app around the editor asks where the file goes, and tells the rest.
      if (hostExportTex) {
        setSaveState("saved");
        setStatusMessage("");
      } else if (result) {
        setSaveState("saved");
        setStatusMessage(tEditor(format === "tex" ? "status.texExported" : "status.pdfExported", { path: result.filePath }));
        setExportedFile({ filePath: result.filePath, problems: printPreviewRenderState.problems });
      } else {
        setSaveState("saved");
        setStatusMessage(tEditor(format === "tex" ? "status.texExportCancelled" : "status.pdfExportCancelled"));
      }
    } catch (error) {
      if (!isCurrent()) return;
      failExport(ipcFailureReason(error) || tEditor(format === "tex" ? "status.texExportFailed" : "status.pdfExportFailed"));
    } finally {
      if (alive()) setPdfExporting(false);
    }
  };

  const openPrintWindow = async () => {
    const isCurrent = captureLifetime();
    const fileId = getActiveFileId();
    if (!isCurrent() || reportUnavailableDocument()) return;
    flushOverlayChanges();
    if (isEmbedded) {
      await printEmbeddedPreview();
      return;
    }

    if (isDesktopApp) {
      setPdfExportError(null);
      setFormat("pdf");
      setPreviewOpen(true);
      setStatusMessage(tEditor("status.pdfPreviewOpened"));
      return;
    }
    const saveResult = await saveCurrentDocumentRecord();
    if (!isCurrent() || getActiveFileId() !== fileId) return;
    if (reportUnavailableDocument(saveResult.skippedReason)) return;
    window.open(
      getAppRouteHref("/print", { fileId: getActiveFileId(), profile: "teacher" }),
      "_blank",
      "noopener,noreferrer",
    );
  };

  return { format, previewOpen, setPreviewOpen, pdfExporting, exportedFile, setExportedFile, pdfExportError, dismissPdfExportError: () => setPdfExportError(null), printPreviewRenderState, setPrintPreviewRenderState, openPrintPreview, exportPdf, openPrintWindow };
}

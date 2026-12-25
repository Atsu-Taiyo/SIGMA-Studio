"use client";

import { suggestedPdfFileName } from "@/components/editor/editor-shell/formatting-icons";
import { type ExportedFile } from "@/components/print/PdfExportSuccessDialog";
import { chooseOutputFormat, type OutputFormat } from "@/components/transfer/output-formats";
import type { ChoiceGroupOption } from "@/components/ui/ChoiceGroup";
import { type PagedRenderStateSnapshot } from "@/components/print/paged-render/PagedRenderSurface";
import { type SigmaDocument } from "@/features/document";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { forTapeExport } from "@/lib/notebook-ink";
import { ipcFailureReason } from "@/lib/ipc-failure-reason";
import { resolveDocumentTitle } from "@/lib/document-title";
import { areStructurallyEqual } from "@/lib/structural-equality";
import { readLastTransfer, rememberTransfer } from "@/lib/transfer-preferences";
import { useLayoutEffect, useRef, useState } from "react";
import type { EmbeddedEditorHost } from "./document-lifecycle-types";
import { tEditor } from "./editor-translations";
import type { SaveState } from "./types";
import type { OutputResult } from "./use-document-file-commands";

import { useEditorOwnerLifetime } from "./use-editor-owner-lifetime";

/** How long the app around the editor waits for the pages of the saved document. */
const PAGES_WAIT_MS = 20_000;
const PAGES_LOOK_MS = 100;

interface PrintPorts {
  /** 「出力する」に並ぶ形式。 */
  formats: readonly ChoiceGroupOption<OutputFormat>[];
  /** 器 (iPad) が紙面を読んで PDF にする。終わりは知らされないので、ダイアログは開いたままにする。 */
  hostPdf?: () => void;
  /** The app around the editor: the name it has for the document, and its way to write a TeX project. */
  host?: Pick<EmbeddedEditorHost, "name" | "exportTex">;
  figureWarning?: string | null;
  getDocument: () => SigmaDocument;
  getActiveFileId: () => string;
  hasDocumentOpenFailed: () => boolean;
  flushOverlayChanges: () => void;
  inFlightSavePromiseRef: { readonly current: Promise<unknown> | null };
  saveCurrentDocumentRecord: () => Promise<{ ok: boolean; error?: string; skippedReason?: "document-open-failed" }>;
  setSaveState: (state: SaveState) => void;
  setStatusMessage: (message: string) => void;
}
/** 「出力する」のダイアログの開閉と、紙面を組む形式 (PDF・TeX・印刷) の出力。 */
export function useDocumentPrintController({
  formats, hostPdf, host, figureWarning, getDocument, getActiveFileId, hasDocumentOpenFailed,
  flushOverlayChanges, inFlightSavePromiseRef, saveCurrentDocumentRecord, setSaveState, setStatusMessage,
}: PrintPorts) {
  const captureLifetime = useEditorOwnerLifetime();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [format, setChosenFormat] = useState<OutputFormat>("pdf");
  const [pdfExporting, setPdfExporting] = useState(false);
  const [exportedFile, setExportedFile] = useState<ExportedFile | null>(null);
  // The reason the last output from the dialog produced nothing. The status badge is under the
  // dialog, so the dialog shows this itself (#549).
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
  /** 紙面からテープを外す。教材は変えない。 */
  const [withoutTape, setWithoutTape] = useState(false);
  const getPaper = () => forTapeExport(getDocument(), withoutTape ? "omit" : "cover");
  const latest = useRef({ renderState, getPaper });
  useLayoutEffect(() => { latest.current = { renderState, getPaper }; });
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
      const { renderState: now, getPaper } = latest.current;
      if (!isCurrent()) return null;
      if (now.state === "ready" && (!now.document || areStructurallyEqual(now.document, saved))) return now;
      if (!areStructurallyEqual(getPaper(), saved)) return "changed";
      if (now.state === "stalled" || Date.now() >= until) {
        // 教材の中身は記録に入れない。
        console.warn("The pages of the saved document were not ready to be written", { pressed, revision: now.revision, state: now.state, otherDocument: now.state === "ready" });
        return null;
      }
      await new Promise(done => window.setTimeout(done, PAGES_LOOK_MS));
    }
  };

  /** 形式を選ぶ。前の形式で出せなかった理由は、もう当たらないので消す。 */
  const setFormat = (next: OutputFormat) => {
    setChosenFormat(next);
    setPdfExportError(null);
  };

  /** 「出力する」を開く。形式を頼まれなければ、前に使ったものを選んでおく。`tapeOut`: テープを外した紙面から始める。 */
  const openPrintPreview = (wanted?: OutputFormat, tapeOut = false) => {
    if (reportUnavailableDocument()) return;
    flushOverlayChanges();
    setWithoutTape(tapeOut);
    setFormat(chooseOutputFormat(formats, wanted, readLastTransfer("output")));
    setPreviewOpen(true);
  };

  /** ダイアログの紙面を、ブラウザの印刷へ渡す。印刷したか取りやめたかは分からないので、開いたままにする。 */
  const printPaper = async () => {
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

  const exportPaper = async () => {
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
    if (format === "print") {
      await printPaper();
      if (alive()) setPdfExporting(false);
      return;
    }

    const bridge = getDesktopBridge();
    const hostExportTex = format === "tex" ? host?.exportTex : undefined;
    const exportFile = hostExportTex ?? (format === "tex" ? bridge?.file.exportTex : bridge?.file.exportPdf);
    if (!exportFile) {
      setPdfExportError(tEditor("status.pdfDesktopOnly"));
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
        const saved = latest.current.getPaper();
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
        setPreviewOpen(false);
      } else if (result) {
        setSaveState("saved");
        setStatusMessage(tEditor(format === "tex" ? "status.texExported" : "status.pdfExported", { path: result.filePath }));
        setPreviewOpen(false);
        setExportedFile({ filePath: result.filePath, problems: printPreviewRenderState.problems, format: format === "tex" ? "tex" : "pdf" });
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

  /**
   * 選んだ形式で出す。ファイルとテキストは `write` が行う。
   * 出し終えたら閉じ、取りやめたときと出せなかったときは、選び直せるように開いたままにする。
   */
  const output = async (write: (format: "sigma" | "text") => Promise<OutputResult>) => {
    rememberTransfer("output", format);
    if (format === "pdf" && hostPdf) return hostPdf();
    if (format !== "sigma" && format !== "text") return exportPaper();
    const alive = captureLifetime();
    setPdfExportError(null);
    setPdfExporting(true);
    const { done, error } = await write(format);
    if (!alive()) return;
    setPdfExporting(false);
    if (done) setPreviewOpen(false);
    else if (error) setPdfExportError(error);
  };

  return { format, setFormat, previewOpen, setPreviewOpen, pdfExporting, exportedFile, setExportedFile, pdfExportError, printPreviewRenderState, setPrintPreviewRenderState, withoutTape, setWithoutTape, openPrintPreview, output };
}

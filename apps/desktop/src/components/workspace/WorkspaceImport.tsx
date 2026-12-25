"use client";

import { useEffect, useRef } from "react";

import { ExtensionImportLoading } from "@/components/editor/ExtensionImportLoading";
import type { PreparedDocumentImport } from "@/components/editor/editor-shell/document-file-import";
import { DOCUMENT_BLOCK_OPERATION_PORTS } from "@/components/editor/editor-shell/document-operation-ports";
import { FolderImportDialog } from "@/components/editor/extensions/FolderImportDialog";
import { useExtensionImport } from "@/components/editor/extensions/use-extension-import";
import { useExtensionMenu } from "@/components/editor/extensions/use-extension-menu";
import { ImportDialog, type ImportOutcome, type ImportRequest } from "@/components/transfer/ImportDialog";
import { convertImportFile, drawPdfFirstPage, pickImportFile } from "@/components/transfer/import-files";
import { listImportKinds } from "@/components/transfer/import-kinds";
import { navigateToAppRoute } from "@/lib/app-navigation";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { useT } from "@/lib/i18n/react";
import { leaveImportNotes } from "@/lib/import-notes";
import { ipcFailureReason } from "@/lib/ipc-failure-reason";
import { createDocumentFromSigmaDocument } from "@/lib/storage";

/** 取り込んだ教材を置く所。 */
export interface WorkspaceImportPlace {
  workspaceId: string;
  folderId: string | null;
  /** フォルダの名前。フォルダの外なら、ワークスペースの名前。 */
  name: string;
  /** 選んでおく行。省くと、前に使ったもの。 */
  kind?: string;
}

interface WorkspaceImportProps {
  /** null なら、ダイアログは閉じている。 */
  place: WorkspaceImportPlace | null;
  /** メニューバーの Import… と ⌘O。見ている場所で開く。 */
  onAsk(kind?: string): void;
  onClose(): void;
  /** ダイアログを閉じてから進む取り込み (拡張機能) が、教材にならなかった理由。 */
  onFail(message: string): void;
}

/**
 * 教材一覧の「取り込む」。編集画面と同じダイアログで、見ている場所に新しい教材を作って開く。
 * 拡張機能の取り込みはダイアログを閉じてから進むので、閉じている間も描いておく。
 */
export function WorkspaceImport({ place, onAsk, onClose, onFail }: WorkspaceImportProps) {
  const t = useT("workspace");
  const tc = useT("chrome");
  const tEditor = useT("editor");
  const extensions = useExtensionMenu(true);

  const askRef = useRef(onAsk);
  useEffect(() => { askRef.current = onAsk; });
  useEffect(() => getDesktopBridge()?.onMenuAction((action) => {
    // ほかのダイアログで何かを決めている途中には、重ねて開かない。
    if (document.querySelector("[data-modal-backdrop]")) return;
    if (action === "import-document") askRef.current();
    else if (action === "open-document") askRef.current("sigma");
  }), []);

  const create = async ({ document, unsupportedSource, recoveryIssues, importIssues }: PreparedDocumentImport): Promise<"imported" | "cancelled"> => {
    if (!place) return "cancelled";
    const { metadata } = await createDocumentFromSigmaDocument(document, {
      workspaceId: place.workspaceId,
      folderId: place.folderId,
      ...(unsupportedSource ? { unsupportedSource } : {}),
    }).catch((error: unknown) => {
      // ダイアログを開いている間に、共有の権限が変わった。
      throw error instanceof Error && error.message.includes("FORBIDDEN") ? new Error(t("error.creationNotAllowed")) : error;
    });
    leaveImportNotes(metadata.fileId, { recoveryIssues, importIssues });
    navigateToAppRoute("/", { fileId: metadata.fileId });
    return "imported";
  };

  const importFile = async ({ files }: ImportRequest, report: (progress: string) => void, signal: AbortSignal): Promise<ImportOutcome> => {
    try {
      const prepared = await convertImportFile(files[0], DOCUMENT_BLOCK_OPERATION_PORTS, tEditor, report);
      return signal.aborted ? "cancelled" : await create(prepared);
    } catch (error) {
      return { error: ipcFailureReason(error) || tEditor("status.fileReadFailed") };
    }
  };

  const { runExtension, extensionImportBusy, folderProgress, folderResult, setFolderResult } = useExtensionImport({
    open: create, ports: DOCUMENT_BLOCK_OPERATION_PORTS, tEditor,
  });
  const runExtensionItem = (extensionId: string, itemId: string) => {
    void runExtension(extensionId, itemId)?.then((outcome) => {
      if (outcome.result === "refused" || outcome.result === "failed") onFail(outcome.message);
    });
  };

  return (
    <>
      {place && (
        <ImportDialog
          kinds={listImportKinds({
            readsPdf: Boolean(getDesktopBridge()?.file.importPdf),
            drawPdf: drawPdfFirstPage,
            extensions,
            runExtension: runExtensionItem,
          }, tc)}
          wanted={{ kind: place.kind }}
          placeLabels={{ fresh: tc("transfer.import.freshIn", { name: place.name }) }}
          pickFile={pickImportFile}
          onImport={importFile}
          onClose={onClose}
        />
      )}
      {extensionImportBusy && !folderProgress && <ExtensionImportLoading />}
      {(folderProgress || folderResult) && <FolderImportDialog progress={folderProgress} result={folderResult} onClose={() => setFolderResult(null)} />}
    </>
  );
}

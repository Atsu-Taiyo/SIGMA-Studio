"use client";

import { type DocumentOpenFailure } from "@/components/editor/editor-shell/document-open-failure";
import { type ResolvedEditorTabViewState } from "@/components/editor/editor-shell/editor-tab-view-state";
import { uniqueStringIds } from "@/components/editor/editor-shell/workspace-request";
import { ensurePageLayout,repairDuplicateTopLevelIds,type SigmaDocument } from "@/features/document";
import { type TextFlowSelectionBookmark } from "@/features/text-editing";
import type { StorageResult } from "@/lib/storage";
import { focusWorkspaceTab, reconcileWorkspaceLayoutDocuments } from "@/lib/workspace-tab-groups";
import { useCallback } from "react";
import { DOCUMENT_BLOCK_OPERATION_PORTS } from "./document-operation-ports";
import type { RunDocumentReplacement } from "./document-replacement-gate";
import { type DocumentTabOpenOptions } from "./document-tab-commands";
import { tEditor } from "./editor-translations";
import { statusAfterTabRecord } from "./tab-record-status";
import type { SaveState } from "./types";

import { usePersistentWorkspacePane } from "./persistent-workspace";
import { useEditorOwnerLifetime } from "./use-editor-owner-lifetime";

interface WorkspaceNavigationPorts {
  openFileIds: string[];
  workspaceReady: boolean;
  getActiveFileId: () => string;
  setLoadingFileId: (fileId: string | null) => void;
  /** 文書の差し替えの入口 (MISS.md R36)。保存から新しい教材が入るまで入力を断る。 */
  runDocumentReplacement: RunDocumentReplacement<SigmaDocument>;
  rememberLeavingEditorTabViewState: (leavingFileId: string | null, nextFileId: string) => void;
  loadWorkspaceDocument: (fileId: string) => Promise<{ document: SigmaDocument; observedRevision: number } | null>;
  showRecordedDocumentOpenFailure: (fileId: string) => DocumentOpenFailure | null;
  enterDocumentOpenFailureState: (failure: DocumentOpenFailure, fileIds: string[]) => Promise<void>;
  prepareIncomingEditorTabViewState: (document: SigmaDocument, fileId: string) => ResolvedEditorTabViewState;
  restoreTextSelection: (selection: TextFlowSelectionBookmark) => void;
  setOpenFileIds: (fileIds: string[]) => void;
  setActiveFileId: (fileId: string) => void;
  saveWorkspaceState: (state: { openFileIds: string[]; activeFileId: string }) => Promise<StorageResult>;
  refreshDocumentMetadatas: () => Promise<void>;
  setSaveState: (state: SaveState) => void;
  setStatusMessage: (message: string) => void;
}
export function useWorkspaceDocumentNavigation({ openFileIds, workspaceReady, getActiveFileId, setLoadingFileId, runDocumentReplacement, rememberLeavingEditorTabViewState, loadWorkspaceDocument, showRecordedDocumentOpenFailure, enterDocumentOpenFailureState, prepareIncomingEditorTabViewState, restoreTextSelection, setOpenFileIds, setActiveFileId, saveWorkspaceState, refreshDocumentMetadatas, setSaveState, setStatusMessage }: WorkspaceNavigationPorts) {
  const captureLifetime = useEditorOwnerLifetime();
  const persistent = usePersistentWorkspacePane();
  const openDocumentInWorkspace = useCallback(async (
    fileId: string,
    options?: DocumentTabOpenOptions,
  ) => {
    const isCurrent = captureLifetime();
    if (!isCurrent()) return;
    const nextOpenFileIds = uniqueStringIds([...(options?.nextOpenFileIds ?? openFileIds), fileId]);

    if (persistent?.workspace.findFile(fileId) && fileId !== getActiveFileId()) {
      // Closing a pane still crosses a save boundary; focusing one does not.
      if (options?.nextOpenFileIds && !options.nextOpenFileIds.includes(getActiveFileId()) && options.saveCurrent !== false) {
        if (!(await runDocumentReplacement("open", ({ save }) => save())) || !isCurrent()) return;
      }
      const currentLayout = persistent.workspace.layout;
      if (currentLayout) {
        let layout = reconcileWorkspaceLayoutDocuments(currentLayout, nextOpenFileIds, fileId);
        const group = layout.groups.find(group => group.tabs.some(tab => tab.kind === "document" && tab.fileId === fileId));
        if (group) layout = focusWorkspaceTab(layout, group.id, `document:${fileId}`);
        persistent.workspace.setLayout(layout);
      }
      setOpenFileIds(nextOpenFileIds);
      options?.onOpened?.();
      await saveWorkspaceState({ openFileIds: nextOpenFileIds, activeFileId: fileId });
      return;
    }
    setLoadingFileId(fileId);
    try {
      // 保存から新しい教材が編集面に入るまで、入口で入力を断る。保存の後に打った文字が、読み込みの間に
      // 差し替えで消えないように (MISS.md R36)。
      await runDocumentReplacement("open", async ({ save, replace }) => {
        if (workspaceReady && options?.saveCurrent !== false) {
          if (!(await save())) {
            return;
          }
        }

        if (!isCurrent()) return;
        // 読み込み成否に関わらず、今の教材から離れる直前の位置を残す。
        rememberLeavingEditorTabViewState(getActiveFileId(), fileId);

        const loaded = await loadWorkspaceDocument(fileId);
        if (!isCurrent()) return;
        if (!loaded) {
          // 教材の中身が原因なら、別教材へ切り替えずタブを開いて原因を表示する。
          const failure = showRecordedDocumentOpenFailure(fileId);
          if (failure) {
            await enterDocumentOpenFailureState(failure, nextOpenFileIds);
            return;
          }
          setSaveState("error");
          setStatusMessage(tEditor("status.loadFailed"));
          await refreshDocumentMetadatas();
          return;
        }

        const migrated = repairDuplicateTopLevelIds(
          ensurePageLayout(loaded.document),
          DOCUMENT_BLOCK_OPERATION_PORTS,
        );
        const restoredView = prepareIncomingEditorTabViewState(migrated, fileId);
        replace(migrated, restoredView.selectedId, loaded.observedRevision);
        if (restoredView.textSelection) {
          restoreTextSelection(restoredView.textSelection);
        }
        setOpenFileIds(nextOpenFileIds);
        setActiveFileId(fileId);
        options?.onOpened?.();
        const recorded = await saveWorkspaceState({ openFileIds: nextOpenFileIds, activeFileId: fileId });
        await refreshDocumentMetadatas();
        if (!isCurrent()) return;
        setSaveState("saved");
        setStatusMessage(statusAfterTabRecord(recorded, options?.status ?? tEditor("status.opened"), tEditor));
      });
    } finally {
      if (isCurrent()) setLoadingFileId(null);
    }
  }, [
    captureLifetime,
    persistent,
    enterDocumentOpenFailureState,
    loadWorkspaceDocument,
    openFileIds,
    prepareIncomingEditorTabViewState,
    refreshDocumentMetadatas,
    rememberLeavingEditorTabViewState,
    runDocumentReplacement,
    saveWorkspaceState,
    setSaveState,
    setStatusMessage,
    showRecordedDocumentOpenFailure,
    workspaceReady,
    getActiveFileId,
    restoreTextSelection,
    setActiveFileId,
    setOpenFileIds,
    setLoadingFileId,
  ]);

  return openDocumentInWorkspace;
}

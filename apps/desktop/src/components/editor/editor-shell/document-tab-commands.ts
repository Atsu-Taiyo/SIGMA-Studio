import type { SigmaDocument } from "@/features/document";
import type { DocumentLoadResult, StorageResult, WorkspaceState } from "@/lib/runtime/types";

import type { RunDocumentReplacement } from "./document-replacement-gate";
import { isUntouchedNewDocument } from "./new-document-draft";
import { statusAfterTabRecord } from "./tab-record-status";

export interface DocumentTabOpenOptions {
  nextOpenFileIds?: string[];
  status?: string;
  saveCurrent?: boolean;
  /** Adopt pane state only after the target document has loaded successfully. */
  onOpened?: () => void;
}

interface DocumentTabs {
  openFileIds: string[];
  activeFileId: string;
}

type TabMessageKey =
  | "status.deleteFailed"
  | "status.tabClosed"
  | "status.lastTabStays"
  | "status.deleted"
  | "status.tabsNotRecordedAccountChanged";

interface DocumentTabPorts {
  deleteDocument(fileId: string, options?: { expectedRevision: number }): Promise<StorageResult>;
  setOpenFileIds(fileIds: string[]): void;
  saveWorkspaceState(state: WorkspaceState): Promise<unknown>;
  openDocumentInWorkspace(fileId: string, options?: DocumentTabOpenOptions): Promise<void>;
  refreshDocumentMetadatas(): Promise<unknown>;
  setSaveState(state: "error"): void;
  setStatusMessage(message: string): void;
  tEditor(key: TabMessageKey): string;
}

/** Mutable values belong to the shell; this boundary does not own React state. */
interface CurrentValue<T> { current: T }

interface CloseDocumentTabState extends DocumentTabs {
  untouchedNewDocumentsRef: CurrentValue<Map<string, SigmaDocument>>;
  mcpPreviewBusyRef: CurrentValue<boolean>;
  activeFileIdRef: CurrentValue<string>;
  openFileIdsRef: CurrentValue<string[]>;
  documentRef: CurrentValue<SigmaDocument>;
}

interface CloseDocumentTabPorts extends DocumentTabPorts {
  canCleanupUntouchedDocument?(fileId: string): Promise<boolean>;
  flushOverlayChanges(): void;
  /** 文書の差し替えの入口 (MISS.md R36)。開いている空の教材を閉じるときは、保存から隣が開くまで入力を断る。 */
  runDocumentReplacement: RunDocumentReplacement<SigmaDocument>;
  loadDocumentByFileIdWithRecovery(fileId: string): Promise<DocumentLoadResult>;
  forgetTabView(fileId: string): void;
  cancelPendingAutosave(): void;
  markWorkspaceNotReady(): void;
  /** Leave for the workspace screen; `openFileIds` are the editor tabs that remain. */
  navigateToWorkspace(openFileIds: string[]): void;
  deleteAiDataForDocument(fileId: string): Promise<void>;
}

/**
 * Close a tab and, only for an untouched newly created document, remove its file.
 * Ordinary tabs use the render's captured list. Draft deletion deliberately reads
 * current values again after each await, then deletes the revision that was read.
 * Keep those two observation boundaries distinct during asynchronous operations.
 */
export async function closeWorkspaceDocumentTab(
  fileId: string,
  {
    openFileIds, activeFileId, untouchedNewDocumentsRef, mcpPreviewBusyRef,
    activeFileIdRef, openFileIdsRef, documentRef,
  }: CloseDocumentTabState,
  {
    canCleanupUntouchedDocument, flushOverlayChanges, runDocumentReplacement, loadDocumentByFileIdWithRecovery,
    deleteDocument, forgetTabView, cancelPendingAutosave, markWorkspaceNotReady,
    navigateToWorkspace, deleteAiDataForDocument, openDocumentInWorkspace, setOpenFileIds, saveWorkspaceState,
    refreshDocumentMetadatas, setSaveState, setStatusMessage, tEditor,
  }: CloseDocumentTabPorts,
): Promise<void> {
  flushOverlayChanges();
  const initialDraft = untouchedNewDocumentsRef.current.get(fileId);
  if (initialDraft && !mcpPreviewBusyRef.current) {
    // 空のまま閉じる教材は、確かめてから消す。開いている教材なら、確かめる前の保存から隣の教材が入るまで
    // 入口で入力を断る。確かめた後に打った文字が、教材ごと消されて黙って失われないように (MISS.md R36)。
    const removeIfUntouched = async (save: () => Promise<boolean>): Promise<boolean> => {
      if (!(await save())) return true;
      const loaded = await loadDocumentByFileIdWithRecovery(fileId);
      if (!(untouchedNewDocumentsRef.current.has(fileId) && loaded.ok && !loaded.readOnlyReason
        && isUntouchedNewDocument(initialDraft, loaded.document)
        && (fileId !== activeFileIdRef.current || isUntouchedNewDocument(initialDraft, documentRef.current))
        && (!canCleanupUntouchedDocument || await canCleanupUntouchedDocument(fileId)))) {
        return false;
      }
      try {
        await deleteAiDataForDocument(fileId);
      } catch (error) {
        setSaveState("error");
        setStatusMessage(error instanceof Error ? error.message : tEditor("status.deleteFailed"));
        return true;
      }
      // Compare-and-delete: a concurrent save retains the newly written content.
      const result = await deleteDocument(fileId, { expectedRevision: loaded.revision });
      if (!result.ok) {
        setSaveState("error");
        setStatusMessage(result.error ?? tEditor("status.deleteFailed"));
        return true;
      }
      untouchedNewDocumentsRef.current.delete(fileId);
      forgetTabView(fileId);
      const remaining = openFileIdsRef.current.filter((id) => id !== fileId);
      if (remaining.length === 0) {
        cancelPendingAutosave();
        markWorkspaceNotReady();
        navigateToWorkspace([]);
      } else if (fileId === activeFileIdRef.current) {
        await openDocumentInWorkspace(remaining[0], { nextOpenFileIds: remaining, saveCurrent: false, status: tEditor("status.tabClosed") });
      } else {
        setOpenFileIds(remaining);
        await saveWorkspaceState({ openFileIds: remaining, activeFileId: activeFileIdRef.current });
      }
      await refreshDocumentMetadatas();
      return true;
    };
    const handled = fileId === activeFileIdRef.current
      ? await runDocumentReplacement("open", ({ save }) => removeIfUntouched(save))
      : await removeIfUntouched(async () => true);
    // undefined は、変換が終わらずに入口が閉じるのをやめた (案内は入口が出した)。
    if (handled !== false) return;
  }
  if (openFileIds.length <= 1) {
    setStatusMessage(tEditor("status.lastTabStays"));
    return;
  }

  const closingIndex = openFileIds.indexOf(fileId);
  const nextOpenFileIds = openFileIds.filter((id) => id !== fileId);
  forgetTabView(fileId);
  if (fileId !== activeFileId) {
    setOpenFileIds(nextOpenFileIds);
    const recorded = await saveWorkspaceState({ openFileIds: nextOpenFileIds, activeFileId });
    setStatusMessage(statusAfterTabRecord(recorded, tEditor("status.tabClosed"), tEditor));
    return;
  }

  const nextActiveId = nextOpenFileIds[Math.max(0, closingIndex - 1)] ?? nextOpenFileIds[0];
  await openDocumentInWorkspace(nextActiveId, {
    nextOpenFileIds,
    status: tEditor("status.tabClosed"),
  });
}

interface DeleteWorkspaceDocumentPorts extends DocumentTabPorts {
  cancelPendingAutosave(): void;
  markWorkspaceNotReady(): void;
  /** Leave for the workspace screen; `openFileIds` are the editor tabs that remain. */
  navigateToWorkspace(openFileIds: string[]): void;
}

/**
 * Delete a library document, then make the open tabs and saved workspace agree.
 * Deleting the document being edited leaves the editor for the workspace screen
 * instead of silently switching to some other document, so even the last
 * document of the library can be deleted. Storage drops the deleted file from
 * the saved tabs; the remaining tabs are handed to the workspace screen.
 */
export async function deleteWorkspaceDocument(
  fileId: string,
  { openFileIds, activeFileId }: DocumentTabs,
  {
    deleteDocument, setOpenFileIds, saveWorkspaceState,
    refreshDocumentMetadatas, setSaveState, setStatusMessage, tEditor,
    cancelPendingAutosave, markWorkspaceNotReady, navigateToWorkspace,
  }: DeleteWorkspaceDocumentPorts,
): Promise<void> {
  if (fileId === activeFileId) {
    // A pending autosave must not write the deleted file back. If deletion fails
    // the edits stay dirty and the next save boundary still writes them.
    cancelPendingAutosave();
    const result = await deleteDocument(fileId);
    if (!result.ok) {
      setSaveState("error");
      setStatusMessage(result.error ?? tEditor("status.deleteFailed"));
      return;
    }
    markWorkspaceNotReady();
    navigateToWorkspace(openFileIds.filter((id) => id !== fileId));
    return;
  }

  const result = await deleteDocument(fileId);
  if (!result.ok) {
    setSaveState("error");
    setStatusMessage(result.error ?? tEditor("status.deleteFailed"));
    return;
  }

  await refreshDocumentMetadatas();
  const remaining = openFileIds.filter((id) => id !== fileId);
  const nextOpenFileIds = remaining.length > 0 ? remaining : [activeFileId];
  setOpenFileIds(nextOpenFileIds);
  const recorded = await saveWorkspaceState({ openFileIds: nextOpenFileIds, activeFileId });
  setStatusMessage(statusAfterTabRecord(recorded, tEditor("status.deleted"), tEditor));
}

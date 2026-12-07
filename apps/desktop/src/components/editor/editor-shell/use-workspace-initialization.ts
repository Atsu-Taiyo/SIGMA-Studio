"use client";

import { type DocumentOpenFailure } from "@/components/editor/editor-shell/document-open-failure";
import { clearRequestedFileId,getRequestedFileId,uniqueStringIds } from "@/components/editor/editor-shell/workspace-request";
import { ensurePageLayout,repairDuplicateTopLevelIds,type SigmaDocument } from "@/features/document";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { createNewDocument,initializeDocumentWorkspace,listSavedDocuments } from "@/lib/storage";
import { workspaceLayoutOpenFileIds,normalizeWorkspaceLayout,type WorkspaceLayoutV2 } from "@/lib/workspace-tab-groups";
import { readEditorOpenFileIds } from "@/lib/workspace-return-location";
import { usePersistentWorkspacePane } from "./persistent-workspace";
import { useEffect } from "react";
import { DOCUMENT_BLOCK_OPERATION_PORTS } from "./document-operation-ports";
import { storageWarningOrStatus,tEditor } from "./editor-translations";

import type { LedgerSchemaFailure } from "@/lib/library-schema";
import type { StorageResult } from "@/lib/storage";
import type { SaveState } from "./types";

interface WorkspaceInitializationPorts {
  isEmbedded: boolean;
  workspaceReloadNonce: number;
  loadWorkspaceDocument: (fileId: string) => Promise<{ document: SigmaDocument; observedRevision: number } | null>;
  showRecordedDocumentOpenFailure: (fileId: string) => DocumentOpenFailure | null;
  enterDocumentOpenFailureState: (failure: DocumentOpenFailure, fileIds: string[]) => Promise<void>;
  activateDocument: (document: SigmaDocument, fileId: string, openFileIds: string[], revision: number) => void;
  installLayout: (layout: WorkspaceLayoutV2) => void;
  /** 表示する教材を差し替えた回数。起動の処理のあいだに増えたら、利用者が別の教材を開いた。 */
  getShownDocumentGeneration: () => number;
  refreshDocumentMetadatas: () => Promise<void>;
  saveWorkspaceState: (state: { openFileIds: string[]; activeFileId: string }) => Promise<StorageResult>;
  setLedgerFailure: (error: LedgerSchemaFailure | null) => void;
  setWorkspaceReady: (ready: boolean) => void;
  setSaveState: (state: SaveState) => void;
  setStatusMessage: (message: string) => void;
}
export function useWorkspaceInitialization({ isEmbedded, workspaceReloadNonce, loadWorkspaceDocument, showRecordedDocumentOpenFailure, enterDocumentOpenFailureState, activateDocument, installLayout, getShownDocumentGeneration, refreshDocumentMetadatas, saveWorkspaceState, setLedgerFailure, setWorkspaceReady, setSaveState, setStatusMessage }: WorkspaceInitializationPorts) {
  const persistent = usePersistentWorkspacePane();
  const initialPaneFileId = persistent?.pane.initialFileId;
  const persistentWorkspace = persistent?.workspace;
  useEffect(() => {
    if (isEmbedded) {
      return;
    }

    let cancelled = false;

    const timeoutId = window.setTimeout(() => {
      // 起動の処理が教材を読み込むあいだにスプラッシュが消え (最大 3.5 秒)、利用者がタブから別の教材を
      // 開くことがある。そのときは利用者の選択を残し、起動の処理の結果 (選んだ教材・開けなかった案内・
      // 新しい教材) は出さない。後から出すと、利用者の切り替えが取り消される。
      const generation = getShownDocumentGeneration();
      const userOpenedAnother = () => getShownDocumentGeneration() !== generation;
      if (initialPaneFileId) {
        void (async () => {
          const loaded = await loadWorkspaceDocument(initialPaneFileId);
          if (cancelled) return;
          if (userOpenedAnother()) {
            await refreshDocumentMetadatas();
            if (!cancelled) setWorkspaceReady(true);
            return;
          }
          const fileIds = persistentWorkspace?.layout ? workspaceLayoutOpenFileIds(persistentWorkspace.layout) : [initialPaneFileId];
          if (loaded) {
            activateDocument(repairDuplicateTopLevelIds(ensurePageLayout(loaded.document), DOCUMENT_BLOCK_OPERATION_PORTS), initialPaneFileId, fileIds, loaded.observedRevision);
            await refreshDocumentMetadatas();
            if (!cancelled) setWorkspaceReady(true);
          } else {
            const failure = showRecordedDocumentOpenFailure(initialPaneFileId);
            if (failure) {
              await enterDocumentOpenFailureState(failure, fileIds);
              if (!cancelled) setWorkspaceReady(true);
            }
            if (!cancelled) { setSaveState("error"); setStatusMessage(tEditor("status.loadFailed")); }
          }
        })().catch(error => { if (!cancelled) { setSaveState("error"); setStatusMessage(String(error)); } });
        return;
      }
      initializeDocumentWorkspace()
        .then(async (workspace) => {
          if (cancelled) {
            return;
          }
          if (!workspace.ok) {
            setLedgerFailure(workspace.ledgerError);
            setWorkspaceReady(true);
            return;
          }

          const metadata = await listSavedDocuments();
          if (cancelled) return;
          const requestedFileId = getRequestedFileId();
          // This window closed every editor tab (deleted its last open material).
          // Storage still names a fallback tab; start from the requested material only.
          const savedState = readEditorOpenFileIds()?.length === 0
            ? { ...workspace.state, openFileIds: [], activeFileId: "", layout: undefined }
            : workspace.state;
          const availableFileIds = new Set(metadata.map((item) => item.fileId));
          const layoutDocumentIds = new Set(
            savedState.layout?.groups.flatMap((group) => group.tabs.flatMap((tab) => (
              tab.kind === "ai" ? [tab.documentFileId] : []
            ))) ?? [],
          );
          let availableRoomIds: Set<string> | undefined;
          const listChatRooms = getDesktopBridge()?.aiEdit?.listChatRooms;
          if (listChatRooms && layoutDocumentIds.size > 0) {
            try {
              const rooms = await Promise.all(Array.from(layoutDocumentIds, (fileId) => listChatRooms(fileId)));
              if (cancelled) return;
              availableRoomIds = new Set(rooms.flat().map((room) => room.id));
            } catch {
              // A transient chat-store read failure must not discard restorable AI tabs.
              availableRoomIds = undefined;
            }
          }
          if (cancelled) return;
          const keepUserChoice = async () => {
            await refreshDocumentMetadatas();
            if (cancelled) return;
            setWorkspaceReady(true);
            if (requestedFileId) clearRequestedFileId();
          };
          if (userOpenedAnother()) return keepUserChoice();
          const restoredLayout = normalizeWorkspaceLayout(
            savedState.layout,
            savedState.openFileIds,
            savedState.activeFileId,
            availableFileIds,
            availableRoomIds,
          );
          installLayout(restoredLayout);
          const firstLocalFileId = metadata[0]?.fileId;
          const candidateFileIds = uniqueStringIds([
            ...(requestedFileId ? [requestedFileId] : []),
            ...(availableFileIds.has(savedState.activeFileId) ? [savedState.activeFileId] : []),
            ...(metadata[0] ? [metadata[0].fileId] : []),
            ...(firstLocalFileId ? [firstLocalFileId] : []),
          ]);
          if (candidateFileIds.length === 0) {
            throw new Error(tEditor("status.noSavedDocuments"));
          }

          // ローカルの候補を順に開き、読み込めない候補は読み飛ばす。
          let nextActiveFileId: string | null = null;
          let activeDocument: { document: SigmaDocument; observedRevision: number } | null = null;
          let openFailure: DocumentOpenFailure | null = null;
          for (const candidateFileId of candidateFileIds) {
            const candidate = await loadWorkspaceDocument(candidateFileId);
            if (cancelled) {
              return;
            }
            if (userOpenedAnother()) return keepUserChoice();
            if (candidate) {
              nextActiveFileId = candidateFileId;
              activeDocument = candidate;
              break;
            }
            // 教材の中身 (壊れたJSON / スキーマ違反) が原因の失敗は読み飛ばさない。
            // 黙って別教材が開くと「Sigma Studioが開けない」ように見えるため、
            // その教材を開いたまま原因と修復プロンプトを出す。
            openFailure = showRecordedDocumentOpenFailure(candidateFileId);
            if (openFailure) {
              break;
            }
          }

          if (openFailure) {
            const nextOpenFileIds = uniqueStringIds([
              ...savedState.openFileIds.filter((fileId) => availableFileIds.has(fileId)),
              openFailure.fileId,
            ]);
            // 案内を出したのと同じ瞬間に記録する (この中で記録し、一覧も取り直す)。
            await enterDocumentOpenFailureState(openFailure, nextOpenFileIds);
            if (cancelled) return;
            setWorkspaceReady(true);
            if (requestedFileId) {
              clearRequestedFileId();
            }
            return;
          }

          if (activeDocument && nextActiveFileId) {
            const migrated = repairDuplicateTopLevelIds(
              ensurePageLayout(activeDocument.document),
              DOCUMENT_BLOCK_OPERATION_PORTS,
            );
            const nextOpenFileIds = uniqueStringIds([
              ...savedState.openFileIds.filter((fileId) => availableFileIds.has(fileId)),
              nextActiveFileId,
            ]);
            activateDocument(migrated, nextActiveFileId, nextOpenFileIds, activeDocument.observedRevision);
            // 表示したのと同じ瞬間に記録を出す。一覧の取り直しを待つあいだにスプラッシュが消え
            // (最大 3.5 秒)、利用者がタブを切り替えることがある。その記録より後に、表示前に
            // 決めた教材を記録すると、切り替えが取り消される。
            const recorded = saveWorkspaceState({ openFileIds: nextOpenFileIds, activeFileId: nextActiveFileId });
            // 下で待つ前に閉じられても、失敗を未処理の拒否にしない (待てば外の catch が受ける)。
            recorded.catch(() => undefined);
            await refreshDocumentMetadatas();
            if (cancelled) return;
            setWorkspaceReady(true);
            await recorded;
            if (requestedFileId) {
              clearRequestedFileId();
            }
            if (cancelled) return;
            setStatusMessage(storageWarningOrStatus(requestedFileId && nextActiveFileId !== requestedFileId
              ? tEditor("status.fallbackDocument")
              : tEditor("status.ready")));
            return;
          }

          const fallback = await createNewDocument();
          if (cancelled) {
            return;
          }

          activateDocument(fallback.document, fallback.fileId, [fallback.fileId], fallback.metadata.revision);
          await refreshDocumentMetadatas();
          if (cancelled) return;
          setWorkspaceReady(true);
          if (requestedFileId) {
            clearRequestedFileId();
          }
          setStatusMessage(storageWarningOrStatus(tEditor("status.documentCreated")));
        })
        .catch((error) => {
          if (cancelled) {
            return;
          }
          setSaveState("error");
          setStatusMessage(error instanceof Error ? error.message : tEditor("status.restoreFailed"));
          setWorkspaceReady(true);
        });
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [initialPaneFileId, persistentWorkspace, enterDocumentOpenFailureState, isEmbedded, loadWorkspaceDocument, refreshDocumentMetadatas, activateDocument, installLayout, getShownDocumentGeneration, saveWorkspaceState, setSaveState, setStatusMessage, showRecordedDocumentOpenFailure, workspaceReloadNonce, setWorkspaceReady, setLedgerFailure]);

}

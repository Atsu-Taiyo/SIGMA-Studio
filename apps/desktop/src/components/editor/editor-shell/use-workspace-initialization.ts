"use client";

import { type DocumentOpenFailure } from "@/components/editor/editor-shell/document-open-failure";
import { clearRequestedFileId,getRequestedFileId,uniqueStringIds } from "@/components/editor/editor-shell/workspace-request";
import { ensurePageLayout,repairDuplicateTopLevelIds,type SigmaDocument } from "@/features/document";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { createNewDocument,initializeDocumentWorkspace,listSavedDocuments } from "@/lib/storage";
import { workspaceLayoutOpenFileIds,normalizeWorkspaceLayout } from "@/lib/workspace-tab-groups";
import { readEditorOpenFileIds } from "@/lib/workspace-return-location";
import { usePersistentWorkspacePane } from "./persistent-workspace";
import { useEffect } from "react";
import { DOCUMENT_BLOCK_OPERATION_PORTS } from "./document-operation-ports";
import { storageWarningOrStatus,tEditor } from "./editor-translations";
import { statusAfterTabRecord } from "./tab-record-status";

import type { LedgerSchemaFailure } from "@/lib/library-schema";
import type { OpenStartupScreen, StartupShow } from "./startup-screen";

interface WorkspaceInitializationPorts {
  isEmbedded: boolean;
  workspaceReloadNonce: number;
  loadWorkspaceDocument: (fileId: string) => Promise<{ document: SigmaDocument; observedRevision: number } | null>;
  /** 直前の読み込みで記録された失敗を受け取る。画面は変えない (案内は関門の中で出す)。 */
  takeRecordedDocumentOpenFailure: (fileId: string) => DocumentOpenFailure | null;
  /** 画面に結果を出す関門を開く。画面に出す部品 (教材・タブ一覧・開けなかった案内・記録・状態の文) は関門からしか渡らない。 */
  openStartupScreen: OpenStartupScreen;
  /** いま画面に出ている教材とタブを記録し直す。起動の処理が利用者に譲るときに使う。 */
  recordShownWorkspace: () => Promise<unknown>;
  refreshDocumentMetadatas: () => Promise<void>;
  setLedgerFailure: (error: LedgerSchemaFailure | null) => void;
  setWorkspaceReady: (ready: boolean) => void;
}
export function useWorkspaceInitialization({ isEmbedded, workspaceReloadNonce, loadWorkspaceDocument, takeRecordedDocumentOpenFailure, openStartupScreen, recordShownWorkspace, refreshDocumentMetadatas, setLedgerFailure, setWorkspaceReady }: WorkspaceInitializationPorts) {
  const persistent = usePersistentWorkspacePane();
  const initialPaneFileId = persistent?.pane.initialFileId;
  const persistentWorkspace = persistent?.workspace;
  useEffect(() => {
    if (isEmbedded) {
      return;
    }

    let cancelled = false;

    const timeoutId = window.setTimeout(() => {
      // 起動の処理の結果は、すべて関門 (`present`) を通して画面に出す。教材を読み込むあいだにスプラッシュが
      // 消え (最大 3.5 秒)、利用者がタブを操作していたら (別の教材を開いた、AI のタブを選んだなど)、結果を
      // 出さずに利用者に譲る。
      const gate = openStartupScreen();
      let requestedFileId: string | null = null;
      const yieldToUser = async () => {
        // 起動の処理が途中で書いた記録 (新しい教材を作ると、その教材だけを開いた記録が書かれる) より後に、
        // 画面に出ている教材を記録し直す。
        await recordShownWorkspace().catch(() => undefined);
        await refreshDocumentMetadatas();
        if (cancelled) return;
        setWorkspaceReady(true);
        if (requestedFileId) clearRequestedFileId();
      };
      const present = async (show: StartupShow): Promise<boolean> => {
        if (cancelled) return false;
        if (await gate.present(show)) return !cancelled;
        if (!cancelled) await yieldToUser();
        return false;
      };
      const showError = (message: string) => present((ui) => {
        ui.setSaveState("error");
        ui.setStatusMessage(message);
      });

      if (initialPaneFileId) {
        void (async () => {
          const loaded = await loadWorkspaceDocument(initialPaneFileId);
          const fileIds = persistentWorkspace?.layout ? workspaceLayoutOpenFileIds(persistentWorkspace.layout) : [initialPaneFileId];
          if (loaded) {
            const shown = await present((ui) => {
              ui.activateDocument(repairDuplicateTopLevelIds(ensurePageLayout(loaded.document), DOCUMENT_BLOCK_OPERATION_PORTS), initialPaneFileId, fileIds, loaded.observedRevision);
            });
            if (!shown) return;
            await refreshDocumentMetadatas();
            if (!cancelled) setWorkspaceReady(true);
            return;
          }
          const failure = takeRecordedDocumentOpenFailure(initialPaneFileId);
          if (failure) {
            if (!(await present((ui) => ui.enterDocumentOpenFailureState(failure, fileIds)))) return;
            setWorkspaceReady(true);
          }
          await showError(tEditor("status.loadFailed"));
        })().catch(error => { void showError(String(error)); });
        return;
      }
      initializeDocumentWorkspace()
        .then(async (workspace) => {
          if (cancelled) {
            return;
          }
          if (!workspace.ok) {
            // 台帳そのものを読めない。ほかの教材も開けないので、関門を通さずに案内を出す。
            setLedgerFailure(workspace.ledgerError);
            setWorkspaceReady(true);
            return;
          }

          const metadata = await listSavedDocuments();
          if (cancelled) return;
          requestedFileId = getRequestedFileId();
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
          const restoredLayout = normalizeWorkspaceLayout(
            savedState.layout,
            savedState.openFileIds,
            savedState.activeFileId,
            availableFileIds,
            availableRoomIds,
          );
          if (!(await present((ui) => ui.installLayout(restoredLayout)))) return;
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
            // 利用者が画面を変えていたら、残りの候補は読まない。
            if (gate.userChangedScreen()) return yieldToUser();
            if (candidate) {
              nextActiveFileId = candidateFileId;
              activeDocument = candidate;
              break;
            }
            // 教材の中身 (壊れたJSON / スキーマ違反) が原因の失敗は読み飛ばさない。
            // 黙って別教材が開くと「Sigma Studioが開けない」ように見えるため、
            // その教材を開いたまま原因と修復プロンプトを出す。
            openFailure = takeRecordedDocumentOpenFailure(candidateFileId);
            if (openFailure) {
              break;
            }
          }

          if (openFailure) {
            const failure = openFailure;
            const nextOpenFileIds = uniqueStringIds([
              ...savedState.openFileIds.filter((fileId) => availableFileIds.has(fileId)),
              failure.fileId,
            ]);
            // 案内を出したのと同じ瞬間に記録する (この中で記録し、一覧も取り直す)。
            if (!(await present((ui) => ui.enterDocumentOpenFailureState(failure, nextOpenFileIds)))) return;
            setWorkspaceReady(true);
            if (requestedFileId) {
              clearRequestedFileId();
            }
            return;
          }

          if (activeDocument && nextActiveFileId) {
            const shownFileId = nextActiveFileId;
            const migrated = repairDuplicateTopLevelIds(
              ensurePageLayout(activeDocument.document),
              DOCUMENT_BLOCK_OPERATION_PORTS,
            );
            const nextOpenFileIds = uniqueStringIds([
              ...savedState.openFileIds.filter((fileId) => availableFileIds.has(fileId)),
              shownFileId,
            ]);
            const revision = activeDocument.observedRevision;
            let recorded: Promise<unknown> = Promise.resolve(undefined);
            const shown = await present((ui) => {
              ui.activateDocument(migrated, shownFileId, nextOpenFileIds, revision);
              // 表示したのと同じ瞬間に記録を出す。一覧の取り直しを待つあいだにスプラッシュが消え
              // (最大 3.5 秒)、利用者がタブを切り替えることがある。その記録より後に、表示前に
              // 決めた教材を記録すると、切り替えが取り消される。
              recorded = ui.saveWorkspaceState({ openFileIds: nextOpenFileIds, activeFileId: shownFileId });
              // 下で待つ前に閉じられても、失敗を未処理の拒否にしない (待てば外の catch が受ける)。
              recorded.catch(() => undefined);
            });
            if (!shown) return;
            await refreshDocumentMetadatas();
            if (cancelled) return;
            setWorkspaceReady(true);
            const result = await recorded;
            if (requestedFileId) {
              clearRequestedFileId();
            }
            await present((ui) => ui.setStatusMessage(statusAfterTabRecord(result, storageWarningOrStatus(requestedFileId && shownFileId !== requestedFileId
              ? tEditor("status.fallbackDocument")
              : tEditor("status.ready")), tEditor)));
            return;
          }

          // 開ける候補が無いので、新しい教材を作って出す (作るあいだに利用者が画面を変えたら出さない)。
          const fallback = await createNewDocument();
          const shown = await present((ui) => {
            ui.activateDocument(fallback.document, fallback.fileId, [fallback.fileId], fallback.metadata.revision);
          });
          if (!shown) return;
          await refreshDocumentMetadatas();
          if (cancelled) return;
          setWorkspaceReady(true);
          if (requestedFileId) {
            clearRequestedFileId();
          }
          await present((ui) => ui.setStatusMessage(storageWarningOrStatus(tEditor("status.documentCreated"))));
        })
        .catch(async (error) => {
          if (cancelled) {
            return;
          }
          await showError(error instanceof Error ? error.message : tEditor("status.restoreFailed"));
          if (!cancelled) setWorkspaceReady(true);
        });
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [initialPaneFileId, persistentWorkspace, isEmbedded, loadWorkspaceDocument, refreshDocumentMetadatas, openStartupScreen, recordShownWorkspace, takeRecordedDocumentOpenFailure, workspaceReloadNonce, setWorkspaceReady, setLedgerFailure]);

}

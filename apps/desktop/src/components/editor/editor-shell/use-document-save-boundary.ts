"use client";
import { saveUntilClean } from "@/components/editor/editor-shell/boundary-save-policy";
import { type DocumentOpenFailure } from "@/components/editor/editor-shell/document-open-failure";
import {
recordSuccessfulDocumentSave,
saveBeforeDocumentReplacement,
type SuccessfulDocumentSave,
} from "@/components/editor/editor-shell/document-state-sync";
import { getDocumentBoundarySkipReason,uniqueStringIds,type DocumentBoundarySkipReason } from "@/components/editor/editor-shell/workspace-request";
import { type SigmaDocument } from "@/features/document";
import type { DocumentSession } from "@/features/document-session/contracts";
import type { EditorSaveState,EditorStateUpdate } from "@/features/editor-state/types";
import { trackInFlightSave } from "@/lib/ai-run-applier";
import type { DocumentVersion } from "@/lib/document-version-history";
import { type Translate } from "@/lib/i18n";
import { captureDocumentVersion,createObservedDocumentWrite,saveDocumentRecord,type DocumentMetadata,type StorageResult } from "@/lib/storage";
import type { Dispatch,RefObject,SetStateAction } from "react";
import { useCallback,useEffect,useRef,useState } from "react";
import type { DocumentStorageChangeEvent,EmbeddedEditorHost } from "./document-lifecycle-types";

interface Dependencies {
  isUnsupportedFile?: (fileId: string) => boolean;
  autosave: {
    activeFileId: string;
    document: SigmaDocument;
    documentSession?: DocumentSession;
    workspaceReady: boolean;
    blocked: boolean;
    isDesktopApp: boolean;
    openFileIds: string[];
    setOpenFileIds: (ids: string[]) => void;
    saveWorkspaceState: (state: { openFileIds: string[]; activeFileId: string }) => Promise<StorageResult>;
    refreshDocumentMetadatas: (saved?: DocumentMetadata) => Promise<void>;
  };

  documentSessionRef?: RefObject<DocumentSession | undefined>;
  setVersionHistoryWarnings: Dispatch<SetStateAction<Record<string, string>>>;
  t: Translate<"chrome">;
  documentOpenFailureRef: RefObject<DocumentOpenFailure | null>;
  activeFileIdRef: RefObject<string>;
  documentDirtyRevisionRef: RefObject<number>;
  embeddedHostRef: RefObject<EmbeddedEditorHost | undefined>;
  documentRef: RefObject<SigmaDocument>;
  lastSavedDocumentRef: RefObject<SigmaDocument>;
  lastSavedDirtyRevisionRef: RefObject<number>;
  lastSyncedDocumentRef: RefObject<SigmaDocument>;
  tEditor: Translate<"editor">;
  documentObservedRevisionRef: RefObject<number | null>;
  inFlightSavePromiseRef: RefObject<Promise<unknown> | null>;
  successfulDocumentSavesRef: RefObject<Map<string, SuccessfulDocumentSave<SigmaDocument>>>;
  workspaceReadyRef: RefObject<boolean>;
  externalChangeFileIdsRef: RefObject<Set<string>>;
  mcpPreviewBusyRef: RefObject<boolean>;
  isCurrentDocumentDirty: () => boolean;
  /**
   * Moves edits a surface is still holding back into the document now. A shape's edits (a drag,
   * a style, the height it measured after its text changed) reach the document on a short
   * debounce; a boundary save has to take them in before it reads the document.
   */
  flushPendingEdits: () => void;
  isEmbedded: boolean;
  setSaveState: (update: EditorStateUpdate<EditorSaveState>) => void;
  setStatusMessage: (update: EditorStateUpdate<string>) => void;
  dispatchDocumentStorageChange: (event: DocumentStorageChangeEvent) => void;
  /** True to refuse a save: the pane is kept behind another tab (`PersistentWorkspace.refuseParkedWrite`). */
  refuseSave?: () => boolean;
}

export function useDocumentSaveBoundary({
  isUnsupportedFile,
  documentSessionRef,
  setVersionHistoryWarnings,
  t,
  documentOpenFailureRef,
  activeFileIdRef,
  documentDirtyRevisionRef,
  embeddedHostRef,
  documentRef,
  lastSavedDocumentRef,
  lastSavedDirtyRevisionRef,
  lastSyncedDocumentRef,
  tEditor,
  documentObservedRevisionRef,
  inFlightSavePromiseRef,
  successfulDocumentSavesRef,
  workspaceReadyRef,
  externalChangeFileIdsRef,
  mcpPreviewBusyRef,
  isCurrentDocumentDirty,
  flushPendingEdits,
  isEmbedded,
  setSaveState,
  setStatusMessage,
  dispatchDocumentStorageChange,
  autosave,
  refuseSave,
}: Dependencies) {
  /** Every save of this hook checks `refuseSave` first, so that a pane kept behind another tab never writes its file. */
  const writeDocumentRecord = useCallback((write: Parameters<typeof saveDocumentRecord>[0], options?: Parameters<typeof saveDocumentRecord>[1]): Promise<StorageResult> =>
    refuseSave?.() ? Promise.resolve({ ok: false, error: "parked" }) : saveDocumentRecord(write, options), [refuseSave]);



  const { activeFileId, document, documentSession, workspaceReady, blocked: ledgerFailure, isDesktopApp, openFileIds, setOpenFileIds, saveWorkspaceState, refreshDocumentMetadatas } = autosave;
  const disposedRef = useRef(false);
  useEffect(() => {
    disposedRef.current = false;
    return () => { disposedRef.current = true; };
  }, []);
  const [autosaveRetry, setAutosaveRetry] = useState(0);
  const autosaveRetryTimerRef = useRef<number | null>(null);
  const cancelPendingAutosaveRef = useRef<() => void>(() => undefined);

  const scheduleAutosaveRetry = useCallback(() => {
    if (autosaveRetryTimerRef.current !== null) {
      return;
    }
    autosaveRetryTimerRef.current = window.setTimeout(() => {
      autosaveRetryTimerRef.current = null;
      setAutosaveRetry((current) => current + 1);
    }, 300);
  }, []);
  useEffect(() => () => {
    if (autosaveRetryTimerRef.current !== null) {
      window.clearTimeout(autosaveRetryTimerRef.current);
      autosaveRetryTimerRef.current = null;
    }
  }, []);
  const updateVersionHistoryCaptureStatus = useCallback((fileId: string, result: {
    ok: boolean;
    versionCaptureError?: string;
  }) => {
    if (disposedRef.current) return;
    if (result.versionCaptureError) {
      setVersionHistoryWarnings((current) => ({
        ...current,
        [fileId]: t("versionHistory.captureWarning"),
      }));
    } else if (result.ok) {
      setVersionHistoryWarnings((current) => {
        if (!(fileId in current)) return current;
        const next = { ...current };
        delete next[fileId];
        return next;
      });
    }
  }, [setVersionHistoryWarnings, t]);


  const saveCurrentDocumentRecord = useCallback(async (origin: DocumentVersion["origin"] = "user") => {
    // 開けなかった教材には何も書かない。画面上の document は原因表示用の空の
    // 下書きなので、保存すれば元の内容を空で上書きしてしまう。書かなかったことは
    // 境界保存と同じ skipped / skippedReason で返し、呼び出し元が保存済みと区別できるようにする。
    if (documentOpenFailureRef.current?.fileId === activeFileIdRef.current) {
      return { ok: true, skipped: true, skippedReason: "document-open-failed" } as const;
    }
    if (isUnsupportedFile?.(activeFileIdRef.current)) return { ok: true, skipped: true } as const;
    const saveRevision = documentDirtyRevisionRef.current;
    const session = documentSessionRef?.current;
    if (session) {
      try {
        await session.flush();
        lastSavedDocumentRef.current = session.project();
        lastSyncedDocumentRef.current = lastSavedDocumentRef.current;
        lastSavedDirtyRevisionRef.current = saveRevision;
        return { ok: true, revision: 1 };
      } catch { return { ok: false, error: tEditor("status.saveFailed") }; }
    }
    const host = embeddedHostRef.current;
    if (host) {
      try {
        await host.onSave?.(documentRef.current);
        lastSavedDocumentRef.current = documentRef.current;
        lastSavedDirtyRevisionRef.current = saveRevision;
        lastSyncedDocumentRef.current = documentRef.current;
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : tEditor("status.saveFailed"),
        };
      }
    }

    const nextDocument = {
      ...documentRef.current,
      updatedAt: new Date().toISOString(),
    };
    const fileId = activeFileIdRef.current;
    const observedRevision = documentObservedRevisionRef.current;
    if (observedRevision === null) {
      return {
        ok: false,
        error: tEditor("status.saveRevisionUnknown"),
      };
    }
    const write = createObservedDocumentWrite({
      fileId,
      document: nextDocument,
      observedRevision,
    });
    return trackInFlightSave(inFlightSavePromiseRef, (async () => {
      const result = await writeDocumentRecord(write, { origin });
      updateVersionHistoryCaptureStatus(fileId, result);
      if (result.ok) {
        recordSuccessfulDocumentSave({
          savedByFileId: successfulDocumentSavesRef.current,
          save: {
            fileId,
            document: nextDocument,
            revision: result.revision ?? observedRevision + 1,
            dirtyRevision: saveRevision,
          },
          activeFileId: activeFileIdRef.current,
          observedRevisionRef: documentObservedRevisionRef,
          lastSavedDocumentRef,
          lastSavedDirtyRevisionRef,
          lastSyncedDocumentRef,
        });
      }
      return result;
    })());
  }, [isUnsupportedFile, activeFileIdRef, documentDirtyRevisionRef, documentObservedRevisionRef, documentOpenFailureRef, documentRef, documentSessionRef, embeddedHostRef, inFlightSavePromiseRef, lastSavedDirtyRevisionRef, lastSavedDocumentRef, lastSyncedDocumentRef, successfulDocumentSavesRef, tEditor, updateVersionHistoryCaptureStatus, writeDocumentRecord]);


  const saveCurrentDocumentBoundary = useCallback(async (
    origin: Extract<DocumentVersion["origin"], "tab-switch" | "app-close">,
  ): Promise<{
    ok: boolean;
    error?: string;
    code?: "revision-mismatch";
    skipped?: true;
    skippedReason?: DocumentBoundarySkipReason;
  }> => {
    const boundaryFileId = activeFileIdRef.current;
    if (isUnsupportedFile?.(boundaryFileId)) return { ok: true, skipped: true };
    // 図形の編集 (ドラッグ・測り直した高さなど) は短い遅延の後にまとめて文書へ入るので、
    // 境界の保存はまずそれを取り込む。取り込まないと、保存の途中で入った変更が保存し終えても
    // 未保存のまま残り、閉じるときに「保存できませんでした」が出る (終了直前の図形の操作で起きた)。
    flushPendingEdits();
    if (documentSessionRef?.current) return saveCurrentDocumentRecord(origin);
    const boundarySkipReason = () => getDocumentBoundarySkipReason({
      isEmbedded,
      workspaceReady: workspaceReadyRef.current,
      activeDocumentOpenFailed: documentOpenFailureRef.current?.fileId === activeFileIdRef.current,
      externalChangePending: externalChangeFileIdsRef.current.has(activeFileIdRef.current),
      aiWriteInProgress: mcpPreviewBusyRef.current,
      observedRevision: documentObservedRevisionRef.current,
    });
    const initialSkipReason = boundarySkipReason();
    if (initialSkipReason) return { ok: true, skipped: true, skippedReason: initialSkipReason };
    while (inFlightSavePromiseRef.current) {
      await inFlightSavePromiseRef.current.catch(() => undefined);
    }
    // 先の保存を待つ間に溜まった分も、内容を読む直前にもう一度取り込む。
    flushPendingEdits();
    const fileId = activeFileIdRef.current;
    if (fileId !== boundaryFileId || isUnsupportedFile?.(fileId)) return { ok: true, skipped: true };
    const skipReasonAfterWait = boundarySkipReason();
    if (skipReasonAfterWait) return { ok: true, skipped: true, skippedReason: skipReasonAfterWait };
    const observedRevision = documentObservedRevisionRef.current;
    if (observedRevision === null) {
      return { ok: true, skipped: true, skippedReason: "revision-unknown" };
    }
    if (isCurrentDocumentDirty()) {
      return saveCurrentDocumentRecord(origin);
    }
    const result = refuseSave?.() ? { ok: false, error: "parked" } : await captureDocumentVersion(createObservedDocumentWrite({
      fileId,
      document: documentRef.current,
      observedRevision,
    }), origin);
    if (!result.ok) {
      setVersionHistoryWarnings((current) => ({
        ...current,
        [fileId]: t("versionHistory.captureWarning"),
      }));
    }
    return { ok: true };
  }, [isUnsupportedFile, activeFileIdRef, documentObservedRevisionRef, documentOpenFailureRef, documentRef, documentSessionRef, externalChangeFileIdsRef, flushPendingEdits, inFlightSavePromiseRef, isCurrentDocumentDirty, isEmbedded, mcpPreviewBusyRef, refuseSave, saveCurrentDocumentRecord, setVersionHistoryWarnings, t, workspaceReadyRef]);


  const saveCurrentDocumentBeforeReplacement = useCallback(async (): Promise<boolean> => {
    return saveBeforeDocumentReplacement({
      save: () => saveCurrentDocumentBoundary("tab-switch"),
      isDirtyAfterSave: isCurrentDocumentDirty,
      onFailure: (result) => {
        setSaveState("error");
        if (result.code === "revision-mismatch") {
          setStatusMessage(tEditor("status.keepOpenConflict"));
          dispatchDocumentStorageChange({
            type: "document",
            fileId: activeFileIdRef.current,
            change: "changed",
            timestamp: Date.now(),
          });
          return;
        }
        setStatusMessage(result.error ?? tEditor("status.keepOpenSaveFailed"));
      },
    });
  }, [activeFileIdRef, dispatchDocumentStorageChange, isCurrentDocumentDirty, saveCurrentDocumentBoundary, setSaveState, setStatusMessage, tEditor]);


  const attemptBoundarySave = useCallback((origin: "tab-switch" | "app-close") => {
    const fileId = activeFileIdRef.current;
    return saveUntilClean(() => saveCurrentDocumentBoundary(origin), () => {
      flushPendingEdits();
      return activeFileIdRef.current === fileId && isCurrentDocumentDirty();
    });
  }, [activeFileIdRef, flushPendingEdits, isCurrentDocumentDirty, saveCurrentDocumentBoundary]);
  useEffect(() => {
    if (!workspaceReady || ledgerFailure || isUnsupportedFile?.(activeFileId)) {
      return;
    }
    if (documentSession) {
      let cancelled = false;
      void documentSession.flush().then(() => {
        if (cancelled || activeFileIdRef.current !== activeFileId) return;
        lastSavedDocumentRef.current = documentSession.project();
        lastSavedDirtyRevisionRef.current = documentDirtyRevisionRef.current;
      }).catch(() => { if (!cancelled) setSaveState("error"); });
      return () => { cancelled = true; };
    }

    // 開けなかった教材がアクティブな間は自動保存しない (saveCurrentDocumentRecord と同じ理由)。
    if (documentOpenFailureRef.current?.fileId === activeFileId) {
      return;
    }

    // documentはeffectのデバウンス起点。保存時点ではdocumentRefから最新内容を取り直し、
    // 承認後に古いrender snapshotをIPCへ渡さない。
    void document;
    const saveRevision = documentDirtyRevisionRef.current;
    const isSaved = () => saveRevision <= lastSavedDirtyRevisionRef.current;
    // 別の保存 (一覧を開く前・AI提案の承認前など) が先に書き終えたとき、前のtimerが付けた「保存中」の印だけが
    // 残らないようにする。先に保存した側が出した警告は消さない。
    const settleSavingMark = () => setSaveState((current) => (current === "saving" ? "saved" : current));
    // A clean document has nothing to persist; skipping keeps the save indicator
    // quiet (no saving→saved flicker) when switching tabs or opening documents.
    // Use a numeric dirty revision here so typing does not stringify the whole
    // SigmaDoc on every document state update.
    if (isSaved()) {
      settleSavingMark();
      return;
    }

    if (isEmbedded) {
      let cancelled = false;
      const timeoutId = window.setTimeout(() => {
        const host = embeddedHostRef.current;
        setSaveState("saving");
        Promise.resolve(host?.onSave?.(document))
          .then(() => {
            if (cancelled) {
              return;
            }
            lastSavedDocumentRef.current = document;
            lastSavedDirtyRevisionRef.current = saveRevision;
            lastSyncedDocumentRef.current = document;
            setSaveState("saved");
            setStatusMessage(host?.onSave ? tEditor("status.hostAutosaved") : tEditor("status.hostSynced"));
          })
          .catch((error) => {
            if (cancelled) {
              return;
            }
            setSaveState("error");
            setStatusMessage(error instanceof Error ? error.message : tEditor("status.saveFailed"));
          });
      }, 450);

      const cancelAutosave = () => {
        cancelled = true;
        window.clearTimeout(timeoutId);
      };
      cancelPendingAutosaveRef.current = cancelAutosave;
      return () => {
        cancelAutosave();
        if (cancelPendingAutosaveRef.current === cancelAutosave) {
          cancelPendingAutosaveRef.current = () => undefined;
        }
      };
    }

    let cancelled = false;
    const savingTimeoutId = window.setTimeout(() => {
      // 走っていた書き込みが、この編集まで書き終えていることがある (下の `leftToNextSave`)。
      if (isSaved()) {
        return;
      }
      if (
        externalChangeFileIdsRef.current.has(activeFileId)
        || mcpPreviewBusyRef.current
      ) {
        scheduleAutosaveRetry();
        return;
      }
      setSaveState("saving");
    }, 0);
    const timeoutId = window.setTimeout(async () => {
      // 直列化: 進行中の保存が終わるまで次を送らない。
      //
      // 重ねて投げると 2 本目は 1 本目が確定させる前の observedRevision で CAS に入るため、
      // 中身が競合していなくても revision-mismatch になり「他の変更を読み込んでいます」に落ちる。
      // 待ってから下の判定と snapshot を作ることが重要 — 待った後に revision だけ取り直すと、
      // 古い document に新しい revision を貸すことになり `ObservedDocumentWrite` が
      // 防いでいる lost update そのものになる。ここでは本文も revision も待機後に読む。
      // 1 回待つだけでは足りない: 待っている間に明示保存 (AI 承認前の flush 等) が
      // 始まると `.current` が差し替わり、結局それと重なって走ってしまう。
      while (inFlightSavePromiseRef.current) {
        await inFlightSavePromiseRef.current.catch(() => undefined);
        if (cancelled) {
          return;
        }
      }
      // 明示save（AI提案承認前のflush/save等）がこのtimerより先に同revisionを保存した
      // 場合、古いdocument snapshotで後から上書きしない。timer作成時の判定だけでは、
      // 承認IPC中に450msを跨いだときstale autosaveがAI適用結果の後へ並ぶraceが残る。
      if (isUnsupportedFile?.(activeFileId)) {
        return;
      }
      if (isSaved()) {
        settleSavingMark();
        return;
      }
      if (
        externalChangeFileIdsRef.current.has(activeFileId)
        || mcpPreviewBusyRef.current
      ) {
        scheduleAutosaveRetry();
        return;
      }
      const revisionToSave = documentDirtyRevisionRef.current;
      if (revisionToSave <= lastSavedDirtyRevisionRef.current) {
        return;
      }
      const nextDocument = {
        ...documentRef.current,
        updatedAt: new Date().toISOString(),
      };
      const observedRevision = documentObservedRevisionRef.current;
      if (observedRevision === null) {
        setSaveState("error");
        setStatusMessage(tEditor("status.saveRevisionUnknown"));
        return;
      }
      const write = createObservedDocumentWrite({
        fileId: activeFileId,
        document: nextDocument,
        observedRevision,
      });
      // 書き込みの間に別の操作 (sigma ファイルの書き出しなど) が出した報告を、後から終わった
      // 自動保存の決まり文句で消さないよう、書き込み前の表示を覚えておく。失敗と警告は上書きする。
      let statusBeforeSave: string | undefined;
      setStatusMessage((current) => {
        statusBeforeSave = current;
        return current;
      });
      const saveTask = writeDocumentRecord(write)
        .then(async (result) => {
          updateVersionHistoryCaptureStatus(activeFileId, result);
          if (result.ok) {
            const savedFileIsActive = recordSuccessfulDocumentSave({
              savedByFileId: successfulDocumentSavesRef.current,
              save: {
                fileId: activeFileId,
                document: nextDocument,
                revision: result.revision ?? observedRevision + 1,
                dirtyRevision: revisionToSave,
              },
              activeFileId: activeFileIdRef.current,
              observedRevisionRef: documentObservedRevisionRef,
              lastSavedDocumentRef,
              lastSavedDirtyRevisionRef,
              lastSyncedDocumentRef,
            });
            // Effect cleanup means its UI snapshot is stale, not that the completed
            // write did not happen. Same-file refs above must advance even when a
            // newer keystroke has already created the next autosave effect.
            //
            // The mark and the list are left to that next autosave only while it has something to
            // save. `revisionToSave` comes from the ref, ahead of the render, so this write may hold
            // the very edit whose render re-ran the effect: nothing would follow it, and the mark
            // would stay on "saving".
            const leftToNextSave = () => cancelled && (
              disposedRef.current
              || activeFileIdRef.current !== activeFileId
              || documentDirtyRevisionRef.current > lastSavedDirtyRevisionRef.current
            );
            if (!savedFileIsActive || leftToNextSave()) {
              return;
            }
            // `openFileIds` is this render's: once cancelled, the tab may have been closed on purpose.
            if (!cancelled && !openFileIds.includes(activeFileId)) {
              const nextOpenFileIds = uniqueStringIds([...openFileIds, activeFileId]);
              setOpenFileIds(nextOpenFileIds);
              await saveWorkspaceState({ openFileIds: nextOpenFileIds, activeFileId });
            }
            await refreshDocumentMetadatas(result.metadata);
            if (leftToNextSave()) {
              return;
            }
            setSaveState(result.versionCaptureError ? "warning" : "saved");
            if (result.versionCaptureError) {
              setStatusMessage(t("versionHistory.captureWarning"));
            } else if (result.error) {
              setStatusMessage(tEditor("status.localAutosavedWith", { reason: result.error }));
            } else {
              const autosaved = isDesktopApp ? tEditor("status.localAutosavedThisPc") : tEditor("status.localAutosaved");
              setStatusMessage((current) => (current === statusBeforeSave ? autosaved : current));
            }
          } else if (result.code === "revision-mismatch") {
            // queued済みの古いpayloadは一切mergeせず破棄する。metadataだけを読み直して
            // revisionを進めると同じstale payloadがCASを通るため、documentRefを外部変更
            // 取り込みで更新できるまでは再保存しない。
            if (activeFileIdRef.current === activeFileId) {
              dispatchDocumentStorageChange({
                type: "document",
                fileId: activeFileId,
                change: "changed",
                timestamp: Date.now(),
              });
              if (!cancelled) {
                setSaveState("error");
                setStatusMessage(tEditor("status.reloadingOtherChanges"));
              }
            }
          } else {
            if (!cancelled && activeFileIdRef.current === activeFileId) {
              setSaveState("error");
              setStatusMessage(result.error ?? tEditor("status.saveFailedShort"));
            }
          }
        })
        .catch((error) => {
          if (cancelled) {
            return;
          }
          setSaveState("error");
          setStatusMessage(error instanceof Error ? error.message : tEditor("status.saveFailedShort"));
        });
      void trackInFlightSave(inFlightSavePromiseRef, saveTask);
    }, 450);

    const cancelAutosave = () => {
      cancelled = true;
      window.clearTimeout(savingTimeoutId);
      window.clearTimeout(timeoutId);
    };
    cancelPendingAutosaveRef.current = cancelAutosave;
    return () => {
      cancelAutosave();
      if (cancelPendingAutosaveRef.current === cancelAutosave) {
        cancelPendingAutosaveRef.current = () => undefined;
      }
    };
  }, [isUnsupportedFile, activeFileId, documentSession, autosaveRetry, dispatchDocumentStorageChange, document, isDesktopApp, isEmbedded, ledgerFailure, openFileIds, refreshDocumentMetadatas, scheduleAutosaveRetry, saveWorkspaceState, setSaveState, setStatusMessage, t, updateVersionHistoryCaptureStatus, workspaceReady, documentOpenFailureRef, documentDirtyRevisionRef, lastSavedDirtyRevisionRef, activeFileIdRef, lastSavedDocumentRef, embeddedHostRef, lastSyncedDocumentRef, tEditor, externalChangeFileIdsRef, mcpPreviewBusyRef, inFlightSavePromiseRef, documentRef, documentObservedRevisionRef, successfulDocumentSavesRef, setOpenFileIds, writeDocumentRecord]);

  return { cancelPendingAutosaveRef, scheduleAutosaveRetry, updateVersionHistoryCaptureStatus, saveCurrentDocumentRecord, saveCurrentDocumentBeforeReplacement, attemptBoundarySave };
}

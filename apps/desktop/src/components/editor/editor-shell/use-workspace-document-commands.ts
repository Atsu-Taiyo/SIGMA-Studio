"use client";

import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { useStableCallback } from "@/lib/react/use-stable-callback";
import { getDefaultPageLayout, type SigmaDocument } from "@/features/document";
import type { EditorSaveState } from "@/features/editor-state/types";
import type { TextFlowSelectionBookmark } from "@/features/text-editing";
import { navigateToAppRoute, registerAppNavigationGuard } from "@/lib/app-navigation";
import { createBlankDocument } from "@/lib/blank-document";
import { rememberEditorOpenFileIds, workspaceReturnSearch } from "@/lib/workspace-return-location";
import type { Translate } from "@/lib/i18n";
import {
  createDocumentFromSigmaDocument,
  createNewDocument,
  deleteDocument,
  duplicateDocument,
  loadDocumentByFileIdWithRecovery,
  listSavedDocuments,
  type DocumentFileRecord,
  type DocumentMetadata,
} from "@/lib/storage";
import type { WorkspaceState } from "@/lib/storage";
import type { EmbeddedEditorHost } from "./document-lifecycle-types";
import type { DocumentReplacementSteps, RunDocumentReplacement } from "./document-replacement-gate";
import { closeWorkspaceDocumentTab, deleteWorkspaceDocument, type DocumentTabOpenOptions } from "./document-tab-commands";
import type { EditorTabViewState, ResolvedEditorTabViewState } from "./editor-tab-view-state";
import { uniqueStringIds } from "./workspace-request";
import { duplicateNoticeOrigin, loadCreatedMaterialNotice, resolveNewMaterialDestination, type CreatedMaterialNotice } from "./new-material-destination";
import { duplicateFailureMessage } from "./duplicate-failure-message";
import { statusAfterTabRecord } from "./tab-record-status";
import { flushNewDocumentPageSetup } from "./new-document-page-setup-memory";
import { createMaterialFromTemplate } from "./create-material-from-template";
import type { TemplateItem } from "@/types/template";

export interface WorkspaceDocumentCommandOptions {
  recordUnsupportedFile?(fileId: string, unsupported: boolean): void;
  confirmDuplicate?(fileId: string): Promise<boolean>;
  deleteAiDataForDocument(fileId: string): Promise<void>;
  openFileIds: string[];
  activeFileId: string;
  documentMetadatas: DocumentMetadata[];
  workspaceReady: boolean;
  embeddedHostRef: RefObject<EmbeddedEditorHost | undefined>;
  documentRef: RefObject<SigmaDocument>;
  activeFileIdRef: RefObject<string>;
  openFileIdsRef: RefObject<string[]>;
  untouchedNewDocumentsRef: RefObject<Map<string, SigmaDocument>>;
  mcpPreviewBusyRef: RefObject<boolean>;
  workspaceReadyRef: RefObject<boolean>;
  editorTabViewStateByFileIdRef: RefObject<Map<string, EditorTabViewState>>;
  textSelectionBookmarkRef: RefObject<TextFlowSelectionBookmark | null>;
  cancelPendingAutosaveRef: RefObject<() => void>;
  flushOverlayChanges(): void;
  /** 教材の画面を離れる前の保存 (ワークスペース画面へ・アプリ内のリンク)。差し替えではない。 */
  saveCurrentDocumentBeforeReplacement(): Promise<boolean>;
  saveCurrentDocumentRecord(): Promise<unknown>;
  /** 文書の差し替えの入口 (MISS.md R36)。教材を作って開く・閉じて隣を開くは、保存から開き終わるまでここを通る。 */
  runDocumentReplacement: RunDocumentReplacement<SigmaDocument>;
  rememberLeavingEditorTabViewState(leavingFileId: string | null, nextFileId: string): void;
  prepareIncomingEditorTabViewState(document: SigmaDocument, fileId: string): ResolvedEditorTabViewState;
  openDocumentInWorkspace(fileId: string, options?: DocumentTabOpenOptions): Promise<void>;
  saveWorkspaceState(state: WorkspaceState): Promise<unknown>;
  refreshDocumentMetadatas(): Promise<unknown>;
  setOpenFileIds(fileIds: string[]): void;
  setActiveFileId(fileId: string): void;
  setWorkspaceReady(ready: boolean): void;
  setActiveMenu(menu: null): void;
  setDocumentListOpen(open: boolean): void;
  setSaveState(state: EditorSaveState): void;
  setStatusMessage(message: string): void;
  /** 新規教材を作ったあと、実際に作った場所 (ワークスペースとフォルダの階層) を示す。 */
  showCreatedMaterialLocation(notice: CreatedMaterialNotice): void;
  t: Translate<"chrome">;
  tEditor: Translate<"editor">;
}

/** 文書コマンドの配送。保存・切替・履歴の所有者は呼び出し元の境界に残す。 */
export function useWorkspaceDocumentCommands({
  recordUnsupportedFile, confirmDuplicate,
  deleteAiDataForDocument,
  openFileIds, activeFileId, documentMetadatas, workspaceReady, embeddedHostRef,
  documentRef, activeFileIdRef, openFileIdsRef, untouchedNewDocumentsRef,
  mcpPreviewBusyRef, workspaceReadyRef, editorTabViewStateByFileIdRef,
  textSelectionBookmarkRef, cancelPendingAutosaveRef, flushOverlayChanges,
  saveCurrentDocumentBeforeReplacement, saveCurrentDocumentRecord, runDocumentReplacement,
  rememberLeavingEditorTabViewState, prepareIncomingEditorTabViewState,
  openDocumentInWorkspace, refreshDocumentMetadatas,
  saveWorkspaceState,
  setOpenFileIds, setActiveFileId, setWorkspaceReady, setActiveMenu,
  setDocumentListOpen, setSaveState, setStatusMessage, showCreatedMaterialLocation, t, tEditor,
}: WorkspaceDocumentCommandOptions) {

  const [newlyCreatedFileId, setNewlyCreatedFileId] = useState<string | null>(null);
  useEffect(() => {
    if (!newlyCreatedFileId) return;
    const timer = setTimeout(() => setNewlyCreatedFileId(null), 600);
    return () => clearTimeout(timer);
  }, [newlyCreatedFileId]);

  const prepareExternalNavigation = useStableCallback(async () => {
    if (embeddedHostRef.current || !workspaceReadyRef.current) return false;
    flushOverlayChanges();
    return saveCurrentDocumentBeforeReplacement();
  });
  useLayoutEffect(() => {
    if (embeddedHostRef.current) return;
    return registerAppNavigationGuard(prepareExternalNavigation);
  }, [embeddedHostRef, prepareExternalNavigation]);

  // The workspace screen reads this window's tabs for its "back to editor"
  // button and "editing" marks. Only the closing paths record an empty list.
  useEffect(() => {
    if (!workspaceReady || embeddedHostRef.current || openFileIds.length === 0) return;
    rememberEditorOpenFileIds(openFileIds);
  }, [embeddedHostRef, openFileIds, workspaceReady]);

  const leaveToWorkspace = (remainingOpenFileIds: string[]) => {
    rememberEditorOpenFileIds(remainingOpenFileIds);
    navigateToAppRoute("/workspace", workspaceReturnSearch());
  };

  const openWorkspaceScreen = async () => {
    setActiveMenu(null);
    if (embeddedHostRef.current) {
      setStatusMessage(tEditor("status.embeddedHostOwnsDocuments"));
      return;
    }
    if (workspaceReady) {
      setSaveState("saving");
      setStatusMessage(tEditor("status.openingWorkspace"));
      flushOverlayChanges();
      if (!(await saveCurrentDocumentBeforeReplacement())) return;
    }

    navigateToAppRoute("/workspace", workspaceReturnSearch());
  };

  const showDocumentAsTab = async (
    record: DocumentFileRecord,
    status: string,
    replace: DocumentReplacementSteps<SigmaDocument>["replace"],
  ) => {
    recordUnsupportedFile?.(record.fileId, Boolean(record.readOnlyReason));
    const nextOpenFileIds = uniqueStringIds([...openFileIds, record.fileId]);
    rememberLeavingEditorTabViewState(activeFileIdRef.current, record.fileId);
    const restoredView = prepareIncomingEditorTabViewState(record.document, record.fileId);
    replace(record.document, restoredView.selectedId, record.metadata.revision);
    if (restoredView.textSelection) {
      textSelectionBookmarkRef.current = restoredView.textSelection;
    }
    setOpenFileIds(nextOpenFileIds);
    setActiveFileId(record.fileId);
    const recorded = await saveWorkspaceState({ openFileIds: nextOpenFileIds, activeFileId: record.fileId });
    await refreshDocumentMetadatas();
    setSaveState("saved");
    setStatusMessage(statusAfterTabRecord(recorded, status, tEditor));
  };

  /**
   * 今の教材を保存し、`create` で作った教材 (新規・テンプレート・複製・読み込み) を開く。保存から開き終わるまで
   * 入口で入力を断る。保存の後、作る間に打った文字が、開いた教材への差し替えで消えていた (MISS.md R36)。
   * 保存できなければ何も作らずに null。変換が終わらずに入口がやめたときも、何も作らずに null。
   */
  const openCreatedDocument = (
    { saveFirst, create, status }: {
      saveFirst: boolean;
      create: () => Promise<DocumentFileRecord>;
      status: string;
    },
  ): Promise<DocumentFileRecord | null> => runDocumentReplacement("open", async ({ save, replace }) => {
    if (saveFirst && !(await save())) return null;
    const record = await create();
    await showDocumentAsTab(record, status, replace);
    return record;
  }).then((record) => record ?? null);

  /**
   * 新規教材・新規ホワイトボード。そのまま押したときは直前の教材と同じワークスペース (同じフォルダ) に、
   * メニューでワークスペースを選んだときはそこに作り、作った場所をダイアログで示す
   * (決め方は `new-material-destination.ts`)。
   * `template` を渡すと、空の教材ではなくそのテンプレートの教材 (用紙設定ごと) から作る。作成先の決め方は同じ。
   */
  const createMaterialTab = async (
    kind: Exclude<CreatedMaterialNotice["kind"], "duplicate">,
    chosenWorkspaceId?: string,
    template?: TemplateItem,
  ) => {
    setActiveMenu(null);
    setDocumentListOpen(false);
    if (embeddedHostRef.current) {
      setStatusMessage(tEditor(kind === "whiteboard" ? "status.embeddedHostOwnsWhiteboardCreate" : "status.embeddedHostOwnsCreate"));
      return;
    }
    try {
      const chosen: { origin: Awaited<ReturnType<typeof resolveNewMaterialDestination>>["origin"] | null } = { origin: null };
      const created = await openCreatedDocument({
        saveFirst: workspaceReady,
        status: tEditor(template ? "status.templateDocumentCreated" : kind === "whiteboard" ? "status.whiteboardCreated" : "status.documentCreated"),
        create: async () => {
          const current = documentMetadatas.find(item => item.fileId === activeFileIdRef.current);
          if (workspaceReady && !current) throw new Error("TARGET_UNAVAILABLE");
          const destination = await resolveNewMaterialDestination(current, chosenWorkspaceId);
          chosen.origin = destination.origin;
          // 新しい教材は、いま開いている教材の用紙設定で作る (main が覚えた値を当てる)。
          // テンプレートからのときは、テンプレート自身の用紙設定をそのまま使うので覚えた値は渡さない。
          if (kind === "material" && !template) await flushNewDocumentPageSetup();
          const record = template
            ? await createMaterialFromTemplate(template, destination.location)
            : kind === "whiteboard"
              ? await createDocumentFromSigmaDocument({
                ...createBlankDocument(t("tabs.untitledWhiteboard")),
                content: [],
                pageLayout: getDefaultPageLayout("whiteboard"),
              }, destination.location)
              : await createNewDocument(undefined, destination.location);
          // 何も書かずに閉じた空の教材は消す。テンプレートから作った教材は中身があるので、閉じても残す
          // (ワークスペース画面から作ったときと同じ)。
          if (!template) untouchedNewDocumentsRef.current.set(record.fileId, record.document);
          setNewlyCreatedFileId(record.fileId);
          return record;
        },
      });
      if (!created || chosen.origin === null) return;
      showCreatedMaterialLocation(await loadCreatedMaterialNotice(created.metadata, { kind, origin: chosen.origin }));
    } catch (error) {
      setSaveState("error");
      setStatusMessage(error instanceof Error && error.message.includes("FORBIDDEN") ? tEditor("status.creationNotAllowed") : error instanceof Error ? error.message : tEditor(kind === "whiteboard" ? "status.whiteboardCreateFailed" : "status.createFailed"));
    }
  };

  const createDocumentTab = () => createMaterialTab("material");
  /** ホバーで開くメニューから、作成先のワークスペースを選んで空の教材を作る。 */
  const createDocumentTabInWorkspace = (workspaceId: string) => createMaterialTab("material", workspaceId);
  const createWhiteboardDocumentTab = () => createMaterialTab("whiteboard");
  /** 「テンプレートから新規」。用紙設定・ヘッダー/フッター・図形ごと、テンプレートの教材を新しいタブで開く。 */
  const createDocumentTabFromTemplate = (template: TemplateItem) => createMaterialTab("material", undefined, template);

  /**
   * 複製して開く。共有教材の複製が複製元と違う場所や保存先 (このPC) になったときは、作った場所を示す (#250)。
   * 失敗しても複製元は変わらないので、理由と次の操作を日本語で示すだけにする。
   * 複製する教材は保存を待った後に決める (保存の間に開いている教材が変わることがある)。
   */
  const duplicateAndOpen = async (resolveFileId: () => string, beforeOpen?: () => void) => {
    try {
      const requestedId = resolveFileId();
      if (confirmDuplicate && !(await confirmDuplicate(requestedId))) return;
      const duplicating: { source?: DocumentMetadata } = {};
      const duplicated = await openCreatedDocument({
        saveFirst: true,
        status: tEditor("status.duplicated"),
        create: async () => {
          const fileId = resolveFileId();
          if (confirmDuplicate && requestedId !== fileId) throw new Error(tEditor("status.duplicateFailed"));
          duplicating.source = documentMetadatas.find((item) => item.fileId === fileId);
          const record = await duplicateDocument(fileId);
          beforeOpen?.();
          return record;
        },
      });
      if (!duplicated) return;
      const origin = duplicateNoticeOrigin(duplicating.source, duplicated.metadata);
      if (origin) showCreatedMaterialLocation(await loadCreatedMaterialNotice(duplicated.metadata, { kind: "duplicate", origin }));
    } catch (error) {
      setSaveState("error");
      setStatusMessage(duplicateFailureMessage(error, tEditor));
    }
  };

  const duplicateActiveDocument = async () => {
    setActiveMenu(null);
    if (embeddedHostRef.current) {
      setStatusMessage(tEditor("status.embeddedHostOwnsDuplicate"));
      return;
    }
    await duplicateAndOpen(() => activeFileIdRef.current);
  };

  const openDocumentListDialog = async () => {
    setActiveMenu(null);
    if (embeddedHostRef.current) {
      setStatusMessage(tEditor("status.embeddedHostOwnsList"));
      return;
    }
    if (workspaceReady) {
      await saveCurrentDocumentRecord();
    }
    await refreshDocumentMetadatas();
    setDocumentListOpen(true);
  };

  const closeDocumentTab = (fileId: string) => closeWorkspaceDocumentTab(fileId, {
    openFileIds,
    activeFileId,
    untouchedNewDocumentsRef,
    mcpPreviewBusyRef,
    activeFileIdRef,
    openFileIdsRef,
    documentRef,
  }, {
    flushOverlayChanges,
    runDocumentReplacement,
    loadDocumentByFileIdWithRecovery,
    deleteDocument,
    forgetTabView: (id) => { editorTabViewStateByFileIdRef.current.delete(id); },
    cancelPendingAutosave: () => cancelPendingAutosaveRef.current(),
    markWorkspaceNotReady: () => {
      workspaceReadyRef.current = false;
      setWorkspaceReady(false);
    },
    navigateToWorkspace: leaveToWorkspace,
    canCleanupUntouchedDocument: async (fileId) => {
      const metadata = (await listSavedDocuments()).find((item) => item.fileId === fileId);
      return Boolean(metadata && !metadata.sharing && !metadata.sharingPending);
    },
    deleteAiDataForDocument,
    openDocumentInWorkspace,
    setOpenFileIds,
    saveWorkspaceState,
    refreshDocumentMetadatas,
    setSaveState,
    setStatusMessage,
    tEditor,
  });

  const openDocumentFromList = async (fileId: string) => {
    setDocumentListOpen(false);
    await openDocumentInWorkspace(fileId, { status: tEditor("status.opened") });
  };

  const duplicateDocumentFromList = (fileId: string) => duplicateAndOpen(() => fileId, () => setDocumentListOpen(false));

  const deleteDocumentFromList = (fileId: string) => deleteWorkspaceDocument(fileId, {
    openFileIds,
    activeFileId,
  }, {
    deleteDocument,
    cancelPendingAutosave: () => cancelPendingAutosaveRef.current(),
    markWorkspaceNotReady: () => {
      workspaceReadyRef.current = false;
      setWorkspaceReady(false);
    },
    navigateToWorkspace: leaveToWorkspace,
    openDocumentInWorkspace,
    setOpenFileIds,
    saveWorkspaceState,
    refreshDocumentMetadatas,
    setSaveState,
    setStatusMessage,
    tEditor,
  });

  const deleteActiveDocument = async () => {
    setActiveMenu(null);
    if (embeddedHostRef.current) {
      setStatusMessage(tEditor("status.embeddedHostOwnsDelete"));
      return;
    }
    await deleteDocumentFromList(activeFileId);
  };
  return {
    newlyCreatedFileId, openWorkspaceScreen, openCreatedDocument, createDocumentTab, createDocumentTabInWorkspace, createWhiteboardDocumentTab, createDocumentTabFromTemplate, duplicateActiveDocument, openDocumentListDialog, closeDocumentTab, openDocumentFromList, duplicateDocumentFromList, deleteDocumentFromList, deleteActiveDocument
  };
}

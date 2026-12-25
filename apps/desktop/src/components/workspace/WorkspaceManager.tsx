"use client";

import {
  Building2,
  LayoutTemplate,
  PanelLeftClose,
  PanelLeftOpen,
  PenLine,
  RefreshCw,
  UserRoundPlus,
} from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { FormEvent, MouseEvent as ReactMouseEvent } from "react";

import { SigmaMark } from "@/components/branding/SigmaMark";
import { Button, IconButton } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { useWorkspaceLibrary } from "./use-workspace-search";
import { useWorkspaceBodySearch } from "./use-workspace-body-search";
import { WorkspaceSearchMore } from "./WorkspaceSearchMore";
import { useWorkspaceComments } from "./use-workspace-comments";
import { WorkspaceJoinDialog } from "./WorkspaceJoinDialog";
import { WorkspaceCommentsPanel } from "./WorkspaceCommentsPanel";
import { WorkspaceBookmarksPanel } from "./WorkspaceBookmarksPanel";
import {
  buildBookmarkEntries,
  buildCommentEntries,
  countUnresolvedMentions,
  type WorkspaceBookmarkEntry,
  type WorkspaceCommentEntry,
  type WorkspacePanel,
  type WorkspacePanelContext,
} from "./workspace-panels-model";
import { toggleWorkspaceBookmark, useWorkspaceBookmarks, workspaceBookmarkKey, type WorkspaceBookmarkKind } from "@/lib/workspace-bookmarks";
import type { CommentUserIdentity } from "@/features/document";
import { useCollaborationProfile } from "@/features/collaboration/renderer/use-collaboration-profile";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import { TextField } from "@/components/ui/TextField";
import { Toast } from "@/components/ui/Toast";
import { NewMaterialCreatedDialog } from "@/components/editor/NewMaterialCreatedDialog";
import { duplicateFailureMessage } from "@/components/editor/editor-shell/duplicate-failure-message";
import {
  duplicateNoticeOrigin,
  loadCreatedMaterialNotice,
  type CreatedMaterialNotice,
} from "@/components/editor/editor-shell/new-material-destination";
import { useFigureCompatibility } from "@/components/editor/editor-shell/use-figure-compatibility";
import { duplicateDocument, loadDocumentByFileIdWithRecovery } from "@/lib/storage";

import {
  createDocumentInWorkspace,
  createFolder,
  createWorkspace,
  deleteDocumentInWorkspace,
  deleteFolder,
  deleteWorkspace as deleteWorkspaceInRepository,
  loadWorkspacePreviewDocument,
  listWorkspaceOverview,
  moveFileToFolder,
  moveFileToWorkspace,
  updateFolder,
  type WorkspaceFileSummary,
  type WorkspaceFolderSummary,
  type WorkspaceOverview,
} from "@/lib/workspace-repository";
import { matchesSearchTerms, searchTerms, toSearchKey } from "@/lib/workspace-body-search";
import { TemplateGallery } from "@/components/templates/TemplateGallery";
import { LedgerSchemaFailurePanel } from "@/components/ledger/LedgerSchemaFailurePanel";
import { createTemplateAtDestination } from "./workspace-template-commands";
import type { TemplateItem } from "@/types/template";
import { encodeDocumentLocation } from "@/lib/document-location";
import { navigateToAppRoute } from "@/lib/app-navigation";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { getAppRuntime } from "@/lib/runtime";
import { resolveDocumentTitle } from "@/lib/document-title";
import type { LedgerSchemaFailure } from "@/lib/library-schema";
import { useWorkspaceViewPreference } from "@/lib/workspace-view-preferences";
import type { WorkspaceSummary } from "@/lib/runtime/types";

import {
  WorkspaceCreateContextMenu,
  WorkspaceFileActionMenu,
  WorkspaceNavContextMenu,
  type WorkspaceContextMenuState,
  type WorkspaceFileActionMenuState,
  type WorkspaceNavContextMenuState,
} from "./WorkspaceContextMenus";
import { WorkspaceContentHeader } from "./WorkspaceContentHeader";
import { WorkspaceCreateDialog, type WorkspaceCreateDialogState, type WorkspaceCreateKind } from "./WorkspaceCreateDialog";
import { WorkspaceConfirmDialog } from "./WorkspaceConfirmDialog";
import { WorkspaceDeleteDialog, type WorkspaceDeleteDialogState } from "./WorkspaceDeleteDialog";
import type { WorkspaceEmptyVariant } from "./WorkspaceEmptyState";
import { WorkspaceImport, type WorkspaceImportPlace } from "./WorkspaceImport";
import { WorkspaceItemList } from "./WorkspaceItemList";
import { canDeleteWorkspaceItem, canMutateWorkspaceItem } from "./workspace-sharing-permissions";
import { editorOpenFileIdsSnapshot, readEditorOpenFileIds, rememberWorkspaceReturnLocation } from "@/lib/workspace-return-location";
import type { WorkspaceInlineRenameTarget } from "./use-inline-rename";
import { WorkspaceSharingDialog } from "./WorkspaceSharingDialog";
import { SHARED_ITEMS_WORKSPACE_ID, type LibrarySharingTarget } from "@/lib/runtime/shared-catalog";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { parseWorkspaceItemKey, type WorkspaceDragItem, type WorkspaceDropTarget } from "./workspace-drag";
import { useWorkspaceDragAndDrop } from "./use-workspace-drag-and-drop";
import {
  menuSubjects,
  moveWorkspaceItems,
  moveWorkspaceItemsBack,
  workspaceItemOrigin,
  workspaceMoveTargets,
  type WorkspaceItemOrigin,
  type WorkspaceMoveTarget,
} from "./workspace-move";
import { useInlineRename } from "./use-inline-rename";
import { useWorkspaceItemKeyboard } from "./use-workspace-item-keyboard";
import { useWorkspaceSelection } from "./use-workspace-selection";
import { applyPendingRenames, buildFolderPath, buildWorkspaceRows, createSearchLocationResolver, type WorkspaceRow } from "./workspace-list-model";
import { resolveFileDisplayName, resolveFolderDisplayName } from "./workspace-format";
import { isInteractiveContextTarget, isSelectableItemTarget } from "./workspace-interaction";
import { enterLedgerSchemaFailure, type LedgerSchemaErrorResult } from "./workspace-overview-result";
import { useT } from "@/lib/i18n/react";
import type { Translate } from "@/lib/i18n/translator";
import { WorkspaceCollaborationAccount } from "@/features/collaboration/renderer/CollaborationAccountControl";

const ALL_FOLDERS = "all";
/** メニューの「移動」と「元のフォルダに戻す」が呼ぶ保存先。ドラッグと同じ関数。 */
const MOVE_PORTS = { moveFileToFolder, moveFileToWorkspace, updateFolder };
/** 検索結果を一度に描く数。「さらに表示」1 回ごとにこれだけ足す。 */
const SEARCH_RESULT_PAGE_SIZE = 100;

type FolderFilter = typeof ALL_FOLDERS | string;
type SaveStatus = "idle" | "loading" | "saving" | "error" | "saved";
type WorkspaceOverviewResult = Awaited<ReturnType<typeof listWorkspaceOverview>>;
type PendingDeleteConfirmation =
  | { kind: "folder"; folder: WorkspaceFolderSummary }
  | { kind: "file"; file: WorkspaceFileSummary }
  | { kind: "selection"; keys: string[] };

/**
 * 一覧や窓が動いたら、右クリックメニューを閉じる (開いた場所から離れるので)。メニューの中の送り (背の低い窓で
 * 項目がはみ出すとき・矢印キーで先の項目へ移ったとき) では閉じない。
 */
function closeOnScrollOutsideMenu(close: () => void): (event: Event) => void {
  return (event) => {
    if (event.target instanceof Element && event.target.closest("[data-radix-menu-content]")) return;
    close();
  };
}

function listWorkspaceOverviewWithTimeout(
  workspaceId: string | null | undefined,
  t: Translate<"workspace">,
): Promise<WorkspaceOverviewResult> {
  return new Promise((resolve) => {
    const timeoutId = window.setTimeout(() => {
      resolve({ state: "error", error: t("error.loadTimeout") });
    }, 12000);

    listWorkspaceOverview(workspaceId)
      .then((value) => resolve(value))
      .catch((error) => resolve({
        state: "error",
        error: error instanceof Error ? error.message : t("error.loadFailed"),
      }))
      .finally(() => window.clearTimeout(timeoutId));
  });
}

const subscribeNever = () => () => {};
const serverEditorTabsRecord = () => null;

/** The workspace for materials opened from public links, or a folder in it (never shared). */
function isLinkedMaterialsTarget(target: LibrarySharingTarget, overview: WorkspaceOverview | null): boolean {
  if (target.source !== "local" || target.local.kind === "document") return false;
  const workspaceId = target.local.workspaceId;
  return overview?.workspaces.some(workspace => workspace.id === workspaceId && workspace.linkedMaterials) ?? false;
}

export function WorkspaceManager() {
  const t = useT("workspace");
  const tc = useT("chrome");

  const [joinOpen, setJoinOpen] = useState(false);
  const [sharingSelection, setSharingSelection] = useState<{ target: LibrarySharingTarget; name: string } | null>(null);
  const share = (target: LibrarySharingTarget, name: string) => {
    setContextMenu(null); setFileActionMenu(null); setWorkspaceNavContextMenu(null);
    setSharingSelection({ target, name });
  };
  const [overview, setOverview] = useState<WorkspaceOverview | null>(null);
  const [ledgerFailure, setLedgerFailure] = useState<LedgerSchemaFailure | null>(null);
  const [folderFilter, setFolderFilter] = useState<FolderFilter>(ALL_FOLDERS);
  // 本体に出す面。教材とフォルダの一覧以外は、全ワークスペースを横断して見せる。
  const [panel, setPanel] = useState<WorkspacePanel>("files");
  const [workspaceTreeExpanded, setWorkspaceTreeExpanded] = useState(false);
  const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(() => new Set());
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [folderNameDraft, setFolderNameDraft] = useState("");
  const [folderParentDraft, setFolderParentDraft] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  // 打った文字は検索欄にすぐ出し、一覧の絞り込み・並べ替え (数万件) はその後に回す。
  const listQuery = useDeferredValue(searchQuery);
  const [searchFocused, setSearchFocused] = useState(false);
  const [status, setSaveStatus] = useState<SaveStatus>("loading");
  /** 「移動」の後の知らせ。iPad と同じく、閉じるか次の操作を始めるまで「元のフォルダに戻す」を出しておく。 */
  const [undoableMove, setUndoableMove] = useState<{ message: string; undo: () => void } | null>(null);
  const setStatus = useCallback((next: SaveStatus) => {
    if (next === "saving") setUndoableMove(null);
    setSaveStatus(next);
  }, []);
  const [overviewLoadFailed, setOverviewLoadFailed] = useState(false);
  const [retryingOverview, setRetryingOverview] = useState(false);
  // 初期値は mount 時に確定するので、**言語を切り替えてもここだけ元の言語のまま**
  // 次の状態更新まで残る (EditorShell の同種の箇所と同じ既知の割り切り)。読み込みは
  // すぐ終わって上書きされるため、実際に見えるのは一瞬。
  const [message, setMessage] = useState(t("status.loading"));
  const [savingFileId, setSavingFileId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<WorkspaceContextMenuState | null>(null);
  const [fileActionMenu, setFileActionMenu] = useState<WorkspaceFileActionMenuState | null>(null);
  const [workspaceNavContextMenu, setWorkspaceNavContextMenu] = useState<WorkspaceNavContextMenuState | null>(null);
  const menuKey = fileActionMenu ? `file:${fileActionMenu.fileId}` : workspaceNavContextMenu ? `workspace:${workspaceNavContextMenu.workspaceId}` : contextMenu?.folderId && !contextMenu.createOnly ? `folder:${contextMenu.folderId}` : null;
  const [createDialog, setCreateDialog] = useState<WorkspaceCreateDialogState | null>(null);
  const [importPlace, setImportPlace] = useState<WorkspaceImportPlace | null>(null);
  const [deleteDialog, setDeleteDialog] = useState<WorkspaceDeleteDialogState | null>(null);
  const [pendingDeleteConfirmation, setPendingDeleteConfirmation] = useState<PendingDeleteConfirmation | null>(null);
  const [pendingDeleteSaving, setPendingDeleteSaving] = useState(false);
  const [templateGalleryOpen, setTemplateGalleryOpen] = useState(false);
  /** 共有教材の複製が元と違う場所・このPCだけの教材になったときの知らせ (教材の画面の「複製」と同じ部品)。 */
  const [createdNotice, setCreatedNotice] = useState<CreatedMaterialNotice | null>(null);
  const { confirmIncompleteCopy, notice: figureCopyNotice } = useFigureCompatibility("");
  const tEditor = useT("editor");
  // This window's editor tabs. Empty when the editor has never been opened here
  // or its last tab was closed, so there is nothing to go back to.
  // Only the editor page writes it, so it never changes while this page is shown.
  const editorTabsRecord = useSyncExternalStore(subscribeNever, editorOpenFileIdsSnapshot, serverEditorTabsRecord);
  const editorOpenFileIds = useMemo<ReadonlySet<string>>(() => new Set(readEditorOpenFileIds(editorTabsRecord) ?? []), [editorTabsRecord]);

  useEffect(() => {
    const file = getDesktopBridge()?.file;
    if (!file?.getPendingOpenDocument || !file.onOpenDocumentAvailable) return;
    let disposed = false;
    const openEditor = async () => {
      // Leave the request unacknowledged. The editor owns validation, saving and import.
      const pending = await file.getPendingOpenDocument!();
      if (pending && !disposed) navigateToAppRoute("/");
    };
    const check = () => { void openEditor().catch(() => {}); };
    const unsubscribe = file.onOpenDocumentAvailable(check);
    check();
    return () => { disposed = true; unsubscribe(); };
  }, []);
  const [viewPreference, setViewPreference] = useWorkspaceViewPreference();
  // Owned here (not inside use-inline-rename.ts) so applyOverview can read it
  // directly: it must re-apply any still-pending optimistic rename on top of
  // EVERY incoming overview, not just the rename hook's own success path --
  // in particular the storage watcher's debounced background reload (see the
  // storage-change effect below), which can land mid-flight and would
  // otherwise revert an in-flight rename's display name for a frame.
  const pendingRenamesRef = useRef<Map<string, string>>(new Map());
  const currentWorkspaceIdRef = useRef<string | null>(null);
  const overviewRequestRef = useRef(0);

  const applyOverview = useCallback((nextOverview: WorkspaceOverview, nextMessage?: string) => {
    currentWorkspaceIdRef.current = nextOverview.activeWorkspaceId;
    setOverview(applyPendingRenames(nextOverview, pendingRenamesRef.current));
    setEditingFolderId(null);
    setFolderNameDraft("");
    setFolderParentDraft("");
    setStatus("idle");
    setMessage(nextMessage ?? t("status.ready"));
  }, [t, setStatus]);

  const handleLedgerSchemaError = useCallback((
    result: WorkspaceOverviewResult,
  ): result is LedgerSchemaErrorResult => {
    if (!enterLedgerSchemaFailure(result, setLedgerFailure)) {
      return false;
    }
    setStatus("error");
    return true;
  }, [setStatus]);

  const loadOverview = useCallback(async (
    workspaceId?: string | null,
    nextMessage?: string,
    options?: { silent?: boolean },
  ) => {
    const request = ++overviewRequestRef.current;
    const requestedWorkspaceId = workspaceId ?? currentWorkspaceIdRef.current;
    if (workspaceId) currentWorkspaceIdRef.current = workspaceId;
    if (!options?.silent) {
      setStatus("loading");
      setMessage(t("status.loading"));
    }
    const result = await listWorkspaceOverviewWithTimeout(requestedWorkspaceId, t);
    if (request !== overviewRequestRef.current) return;
    if (handleLedgerSchemaError(result)) {
      return;
    }
    if (result.state === "ready") {
      setOverviewLoadFailed(false);
      applyOverview(result.overview, nextMessage);
      return;
    }
    setOverviewLoadFailed(result.state === "error");
    if (options?.silent) {
      return;
    }

    setStatus(result.state === "unavailable" ? "idle" : "error");
    setMessage(result.state === "unavailable"
      ? t("error.unavailable")
      : result.error);
  }, [applyOverview, handleLedgerSchemaError, t, setStatus]);

  const retryOverview = async () => {
    if (retryingOverview) return;
    setRetryingOverview(true);
    try {
      await getDesktopBridge()?.sharedCatalog?.refresh().catch(() => {});
      await loadOverview();
    } finally { setRetryingOverview(false); }
  };

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      const params = new URLSearchParams(window.location.search);
      const workspaceId = params.get("workspaceId");
      const folderId = params.get("folderId");
      if (folderId) setFolderFilter(folderId);
      void loadOverview(workspaceId);
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, [loadOverview]);

  useEffect(() => {
    // 別ウィンドウ / 別タブでの構造変更 (作成・改名・移動) は library/workspace
    // イベントで届く。desktop は fs.watch、web は BroadcastChannel。
    let timeoutId: number | null = null;
    const unsubscribe = getAppRuntime().library.onChange((event) => {
      const type = (event as { type?: unknown } | null)?.type;
      if (type !== "library" && type !== "workspace") {
        return;
      }
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
      timeoutId = window.setTimeout(() => {
        timeoutId = null;
        void loadOverview(undefined, undefined, { silent: true });
      }, 400);
    });
    return () => {
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
      unsubscribe();
    };
  }, [loadOverview]);

  useEffect(() => {
    const catalog = getDesktopBridge()?.sharedCatalog;
    if (!catalog) return;
    const visible = () => { void catalog.setVisible(document.visibilityState !== "hidden").catch(() => {}); };
    const refresh = () => { void catalog.refresh().catch(() => {}); };
    const unsubscribe = catalog.onChange(() => { void loadOverview(undefined, undefined, { silent: true }); });
    visible();
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", visible);
    return () => { unsubscribe(); void catalog.setVisible(false).catch(() => {}); window.removeEventListener("focus", refresh); window.removeEventListener("online", refresh); document.removeEventListener("visibilitychange", visible); };
  }, [loadOverview]);

  const activeWorkspace = useMemo(() => {
    return overview?.workspaces.find((workspace) => workspace.id === overview.activeWorkspaceId) ?? null;
  }, [overview]);
  const visibleWorkspaces = useMemo(() => overview?.workspaces ?? [], [overview]);

  const searchActive = listQuery.trim().length > 0;
  // 検索・コメント一覧・ブックマークが読む、全ワークスペースの読み取り専用スナップショット。
  // 検索欄に入った時点で読み始め、最初の 1 文字を打つときに待たせない。
  const profile = useCollaborationProfile();
  const commentIdentity = useMemo<CommentUserIdentity | null>(() => profile ? {
    userId: profile.actorId,
    // ID を持たない古いコメントは、書いた時点の表示名 / メールアドレス / ID で保存されている。
    // 名前を自分で決めたあとも、それより前に Google の名前で書いたものを自分のものと分かるようにする。
    authorNames: [profile.displayName, profile.providerDisplayName, profile.email, profile.actorId].filter((name): name is string => Boolean(name)),
  } : null, [profile]);
  const { latest: library, current: searchResult } = useWorkspaceLibrary(
    searchActive || searchFocused || panel !== "files" || commentIdentity !== null,
    overview,
  );
  const searchOverview = searchResult?.overview;
  const resultFiles = useMemo(() => (searchActive ? searchOverview?.files : overview?.files) ?? [], [searchActive, searchOverview, overview]);
  const resultFolders = useMemo(() => (searchActive ? searchOverview?.folders : overview?.folders) ?? [], [searchActive, searchOverview, overview]);
  const folders = useMemo(() => overview?.folders ?? [], [overview]);
  const files = useMemo(() => overview?.files ?? [], [overview]);
  const effectiveFolderFilter = folderFilter === ALL_FOLDERS ||
    folders.some((folder) => folder.id === folderFilter)
    ? folderFilter
    : ALL_FOLDERS;
  const selectedFolder = folders.find((folder) => folder.id === effectiveFolderFilter) ?? null;
  const emptyVariant: WorkspaceEmptyVariant = searchActive ? "search" : selectedFolder ? "folder" : "root";
  // 検索は題名 (ここでその場で絞る) と本文 (main の索引から届く) を同時に始め、届いたものから並べる。
  const bodySearch = useWorkspaceBodySearch(listQuery, { warm: searchFocused });
  const queryTerms = useMemo(() => searchTerms(listQuery), [listQuery]);
  // 題名の照合用の形は一覧が届いたときに 1 度だけ作る (打鍵のたびに数万件を正規化しない)。
  const titleKeys = useMemo(
    () => new Map((searchOverview?.files ?? []).map((file) => [file.fileId, toSearchKey(file.title)])),
    [searchOverview],
  );
  const titleMatchedFiles = useMemo(
    () => queryTerms.length > 0
      ? resultFiles.filter((file) => {
        const key = titleKeys.get(file.fileId) ?? toSearchKey(file.title);
        return queryTerms.every((term) => key.includes(term));
      })
      : [],
    [queryTerms, resultFiles, titleKeys],
  );
  /** 題名では一致せず、本文で一致した教材と、その一致箇所。 */
  const bodyMatches = useMemo(() => {
    const titleMatched = new Set(titleMatchedFiles.map((file) => file.fileId));
    return new Map([...bodySearch.hits].filter(([fileId]) => !titleMatched.has(fileId)));
  }, [bodySearch.hits, titleMatchedFiles]);
  const filteredFiles = useMemo(() => {
    if (queryTerms.length > 0) {
      return [...titleMatchedFiles, ...resultFiles.filter((file) => bodyMatches.has(file.fileId))];
    }
    return files.filter((file) =>
      effectiveFolderFilter === ALL_FOLDERS ? !file.folderId : file.folderId === effectiveFolderFilter,
    );
  }, [bodyMatches, effectiveFolderFilter, files, queryTerms, resultFiles, titleMatchedFiles]);
  const visibleFolders = useMemo(() => {
    if (queryTerms.length > 0) {
      return resultFolders.filter((folder) => matchesSearchTerms(folder.name, queryTerms));
    }
    return folders.filter((folder) =>
      effectiveFolderFilter === ALL_FOLDERS
        ? !folder.parentFolderId
        : folder.parentFolderId === effectiveFolderFilter,
    );
  }, [effectiveFolderFilter, folders, queryTerms, resultFolders]);
  const rootFolders = useMemo(() => folders.filter((folder) => !folder.parentFolderId), [folders]);
  const rootFiles = useMemo(() => files.filter((file) => !file.folderId), [files]);

  const bookmarks = useWorkspaceBookmarks();
  const bookmarkedKeys = useMemo(
    () => new Set<string>(bookmarks.map((item) => workspaceBookmarkKey(item.kind, item.id))),
    [bookmarks],
  );
  // ブックマークとコメントは全ワークスペースを横断する。スナップショットが届くまでは、開いている
  // ワークスペースだけで引き当てる。
  const panelSource = library ?? overview;
  const panelContext = useMemo<WorkspacePanelContext | null>(() => panelSource ? {
    workspaces: panelSource.workspaces,
    folders: panelSource.folders,
    files: panelSource.files,
    workspaceLabel: (workspace) => workspace.id === SHARED_ITEMS_WORKSPACE_ID ? tc("collaboration.sharedItems") : workspace.name,
  } : null, [panelSource, tc]);
  const comments = useWorkspaceComments({ files: library?.files ?? null, identity: commentIdentity, active: panel === "comments" });
  const commentEntries = useMemo(
    () => panelContext ? buildCommentEntries(comments.threadsByFile, panelContext, t) : [],
    [comments.threadsByFile, panelContext, t],
  );
  const mentionCount = countUnresolvedMentions(commentEntries);
  const bookmarkEntries = useMemo(
    () => panelContext ? buildBookmarkEntries(bookmarks, panelContext, t) : [],
    [bookmarks, panelContext, t],
  );
  const sidebarCollapsed = viewPreference.sidebarCollapsed;

  const currentFolderContextId = selectedFolder?.id ?? null;
  const folderPath = buildFolderPath(folders, currentFolderContextId);
  const workspaceName = activeWorkspace?.name ?? t("nav.workspace");
  const workspaceCount = overview?.workspaces.length ?? 0;
  const activeWorkspaceId = activeWorkspace?.id ?? null;
  useEffect(() => {
    if (!activeWorkspaceId || status === "loading" || currentWorkspaceIdRef.current !== activeWorkspaceId) return;
    const url = new URL(window.location.href);
    url.searchParams.set("workspaceId", activeWorkspaceId);
    if (selectedFolder) url.searchParams.set("folderId", selectedFolder.id);
    else url.searchParams.delete("folderId");
    window.history.replaceState(window.history.state, "", url);
    rememberWorkspaceReturnLocation({ workspaceId: activeWorkspaceId, folderId: selectedFolder?.id ?? null });
  }, [activeWorkspaceId, selectedFolder, status]);
  const renameItem = (target: WorkspaceInlineRenameTarget) => target.type === "workspace"
    ? visibleWorkspaces.find((item) => item.id === target.id)
    : target.type === "folder" ? folders.find((item) => item.id === target.id)
    : files.find((item) => item.fileId === target.id);
  const canEditItem = (item: { sharing?: import("@/lib/runtime/shared-catalog").LibrarySharingMetadata; sharingPending?: boolean } | null | undefined, capability: "rename" | "move" | "deleteDescendants" | "createChildren" | "deleteRootShare") => Boolean(item) && !item?.sharingPending && canMutateWorkspaceItem(item?.sharing, overview?.catalog, capability);
  const canDeleteItem = (item: WorkspaceFileSummary | WorkspaceFolderSummary | undefined) => {
    if (!item || item.sharingPending) return false;
    if (!item.sharing) return true;
    const parentFolderId = "fileId" in item ? item.folderId : item.parentFolderId;
    const parent = parentFolderId ? folders.find((folder) => folder.id === parentFolderId) : activeWorkspace;
    return canDeleteWorkspaceItem(item, parent, overview?.catalog);
  };
  const canCreateAt = (folderId: string | null) => folderId
    ? canEditItem(folders.find((item) => item.id === folderId), "createChildren")
    : activeWorkspaceId !== SHARED_ITEMS_WORKSPACE_ID && canEditItem(activeWorkspace, "createChildren");
  const inlineRename = useInlineRename({
    canRename: (target) => target.id !== SHARED_ITEMS_WORKSPACE_ID && canEditItem(renameItem(target), "rename"),
    isShared: (target) => Boolean(renameItem(target)?.sharing || renameItem(target)?.sharingPending),
    activeWorkspaceId,
    pendingRenamesRef,
    setOverview,
    applyOverview,
    handleLedgerSchemaError,
    setStatus,
    setMessage,
  });

  const selection = useWorkspaceSelection();
  const [pendingCreatedFileId, setPendingCreatedFileId] = useState<string | null>(null);

  // Unified row order for keyboard navigation and Shift-click range math.
  // WorkspaceItemList independently rebuilds the same array from the same
  // folders/files/sortKey/sortDirection inputs via the same deterministic
  // buildWorkspaceRows -- the .key order always matches
  // even though the array instances differ, so there is no need to thread
  // this array down as a prop.
  // 本文まで探すと数万件が一致しうる。検索結果は先頭から一定数だけ描き、続きは「さらに表示」で足す
  // (届くたびに全件を並べ替えて描き直すと、その間画面が止まる)。検索語を変えたら先頭からに戻す。
  const [searchShown, setSearchShown] = useState({ query: "", count: SEARCH_RESULT_PAGE_SIZE });
  const searchLimit = searchShown.query === listQuery.trim() ? searchShown.count : SEARCH_RESULT_PAGE_SIZE;
  const selectionRows = useMemo(
    () => buildWorkspaceRows({
      folders: visibleFolders,
      files: filteredFiles,
      sortKey: viewPreference.sortKey,
      sortDirection: viewPreference.sortDirection,
      t,
      bodyMatches,
      ...(searchActive ? { limit: searchLimit } : {}),
    }),
    [visibleFolders, filteredFiles, viewPreference.sortKey, viewPreference.sortDirection, t, bodyMatches, searchActive, searchLimit],
  );
  const hiddenSearchResults = visibleFolders.length + filteredFiles.length - selectionRows.length;
  const shownFolders = useMemo(
    () => (searchActive ? selectionRows.flatMap((row) => (row.kind === "folder" ? [row.folder] : [])) : visibleFolders),
    [searchActive, selectionRows, visibleFolders],
  );
  const shownFiles = useMemo(
    () => (searchActive ? selectionRows.flatMap((row) => (row.kind === "file" ? [row.file] : [])) : filteredFiles),
    [filteredFiles, searchActive, selectionRows],
  );
  // 「場所」(ワークスペース / フォルダの道筋) は、描く行の分だけ先に組んでおく (行ごとに全フォルダをたどらない)。
  const resolveLocation = useMemo(() => createSearchLocationResolver(resultFolders, visibleWorkspaces), [resultFolders, visibleWorkspaces]);
  const searchLocations = useMemo(
    () => new Map(searchActive ? selectionRows.map((row) => [row.key, resolveLocation(row)]) : []),
    [resolveLocation, searchActive, selectionRows],
  );
  const searchLocationLabel = useCallback(
    (row: WorkspaceRow) => searchLocations.get(row.key) ?? resolveLocation(row),
    [resolveLocation, searchLocations],
  );
  const showMoreSearchResults = useCallback(() => {
    setSearchShown({ query: listQuery.trim(), count: searchLimit + SEARCH_RESULT_PAGE_SIZE });
  }, [listQuery, searchLimit]);

  // Prune (not clear) whenever the overview refreshes: an unrelated
  // rename/background sync must not blow away what the user had selected,
  // but a key pointing at a since-deleted file/folder must never remain
  // actionable.
  useEffect(() => {
    if (!overview) {
      return;
    }
    const existingKeys = new Set<string>([
      ...resultFiles.map((file) => `file:${file.fileId}`),
      ...resultFolders.map((folder) => `folder:${folder.id}`),
    ]);
    selection.pruneToKeys(existingKeys);
    // selection.pruneToKeys is a stable useCallback identity; the containing
    // `selection` object is a fresh literal every render (see
    // use-workspace-selection.ts), so depending on it directly would rerun
    // this effect -- and clear/prune the selection -- on every render
    // instead of only when the overview actually changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overview, searchOverview, searchActive, selection.pruneToKeys]);

  // A folder navigation, a search query change, or switching the active
  // workspace all change the visible row set outright, so the selection is
  // cleared rather than pruned.
  useEffect(() => {
    selection.clearSelection();
    // selection.clearSelection is a stable useCallback identity; only the
    // three inputs below should retrigger this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveFolderFilter, searchQuery, activeWorkspaceId]);

  const selectCreatedOnly = selection.selectOnly;
  useEffect(() => {
    if (!pendingCreatedFileId || listQuery) return;
    // Wait until navigation/pruning effects and the new list DOM have settled.
    const frame = requestAnimationFrame(() => {
      const key = `file:${pendingCreatedFileId}`;
      const row = Array.from(document.querySelectorAll<HTMLElement>("[data-item-key]")).find(item => item.dataset.itemKey === key);
      if (!row) return;
      selectCreatedOnly(key);
      row.scrollIntoView({ block: "nearest" });
      row.focus({ preventScroll: true });
      setPendingCreatedFileId(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingCreatedFileId, overview, folderFilter, listQuery, selectCreatedOnly]);

  // 消す確かめを閉じたあとも、一覧のキー操作を続けられるようにする。行が残っていれば、ModalFrame が開く前の
  // 焦点 (行か「…」) へ戻す。消した行は戻り先にならず焦点が body に落ちるので、消した行のあった位置の行へ移す。
  const deleteFocusIndexRef = useRef<number | null>(null);
  const setFocusedRowKey = selection.setFocusedKey;
  useEffect(() => {
    if (pendingDeleteConfirmation) {
      const keys = pendingDeleteConfirmation.kind === "folder" ? [`folder:${pendingDeleteConfirmation.folder.id}`]
        : pendingDeleteConfirmation.kind === "file" ? [`file:${pendingDeleteConfirmation.file.fileId}`]
          : pendingDeleteConfirmation.keys;
      const indexes = keys.map((key) => selectionRows.findIndex((row) => row.key === key)).filter((index) => index >= 0);
      deleteFocusIndexRef.current = indexes.length > 0 ? Math.min(...indexes) : null;
      return;
    }
    const index = deleteFocusIndexRef.current;
    deleteFocusIndexRef.current = null;
    if (index === null || (document.activeElement && document.activeElement !== document.body)) return;
    const key = selectionRows[Math.min(index, selectionRows.length - 1)]?.key;
    const row = key ? Array.from(document.querySelectorAll<HTMLElement>("[data-item-key]")).find(item => item.dataset.itemKey === key) : undefined;
    if (!key || !row) return;
    setFocusedRowKey(key);
    row.focus({ preventScroll: true });
    // 確かめを開いたときと閉じたときだけ見る。閉じたときの行の並びは、消したあとの一覧になっている。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingDeleteConfirmation]);

  useEffect(() => {
    if (!contextMenu) {
      return;
    }

    const closeMenu = () => setContextMenu(null);
    const closeMenuOnScroll = closeOnScrollOutsideMenu(closeMenu);
    const closeMenuOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeMenu();
      }
    };

    window.addEventListener("click", closeMenu);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("scroll", closeMenuOnScroll, true);
    window.addEventListener("keydown", closeMenuOnEscape);
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("scroll", closeMenuOnScroll, true);
      window.removeEventListener("keydown", closeMenuOnEscape);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!fileActionMenu) {
      return;
    }

    const closeMenu = () => setFileActionMenu(null);
    const closeMenuOnScroll = closeOnScrollOutsideMenu(closeMenu);
    const closeMenuOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeMenu();
      }
    };

    window.addEventListener("click", closeMenu);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("scroll", closeMenuOnScroll, true);
    window.addEventListener("keydown", closeMenuOnEscape);
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("scroll", closeMenuOnScroll, true);
      window.removeEventListener("keydown", closeMenuOnEscape);
    };
  }, [fileActionMenu]);

  useEffect(() => {
    if (!workspaceNavContextMenu) {
      return;
    }

    const closeMenu = () => setWorkspaceNavContextMenu(null);
    const closeMenuOnScroll = closeOnScrollOutsideMenu(closeMenu);
    const closeMenuOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeMenu();
      }
    };

    window.addEventListener("click", closeMenu);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("scroll", closeMenuOnScroll, true);
    window.addEventListener("keydown", closeMenuOnEscape);
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("scroll", closeMenuOnScroll, true);
      window.removeEventListener("keydown", closeMenuOnEscape);
    };
  }, [workspaceNavContextMenu]);

  useEffect(() => {
    if (status !== "saved") {
      return;
    }
    const timeoutId = window.setTimeout(() => setStatus("idle"), 2600);
    return () => window.clearTimeout(timeoutId);
  }, [status, message, setStatus]);

  const runWorkspaceAction = async (
    action: () => Promise<Awaited<ReturnType<typeof listWorkspaceOverview>>>,
    nextMessage: string,
  ) => {
    setStatus("saving");
    setMessage(t("status.saving"));
    const result = await action();
    if (handleLedgerSchemaError(result)) {
      return false;
    }
    if (result.state === "ready") {
      applyOverview(result.overview, nextMessage);
      setStatus("saved");
      return true;
    }

    setStatus("error");
    setMessage(result.state === "unavailable"
      ? t("error.changeFailed")
      : result.error);
    return false;
  };

  const openContextMenu = async (
    event: ReactMouseEvent,
    folderId: string | null,
    options?: { allowInteractiveTarget?: boolean },
  ) => {
    if (!options?.allowInteractiveTarget && isInteractiveContextTarget(event.target)) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const resultFolder = resultFolders.find(folder => folder.id === folderId);
    if (resultFolder && resultFolder.workspaceId !== activeWorkspaceId) {
      setSearchQuery(""); setFolderFilter(resultFolder.parentFolderId ?? ALL_FOLDERS);
      await loadOverview(resultFolder.workspaceId);
    }
    const x = event.type === "click" ? rect.right - 224 : event.clientX;
    const y = event.type === "click" ? rect.bottom + 6 : event.clientY;
    const maxX = Math.max(12, window.innerWidth - 248);
    const maxY = Math.max(12, window.innerHeight - 280);
    setWorkspaceNavContextMenu(null);
    setFileActionMenu(null);
    setContextMenu({
      x: Math.min(Math.max(x, 12), maxX),
      y: Math.min(Math.max(y, 12), maxY),
      folderId,
    });
  };

  const openCreateMenuFromButton = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setFileActionMenu(null);
    const rect = event.currentTarget.getBoundingClientRect();
    setContextMenu({
      x: Math.min(Math.max(rect.left, 12), Math.max(12, window.innerWidth - 248)),
      y: Math.min(rect.bottom + 6, Math.max(12, window.innerHeight - 156)),
      folderId: currentFolderContextId,
      createOnly: true,
    });
  };

  const openFileActionMenu = async (event: ReactMouseEvent, file: WorkspaceFileSummary) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu(null);
    setWorkspaceNavContextMenu(null);
    const rect = event.currentTarget.getBoundingClientRect();
    // 右クリックで開いたときは押した所に、「…」で開いたときはボタンの下に出す。
    const pointer = event.type === "contextmenu" ? { x: event.clientX, y: event.clientY } : null;
    if (file.workspaceId !== activeWorkspaceId) {
      setSearchQuery(""); setFolderFilter(file.folderId ?? ALL_FOLDERS);
      await loadOverview(file.workspaceId);
    }
    const menuWidth = 224;
    const maxX = Math.max(12, window.innerWidth - menuWidth - 12);
    const maxY = Math.max(12, window.innerHeight - 212);
    setFileActionMenu(pointer ? { ...pointer, fileId: file.fileId } : {
      x: Math.min(Math.max(rect.right - menuWidth, 12), maxX),
      y: Math.min(rect.bottom + 6, maxY),
      fileId: file.fileId,
    });
  };

  const openCreateDialog = (kind: WorkspaceCreateKind, folderId: string | null) => {
    if (kind !== "workspace" && !canCreateAt(folderId)) return;
    setContextMenu(null);
    setFileActionMenu(null);
    setWorkspaceNavContextMenu(null);
    setCreateDialog({
      kind,
      folderId,
      name: kind === "folder" ? t("newFolder") : kind === "workspace" ? t("newWorkspace") : t("untitledMaterial"),
    });
  };

  const showError = (error: string) => {
    setStatus("error");
    setMessage(error);
  };
  const openImport = (folderId: string | null, kind?: string) => {
    if (!activeWorkspace) return;
    if (!canCreateAt(folderId)) {
      showError(t("error.creationNotAllowed"));
      return;
    }
    setContextMenu(null);
    setFileActionMenu(null);
    setWorkspaceNavContextMenu(null);
    const folder = folders.find((item) => item.id === folderId);
    setImportPlace({ workspaceId: activeWorkspace.id, folderId, name: folder ? resolveFolderDisplayName(folder) : activeWorkspace.name, kind });
  };

  const openFolder = (folderId: string) => {
    const folder = resultFolders.find(item => item.id === folderId);
    setFolderFilter(folderId); setSearchQuery("");
    if (folder && folder.workspaceId !== activeWorkspaceId) void loadOverview(folder.workspaceId);
  };
  const openFile = (fileId: string) => {
    navigateToAppRoute("/", { fileId });
  };
  const openComment = (entry: WorkspaceCommentEntry) => {
    navigateToAppRoute("/", { fileId: entry.fileId, commentThreadId: entry.threadId });
  };
  const openBookmark = (entry: WorkspaceBookmarkEntry) => {
    if (entry.kind === "file") {
      openFile(entry.id);
      return;
    }
    // フォルダは、その場所 (別のワークスペースでも) の一覧へ移り、サイドバーのツリーもそこまで開く。
    const ancestors = buildFolderPath((panelContext?.folders ?? []).filter((folder) => folder.workspaceId === entry.workspaceId), entry.parentFolderId);
    setPanel("files");
    setSearchQuery("");
    setFolderFilter(entry.id);
    setExpandedFolderIds(new Set(ancestors.map((folder) => folder.id)));
    setWorkspaceTreeExpanded(true);
    if (entry.workspaceId !== activeWorkspaceId) void loadOverview(entry.workspaceId);
  };
  const toggleBookmark = (kind: WorkspaceBookmarkKind, id: string) => toggleWorkspaceBookmark(kind, id);

  const useTemplateInWorkspace = useCallback(async (template: TemplateItem) => {
    try {
      const target = selectedFolder ?? activeWorkspace;
      const canCreate = Boolean(activeWorkspace && target && !target.sharingPending)
        && (Boolean(selectedFolder) || activeWorkspace?.id !== SHARED_ITEMS_WORKSPACE_ID)
        && canMutateWorkspaceItem(target?.sharing, overview?.catalog, "createChildren");
      const record = await createTemplateAtDestination(template, {
        workspaceId: activeWorkspace?.id ?? "", folderId: currentFolderContextId, canCreate,
      });
      navigateToAppRoute("/", { fileId: record.metadata.fileId });
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error && error.message.includes("FORBIDDEN") ? t("error.creationNotAllowed") : error instanceof Error ? error.message : t("error.createFromTemplateFailed"));
    }
  }, [t, activeWorkspace, selectedFolder, currentFolderContextId, overview, setStatus]);

  const submitCreateDialog = async (event: FormEvent, openAfterCreate: boolean) => {
    event.preventDefault();
    if (!createDialog) {
      return;
    }

    const dialog = createDialog;
    if (dialog.kind === "workspace") {
      const created = await runWorkspaceAction(
        () => createWorkspace(dialog.name),
        t("status.workspaceCreated"),
      );
      if (created) {
        setCreateDialog(null);
        setFolderFilter(ALL_FOLDERS);
      }
      return;
    }

    if (!activeWorkspace) {
      return;
    }

    if (!canCreateAt(dialog.folderId)) return;
    if (status === "saving") return;
    let createdFileId: string | undefined;
    const created = await runWorkspaceAction(
      async () => {
        if (dialog.kind === "folder") return createFolder(activeWorkspace.id, dialog.name, dialog.folderId);
        const result = await createDocumentInWorkspace(activeWorkspace.id, dialog.folderId, dialog.name);
        createdFileId = result.createdFileId;
        return result;
      },
      dialog.kind === "folder" ? t("status.folderCreated") : t("status.materialCreated"),
    );
    if (created) {
      setCreateDialog(null);
      if (dialog.kind === "document" && createdFileId) {
        if (openAfterCreate) {
          openFile(createdFileId);
        } else {
          setPanel("files");
          setSearchQuery("");
          setFolderFilter(dialog.folderId ?? ALL_FOLDERS);
          setPendingCreatedFileId(createdFileId);
        }
      }
    }
  };

  const openWorkspaceNavContextMenu = (event: ReactMouseEvent, workspaceId: string) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu(null);
    setFileActionMenu(null);
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.type === "click" ? rect.right - 224 : event.clientX;
    const y = event.type === "click" ? rect.bottom + 6 : event.clientY;
    setWorkspaceNavContextMenu({
      x: Math.min(Math.max(x, 12), Math.max(12, window.innerWidth - 224)),
      y: Math.min(Math.max(y, 12), Math.max(12, window.innerHeight - 248)),
      workspaceId,
    });
  };

  const startEditingFolder = (folder: WorkspaceFolderSummary) => {
    if (!canEditItem(folder, "rename")) return;
    setEditingFolderId(folder.id);
    setFolderNameDraft(folder.name);
    setFolderParentDraft(folder.parentFolderId ?? "");
  };

  const saveFolder = async (folder: WorkspaceFolderSummary) => {
    if (!canEditItem(folder, "rename")) return;
    if (!activeWorkspace) {
      return;
    }

    await runWorkspaceAction(
      () => updateFolder(activeWorkspace.id, folder.id, {
        name: folderNameDraft,
        parentFolderId: folderParentDraft || null,
      }),
      t("status.folderUpdated"),
    );
  };

  const removeFolder = (folder: WorkspaceFolderSummary) => {
    if (!canDeleteItem(folder)) return;
    const key = `folder:${folder.id}`;
    // If this folder is part of a broader multi-selection, "削除" deletes
    // the whole selection behind one count-based confirmation instead of
    // just this one folder.
    if (selection.selectedKeys.size > 1 && selection.selectedKeys.has(key)) {
      deleteSelection(selection.selectedKeys);
      return;
    }

    if (!activeWorkspace) {
      return;
    }

    setPendingDeleteConfirmation({ kind: "folder", folder });
  };

  const performRemoveFolder = async (folder: WorkspaceFolderSummary) => {
    if (!canDeleteItem(folders.find((current) => current.id === folder.id))) return;
    if (!activeWorkspace) {
      return;
    }
    const deleted = await runWorkspaceAction(
      () => deleteFolder(activeWorkspace.id, folder.id),
      t("status.folderDeleted"),
    );
    if (deleted && folderFilter === folder.id) {
      setFolderFilter(ALL_FOLDERS);
    }
  };

  const moveFolder = async (folderId: string, parentFolderId: string | null) => {
    if (!activeWorkspace) {
      return;
    }
    const folder = folders.find((item) => item.id === folderId);
    if (!canEditItem(folder, "move") || !canCreateAt(parentFolderId)) return;
    if (!folder || folder.parentFolderId === parentFolderId || folder.id === parentFolderId) {
      return;
    }

    await runWorkspaceAction(
      () => updateFolder(activeWorkspace.id, folder.id, { parentFolderId }),
      t("status.folderMoved"),
    );
  };

  const moveFile = async (file: WorkspaceFileSummary, folderId: string) => {
    if (!canEditItem(file, "move")) return;
    if (!activeWorkspace) {
      return;
    }

    setSavingFileId(file.fileId);
    setStatus("saving");
    setMessage(t("status.movingMaterial"));
    const result = await moveFileToFolder(activeWorkspace.id, file.fileId, folderId || null);
    setSavingFileId(null);
    if (handleLedgerSchemaError(result)) {
      return;
    }
    if (result.state === "ready") {
      applyOverview(result.overview, t("status.materialMoved"));
      setStatus("saved");
      return;
    }

    setStatus("error");
    setMessage(result.state === "unavailable"
      ? t("error.moveMaterialFailed")
      : result.error);
  };

  const moveFileToWorkspaceTarget = async (
    file: WorkspaceFileSummary,
    targetWorkspaceId: string,
    folderId: string | null = null,
    nextMessage = t("status.locationUpdated"),
  ) => {
    if (!canEditItem(file, "move")) return;
    const targetWorkspace = overview?.workspaces.find((workspace) => workspace.id === targetWorkspaceId) ?? null;
    if (!targetWorkspace) {
      setStatus("error");
      setMessage(t("error.targetWorkspaceMissing"));
      return;
    }

    setSavingFileId(file.fileId);
    setStatus("saving");
    setMessage(t("status.updatingLocation"));
    const result = await moveFileToWorkspace(file.fileId, targetWorkspace.id, folderId);
    setSavingFileId(null);
    if (handleLedgerSchemaError(result)) {
      return;
    }
    if (result.state === "ready") {
      applyOverview(result.overview, nextMessage);
      setStatus("saved");
      return;
    }

    setStatus("error");
    setMessage(result.state === "unavailable"
      ? t("error.updateLocationFailed")
      : result.error);
  };

  const openDeleteWorkspaceDialog = async (workspace: WorkspaceSummary) => {
    if (workspace.id === SHARED_ITEMS_WORKSPACE_ID || !canEditItem(workspace, "deleteRootShare")) return;
    setWorkspaceNavContextMenu(null);
    const result = await listWorkspaceOverview(workspace.id);
    if (handleLedgerSchemaError(result)) {
      return;
    }
    if (result.state !== "ready") {
      setStatus("error");
      setMessage(result.state === "unavailable"
        ? t("error.inspectWorkspaceFailed")
        : result.error);
      return;
    }
    setDeleteDialog({
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      fileCount: result.overview.files.length,
      folderCount: result.overview.folders.length,
    });
  };

  const confirmDeleteWorkspace = async () => {
    if (!deleteDialog) {
      return;
    }
    if (!canEditItem(visibleWorkspaces.find((item) => item.id === deleteDialog.workspaceId), "deleteRootShare")) return;
    const deleted = await runWorkspaceAction(
      () => deleteWorkspaceInRepository(deleteDialog.workspaceId),
      t("status.workspaceDeleted"),
    );
    if (deleted) {
      setDeleteDialog(null);
      setFolderFilter(ALL_FOLDERS);
    }
  };

  const removeFile = (file: WorkspaceFileSummary) => {
    if (!canDeleteItem(file)) return;
    setFileActionMenu(null);
    const key = `file:${file.fileId}`;
    // If this file is part of a broader multi-selection, "削除" deletes the
    // whole selection behind one count-based confirmation instead of just
    // this one file.
    if (selection.selectedKeys.size > 1 && selection.selectedKeys.has(key)) {
      deleteSelection(selection.selectedKeys);
      return;
    }

    if (!activeWorkspace) {
      return;
    }

    setPendingDeleteConfirmation({ kind: "file", file });
  };

  const performRemoveFile = async (file: WorkspaceFileSummary) => {
    if (!canDeleteItem(files.find((current) => current.fileId === file.fileId))) return;
    if (!activeWorkspace) {
      return;
    }
    setSavingFileId(file.fileId);
    await runWorkspaceAction(
      () => deleteDocumentInWorkspace(activeWorkspace.id, file.fileId),
      t("status.materialDeleted"),
    );
    setSavingFileId(null);
  };

  const workspaceLabel = (workspace: WorkspaceSummary) => workspace.id === SHARED_ITEMS_WORKSPACE_ID ? tc("collaboration.sharedItems") : workspace.name;
  /** 「移動」の行き先。選んだものの1つでも動かせる所だけを、ドラッグと同じ決まりで出す。 */
  const moveTargetsFor = (subjects: WorkspaceDragItem[]): WorkspaceMoveTarget[] => activeWorkspace
    ? workspaceMoveTargets({ activeWorkspace, workspaces: overview?.workspaces ?? [], folders, workspaceLabel })
      .filter((candidate) => subjects.some((item) => dragDrop.canDrop(item, candidate.target)))
    : [];
  const itemName = (item: WorkspaceDragItem) => {
    if (item.type === "file") {
      const file = files.find((candidate) => candidate.fileId === item.fileId);
      return file ? resolveFileDisplayName(file, t) : "";
    }
    const folder = folders.find((candidate) => candidate.id === item.folderId);
    return folder ? resolveFolderDisplayName(folder) : "";
  };

  /**
   * メニューの「移動」。ドラッグと同じ呼び出しで1つずつ動かし、動かせたものを「元のフォルダに戻す」で戻せるようにする。
   * 途中で失敗したら、そこで止めて理由を出す (それまでに動いたものは戻せる)。
   */
  const moveByMenu = async (subjects: WorkspaceDragItem[], destination: WorkspaceMoveTarget) => {
    setFileActionMenu(null);
    setContextMenu(null);
    if (!activeWorkspace) return;
    const workspaceId = activeWorkspace.id;
    const target = destination.target;
    const movable = subjects.filter((item) => dragDrop.canDrop(item, target));
    const origins = movable.map((item) => workspaceItemOrigin(item, files, folders)).filter((origin): origin is WorkspaceItemOrigin => origin !== null);
    if (origins.length === 0) return;
    const doneMessage = origins.length === 1
      ? t("status.movedTo", { name: itemName(movable[0]), place: destination.label })
      : t("status.movedManyTo", { count: origins.length, place: destination.label });
    setStatus("saving");
    setMessage(t("status.movingItems"));
    const { moved, last } = await moveWorkspaceItems(origins, target, workspaceId, MOVE_PORTS);
    if (last && handleLedgerSchemaError(last)) return;
    if (last?.state === "ready") {
      applyOverview(last.overview, doneMessage);
    } else {
      setStatus("error");
      setMessage(last?.state === "error" ? last.error : t("error.moveSelectionFailed"));
    }
    if (moved.length > 0) {
      setUndoableMove({ message: doneMessage, undo: () => void moveBack(moved, target, workspaceId) });
    }
  };

  /** 「元のフォルダに戻す」。動かした順と逆に、元のワークスペースのフォルダへ戻す。 */
  const moveBack = (moved: WorkspaceItemOrigin[], target: WorkspaceMoveTarget["target"], workspaceId: string) => {
    setUndoableMove(null);
    return runWorkspaceAction(async () => (await moveWorkspaceItemsBack(moved, target, MOVE_PORTS)) ?? listWorkspaceOverview(workspaceId), t("status.movedBack"));
  };

  /**
   * メニューの「複製」。教材の画面の「複製」と同じ保存先の処理を通すので、共有教材の写しは、元の場所に作れるなら
   * 元の隣に、作れなければこのPCだけの教材になり、そのときは作った場所を同じダイアログで知らせる (#250)。
   * 読み取りだけで開く教材 (図を描けない教材など) は、教材の画面と同じく、写しが欠けることを確かめてから作る。
   */
  const duplicateFiles = async (sources: WorkspaceFileSummary[]) => {
    setFileActionMenu(null);
    setContextMenu(null);
    if (!activeWorkspace || sources.length === 0) return;
    const workspaceId = activeWorkspace.id;
    const wanted: WorkspaceFileSummary[] = [];
    for (const source of sources) {
      const loaded = await loadDocumentByFileIdWithRecovery(source.fileId).catch(() => null);
      if (loaded?.ok && loaded.readOnlyReason && !(await confirmIncompleteCopy())) continue;
      wanted.push(source);
    }
    if (wanted.length === 0) return;
    setStatus("saving");
    setMessage(t("status.duplicatingMaterial"));
    let count = 0;
    let failure: string | null = null;
    let notice: CreatedMaterialNotice | null = null;
    for (const source of wanted) {
      try {
        const record = await duplicateDocument(source.fileId);
        count += 1;
        const origin = duplicateNoticeOrigin(source, record.metadata);
        if (origin && !notice) notice = await loadCreatedMaterialNotice(record.metadata, { kind: "duplicate", origin });
      } catch (error) {
        failure = duplicateFailureMessage(error, tEditor);
        break;
      }
    }
    const result = await listWorkspaceOverview(workspaceId);
    if (handleLedgerSchemaError(result)) return;
    if (result.state === "ready") applyOverview(result.overview);
    if (failure) {
      setStatus("error");
      setMessage(failure);
    } else if (count > 0) {
      setStatus("saved");
      setMessage(count === 1 ? t("status.duplicatedMaterial") : t("status.duplicatedMaterials", { count }));
    }
    if (notice) setCreatedNotice(notice);
  };
  const filesOf = (subjects: WorkspaceDragItem[]) => subjects.flatMap((item) => {
    const file = item.type === "file" ? files.find((candidate) => candidate.fileId === item.fileId) : undefined;
    return file ? [file] : [];
  });
  /** 開いているメニュー (教材の「…」か、フォルダのメニュー) の操作が及ぶ項目。 */
  const menuSubjectsNow = (): WorkspaceDragItem[] => {
    if (fileActionMenu) return menuSubjects({ type: "file", fileId: fileActionMenu.fileId }, selection.selectedKeys);
    if (contextMenu?.folderId && !contextMenu.createOnly) return menuSubjects({ type: "folder", folderId: contextMenu.folderId }, selection.selectedKeys);
    return [];
  };
  const duplicateFromMenu = () => { void duplicateFiles(filesOf(menuSubjectsNow())); };
  const moveFromMenu = (destination: WorkspaceMoveTarget) => { void moveByMenu(menuSubjectsNow(), destination); };

  const addFileToTemplate = async (file: WorkspaceFileSummary) => {
    setFileActionMenu(null);
    setSavingFileId(file.fileId);
    setStatus("saving");
    setMessage(t("status.addingTemplate"));
    try {
      const document = await loadWorkspacePreviewDocument(file.fileId);
      if (!document) {
        throw new Error(t("error.loadMaterialFailed"));
      }
      const templateName = file.title || resolveDocumentTitle(document, t("untitledTemplate"));
      await getAppRuntime().templates.createTemplate({
        workspaceId: file.workspaceId,
        name: templateName,
        document: {
          ...document,
          metadata: {
            ...document.metadata,
            title: resolveDocumentTitle(document, templateName),
          },
        },
      });
      setStatus("saved");
      setMessage(t("status.templateAdded"));
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : t("error.addTemplateFailed"));
    } finally {
      setSavingFileId(null);
    }
  };

  // Plain functions (not useCallback), matching every other handler in this
  // component (removeFile, moveFile, saveFolder, ...): none of these need a
  // stable identity across renders for correctness, they're only ever
  // invoked from an event. useWorkspaceSelection's returned object is also
  // a fresh literal every render, so wrapping callbacks that read its
  // fields in useCallback fights the React Compiler's memoization-
  // preservation check for no actual benefit.
  const openItemByKey = (key: string) => {
    if (key.startsWith("file:")) {
      openFile(key.slice("file:".length));
      return;
    }
    if (key.startsWith("folder:")) {
      openFolder(key.slice("folder:".length));
    }
  };

  const canRenameKey = (key: string) => {
    if (key.startsWith("file:")) {
      const fileId = key.slice("file:".length);
      return canEditItem(files.find((file) => file.fileId === fileId), "rename");
    }
    if (key.startsWith("folder:")) {
      const folderId = key.slice("folder:".length);
      return canEditItem(folders.find((folder) => folder.id === folderId), "rename");
    }
    return false;
  };

  /**
   * 名前の入力欄は、一覧の行か、開いているフォルダの見出しに出る。どちらにも出ていない物
   * (左のツリーで選んだ物など) は、入っている場所を開いてから始める。
   */
  const startRename = (target: WorkspaceInlineRenameTarget, name: string, parentFolderId: string | null) => {
    const key = `${target.type}:${target.id}`;
    const shown = panel === "files"
      && (selectionRows.some((row) => row.key === key) || (!searchActive && key === `folder:${currentFolderContextId}`));
    if (!shown) {
      setPanel("files");
      setSearchQuery("");
      setFolderFilter(parentFolderId ?? ALL_FOLDERS);
    }
    inlineRename.start(target, name);
  };

  const startRenameByKey = (key: string) => {
    if (key.startsWith("file:")) {
      const fileId = key.slice("file:".length);
      const file = files.find((candidate) => candidate.fileId === fileId);
      if (file) {
        inlineRename.start({ type: "file", id: file.fileId }, resolveFileDisplayName(file, t));
      }
      return;
    }
    if (key.startsWith("folder:")) {
      const folderId = key.slice("folder:".length);
      const folder = folders.find((candidate) => candidate.id === folderId);
      if (folder) {
        inlineRename.start({ type: "folder", id: folder.id }, resolveFolderDisplayName(folder));
      }
    }
  };

  // Deletes an entire multi-selection behind ONE confirmation stating the
  // count -- used by the keyboard Delete/Backspace path, and by
  // removeFile/removeFolder above when the target item is part of a >1
  // selection. Sequences the repository calls and applies only the last
  // resulting overview, mirroring moveSelection below.
  const canMutateDragItem = (item: WorkspaceDragItem, capability: "move" | "deleteDescendants") => {
    const record = item.type === "file" ? files.find((candidate) => candidate.fileId === item.fileId)
      : folders.find((candidate) => candidate.id === item.folderId);
    return capability === "deleteDescendants" ? canDeleteItem(record) : canEditItem(record, capability);
  };
  const deleteSelection = (keys: ReadonlySet<string>) => {
    if (!activeWorkspace || keys.size === 0) {
      return;
    }
    const items = Array.from(keys)
      .map((key) => parseWorkspaceItemKey(key))
      .filter((item): item is WorkspaceDragItem => item !== null);
    if (items.length === 0 || !items.every((item) => canMutateDragItem(item, "deleteDescendants"))) {
      return;
    }

    setPendingDeleteConfirmation({
      kind: "selection",
      keys: Array.from(keys).filter((key) => parseWorkspaceItemKey(key) !== null),
    });
  };

  const performDeleteSelection = async (keys: readonly string[]) => {
    if (!activeWorkspace || keys.length === 0) {
      return;
    }
    const items = keys
      .map((key) => parseWorkspaceItemKey(key))
      .filter((item): item is WorkspaceDragItem => item !== null);
    if (items.length === 0) {
      return;
    }

    setStatus("saving");
    setMessage(t("status.deleting"));
    let lastResult: WorkspaceOverviewResult | null = null;
    for (const item of items) {
      const selectedFolders = new Set(items.flatMap(candidate => candidate.type === "folder" ? [candidate.folderId] : []));
      let parent = item.type === "folder" ? folders.find(f => f.id === item.folderId)?.parentFolderId : files.find(f => f.fileId === item.fileId)?.folderId;
      const seen = new Set<string>();
      let covered = false;
      while (parent && !seen.has(parent)) {
        if (selectedFolders.has(parent)) { covered = true; break; }
        seen.add(parent);
        parent = folders.find(f => f.id === parent)?.parentFolderId;
      }
      if (covered) continue;
      if (!canMutateDragItem(item, "deleteDescendants")) return;
      lastResult = item.type === "file"
        ? await deleteDocumentInWorkspace(activeWorkspace.id, item.fileId)
        : await deleteFolder(activeWorkspace.id, item.folderId);
      if (lastResult.state !== "ready") {
        break;
      }
    }

    if (lastResult && handleLedgerSchemaError(lastResult)) {
      return;
    }

    if (lastResult?.state === "ready") {
      applyOverview(lastResult.overview, t("status.selectionDeleted"));
      setStatus("saved");
      selection.clearSelection();
      return;
    }

    setStatus("error");
    setMessage(lastResult?.state === "error"
      ? lastResult.error
      : t("error.deleteSelectionFailed"));
  };

  const confirmPendingDelete = async () => {
    if (!pendingDeleteConfirmation || pendingDeleteSaving) {
      return;
    }

    setPendingDeleteSaving(true);
    try {
      if (pendingDeleteConfirmation.kind === "folder") {
        await performRemoveFolder(pendingDeleteConfirmation.folder);
      } else if (pendingDeleteConfirmation.kind === "file") {
        await performRemoveFile(pendingDeleteConfirmation.file);
      } else {
        await performDeleteSelection(pendingDeleteConfirmation.keys);
      }
    } finally {
      setPendingDeleteConfirmation(null);
      setPendingDeleteSaving(false);
    }
  };

  const handleKeyboardDeleteSelection = () => {
    if (selection.selectedKeys.size > 0) {
      void deleteSelection(selection.selectedKeys);
      return;
    }
    if (selection.focusedKey) {
      void deleteSelection(new Set([selection.focusedKey]));
    }
  };

  // Moves every item in a multi-selection to `target` in one drag: sequences
  // the repository calls one at a time (each returns a fresh overview) and
  // applies only the LAST resulting overview, rather than re-rendering once
  // per item. Called from useWorkspaceDragAndDrop only when the dragged
  // item is part of a >1-sized selection; single-item drags keep using
  // moveFile/moveFolder/moveFileToWorkspaceTarget below unchanged.
  const moveSelection = async (items: WorkspaceDragItem[], target: WorkspaceDropTarget) => {
    if (!activeWorkspace || !target || items.length === 0) {
      return;
    }

    if (!items.every((item) => canMutateDragItem(item, "move"))) return;
    setStatus("saving");
    setMessage(t("status.movingSelection"));
    let lastResult: WorkspaceOverviewResult | null = null;
    for (const item of items) {
      if (target === "root") {
        lastResult = item.type === "file"
          ? await moveFileToFolder(activeWorkspace.id, item.fileId, null)
          : await updateFolder(activeWorkspace.id, item.folderId, { parentFolderId: null });
      } else if (target.startsWith("folder:")) {
        const folderId = target.slice("folder:".length);
        lastResult = item.type === "file"
          ? await moveFileToFolder(activeWorkspace.id, item.fileId, folderId)
          : await updateFolder(activeWorkspace.id, item.folderId, { parentFolderId: folderId });
      } else if (target.startsWith("workspace:") && item.type === "file") {
        const targetWorkspaceId = target.slice("workspace:".length);
        lastResult = await moveFileToWorkspace(item.fileId, targetWorkspaceId, null);
      } else {
        continue;
      }
      if (lastResult.state !== "ready") {
        break;
      }
    }

    if (lastResult && handleLedgerSchemaError(lastResult)) {
      return;
    }

    if (lastResult?.state === "ready") {
      applyOverview(lastResult.overview, t("status.selectionMoved"));
      setStatus("saved");
      return;
    }

    setStatus("error");
    setMessage(lastResult?.state === "error"
      ? lastResult.error
      : t("error.moveSelectionFailed"));
  };

  const itemKeyboardHandler = useWorkspaceItemKeyboard({
    rows: selectionRows,
    anchorKey: selection.anchorKey,
    onFocusKey: selection.setFocusedKey,
    onReplaceSelection: selection.replaceSelection,
    onSelectOnly: selection.selectOnly,
    onClearSelection: selection.clearSelection,
    onOpen: openItemByKey,
    onStartRename: startRenameByKey,
    canRename: canRenameKey,
    onDeleteSelection: handleKeyboardDeleteSelection,
  });

  const dragDrop = useWorkspaceDragAndDrop({
    canMoveItem: (item) => canMutateDragItem(item, "move"),
    canReceive: (target) => target === "root" ? canCreateAt(null)
      : target?.startsWith("folder:") ? canCreateAt(target.slice(7))
      : target?.startsWith("workspace:") ? target.slice(10) !== SHARED_ITEMS_WORKSPACE_ID && canEditItem(visibleWorkspaces.find((item) => item.id === target.slice(10)), "createChildren") : false,
    folders,
    files,
    workspaces: overview?.workspaces ?? [],
    hasActiveWorkspace: Boolean(activeWorkspace),
    selectedKeys: selection.selectedKeys,
    onMoveFile: moveFile,
    onMoveFolder: moveFolder,
    onMoveFileToWorkspace: moveFileToWorkspaceTarget,
    onMoveSelection: moveSelection,
  });

  if (ledgerFailure) {
    return (
      <div className="workspace-page-shell">
        <LedgerSchemaFailurePanel
          failure={ledgerFailure}
          onReload={() => {
            setLedgerFailure(null);
            void loadOverview();
          }}
        />
      </div>
    );
  }

  return (
    <div className="workspace-page-shell">
      <header className="workspace-page-header">
        <div className="workspace-page-brand">
          <span className="workspace-brand-icon"><SigmaMark size={32} /></span>
          <h1>Sigma Studio</h1>
        </div>
        <SearchField
          size="lg"
          className="workspace-search"
          aria-label={t("search.material")}
          clearLabel={t("search.clear")}
          value={searchQuery}
          placeholder={t("search.placeholder")}
          onChange={(value) => { setSearchQuery(value); setPanel("files"); }}
          onClear={() => setSearchQuery("")}
          onFocus={() => setSearchFocused(true)}
          onBlur={() => setSearchFocused(false)}
        />
        <div className="workspace-page-actions">
          {overview?.catalog && <Button size="sm" tone="ghost" onClick={() => setJoinOpen(true)}><UserRoundPlus size={14} />{tc("collaboration.join")}</Button>}
          <Button
            tone="ghost"
            size="sm"
            className="workspace-open-button"
            title={t("action.openTemplateGallery")}
            aria-label={t("action.openTemplateGallery")}
            onClick={() => setTemplateGalleryOpen(true)}
          >
            <LayoutTemplate size={14} />
            <span>{t("action.templatesShort")}</span>
          </Button>
          {editorOpenFileIds.size > 0 && (
            <Button
              tone="ghost"
              size="sm"
              className="workspace-open-button"
              onClick={() => navigateToAppRoute("/")}
            >
              <PenLine size={14} />
              <span>{t("action.backToEditor")}</span>
            </Button>
          )}
          {(overviewLoadFailed || overview?.catalog?.state === "offline" || overview?.catalog?.state === "error") && (
            <Button
              tone="ghost"
              size="sm"
              aria-label={t("action.retry")}
              disabled={retryingOverview}
              onClick={() => void retryOverview()}
            >
              <RefreshCw size={14} className={retryingOverview ? "workspace-spin" : undefined} />
              <span>{t("action.retry")}</span>
            </Button>
          )}
          <WorkspaceCollaborationAccount />
        </div>
      </header>

      <TemplateGallery
        open={templateGalleryOpen}
        onClose={() => setTemplateGalleryOpen(false)}
        mode="use"
        activeWorkspaceId={activeWorkspace?.id ?? null}
        onUse={useTemplateInWorkspace}
      />

      {!overview ? (
        status === "loading" ? (
          <main className="workspace-page-main workspace-page-skeleton" role="status" aria-label={message}>
            <aside className="workspace-sidebar" aria-hidden="true">
              <span className="shimmer-block" style={{ width: "118px", height: "44px", borderRadius: "var(--radius-round)" }} />
              <span className="shimmer-line" style={{ width: "52%" }} />
              <span className="shimmer-block" style={{ height: "36px" }} />
              <span className="shimmer-block" style={{ height: "36px" }} />
            </aside>
            <section className="workspace-content" aria-hidden="true">
              <span className="shimmer-line" style={{ width: "200px" }} />
              <div className="workspace-skeleton-cards">
                {[0, 1, 2, 3, 4, 5].map((index) => (
                  <span className="shimmer-block" style={{ height: "148px", borderRadius: "var(--radius-panel)" }} key={index} />
                ))}
              </div>
            </section>
          </main>
        ) : (
          <main className="workspace-page-empty" aria-live="polite">
            <EmptyState icon={Building2} message={message} />
          </main>
        )
      ) : (
        <main className="workspace-page-main" data-sidebar={sidebarCollapsed ? "collapsed" : "expanded"}>
          <WorkspaceSidebar
            toggleControl={
                <IconButton
                  className="workspace-sidebar-toggle"
                  label={t(sidebarCollapsed ? "nav.sidebarExpand" : "nav.sidebarCollapse")}
                  size="md"
                  tone="ghost"
                  aria-expanded={!sidebarCollapsed}
                  aria-controls="workspace-sidebar"
                  onClick={() => setViewPreference({ sidebarCollapsed: !sidebarCollapsed })}
                >{sidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}</IconButton>
            }
            collapsed={sidebarCollapsed}
            panel={panel}
            commentsAvailable={Boolean(overview.catalog)}
            mentionCount={mentionCount}
            onSelectPanel={setPanel}
            menuKey={menuKey}
            visibleWorkspaces={visibleWorkspaces}
            activeWorkspaceId={overview.activeWorkspaceId}
            workspaceTreeExpanded={workspaceTreeExpanded}
            setWorkspaceTreeExpanded={setWorkspaceTreeExpanded}
            expandedFolderIds={expandedFolderIds}
            setExpandedFolderIds={setExpandedFolderIds}
            folders={folders}
            files={files}
            rootFolders={rootFolders}
            rootFiles={rootFiles}
            effectiveFolderFilter={effectiveFolderFilter}
            setFolderFilter={setFolderFilter}
            setSearchQuery={setSearchQuery}
            dropTarget={dragDrop.dropTarget}
            dropProps={dragDrop.dropProps}
            onNewButtonClick={openCreateMenuFromButton}
            onSwitchWorkspace={(workspaceId) => void loadOverview(workspaceId)}
            onWorkspaceContextMenu={openWorkspaceNavContextMenu}
            onFolderContextMenu={(event, folderId) => openContextMenu(event, folderId, { allowInteractiveTarget: true })}
            onFileContextMenu={openFileActionMenu}
            onOpenFile={openFile}
            isRenameEditing={inlineRename.isEditing}
            onStartRename={inlineRename.start}
            onCommitRename={inlineRename.commit}
            onCancelRename={inlineRename.cancel}
          />

          {panel !== "files" ? (
            <section className="workspace-content workspace-panel-content" aria-label={t(panel === "comments" ? "comments.title" : "bookmarks.title")}>
              {panel === "comments" ? (
                <WorkspaceCommentsPanel
                  entries={commentEntries}
                  signedIn={commentIdentity !== null}
                  scanning={comments.scanning}
                  onOpen={openComment}
                />
              ) : (
                <WorkspaceBookmarksPanel
                  entries={bookmarkEntries}
                  loading={bookmarks.length > 0 && !library && !searchResult?.failed}
                  failed={bookmarks.length > 0 && !library && Boolean(searchResult?.failed)}
                  onOpen={openBookmark}
                  onRemove={(entry) => toggleBookmark(entry.kind, entry.id)}
                />
              )}
            </section>
          ) : (
          <section
            className={`workspace-content ${dragDrop.dropTarget === "root" ? "drop-active" : ""}`}
            aria-label={t("nav.workspaceManagement")}
            onContextMenu={(event) => openContextMenu(event, currentFolderContextId)}
            onClick={(event) => {
              // Clicking empty space (background, group gaps, the header
              // area) clears the selection; clicks that land on an actual
              // file/folder card or list row are handled by that item's own
              // onClick instead.
              if (!isSelectableItemTarget(event.target)) {
                selection.clearSelection();
              }
            }}
            {...dragDrop.dropProps("root")}
          >
            {overview.catalog?.state === "offline" && (activeWorkspace?.sharing || activeWorkspaceId === SHARED_ITEMS_WORKSPACE_ID) && <p role="status">{tc("collaboration.offlineHierarchy")}</p>}
            <WorkspaceContentHeader
              canEditFolder={canEditItem(selectedFolder, "rename") && canEditItem(selectedFolder, "move")}
              canDeleteFolder={canDeleteItem(selectedFolder ?? undefined)}
              workspaceName={workspaceName}
              folderPath={folderPath}
              selectedFolder={selectedFolder}
              searchActive={searchActive}
              bodySearchPending={searchActive && bodySearch.pending}
              dropTarget={dragDrop.dropTarget}
              dropProps={dragDrop.dropProps}
              onNavigateRoot={() => {
                setFolderFilter(ALL_FOLDERS);
                setSearchQuery("");
              }}
              onNavigateFolder={(folderId) => {
                setFolderFilter(folderId);
                setSearchQuery("");
              }}
              renaming={selectedFolder !== null && inlineRename.isEditing(`folder:${selectedFolder.id}`)}
              onCommitRename={inlineRename.commit}
              onCancelRename={inlineRename.cancel}
              onEditFolder={() => selectedFolder && startEditingFolder(selectedFolder)}
              onDeleteFolder={() => selectedFolder && void removeFolder(selectedFolder)}
            />

            {selectedFolder && editingFolderId === selectedFolder.id && (
              <div className="folder-edit-row">
                <TextField
                  aria-label={t("label.folderName")}
                  value={folderNameDraft}
                  onChange={(event) => setFolderNameDraft(event.target.value)}
                />
                <Select
                  aria-label={t("label.parentFolder")}
                  value={folderParentDraft}
                  options={[
                    { value: "", label: t("label.folderRoot") },
                    ...folders
                      .filter((folder) => folder.id !== selectedFolder.id)
                      .map((folder) => ({ value: folder.id, label: folder.name })),
                  ]}
                  onChange={setFolderParentDraft}
                />
                <Button tone="primary" onClick={() => void saveFolder(selectedFolder)}>
                  {t("action.save")}
                </Button>
                <Button tone="secondary" onClick={() => setEditingFolderId(null)}>
                  {t("action.cancel")}
                </Button>
              </div>
            )}

            <WorkspaceItemList
              menuKey={menuKey}
              locationLabel={searchActive ? searchLocationLabel : undefined}
              folders={shownFolders}
              files={shownFiles}
              allFolders={resultFolders}
              workspaceName={workspaceName}
              sortKey={viewPreference.sortKey}
              sortDirection={viewPreference.sortDirection}
              onRequestSort={(sortKey, sortDirection) => setViewPreference({ sortKey, sortDirection })}
              searchActive={searchActive}
              emptyVariant={emptyVariant}
              loading={searchActive && !searchResult}
              searchFailed={searchActive && Boolean(searchResult?.failed)}
              bodyMatches={searchActive ? bodyMatches : undefined}
              bodySearchPending={searchActive && bodySearch.pending}
              dragItem={dragDrop.dragItem}
              dropTarget={dragDrop.dropTarget}
              dragProps={dragDrop.dragProps}
              dropProps={dragDrop.dropProps}
              selectedKeys={selection.selectedKeys}
              focusedKey={selection.focusedKey}
              onItemClick={(event, key, rows) => selection.handleItemClick(event, key, rows)}
              onItemKeyDown={itemKeyboardHandler}
              onOpenFolder={openFolder}
              onFolderContextMenu={(event, folderId) => openContextMenu(event, folderId, { allowInteractiveTarget: true })}
              onOpenFile={openFile}
              savingFileId={savingFileId}
              saving={status === "saving"}
              fileActionMenuFileId={fileActionMenu?.fileId ?? null}
              onOpenFileActionMenu={openFileActionMenu}
              canCreate={canCreateAt(currentFolderContextId)}
              canMove={(kind, id) => canMutateDragItem(kind === "file" ? { type: "file", fileId: id } : { type: "folder", folderId: id }, "move")}
              onCreateDocument={() => openCreateDialog("document", currentFolderContextId)}
              onClearSearch={() => setSearchQuery("")}
              isRenameEditing={inlineRename.isEditing}
              onCommitRename={inlineRename.commit}
              onCancelRename={inlineRename.cancel}
              bookmarkedKeys={bookmarkedKeys}
              onToggleBookmark={toggleBookmark}
              openInEditorFileIds={editorOpenFileIds}
            />
            {searchActive && searchResult && hiddenSearchResults > 0 && (
              <WorkspaceSearchMore remaining={hiddenSearchResults} onShowMore={showMoreSearchResults} />
            )}

          </section>
          )}
        </main>
      )}
      {overview && status !== "idle" && (
        <Toast
          kind={status === "loading" || status === "saving" ? "progress" : status === "error" ? "error" : "success"}
          aria-live={status === "error" ? undefined : "polite"}
          onClose={status === "error" ? () => setStatus("idle") : undefined}
        >
          {message}
        </Toast>
      )}
      {overview && status === "idle" && undoableMove && (
        <Toast
          kind="success"
          aria-live="polite"
          onClose={() => setUndoableMove(null)}
          action={<Button size="sm" onClick={undoableMove.undo}>{t("action.undoMove")}</Button>}
        >
          {undoableMove.message}
        </Toast>
      )}
      <NewMaterialCreatedDialog notice={createdNotice} onClose={() => setCreatedNotice(null)} />
      {figureCopyNotice}
      {workspaceNavContextMenu && (() => {
        const workspace = visibleWorkspaces.find((candidate) => candidate.id === workspaceNavContextMenu.workspaceId);
        if (!workspace) {
          return null;
        }
        const targetIsActive = workspace.id === activeWorkspace?.id;
        const isLastWorkspace = workspaceCount <= 1;
        const deleteDisabled = isLastWorkspace;
        const deleteDisabledReason = isLastWorkspace
          ? t("error.lastWorkspace")
          : null;
        return (
          <WorkspaceNavContextMenu
            menu={workspaceNavContextMenu}
            workspace={workspace}
            onClose={() => setWorkspaceNavContextMenu(null)}
            canRename={workspace.id !== SHARED_ITEMS_WORKSPACE_ID && canEditItem(workspace, "rename")}
            canDelete={workspace.id !== SHARED_ITEMS_WORKSPACE_ID && canEditItem(workspace, "deleteRootShare")}
            canCreate={workspace.id !== SHARED_ITEMS_WORKSPACE_ID && canEditItem(workspace, "createChildren")}
            targetIsActive={targetIsActive}
            onShare={workspace.id === SHARED_ITEMS_WORKSPACE_ID ? undefined : () => share(workspace.sharing
              ? { source: "shared", shared: workspace.sharing.target }
              : { source: "local", local: { kind: "workspace", workspaceId: workspace.id } }, workspace.name)}
            saving={status === "saving"}
            deleteDisabled={deleteDisabled}
            deleteDisabledReason={deleteDisabledReason}
            onRename={() => {
              setWorkspaceNavContextMenu(null);
              inlineRename.start({ type: "workspace", id: workspace.id }, workspace.name);
            }}
            onCreateFolder={() => openCreateDialog("folder", null)}
            onCreateDocument={() => openCreateDialog("document", null)}
            onImport={() => openImport(null)}
            onDelete={() => void openDeleteWorkspaceDialog(workspace)}
          />
        );
      })()}
      {fileActionMenu && (() => {
        const file = files.find((candidate) => candidate.fileId === fileActionMenu.fileId);
        if (!file) {
          return null;
        }
        const busy = savingFileId === file.fileId;
        return (
          <WorkspaceFileActionMenu
            menu={fileActionMenu}
            file={file}
            onClose={() => setFileActionMenu(null)}
            canRename={canEditItem(file, "rename")}
            canDelete={canDeleteItem(file)}
            onShare={() => share(file.sharing ? { source: "shared", shared: file.sharing.target }
              : { source: "local", local: { kind: "document", fileId: file.fileId } }, resolveFileDisplayName(file, t))}
            busy={busy}
            saving={status === "saving"}
            bookmarked={bookmarkedKeys.has(workspaceBookmarkKey("file", file.fileId))}
            onToggleBookmark={() => { setFileActionMenu(null); toggleBookmark("file", file.fileId); }}
            onRename={() => {
              setFileActionMenu(null);
              startRename({ type: "file", id: file.fileId }, resolveFileDisplayName(file, t), file.folderId);
            }}
            onDuplicate={duplicateFromMenu}
            moveTargets={moveTargetsFor(menuSubjectsNow())}
            onMove={moveFromMenu}
            onAddToTemplate={() => void addFileToTemplate(file)}
            onDelete={() => void removeFile(file)}
          />
        );
      })()}
      {contextMenu && (
        <WorkspaceCreateContextMenu
          menu={contextMenu}
          folderName={(() => {
            const folder = contextMenu.folderId ? folders.find((item) => item.id === contextMenu.folderId) : undefined;
            return folder ? resolveFolderDisplayName(folder) : undefined;
          })()}
          onClose={() => setContextMenu(null)}
          canRename={canEditItem(folders.find((item) => item.id === contextMenu.folderId), "rename")}
          canDelete={canDeleteItem(folders.find((item) => item.id === contextMenu.folderId))}
          canCreate={canCreateAt(contextMenu.folderId)}
          folderBookmarked={contextMenu.folderId !== null && bookmarkedKeys.has(workspaceBookmarkKey("folder", contextMenu.folderId))}
          onToggleFolderBookmark={(folderId) => { setContextMenu(null); toggleBookmark("folder", folderId); }}
          onShare={contextMenu.folderId ? () => {
            const folder = folders.find((candidate) => candidate.id === contextMenu.folderId);
            if (folder && activeWorkspaceId) share(folder.sharing ? { source: "shared", shared: folder.sharing.target }
              : { source: "local", local: { kind: "folder", workspaceId: activeWorkspaceId, folderId: folder.id } }, folder.name);
          } : undefined}
          onCreateFolder={(folderId) => openCreateDialog("folder", folderId)}
          onCreateDocument={(folderId) => openCreateDialog("document", folderId)}
          onImport={openImport}
          onCreateWorkspace={() => openCreateDialog("workspace", null)}
          onRenameFolder={(folderId) => {
            const folder = folders.find((candidate) => candidate.id === folderId);
            setContextMenu(null);
            if (folder) {
              startRename({ type: "folder", id: folder.id }, resolveFolderDisplayName(folder), folder.parentFolderId);
            }
          }}
          onDeleteFolder={(folderId) => {
            const folder = folders.find((candidate) => candidate.id === folderId);
            setContextMenu(null);
            if (folder) {
              void removeFolder(folder);
            }
          }}
          // フォルダは複製しない (iPad と同じ)。選んだ中に教材があるときだけ、その教材を複製する。
          onDuplicateSelection={filesOf(menuSubjectsNow()).length > 0 ? duplicateFromMenu : undefined}
          moveTargets={moveTargetsFor(menuSubjectsNow())}
          onMove={contextMenu.folderId && !contextMenu.createOnly ? moveFromMenu : undefined}
        />
      )}
      {joinOpen && <WorkspaceJoinDialog onClose={() => setJoinOpen(false)} onJoined={(result, location) => {
        setJoinOpen(false); setSearchQuery(""); setFolderFilter(result.folderId ?? ALL_FOLDERS);
        setWorkspaceTreeExpanded(true); if (result.folderId) setExpandedFolderIds(new Set([result.folderId]));
        if (result.fileId) navigateToAppRoute("/", { fileId: result.fileId, location: location ? encodeDocumentLocation(location) : undefined }); else void loadOverview(result.workspaceId);
      }} />}
      {sharingSelection && <WorkspaceSharingDialog target={sharingSelection.target} name={sharingSelection.name}
        notShareable={isLinkedMaterialsTarget(sharingSelection.target, overview)}
        onClose={() => setSharingSelection(null)} onChanged={() => void loadOverview(activeWorkspaceId ?? undefined)} />}
      {createDialog && (
        <WorkspaceCreateDialog
          dialog={createDialog}
          folders={folders}
          saving={status === "saving"}
          onNameChange={(name) => setCreateDialog({ ...createDialog, name })}
          onSubmit={(event, openAfterCreate) => void submitCreateDialog(event, openAfterCreate)}
          onClose={() => setCreateDialog(null)}
        />
      )}
      <WorkspaceImport
        place={importPlace}
        onAsk={(kind) => openImport(currentFolderContextId, kind)}
        onClose={() => setImportPlace(null)}
        onFail={showError}
      />
      {deleteDialog && (
        <WorkspaceDeleteDialog
          dialog={deleteDialog}
          saving={status === "saving"}
          onConfirm={() => void confirmDeleteWorkspace()}
          onClose={() => setDeleteDialog(null)}
        />
      )}
      {pendingDeleteConfirmation && (
        <WorkspaceConfirmDialog
          title={pendingDeleteConfirmation.kind === "folder"
            ? t("action.deleteFolder")
            : pendingDeleteConfirmation.kind === "file"
              ? t("action.deleteMaterial")
              : t("action.deleteSelected")}
          itemLabel={pendingDeleteConfirmation.kind === "folder"
            ? pendingDeleteConfirmation.folder.name
            : pendingDeleteConfirmation.kind === "file"
              ? resolveFileDisplayName(pendingDeleteConfirmation.file, t)
              : t("label.itemCount", { count: pendingDeleteConfirmation.keys.length })}
          warning={t(pendingDeleteConfirmation.kind === "folder" || (pendingDeleteConfirmation.kind === "selection" && pendingDeleteConfirmation.keys.some(key => key.startsWith("folder:"))) ? "confirm.deleteFolderWarning" : "confirm.deleteWarning")}
          confirmLabel={t("action.delete")}
          saving={pendingDeleteSaving}
          onConfirm={() => void confirmPendingDelete()}
          onClose={() => setPendingDeleteConfirmation(null)}
        />
      )}
    </div>
  );
}

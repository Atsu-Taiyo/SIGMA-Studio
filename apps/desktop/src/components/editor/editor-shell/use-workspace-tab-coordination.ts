"use client";

import { usePersistentWorkspacePane } from "./persistent-workspace";
import { type WorkspacePaneHandoff } from "@/components/editor/WorkspaceTabGroupGrid";
import { createId } from "@/lib/id";
import { saveWorkspaceState as persistWorkspaceState } from "@/lib/storage";
import { closeOtherWorkspaceTabsInLayout,closeWorkspaceTabInLayout,createSingleGroupWorkspaceLayout,focusWorkspaceTab,moveWorkspaceTab,splitWorkspaceGroupWithTab,updateWorkspaceSplitRatio,workspaceLayoutOpenFileIds,type WorkspaceDropEdge,type WorkspaceLayoutV2,type WorkspaceTab } from "@/lib/workspace-tab-groups";
import { useCallback,useEffect,useRef,useState } from "react";
import { type DocumentTabOpenOptions } from "./document-tab-commands";

interface WorkspaceTabPorts {
  initialDocumentId: string;
  getActiveFileId: () => string;
  setOpenFileIds: (ids: string[]) => void;
  openDocumentInWorkspace: (fileId: string, options?: DocumentTabOpenOptions) => Promise<void>;
  closeDocumentTab: (fileId: string) => Promise<void>;
  prepareDocumentReplacement?: () => Promise<boolean>;
  rememberPaneHandoff: (fileId: string, handoff: WorkspacePaneHandoff) => void;
  /** タブの並び・選択を書き換えるたびに呼ぶ (AI のタブを選んだときも)。起動の処理は、これで利用者の操作を知る。 */
  noteLayoutChange: () => void;
  /** 「ほかを閉じる」で並びから外れた教材のうち、作ったまま何も書いていない教材を消す (1 枚ずつ閉じたときと同じ)。 */
  discardClosedDrafts?: (fileIds: string[]) => Promise<void>;
}
export function useWorkspaceTabCoordination({ initialDocumentId, getActiveFileId, setOpenFileIds, openDocumentInWorkspace, closeDocumentTab, rememberPaneHandoff, prepareDocumentReplacement, noteLayoutChange, discardClosedDrafts }: WorkspaceTabPorts) {
  const persistent = usePersistentWorkspacePane();
  const [localWorkspaceLayout, setStoredWorkspaceLayout] = useState<WorkspaceLayoutV2>(() => (
    createSingleGroupWorkspaceLayout([initialDocumentId], initialDocumentId)
  ));
  const workspaceLayout = persistent?.workspace.layout ?? localWorkspaceLayout;
  const workspaceLayoutRef = useRef(workspaceLayout);
  // タブの並び・選択はすべてここで書き換える。
  const setWorkspaceLayout = useCallback((layout: WorkspaceLayoutV2) => { noteLayoutChange(); workspaceLayoutRef.current = layout; setStoredWorkspaceLayout(layout); persistent?.workspace.setLayout(layout); }, [noteLayoutChange, persistent]);
  const getWorkspaceLayout = useCallback(() => persistent?.workspace.layout ?? workspaceLayoutRef.current, [persistent]);
  const workspaceLayoutSaveTimerRef = useRef<number | null>(null);
  const persistTabGroupLayout = useCallback((layout: WorkspaceLayoutV2) => {
    workspaceLayoutRef.current = layout;
    setWorkspaceLayout(layout);
    const nextOpenFileIds = workspaceLayoutOpenFileIds(layout);
    setOpenFileIds(nextOpenFileIds);
    void persistWorkspaceState({
      openFileIds: nextOpenFileIds,
      activeFileId: layout.lastDocumentFileId,
      layout,
    });
  }, [setOpenFileIds, setWorkspaceLayout]);

  const activateWorkspaceGroupTab = useCallback((groupId: string, tab: WorkspaceTab) => {
    const nextLayout = focusWorkspaceTab(getWorkspaceLayout(), groupId, tab.id);
    if (tab.kind === "document" && tab.fileId !== getActiveFileId() && !persistent?.workspace.findFile(tab.fileId)) {
      void openDocumentInWorkspace(tab.fileId, { nextOpenFileIds: workspaceLayoutOpenFileIds(nextLayout), onOpened: () => persistTabGroupLayout(nextLayout) });
      return;
    }
    persistTabGroupLayout(nextLayout);
  }, [getActiveFileId, getWorkspaceLayout, openDocumentInWorkspace, persistTabGroupLayout, persistent]);

  const moveWorkspaceGroupTab = useCallback((tabId: string, targetGroupId: string, targetIndex?: number) => {
    const nextLayout = moveWorkspaceTab(getWorkspaceLayout(), tabId, targetGroupId, targetIndex);
    const tab = nextLayout.groups.flatMap((group) => group.tabs).find((candidate) => candidate.id === tabId);
    if (persistent && tab?.kind === "document" && tab.fileId !== getActiveFileId() && !persistent.workspace.findFile(tab.fileId)) {
      void (async () => {
        if (prepareDocumentReplacement && !(await prepareDocumentReplacement())) return;
        const group = nextLayout.groups.find(group => group.tabs.some(candidate => candidate.id === tabId));
        persistTabGroupLayout(group ? focusWorkspaceTab(nextLayout, group.id, tabId) : nextLayout);
      })();
      return;
    }
    if (tab?.kind === "document" && tab.fileId !== getActiveFileId() && !persistent?.workspace.findFile(tab.fileId)) {
      void openDocumentInWorkspace(tab.fileId, { nextOpenFileIds: workspaceLayoutOpenFileIds(nextLayout), onOpened: () => persistTabGroupLayout(nextLayout) });
    } else {
      persistTabGroupLayout(nextLayout);
    }
  }, [getActiveFileId, getWorkspaceLayout, openDocumentInWorkspace, persistTabGroupLayout, persistent, prepareDocumentReplacement]);

  const splitWorkspaceGroupTab = useCallback((tabId: string, targetGroupId: string, edge: WorkspaceDropEdge) => {
    const nextLayout = splitWorkspaceGroupWithTab(
      getWorkspaceLayout(),
      tabId,
      targetGroupId,
      edge,
      createId("tab-group"),
      createId("tab-split"),
    );
    const tab = nextLayout.groups.flatMap((group) => group.tabs).find((candidate) => candidate.id === tabId);
    if (persistent && tab?.kind === "document" && tab.fileId !== getActiveFileId() && !persistent.workspace.findFile(tab.fileId)) {
      void (async () => {
        if (prepareDocumentReplacement && !(await prepareDocumentReplacement())) return;
        const group = nextLayout.groups.find(group => group.tabs.some(candidate => candidate.id === tabId));
        persistTabGroupLayout(group ? focusWorkspaceTab(nextLayout, group.id, tabId) : nextLayout);
      })();
      return;
    }
    if (tab?.kind === "document" && tab.fileId !== getActiveFileId() && !persistent?.workspace.findFile(tab.fileId)) {
      void openDocumentInWorkspace(tab.fileId, { nextOpenFileIds: workspaceLayoutOpenFileIds(nextLayout), onOpened: () => persistTabGroupLayout(nextLayout) });
    } else {
      persistTabGroupLayout(nextLayout);
    }
  }, [getActiveFileId, getWorkspaceLayout, openDocumentInWorkspace, persistTabGroupLayout, persistent, prepareDocumentReplacement]);

  const closeWorkspaceGroupTab = useCallback((_groupId: string, tab: WorkspaceTab) => {
    const layout = getWorkspaceLayout();
    if (tab.kind === "document") {
      if (!workspaceLayoutOpenFileIds(layout).includes(tab.fileId)) return;
      // 並びから外せない最後の 1 枚も渡す。空の教材なら消してワークスペースへ戻り、ほかは閉じられないと知らせる。
      const owner = persistent?.workspace.findFile(tab.fileId);
      void (owner?.close ?? closeDocumentTab)(tab.fileId);
      return;
    }
    const nextLayout = closeWorkspaceTabInLayout(layout, tab.id);
    if (nextLayout === layout) return;
    persistTabGroupLayout(nextLayout);
  }, [closeDocumentTab, getWorkspaceLayout, persistTabGroupLayout, persistent]);

  /**
   * 「ほかを閉じる」(iPad と同じ)。その組のほかのタブを閉じ、残すタブを前に出す。教材のタブだけが持つ操作。
   * 残すタブを前に出すのは、タブを押したときと同じ道を通す。開いていた教材の保存と、IME の変換中・書きかけの入力は
   * その入口 (MISS.md R36) が守り、保存できなければ何も閉じない。閉じるほかのタブは前に出ていないので、離れたときに保存済み。
   */
  const closeOtherWorkspaceGroupTabs = useCallback((groupId: string, tab: WorkspaceTab) => {
    if (tab.kind !== "document") return;
    const layout = getWorkspaceLayout();
    const nextLayout = closeOtherWorkspaceTabsInLayout(layout, groupId, tab.id);
    if (nextLayout === layout) return;
    const remaining = new Set(workspaceLayoutOpenFileIds(nextLayout));
    const closed = workspaceLayoutOpenFileIds(layout).filter((fileId) => !remaining.has(fileId));
    const commit = () => {
      persistTabGroupLayout(nextLayout);
      if (closed.length > 0) void discardClosedDrafts?.(closed);
    };
    // 別のペインに出ている教材でも、編集中の教材が並びから外れるなら、開く処理が保存の境目を通す。
    if (tab.fileId !== getActiveFileId()) {
      void openDocumentInWorkspace(tab.fileId, { nextOpenFileIds: [...remaining], onOpened: commit });
      return;
    }
    commit();
  }, [discardClosedDrafts, getActiveFileId, getWorkspaceLayout, openDocumentInWorkspace, persistTabGroupLayout]);

  const resizeWorkspaceGroupSplit = useCallback((splitId: string, ratio: number) => {
    const nextLayout = updateWorkspaceSplitRatio(getWorkspaceLayout(), splitId, ratio);
    workspaceLayoutRef.current = nextLayout;
    setWorkspaceLayout(nextLayout);
    if (workspaceLayoutSaveTimerRef.current !== null) window.clearTimeout(workspaceLayoutSaveTimerRef.current);
    workspaceLayoutSaveTimerRef.current = window.setTimeout(() => {
      persistTabGroupLayout(workspaceLayoutRef.current);
      workspaceLayoutSaveTimerRef.current = null;
    }, 160);
  }, [getWorkspaceLayout, persistTabGroupLayout, setWorkspaceLayout]);
  const focusWorkspaceGroup = useCallback((groupId: string, handoff?: WorkspacePaneHandoff) => {
    const group = getWorkspaceLayout().groups.find((candidate) => candidate.id === groupId);
    const tab = group?.tabs.find((candidate) => candidate.id === group.activeTabId) ?? group?.tabs[0];
    if (!group || !tab) return;
    // 読み取り専用で描いていた紙面の位置を、そのまま編集面の復元位置にする。
    // 押した点があればキャレットはそこへ置くので、前回のキャレットは戻さない。
    if (!persistent && handoff && tab.kind === "document" && tab.fileId !== getActiveFileId()) rememberPaneHandoff(tab.fileId, handoff);
    activateWorkspaceGroupTab(group.id, tab);
  }, [activateWorkspaceGroupTab, getActiveFileId, getWorkspaceLayout, rememberPaneHandoff, persistent]);

  useEffect(() => () => { if (workspaceLayoutSaveTimerRef.current !== null) window.clearTimeout(workspaceLayoutSaveTimerRef.current); }, []);
  return { workspaceLayout, getWorkspaceLayout, setWorkspaceLayout, persistTabGroupLayout, activateWorkspaceGroupTab, moveWorkspaceGroupTab, splitWorkspaceGroupTab, closeWorkspaceGroupTab, closeOtherWorkspaceGroupTabs, resizeWorkspaceGroupSplit, focusWorkspaceGroup };
}

"use client";

import { usePersistentWorkspacePane } from "./persistent-workspace";
import { type WorkspacePaneHandoff } from "@/components/editor/WorkspaceTabGroupGrid";
import { createId } from "@/lib/id";
import { saveWorkspaceState as persistWorkspaceState } from "@/lib/storage";
import { closeWorkspaceTabInLayout,createSingleGroupWorkspaceLayout,focusWorkspaceTab,moveWorkspaceTab,splitWorkspaceGroupWithTab,updateWorkspaceSplitRatio,workspaceLayoutOpenFileIds,type WorkspaceDropEdge,type WorkspaceLayoutV2,type WorkspaceTab } from "@/lib/workspace-tab-groups";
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
}
export function useWorkspaceTabCoordination({ initialDocumentId, getActiveFileId, setOpenFileIds, openDocumentInWorkspace, closeDocumentTab, rememberPaneHandoff, prepareDocumentReplacement, noteLayoutChange }: WorkspaceTabPorts) {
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
      // A saved local material stays behind (`PersistentWorkspace.release`): the tab gets a pane of its own instead of
      // this one loading it, after the same save as before.
      if (persistent && prepareDocumentReplacement && persistent.pane.canPark?.()) {
        void (async () => {
          if (await prepareDocumentReplacement()) persistTabGroupLayout(nextLayout);
        })();
        return;
      }
      void openDocumentInWorkspace(tab.fileId, { nextOpenFileIds: workspaceLayoutOpenFileIds(nextLayout), onOpened: () => persistTabGroupLayout(nextLayout) });
      return;
    }
    persistTabGroupLayout(nextLayout);
  }, [getActiveFileId, getWorkspaceLayout, openDocumentInWorkspace, persistTabGroupLayout, persistent, prepareDocumentReplacement]);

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
      // A pane kept behind does not close its tab itself (it may not write): it goes, and this pane closes the tab.
      if (owner?.parked) {
        persistent?.workspace.discardParked(owner);
        void closeDocumentTab(tab.fileId);
        return;
      }
      void (owner?.close ?? closeDocumentTab)(tab.fileId);
      return;
    }
    const nextLayout = closeWorkspaceTabInLayout(layout, tab.id);
    if (nextLayout === layout) return;
    persistTabGroupLayout(nextLayout);
  }, [closeDocumentTab, getWorkspaceLayout, persistTabGroupLayout, persistent]);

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
  return { workspaceLayout, getWorkspaceLayout, setWorkspaceLayout, persistTabGroupLayout, activateWorkspaceGroupTab, moveWorkspaceGroupTab, splitWorkspaceGroupTab, closeWorkspaceGroupTab, resizeWorkspaceGroupSplit, focusWorkspaceGroup };
}

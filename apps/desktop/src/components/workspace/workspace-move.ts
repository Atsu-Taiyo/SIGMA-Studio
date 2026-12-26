import type { WorkspaceSummary } from "@/lib/runtime/types";
import { SHARED_ITEMS_WORKSPACE_ID } from "@/lib/runtime/shared-catalog";
import type { WorkspaceFileSummary, WorkspaceFolderSummary } from "@/lib/workspace-repository";

import { parseWorkspaceItemKey, workspaceItemKey, type WorkspaceDragItem, type WorkspaceDropTarget } from "./workspace-drag";
import { buildFolderPath } from "./workspace-list-model";

/** 「移動」の行き先の1行。`target` はドラッグと同じ値で、動かせるかの決まりもドラッグと同じ (`canDropItem`)。 */
export interface WorkspaceMoveTarget {
  target: Exclude<WorkspaceDropTarget, null>;
  kind: "workspace" | "folder";
  /** 行き先の名前。フォルダはワークスペースの直下からの道筋 (「親 / 子」)。 */
  label: string;
}

/**
 * 「移動」の行き先の候補。開いているワークスペースのいちばん上、その中のフォルダ (道筋の順)、ほかのワークスペースの
 * いちばん上の順。共有アイテムの置き場は行き先にしない (ドラッグと同じ)。
 */
export function workspaceMoveTargets({ activeWorkspace, workspaces, folders, workspaceLabel }: {
  activeWorkspace: WorkspaceSummary;
  workspaces: readonly WorkspaceSummary[];
  folders: readonly WorkspaceFolderSummary[];
  workspaceLabel: (workspace: WorkspaceSummary) => string;
}): WorkspaceMoveTarget[] {
  const own = folders.filter((folder) => folder.workspaceId === activeWorkspace.id);
  const folderTargets = own
    .map((folder) => buildFolderPath([...own], folder.id).map((part) => part.name))
    .map((path, index) => ({ path, folder: own[index] }))
    .sort((a, b) => comparePaths(a.path, b.path))
    .map(({ path, folder }): WorkspaceMoveTarget => ({ target: `folder:${folder.id}`, kind: "folder", label: path.join(" / ") }));
  return [
    { target: "root", kind: "workspace", label: workspaceLabel(activeWorkspace) },
    ...folderTargets,
    ...workspaces
      .filter((workspace) => workspace.id !== activeWorkspace.id && workspace.id !== SHARED_ITEMS_WORKSPACE_ID)
      .map((workspace): WorkspaceMoveTarget => ({ target: `workspace:${workspace.id}`, kind: "workspace", label: workspaceLabel(workspace) })),
  ];
}

function comparePaths(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const order = a[index].localeCompare(b[index], "ja", { numeric: true });
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

/**
 * メニューを開いた項目と、その操作が及ぶ項目。いくつか選んでいて、その中の1つで開いたときは選んだもの全部
 * (削除と同じ)。選んだものの外で開いたときは、その項目だけ。
 */
export function menuSubjects(opened: WorkspaceDragItem, selectedKeys: ReadonlySet<string>): WorkspaceDragItem[] {
  if (selectedKeys.size > 1 && selectedKeys.has(workspaceItemKey(opened))) {
    return [...selectedKeys].map(parseWorkspaceItemKey).filter((item): item is WorkspaceDragItem => item !== null);
  }
  return [opened];
}

/** 動かす前の場所。「元のフォルダに戻す」で、ここへ戻す。 */
export type WorkspaceItemOrigin =
  | { type: "file"; fileId: string; workspaceId: string; folderId: string | null }
  | { type: "folder"; folderId: string; workspaceId: string; parentFolderId: string | null };

export function workspaceItemOrigin(
  item: WorkspaceDragItem,
  files: readonly WorkspaceFileSummary[],
  folders: readonly WorkspaceFolderSummary[],
): WorkspaceItemOrigin | null {
  if (item.type === "file") {
    const file = files.find((candidate) => candidate.fileId === item.fileId);
    return file ? { type: "file", fileId: file.fileId, workspaceId: file.workspaceId, folderId: file.folderId ?? null } : null;
  }
  const folder = folders.find((candidate) => candidate.id === item.folderId);
  return folder ? { type: "folder", folderId: folder.id, workspaceId: folder.workspaceId, parentFolderId: folder.parentFolderId ?? null } : null;
}

type OverviewResult = Awaited<ReturnType<typeof import("@/lib/workspace-repository").listWorkspaceOverview>>;

/** 動かす・戻すときに呼ぶ保存先 (`workspace-repository` の同じ名前の関数)。 */
export interface WorkspaceMovePorts {
  moveFileToFolder(workspaceId: string, fileId: string, folderId: string | null): Promise<OverviewResult>;
  moveFileToWorkspace(fileId: string, workspaceId: string, folderId: string | null): Promise<OverviewResult>;
  updateFolder(workspaceId: string, folderId: string, patch: { parentFolderId: string | null }): Promise<OverviewResult>;
}

/**
 * 項目を1つずつ `target` へ動かす (ドラッグでまとめて動かすときと同じ呼び出し)。途中で断られたらそこで止める。
 * `moved` は動いた項目の元の場所 (戻すのに使う)、`last` は最後の呼び出しの結果。
 */
export async function moveWorkspaceItems(
  origins: readonly WorkspaceItemOrigin[],
  target: Exclude<WorkspaceDropTarget, null>,
  workspaceId: string,
  ports: WorkspaceMovePorts,
): Promise<{ moved: WorkspaceItemOrigin[]; last: OverviewResult | null }> {
  const moved: WorkspaceItemOrigin[] = [];
  let last: OverviewResult | null = null;
  for (const origin of origins) {
    if (target === "root") {
      last = origin.type === "file"
        ? await ports.moveFileToFolder(workspaceId, origin.fileId, null)
        : await ports.updateFolder(workspaceId, origin.folderId, { parentFolderId: null });
    } else if (target.startsWith("folder:")) {
      const folderId = target.slice("folder:".length);
      last = origin.type === "file"
        ? await ports.moveFileToFolder(workspaceId, origin.fileId, folderId)
        : await ports.updateFolder(workspaceId, origin.folderId, { parentFolderId: folderId });
    } else if (origin.type === "file") {
      last = await ports.moveFileToWorkspace(origin.fileId, target.slice("workspace:".length), null);
    } else {
      // フォルダはほかのワークスペースへ動かさない (ドラッグと同じ)。
      continue;
    }
    if (last.state !== "ready") break;
    moved.push(origin);
  }
  return { moved, last };
}

/**
 * 「元のフォルダに戻す」。動かした順と逆に、元のワークスペースの元のフォルダへ戻す。断られたらそこで止め、その結果を返す。
 * 全部戻せたら null。
 */
export async function moveWorkspaceItemsBack(
  moved: readonly WorkspaceItemOrigin[],
  target: Exclude<WorkspaceDropTarget, null>,
  ports: WorkspaceMovePorts,
): Promise<OverviewResult | null> {
  const fromOtherWorkspace = target.startsWith("workspace:");
  for (const origin of [...moved].reverse()) {
    const result = origin.type === "folder"
      ? await ports.updateFolder(origin.workspaceId, origin.folderId, { parentFolderId: origin.parentFolderId })
      : fromOtherWorkspace
        ? await ports.moveFileToWorkspace(origin.fileId, origin.workspaceId, origin.folderId)
        : await ports.moveFileToFolder(origin.workspaceId, origin.fileId, origin.folderId);
    if (result.state !== "ready") return result;
  }
  return null;
}

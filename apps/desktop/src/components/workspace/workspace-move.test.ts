import { describe, expect, it, vi } from "vitest";

import { SHARED_ITEMS_WORKSPACE_ID } from "@/lib/runtime/shared-catalog";
import type { WorkspaceSummary } from "@/lib/runtime/types";
import type { WorkspaceFileSummary, WorkspaceFolderSummary, WorkspaceOverview } from "@/lib/workspace-repository";

import {
  menuSubjects,
  moveWorkspaceItems,
  moveWorkspaceItemsBack,
  workspaceItemOrigin,
  workspaceMoveTargets,
  type WorkspaceMovePorts,
} from "./workspace-move";

const now = "2026-12-25T00:00:00.000Z";
const workspace = (id: string, name: string): WorkspaceSummary => ({ id, name, createdAt: now, updatedAt: now, fileCount: 0, folderCount: 0 } as WorkspaceSummary);
const folder = (id: string, name: string, parentFolderId: string | null = null, workspaceId = "w"): WorkspaceFolderSummary => ({
  id, name, parentFolderId, workspaceId, fileCount: 0, createdAt: now, updatedAt: now,
});
const file = (fileId: string, folderId: string | null, workspaceId = "w") => ({ fileId, folderId, workspaceId, title: fileId } as WorkspaceFileSummary);
const ready = { state: "ready" as const, overview: {} as WorkspaceOverview };

describe("「移動」の行き先", () => {
  it("開いているワークスペースのいちばん上、その中のフォルダを道筋の順、ほかのワークスペースの順に並べる", () => {
    const targets = workspaceMoveTargets({
      activeWorkspace: workspace("w", "授業"),
      workspaces: [workspace("w", "授業"), workspace("x", "演習"), workspace(SHARED_ITEMS_WORKSPACE_ID, "共有")],
      folders: [folder("b", "微分"), folder("a", "積分"), folder("c", "第2回", "a"), folder("z", "よそ", null, "x")],
      workspaceLabel: (item) => item.name,
    });
    expect(targets.map((item) => [item.target, item.label])).toEqual([
      ["root", "授業"],
      ["folder:a", "積分"],
      ["folder:c", "積分 / 第2回"],
      ["folder:b", "微分"],
      ["workspace:x", "演習"],
    ]);
    expect(targets.map((item) => item.kind)).toEqual(["workspace", "folder", "folder", "folder", "workspace"]);
  });
});

describe("メニューの操作が及ぶ項目", () => {
  it("いくつか選んだ中の1つで開いたら選んだもの全部、外で開いたらその項目だけ", () => {
    const selected = new Set(["file:a", "folder:f"]);
    expect(menuSubjects({ type: "file", fileId: "a" }, selected)).toEqual([{ type: "file", fileId: "a" }, { type: "folder", folderId: "f" }]);
    expect(menuSubjects({ type: "file", fileId: "b" }, selected)).toEqual([{ type: "file", fileId: "b" }]);
    expect(menuSubjects({ type: "file", fileId: "a" }, new Set(["file:a"]))).toEqual([{ type: "file", fileId: "a" }]);
  });

  it("元の場所を覚える", () => {
    expect(workspaceItemOrigin({ type: "file", fileId: "a" }, [file("a", "f")], [])).toEqual({ type: "file", fileId: "a", workspaceId: "w", folderId: "f" });
    expect(workspaceItemOrigin({ type: "folder", folderId: "f" }, [], [folder("f", "微分", "p")])).toEqual({ type: "folder", folderId: "f", workspaceId: "w", parentFolderId: "p" });
    expect(workspaceItemOrigin({ type: "file", fileId: "gone" }, [], [])).toBeNull();
  });
});

function ports(refuse?: string): WorkspaceMovePorts & { calls: string[] } {
  const calls: string[] = [];
  const answer = (call: string) => {
    calls.push(call);
    return Promise.resolve(refuse && call.includes(refuse) ? { state: "error" as const, error: "断られました" } : ready);
  };
  return {
    calls,
    moveFileToFolder: vi.fn((workspaceId, fileId, folderId) => answer(`file ${fileId} -> ${workspaceId}/${folderId}`)),
    moveFileToWorkspace: vi.fn((fileId, workspaceId, folderId) => answer(`file ${fileId} => ${workspaceId}/${folderId}`)),
    updateFolder: vi.fn((workspaceId, folderId, patch) => answer(`folder ${folderId} -> ${workspaceId}/${patch.parentFolderId}`)),
  };
}

describe("動かして、元のフォルダに戻す", () => {
  const origins = [
    { type: "file" as const, fileId: "a", workspaceId: "w", folderId: null },
    { type: "folder" as const, folderId: "f", workspaceId: "w", parentFolderId: "p" },
  ];

  it("フォルダへ動かし、逆の順で元のフォルダへ戻す", async () => {
    const port = ports();
    const { moved, last } = await moveWorkspaceItems(origins, "folder:t", "w", port);
    expect(moved).toEqual(origins);
    expect(last).toBe(ready);
    expect(await moveWorkspaceItemsBack(moved, "folder:t", port)).toBeNull();
    expect(port.calls).toEqual([
      "file a -> w/t",
      "folder f -> w/t",
      "folder f -> w/p",
      "file a -> w/null",
    ]);
  });

  it("ほかのワークスペースへは教材だけを動かし、戻すときは元のワークスペースのフォルダを名指しする", async () => {
    const port = ports();
    const { moved } = await moveWorkspaceItems([{ ...origins[0], folderId: "g" }, origins[1]], "workspace:x", "w", port);
    expect(moved).toEqual([{ ...origins[0], folderId: "g" }]);
    await moveWorkspaceItemsBack(moved, "workspace:x", port);
    expect(port.calls).toEqual(["file a => x/null", "file a => w/g"]);
  });

  it("断られたらそこで止め、それまでに動いたものだけを戻せるように返す", async () => {
    const port = ports("folder f");
    const { moved, last } = await moveWorkspaceItems(origins, "root", "w", port);
    expect(moved).toEqual([origins[0]]);
    expect(last).toEqual({ state: "error", error: "断られました" });
  });
});

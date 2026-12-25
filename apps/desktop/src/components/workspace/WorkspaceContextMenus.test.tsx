// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setAppLocale } from "@/lib/i18n";

import { WorkspaceCreateContextMenu, WorkspaceFileActionMenu } from "./WorkspaceContextMenus";
import type { WorkspaceMoveTarget } from "./workspace-move";

vi.mock("@/features/rendering/adapters/react", () => ({ DocumentTitleText: ({ title }: { title: string }) => <>{title}</> }));

let root: Root;
let container: HTMLDivElement;
const now = "2026-12-25T00:00:00.000Z";
const file = { fileId: "d", docId: "doc", workspaceId: "w", folderId: null, title: "問題", revision: 1, createdAt: now, updatedAt: now };
const targets: WorkspaceMoveTarget[] = [
  { target: "folder:a", kind: "folder", label: "積分" },
  { target: "folder:c", kind: "folder", label: "積分 / 第2回" },
  { target: "workspace:x", kind: "workspace", label: "演習" },
];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setAppLocale("ja");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => item.textContent?.trim());
/** 「移動」を開く (矢印キーの右で開くのは Radix の決まり)。 */
async function openMove() {
  const trigger = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.trim() === "移動");
  expect(trigger?.getAttribute("aria-haspopup")).toBe("menu");
  await act(async () => {
    trigger?.focus();
    trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    for (let tick = 0; tick < 3; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return document.querySelector<HTMLElement>('[role="menu"][aria-label="移動先"]');
}

describe("教材一覧のメニューの「複製」と「移動」", () => {
  it("教材の「…」では、名前を変更の次に iPad と同じ「複製」「移動」を並べ、行き先を選ぶと渡す", async () => {
    const onDuplicate = vi.fn(), onMove = vi.fn();
    await act(async () => root.render(<WorkspaceFileActionMenu
      menu={{ x: 40, y: 60, fileId: file.fileId }} file={file} busy={false} saving={false}
      onClose={vi.fn()} onShare={vi.fn()} onToggleBookmark={vi.fn()} onRename={vi.fn()} onAddToTemplate={vi.fn()} onDelete={vi.fn()}
      onDuplicate={onDuplicate} moveTargets={targets} onMove={onMove}
    />));
    expect(items()).toEqual(["共有する", "ブックマークに追加", "名前を変更", "複製", "移動", "テンプレートに追加", "削除"]);
    const sub = await openMove();
    expect(sub).not.toBeNull();
    const rows = [...(sub?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    expect(rows.map((row) => row.textContent?.trim())).toEqual(["積分", "積分 / 第2回", "演習"]);
    // このワークスペースの中と、ほかのワークスペースの間に線を引く。
    expect(sub?.querySelectorAll('[role="separator"]')).toHaveLength(1);
    await act(async () => rows[2].click());
    expect(onMove).toHaveBeenCalledWith(targets[2]);
    expect(onDuplicate).not.toHaveBeenCalled();
  });

  it("動かせる行き先が無ければ「移動」を出さない", async () => {
    await act(async () => root.render(<WorkspaceFileActionMenu
      menu={{ x: 40, y: 60, fileId: file.fileId }} file={file} busy={false} saving={false}
      onClose={vi.fn()} onRename={vi.fn()} onAddToTemplate={vi.fn()} onDelete={vi.fn()}
      onDuplicate={vi.fn()} moveTargets={[]} onMove={vi.fn()}
    />));
    expect(items()).toEqual(["名前を変更", "複製", "テンプレートに追加", "削除"]);
  });

  it("フォルダのメニューでは「移動」だけを出し、選んだ中に教材があるときだけ「複製」を出す", async () => {
    const common = {
      menu: { x: 40, y: 60, folderId: "f" }, folderName: "数学", onClose: vi.fn(), onCreateFolder: vi.fn(), onCreateDocument: vi.fn(),
      onImport: vi.fn(), onCreateWorkspace: vi.fn(), onRenameFolder: vi.fn(), onDeleteFolder: vi.fn(), moveTargets: targets, onMove: vi.fn(),
    };
    await act(async () => root.render(<WorkspaceCreateContextMenu {...common} />));
    expect(items().slice(0, 2)).toEqual(["名前を変更", "移動"]);
    // 消す操作は一番下。
    expect(items().at(-1)).toBe("削除");
    const onDuplicateSelection = vi.fn();
    await act(async () => root.render(<WorkspaceCreateContextMenu {...common} onDuplicateSelection={onDuplicateSelection} />));
    expect(items().slice(0, 3)).toEqual(["名前を変更", "複製", "移動"]);
    expect(items().at(-1)).toBe("削除");
  });
});

// @vitest-environment happy-dom
import { act, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { WorkspaceItemList } from "./WorkspaceItemList";
import { WorkspaceCreateContextMenu, WorkspaceFileActionMenu, WorkspaceNavContextMenu } from "./WorkspaceContextMenus";
import { WorkspaceSharingDialog, type SharingServices } from "./WorkspaceSharingDialog";
import type { CatalogSharingDetails, LocalSharingTarget, SharedCatalogBridge, SharedCatalogStatus } from "@/lib/runtime/shared-catalog";
import * as bridgeModule from "@/lib/desktop-bridge";
import { createTranslator } from "@/lib/i18n";
vi.mock("@/features/rendering/adapters/react", () => ({ DocumentTitleText: ({ title }: { title: string }) => <>{title}</> }));
let root: Root;
let container: HTMLDivElement;
const now = "2026-09-22T00:00:00.000Z";
const workspace = { id: "w", name: "授業", createdAt: now, updatedAt: now, fileCount: 1, folderCount: 1 };
const folder = { id: "f", workspaceId: "w", name: "数学", parentFolderId: null, createdAt: now, updatedAt: now, fileCount: 1 };
const file = { fileId: "d", docId: "doc", workspaceId: "w", folderId: null, title: "問題", revision: 1, createdAt: now, updatedAt: now };
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); });
const click = async (element: Element) => { await act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); };
const settle = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); }); };
const reviewSource = async () => { await act(async () => { (document.querySelector('input[type="checkbox"]') as HTMLInputElement).click(); }); };
/** キーを押し、Radix が次の拍で動かす焦点 (矢印での移動) まで待つ。閉じたあとの焦点の戻しは `settle` で待つ。 */
const press = async (key: string) => {
  await act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    for (let tick = 0; tick < 2; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
};
const focusedText = () => (document.activeElement?.textContent ?? "").trim();
/** 呼び出し側 (WorkspaceManager) と同じ形: 開いている間だけ教材の「…」メニューを描き、閉じたら消す。 */
function FileMenuHarness({ onRename }: { onRename: () => void }) {
  const [open, setOpen] = useState(true);
  return open ? (
    <WorkspaceFileActionMenu
      menu={{ x: 40, y: 60, fileId: file.fileId }} file={file} busy={false} saving={false} canRename={false}
      onClose={() => setOpen(false)} onShare={vi.fn()} onToggleBookmark={vi.fn()} onRename={onRename} onAddToTemplate={vi.fn()} onDelete={vi.fn()}
    />
  ) : null;
}
function FileMenuHarnessWithRename({ onRename }: { onRename: () => void }) {
  const [open, setOpen] = useState(true);
  return open ? (
    <WorkspaceFileActionMenu
      menu={{ x: 40, y: 60, fileId: file.fileId }} file={file} busy={false} saving={false}
      onClose={() => setOpen(false)} onShare={vi.fn()} onToggleBookmark={vi.fn()} onRename={onRename} onAddToTemplate={vi.fn()} onDelete={vi.fn()}
    />
  ) : null;
}
function button(name: string) { const found = Array.from(document.querySelectorAll("button")).find((item) => item.textContent === name || item.getAttribute("aria-label") === name); expect(found).toBeTruthy(); return found!; }

describe("workspace menu targets", () => {
  it("sidebar sibling menus preserve inactive workspace, folder and file selection", async () => {
    const onSwitchWorkspace = vi.fn(), onOpenFile = vi.fn(), setFolderFilter = vi.fn();
    const onWorkspaceContextMenu = vi.fn(), onFolderContextMenu = vi.fn(), onFileContextMenu = vi.fn();
    const props: ComponentProps<typeof WorkspaceSidebar> = {
      collapsed: false, panel: "files", commentsAvailable: false, mentionCount: 0, onSelectPanel: vi.fn(),
      visibleWorkspaces: [workspace, { ...workspace, id: "other", name: "別の授業" }], activeWorkspaceId: "w",
      workspaceTreeExpanded: true, setWorkspaceTreeExpanded: vi.fn(), expandedFolderIds: new Set(["f"]), setExpandedFolderIds: vi.fn(),
      folders: [folder], files: [file, { ...file, fileId: "nested", title: "小問", folderId: "f" }], rootFolders: [folder], rootFiles: [file],
      effectiveFolderFilter: "all", setFolderFilter, setSearchQuery: vi.fn(), dropTarget: null,
      dropProps: () => ({ onDragOver: vi.fn(), onDragLeave: vi.fn(), onDrop: vi.fn() }),
      onNewButtonClick: vi.fn(), onSwitchWorkspace, onWorkspaceContextMenu, onOpenFile, onFolderContextMenu, onFileContextMenu,
      isRenameEditing: () => false, onStartRename: vi.fn(), onCommitRename: vi.fn(), onCancelRename: vi.fn(),
    };
    act(() => root.render(<WorkspaceSidebar {...props} />));
    expect(container.querySelector("button button")).toBeNull();
    for (const name of ["別の授業", "数学", "問題", "小問"]) await click(container.querySelector(`button[aria-label="${name} の操作"]`)!);
    expect(onWorkspaceContextMenu.mock.calls[0][1]).toBe("other");
    expect(onFolderContextMenu.mock.calls[0][1]).toBe("f");
    expect(onFileContextMenu.mock.calls.map((call) => call[1].fileId)).toEqual(["d", "nested"]);
    expect(onSwitchWorkspace).not.toHaveBeenCalled(); expect(onOpenFile).not.toHaveBeenCalled(); expect(setFolderFilter).not.toHaveBeenCalled();
  });
  it("list folder/file menus do not select/open the row", async () => {
    const onItemClick = vi.fn(), onOpenFolder = vi.fn(), onOpenFile = vi.fn(), onFolderContextMenu = vi.fn(), onOpenFileActionMenu = vi.fn(), onToggleBookmark = vi.fn();
    const common = { folders: [folder], files: [file], sortKey: "name" as const, sortDirection: "asc" as const, emptyVariant: "root" as const,
      dragItem: null, dropTarget: null, dragProps: () => ({ onDragStart: vi.fn(), onDragEnd: vi.fn() }), dropProps: () => ({ onDragOver: vi.fn(), onDragLeave: vi.fn(), onDrop: vi.fn() }), selectedKeys: new Set<string>(), focusedKey: null,
      onItemClick, onItemKeyDown: vi.fn(), onOpenFolder, onFolderContextMenu, onOpenFile, savingFileId: null, saving: false, fileActionMenuFileId: null, onOpenFileActionMenu,
      onCreateDocument: vi.fn(), onClearSearch: vi.fn(), isRenameEditing: () => false, onCommitRename: vi.fn(), onCancelRename: vi.fn(),
      bookmarkedKeys: new Set<string>(["file:d"]), onToggleBookmark };
    act(() => root.render(<WorkspaceItemList {...common} allFolders={[folder]} workspaceName="授業" onRequestSort={vi.fn()} searchActive={false} />));
    for (const name of ["数学", "問題"]) await click(container.querySelector(`button[aria-label="${name} の操作"]`)!);
    expect(onFolderContextMenu).toHaveBeenCalledOnce(); expect(onOpenFileActionMenu).toHaveBeenCalledOnce();
    expect(onItemClick).not.toHaveBeenCalled(); expect(onOpenFolder).not.toHaveBeenCalled(); expect(onOpenFile).not.toHaveBeenCalled();
  });
  it("list bookmark buttons toggle only the bookmark and show the current state", async () => {
    const onItemClick = vi.fn(), onOpenFolder = vi.fn(), onOpenFile = vi.fn(), onToggleBookmark = vi.fn();
    const common = { folders: [folder], files: [file], sortKey: "name" as const, sortDirection: "asc" as const, emptyVariant: "root" as const,
      dragItem: null, dropTarget: null, dragProps: () => ({ onDragStart: vi.fn(), onDragEnd: vi.fn() }), dropProps: () => ({ onDragOver: vi.fn(), onDragLeave: vi.fn(), onDrop: vi.fn() }), selectedKeys: new Set<string>(), focusedKey: null,
      onItemClick, onItemKeyDown: vi.fn(), onOpenFolder, onFolderContextMenu: vi.fn(), onOpenFile, savingFileId: null, saving: false, fileActionMenuFileId: null, onOpenFileActionMenu: vi.fn(),
      onCreateDocument: vi.fn(), onClearSearch: vi.fn(), isRenameEditing: () => false, onCommitRename: vi.fn(), onCancelRename: vi.fn(),
      bookmarkedKeys: new Set<string>(["file:d"]), onToggleBookmark };
    act(() => root.render(<WorkspaceItemList {...common} allFolders={[folder]} workspaceName="授業" onRequestSort={vi.fn()} searchActive={false} />));
    const removeFile = container.querySelector('button[aria-label="問題 のブックマークを外す"]')!;
    expect(removeFile.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector('button[aria-label="数学 をブックマークに追加"]')!.getAttribute("aria-pressed")).toBe("false");
    await click(container.querySelector('button[aria-label="数学 をブックマークに追加"]')!);
    await click(removeFile);
    expect(onToggleBookmark.mock.calls).toEqual([["folder", "f"], ["file", "d"]]);
    expect(onItemClick).not.toHaveBeenCalled(); expect(onOpenFolder).not.toHaveBeenCalled(); expect(onOpenFile).not.toHaveBeenCalled();
  });
  it("the 新規 menu holds only making operations, also inside a folder; the folder's own menu keeps its operations", async () => {
    const making = ["新しい教材", "取り込む…", "新しいフォルダ"];
    const menu = () => document.querySelector('[role="menu"]')!;
    const rows = () => Array.from(menu().querySelectorAll('[role="menuitem"]'), (item) => item.textContent);
    const onCreateDocument = vi.fn();
    const folderMenu = (createOnly: boolean) => (
      <WorkspaceCreateContextMenu
        key={String(createOnly)} menu={{ x: 40, y: 60, folderId: folder.id, createOnly }} folderName={folder.name} onClose={vi.fn()}
        onCreateFolder={vi.fn()} onCreateDocument={onCreateDocument} onImport={vi.fn()} onCreateWorkspace={vi.fn()}
        onShare={vi.fn()} onToggleFolderBookmark={vi.fn()} onRenameFolder={vi.fn()} onDeleteFolder={vi.fn()}
      />
    );
    act(() => root.render(folderMenu(true)));
    expect(menu().getAttribute("aria-label")).toBe("新規");
    expect(rows()).toEqual([...making, "新しいワークスペース"]);
    // 作る先は、開いているフォルダのまま。
    await press("ArrowDown"); await press("Enter"); await settle();
    expect(onCreateDocument.mock.calls).toEqual([[folder.id]]);

    act(() => root.render(folderMenu(false)));
    expect(menu().getAttribute("aria-label")).toBe("数学 の操作");
    expect(rows()).toEqual(["共有する", "ブックマークに追加", "名前を変更", "削除", ...making, "新しいワークスペース"]);

    act(() => root.render(
      <WorkspaceNavContextMenu
        menu={{ x: 40, y: 60, workspaceId: workspace.id }} workspace={workspace} targetIsActive saving={false} deleteDisabled={false} deleteDisabledReason={null}
        onClose={vi.fn()} onShare={vi.fn()} onRename={vi.fn()} onCreateFolder={vi.fn()} onCreateDocument={vi.fn()} onImport={vi.fn()} onDelete={vi.fn()}
      />,
    ));
    expect(menu().getAttribute("aria-label")).toBe("授業 の操作");
    expect(rows()).toEqual(["共有する", "名前を変更", ...making, "ワークスペースを削除"]);
  });
  it("file menu is a named menu: arrows skip disabled actions and Escape gives focus back to the trigger", async () => {
    const trigger = document.createElement("button"); document.body.append(trigger); trigger.focus();
    try {
      act(() => root.render(<FileMenuHarness onRename={vi.fn()} />));
      const menu = document.querySelector('[role="menu"][aria-label="問題 の操作"]');
      expect(menu).not.toBeNull();
      expect(document.activeElement).toBe(menu);
      await press("ArrowDown"); expect(focusedText()).toBe("共有する");
      await press("ArrowDown"); expect(focusedText()).toBe("ブックマークに追加");
      // 「名前を変更」は使えない (canRename=false) ので飛ばす。
      await press("ArrowDown"); expect(focusedText()).toBe("テンプレートに追加");
      await press("Escape"); await settle();
      expect(document.querySelector('[role="menu"]')).toBeNull();
      expect(document.activeElement).toBe(trigger);
    } finally { trigger.remove(); }
  });
  it("file menu keeps focus where its action put it, e.g. on an inline rename field", async () => {
    const trigger = document.createElement("button"); document.body.append(trigger); trigger.focus();
    const field = document.createElement("input"); document.body.append(field);
    try {
      act(() => root.render(<FileMenuHarnessWithRename onRename={() => field.focus()} />));
      await press("ArrowDown"); await press("ArrowDown"); await press("ArrowDown");
      expect(focusedText()).toBe("名前を変更");
      await press("Enter"); await settle();
      expect(document.querySelector('[role="menu"]')).toBeNull();
      expect(document.activeElement).toBe(field);
    } finally { trigger.remove(); field.remove(); }
  });
});

function setupCatalog() {
  let status: SharedCatalogStatus = { state: "ready", actorId: "owner", revision: 1, capabilities: { canStartDocumentShare: true, documentShareSource: "trial", canStartHierarchyShare: true, hierarchySharingEnabled: true, hierarchyShareSource: "trial" } };
  let listener = () => {};
  const catalog: SharedCatalogBridge = {
    billing: vi.fn(async () => {}), recoverLocked: vi.fn(async () => ({ saved: 0, failed: 0 })),
    status: vi.fn(async () => status), refresh: vi.fn(async () => status), setVisible: vi.fn(async () => {}),
    details: vi.fn(async () => null), start: vi.fn(), join: vi.fn(), invite: vi.fn(), changeMember: vi.fn(), revokeInvitation: vi.fn(), end: vi.fn(),
    onChange: vi.fn((next) => { listener = () => next(status); return vi.fn(); }),
  };
  const signInWithGoogle = vi.fn(async () => { status = { ...status, state: "ready", actorId: "owner" }; });
  vi.spyOn(bridgeModule, "getDesktopBridge").mockReturnValue({ sharedCatalog: catalog, collaboration: { signInWithGoogle, info: vi.fn(async () => ({ configured: true })), cancelSignIn: vi.fn() } } as unknown as ReturnType<typeof bridgeModule.getDesktopBridge>);
  return { catalog, signInWithGoogle, change: (next: SharedCatalogStatus) => { status = next; listener(); }, signedOut: () => { status = { ...status, state: "signed-out", actorId: null }; } };
}
describe("sharing settings authority", () => {
  it("automatically logs in once, revalidates exact folder identity and blocks a deleted target", async () => {
    const f = setupCatalog(); f.signedOut();
    vi.mocked(f.catalog.details).mockRejectedValue(new Error("TARGET_UNAVAILABLE"));
    const target = { source: "local" as const, local: { kind: "folder" as const, workspaceId: "original-workspace", folderId: "selected-folder" } };
    act(() => root.render(<WorkspaceSharingDialog target={target} name="数学" onClose={vi.fn()} onChanged={vi.fn()} />));
    await settle(); await settle();
    expect(f.signInWithGoogle).toHaveBeenCalledOnce(); expect(f.catalog.details).toHaveBeenCalledWith(target);
    expect(document.body.textContent).toContain("この項目は利用できなくなりました"); expect(f.catalog.start).not.toHaveBeenCalled();
  });
  it("valid unshared target starts through the typed local contract", async () => {
    const f = setupCatalog(); const local = { kind: "workspace" as const, workspaceId: "w" };
    act(() => root.render(<WorkspaceSharingDialog target={{ source: "local", local }} name="授業" onClose={vi.fn()} onChanged={vi.fn()} />));
    await settle(); await click(button("共有を開始")); expect(f.catalog.start).toHaveBeenCalledWith(local);
  });
  it("viewer sees sharing status without mutation controls, and account switch clears access", async () => {
    const f = setupCatalog();
    const details = { target: { kind: "folder", catalogNodeId: "node" }, name: "数学", sharing: { role: "viewer", capabilities: {} }, members: [{ userId: "viewer", email: "viewer@example.test", role: "viewer", direct: false, directRole: null, inheritanceSources: [], hasHiddenInheritance: true }] } as unknown as CatalogSharingDetails;
    vi.mocked(f.catalog.details).mockResolvedValue(details);
    act(() => root.render(<WorkspaceSharingDialog target={{ source: "shared", shared: details.target }} name="数学" onClose={vi.fn()} onChanged={vi.fn()} />));
    await settle(); expect(document.body.textContent).toContain("親から継承"); expect(document.body.textContent).toContain("変更は管理者に依頼");
    expect(document.body.textContent).not.toContain("招待リンクを作成"); expect(document.body.textContent).not.toContain("共有を停止");
    vi.mocked(f.catalog.details).mockRejectedValue(new Error("FORBIDDEN"));
    await act(async () => f.change({ state: "ready", actorId: "other", revision: 2 }));
    await settle(); expect(document.body.textContent).toContain("この項目は利用できなくなりました");
  });
});

it("unchanged status notifications from a details read settle without a request loop", async () => {
  const f = setupCatalog();
  vi.mocked(f.catalog.details).mockImplementation(async () => {
    f.change(await f.catalog.status());
    return null;
  });
  act(() => root.render(<WorkspaceSharingDialog target={{ source: "local", local: { kind: "workspace", workspaceId: "w" } }} name="授業" onClose={vi.fn()} onChanged={vi.fn()} />));
  await settle(); await settle();
  expect(f.catalog.details).toHaveBeenCalledOnce(); expect(button("共有を開始").disabled).toBe(false);
});

it("admin manages editor/viewer but cannot change admins or stop the root; offline keeps details", async () => {
  const f = setupCatalog();
  const member = { userId: "editor", email: "editor@example.test", role: "editor", direct: true, directRole: "editor", inheritanceSources: [], hasHiddenInheritance: false };
  const details = { target: { kind: "workspace", catalogNodeId: "node" }, name: "授業", sharing: { role: "admin", capabilities: { invite: true, manageEditorViewer: true, appointAdmin: false, stopRootShare: false, deleteRootShare: false } },
    members: [member, { ...member, userId: "admin", email: "admin@example.test", role: "admin", directRole: "admin" },
      { ...member, userId: "inherited", email: "inherited@example.test", role: "admin", directRole: "viewer", inheritanceSources: [{ catalogNodeId: "parent", name: "学校", role: "admin" }] }] } as unknown as CatalogSharingDetails;
  vi.mocked(f.catalog.details).mockResolvedValue(details);
  act(() => root.render(<WorkspaceSharingDialog target={{ source: "shared", shared: details.target }} name="授業" onClose={vi.fn()} onChanged={vi.fn()} />));
  await settle();
  expect(document.body.textContent).toContain("学校から継承：管理者");
  expect(document.querySelector('[aria-label="editor@example.test の権限"]')).toBeTruthy();
  expect(document.querySelector('[aria-label="admin@example.test の権限"]')).toBeNull();
  expect(document.querySelector('[aria-label="inherited@example.test の権限"]')).toBeNull();
  // Each role is stated once; the old "effective access" and "direct access" lines are gone.
  expect(document.body.textContent).not.toContain("実効権限");
  expect(document.body.textContent).not.toContain("直接の権限");
  expect(document.body.textContent).not.toContain("共有を停止"); expect(document.body.textContent).not.toContain("サーバーから削除");
  vi.mocked(f.catalog.details).mockRejectedValue(new Error("OFFLINE"));
  await act(async () => f.change({ state: "offline", actorId: "owner", revision: 1 })); await settle();
  expect(document.body.textContent).toContain("学校から継承：管理者");
  expect(button("招待リンクを作成").disabled).toBe(true);
  expect(document.body.textContent).not.toContain("この項目は利用できなくなりました");
});

it("join retains the submitted token through Google authentication", async () => {
  const { WorkspaceJoinDialog } = await import("./WorkspaceJoinDialog");
  const f = setupCatalog();
  const onJoined = vi.fn();
  const result = { target: { kind: "folder" as const, catalogNodeId: "folder" as CatalogSharingDetails["target"]["catalogNodeId"] }, workspaceId: "shared-items", folderId: "received-folder" };
  vi.mocked(f.catalog.join).mockResolvedValue(result);
  act(() => root.render(<WorkspaceJoinDialog onClose={vi.fn()} onJoined={onJoined} />));
  const input = document.querySelector("input")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, `  ${"a".repeat(43)}  `); input.dispatchEvent(new Event("input", { bubbles: true })); });
  expect(button("参加する").disabled).toBe(true);
  expect(f.catalog.join).not.toHaveBeenCalled();
  await reviewSource();
  await click(button("参加する"));
  expect(f.signInWithGoogle).toHaveBeenCalledOnce(); expect(f.catalog.join).toHaveBeenCalledWith("a".repeat(43)); expect(onJoined).toHaveBeenCalledWith(result);
});

it("a full share tells the invitee why joining failed instead of offering a plan", async () => {
  const { WorkspaceJoinDialog } = await import("./WorkspaceJoinDialog");
  const f = setupCatalog();
  vi.mocked(bridgeModule.getDesktopBridge()!.collaboration!.info).mockResolvedValue({ configured: true, user: { actorId: "guest" }, sessions: [], restrictedFileIds: [] } as never);
  vi.mocked(f.catalog.join).mockRejectedValue(new Error("Error invoking remote method 'shared-catalog:join': Error: PARTICIPANT_LIMIT"));
  act(() => root.render(<WorkspaceJoinDialog onClose={vi.fn()} onJoined={vi.fn()} />));
  const input = document.querySelector("input")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "b".repeat(43)); input.dispatchEvent(new Event("input", { bubbles: true })); });
  await reviewSource();
  await click(button("参加する"));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("参加人数が上限");
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
});

it.each([
  ["a refused invitation", "ACCESS_DENIED", true, "この招待では参加できませんでした"],
  ["a member link for an account without access", "TARGET_UNAVAILABLE", false, "招待リンクを送ってもらってください"],
  ["an unreachable server", "CATALOG_OFFLINE", true, "共有サーバーと同期できませんでした"],
  ["an unrecognized failure", "ACCOUNT_CHANGED", true, "操作を完了できませんでした"],
])("join names what to do about %s", async (_case, code, invited, copy) => {
  const { WorkspaceJoinDialog } = await import("./WorkspaceJoinDialog");
  const { createShareLink } = await import("@/features/collaboration/model/share-link");
  const f = setupCatalog();
  vi.mocked(bridgeModule.getDesktopBridge()!.collaboration!.info).mockResolvedValue({ configured: true, user: { actorId: "guest" }, sessions: [], restrictedFileIds: [] } as never);
  const target = { kind: "document", catalogNodeId: "12345678-1234-4234-8234-123456789012" } as CatalogSharingDetails["target"];
  const failure = (method: string) => new Error(`Error invoking remote method 'shared-catalog:${method}': Error: ${code}`);
  vi.mocked(f.catalog.join).mockRejectedValue(failure("join"));
  f.catalog.openLink = vi.fn(async () => { throw failure("open-link"); });
  act(() => root.render(<WorkspaceJoinDialog initialValue={createShareLink(target, invited ? "c".repeat(43) : undefined)} onClose={vi.fn()} onJoined={vi.fn()} />));
  await reviewSource();
  await click(button(invited ? "参加する" : "共有項目を開く"));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(copy);
});

it("unconfigured desktop never starts a Google authentication attempt", async () => {
  const f = setupCatalog(); f.signedOut();
  vi.mocked(bridgeModule.getDesktopBridge()!.collaboration!.info).mockResolvedValue({ configured: false, user: null, sessions: [], restrictedFileIds: [] });
  act(() => root.render(<WorkspaceSharingDialog target={{ source: "local", local: { kind: "document", fileId: "chosen" } }} name="問題" onClose={vi.fn()} onChanged={vi.fn()} />));
  await settle(); await settle();
  expect(document.body.textContent).toContain("このアプリでは共有が設定されていません"); expect(f.signInWithGoogle).not.toHaveBeenCalled();
});

it("a valid target can be shared after automatic login without changing its identity", async () => {
  const f = setupCatalog(); f.signedOut();
  const local = { kind: "document" as const, fileId: "chosen-before-login" };
  act(() => root.render(<WorkspaceSharingDialog target={{ source: "local", local }} name="問題" onClose={vi.fn()} onChanged={vi.fn()} />));
  await settle(); await settle();
  await click(button("共有を開始"));
  expect(f.signInWithGoogle).toHaveBeenCalledOnce(); expect(f.catalog.start).toHaveBeenCalledWith(local);
});

describe("workspace for materials opened from links", () => {
  const copy = "公開サイトのリンクから開いた教材が入るワークスペースと、その中のフォルダは共有できません。教材は1件ずつ共有できます。共有したい教材を開き、「共有」を選んでください。";
  const free = { canStartDocumentShare: true, documentShareSource: "free" as const, hierarchySharingEnabled: true, canStartHierarchyShare: false, hierarchyShareSource: "none" as const, participantLimit: 1 };
  it.each([
    { kind: "workspace" as const, local: { kind: "workspace" as const, workspaceId: "linked" } },
    { kind: "folder" as const, local: { kind: "folder" as const, workspaceId: "linked", folderId: "f" } },
  ])("says why its $kind cannot be shared, without signing in, a plan, or a start button", async ({ local }) => {
    const f = setupCatalog(); f.signedOut();
    act(() => root.render(<WorkspaceSharingDialog target={{ source: "local", local }} name="リンクから開いた教材" notShareable onClose={vi.fn()} onChanged={vi.fn()} />));
    await settle(); await settle();
    expect(document.body.textContent).toContain(copy);
    expect(f.signInWithGoogle).not.toHaveBeenCalled();
    expect(Array.from(document.querySelectorAll("button")).some(item => item.textContent === "共有を開始")).toBe(false);
    expect(f.catalog.start).not.toHaveBeenCalled();
    // Signed in on a plan that cannot share folders, it still explains this instead of offering the plan.
    await act(async () => f.change({ state: "ready", actorId: "owner", revision: 2, capabilities: free })); await settle();
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.body.textContent).toContain(copy);
  });
  it("shows the same reason when the app refuses a share the screen did not know about", async () => {
    const f = setupCatalog();
    vi.mocked(f.catalog.start).mockRejectedValue(new Error("Error invoking remote method 'shared-catalog:start': Error: LINKED_MATERIALS_NOT_SHAREABLE"));
    const local = { kind: "workspace" as const, workspaceId: "linked" };
    act(() => root.render(<WorkspaceSharingDialog target={{ source: "local", local }} name="リンクから開いた教材" onClose={vi.fn()} onChanged={vi.fn()} />));
    await settle(); await click(button("共有を開始")); await settle();
    expect(f.catalog.start).toHaveBeenCalledWith(local);
    expect(document.body.textContent).toContain(copy);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
  it("says why a material with sections or handwriting (2.1) is not shared yet", async () => {
    const f = setupCatalog();
    vi.mocked(f.catalog.start).mockRejectedValue(new Error("Error invoking remote method 'shared-catalog:start': Error: NEWER_FORMAT_NOT_SHAREABLE"));
    const local = { kind: "document" as const, fileId: "note" };
    act(() => root.render(<WorkspaceSharingDialog target={{ source: "local", local }} name="手書きのノート" onClose={vi.fn()} onChanged={vi.fn()} />));
    await settle(); await click(button("共有を開始")); await settle();
    expect(f.catalog.start).toHaveBeenCalledWith(local);
    expect(document.querySelector('[role="status"]')?.textContent).toBe(createTranslator("ja", "chrome")("collaboration.newerFormatNotShareable"));
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("Pro paywall entry", () => {
  const free = { canStartDocumentShare: true, documentShareSource: "free" as const, hierarchySharingEnabled: true, canStartHierarchyShare: false, hierarchyShareSource: "none" as const, participantLimit: 1 };
  const dialogs = () => Array.from(document.querySelectorAll('[role="dialog"]'));
  it("opens the paywall at once, with the reason, when a free owner shares a folder", async () => {
    const f = setupCatalog();
    f.change({ state: "ready", actorId: "owner", revision: 1, capabilities: free });
    const onClose = vi.fn();
    const local = { kind: "folder" as const, workspaceId: "w", folderId: "f" };
    act(() => root.render(<WorkspaceSharingDialog target={{ source: "local", local }} name="数学" onClose={onClose} onChanged={vi.fn()} />));
    await settle();
    expect(dialogs()).toHaveLength(1);
    expect(dialogs()[0].querySelector("h2")?.textContent).toBe("フォルダとワークスペースは共有できません");
    expect(dialogs()[0].textContent).toContain("フォルダやワークスペースごとの共有はProプランの機能です。");
    expect(dialogs()[0].textContent).toContain("$9");
    expect(dialogs()[0].textContent).toContain("教材ごとに閲覧者を含め15人まで招待（所有者を除く）");
    expect(f.catalog.start).not.toHaveBeenCalled();
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(onClose).toHaveBeenCalled();
  });
  it("opens the paywall at once when the free document share is already used", async () => {
    const f = setupCatalog();
    f.change({ state: "ready", actorId: "owner", revision: 1, capabilities: { ...free, canStartDocumentShare: false } });
    act(() => root.render(<WorkspaceSharingDialog target={{ source: "local", local: { kind: "document", fileId: "d" } }} name="問題" onClose={vi.fn()} onChanged={vi.fn()} />));
    await settle();
    expect(dialogs()).toHaveLength(1);
    expect(dialogs()[0].querySelector("h2")?.textContent).toBe("この教材は共有できません");
    expect(dialogs()[0].textContent).toContain("同時に共有できる教材は1件です");
  });
  const refusal = (code: string) => new Error(`Error invoking remote method 'shared-catalog:start': Error: ${code}`);
  /** The person starts to share, and the app or the server refuses it with this code. */
  const startRefused = async (code: string, local: LocalSharingTarget = { kind: "document", fileId: "d" }, before = free) => {
    const f = setupCatalog();
    f.change({ state: "ready", actorId: "owner", revision: 1, capabilities: before });
    vi.mocked(f.catalog.start).mockRejectedValue(refusal(code));
    return { ...f, start: async () => {
      act(() => root.render(<WorkspaceSharingDialog target={{ source: "local", local }} name="問題" onClose={vi.fn()} onChanged={vi.fn()} />));
      await settle(); await click(button("共有を開始")); await settle();
      expect(f.catalog.start).toHaveBeenCalledWith(local);
    } };
  };
  const heading = () => dialogs().at(-1)?.querySelector("h2")?.textContent;
  const errorLine = () => document.querySelector('[role="alert"]')?.textContent;
  it.each(["DOCUMENT_LIMIT", "PAYLOAD_LIMIT"])("size: says that a material is too large, and offers no plan (%s)", async (code) => {
    const { start } = await startRefused(code);
    await start();
    expect(dialogs()).toHaveLength(1);
    expect(heading()).toBe("「問題」を共有");
    expect(document.querySelector('[role="status"]')?.textContent).toBe("この教材は大きすぎるため共有できません");
    expect(errorLine()).toBeUndefined();
  });
  it("size: says it of a material inside a folder or workspace", async () => {
    const { start } = await startRefused("DOCUMENT_LIMIT", { kind: "workspace", workspaceId: "w" }, { ...free, canStartHierarchyShare: true });
    await start();
    expect(dialogs()).toHaveLength(1);
    expect(document.querySelector('[role="status"]')?.textContent).toBe("大きすぎて共有できない教材が入っています");
  });
  it("number of materials: opens the paywall instead of an error line", async () => {
    const { start } = await startRefused("FREE_DOCUMENT_LIMIT");
    await start();
    expect(dialogs()).toHaveLength(2);
    expect(heading()).toBe("この教材は共有できません");
    expect(dialogs()[1].textContent).toContain("同時に共有できる教材は1件です");
    expect(errorLine()).toBeUndefined();
  });
  it("number of materials: opens the paywall when the server refuses without a reason and the plan read again does not allow it", async () => {
    // Another device of the person has shared a material since this dialog opened.
    const { start, catalog, change } = await startRefused("ACCESS_DENIED");
    vi.mocked(catalog.refresh).mockImplementation(async () => { change({ state: "ready", actorId: "owner", revision: 1, capabilities: { ...free, canStartDocumentShare: false } }); return catalog.status(); });
    await start();
    expect(dialogs()).toHaveLength(1);
    expect(heading()).toBe("この教材は共有できません");
    expect(dialogs()[0].textContent).toContain("同時に共有できる教材は1件です");
    expect(errorLine()).toBeUndefined();
  });
  it("number of people: opens the paywall when the server refuses the invitation for it", async () => {
    const f = setupCatalog();
    f.change({ state: "ready", actorId: "owner", revision: 1, capabilities: { ...free, participantLimit: undefined } });
    const details = { target: { kind: "document", catalogNodeId: "node" }, name: "問題", sharing: { role: "owner", placement: "owned", capabilities: { invite: true } }, members: [] } as unknown as CatalogSharingDetails;
    vi.mocked(f.catalog.details).mockResolvedValue(details);
    vi.mocked(f.catalog.invite).mockRejectedValue(refusal("PARTICIPANT_LIMIT"));
    act(() => root.render(<WorkspaceSharingDialog target={{ source: "shared", shared: details.target }} name="問題" onClose={vi.fn()} onChanged={vi.fn()} />));
    await settle(); await click(button("招待リンクを作成")); await settle();
    expect(f.catalog.invite).toHaveBeenCalled();
    expect(dialogs()).toHaveLength(2);
    expect(heading()).toBe("これ以上招待できません");
    expect(errorLine()).toBeUndefined();
  });
  // Codes which have one of the others as a part, and a refusal without a reason while the plan allows the share.
  it.each(["AUTH_PROVIDER_PAYLOAD_LIMIT", "PRESENCE_PAYLOAD_LIMIT", "RATE_LIMIT", "NETWORK_UNAVAILABLE", "ACCESS_DENIED"])("anything else: keeps the start and says that it failed (%s)", async (code) => {
    const { start, catalog } = await startRefused(code);
    await start();
    expect(dialogs()).toHaveLength(1);
    expect(errorLine()).toBe(createTranslator("ja", "chrome")("collaboration.error"));
    // It can be tried again, and then works.
    vi.mocked(catalog.start).mockResolvedValue({} as CatalogSharingDetails);
    await click(button("共有を開始")); await settle();
    expect(errorLine()).toBeUndefined();
  });
  it("opens the paywall when a free owner invites a second participant or picks the admin role", async () => {
    const f = setupCatalog();
    f.change({ state: "ready", actorId: "owner", revision: 1, capabilities: free });
    const member = { userId: "owner", email: "owner@example.test", role: "owner", direct: true, directRole: "owner", inheritanceSources: [], hasHiddenInheritance: false };
    const details = { target: { kind: "document", catalogNodeId: "node" }, name: "問題", sharing: { role: "owner", placement: "owned", capabilities: { invite: true, manageEditorViewer: true, appointAdmin: false, stopRootShare: true, deleteRootShare: true } },
      members: [member, { ...member, userId: "editor", email: "editor@example.test", role: "editor", directRole: "editor" }] } as unknown as CatalogSharingDetails;
    vi.mocked(f.catalog.details).mockResolvedValue(details);
    act(() => root.render(<WorkspaceSharingDialog target={{ source: "shared", shared: details.target }} name="問題" onClose={vi.fn()} onChanged={vi.fn()} />));
    await settle();
    await click(button("招待リンクを作成"));
    expect(f.catalog.invite).not.toHaveBeenCalled();
    expect(dialogs()[1].querySelector("h2")?.textContent).toBe("これ以上招待できません");
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(dialogs()).toHaveLength(1);

    await click(document.querySelector('[aria-label="招待する人の権限"]')!);
    const admin = Array.from(document.querySelectorAll('[role="option"]')).find((option) => option.textContent?.startsWith("管理者"))!;
    expect(admin.textContent).toContain("Pro");
    await click(admin);
    expect(dialogs()[1].querySelector("h2")?.textContent).toBe("管理者を設定できません");
  });
  it("keeps individual documents free and disabled servers out of the paywall", async () => {
    const f = setupCatalog();
    f.change({ state: "ready", actorId: "owner", revision: 1, capabilities: free });
    act(() => root.render(<WorkspaceSharingDialog target={{ source: "local", local: { kind: "document", fileId: "d" } }} name="問題" onClose={vi.fn()} onChanged={vi.fn()} />));
    await settle();
    expect(button("共有を開始").disabled).toBe(false);
    expect(dialogs()).toHaveLength(1);
    f.change({ state: "ready", actorId: "owner", revision: 1, capabilities: { ...free, canStartDocumentShare: true, documentShareSource: "free" as const, hierarchySharingEnabled: false } });
    act(() => root.render(<WorkspaceSharingDialog target={{ source: "local", local: { kind: "workspace", workspaceId: "w" } }} name="授業" onClose={vi.fn()} onChanged={vi.fn()} />));
    await settle();
    expect(button("共有を開始").disabled).toBe(true);
    expect(document.body.textContent).toContain("この項目の共有を開始できません");
    expect(dialogs()).toHaveLength(1);
  });
});

describe("an app without plans (the iPad app)", () => {
  const free = { canStartDocumentShare: true, documentShareSource: "free" as const, hierarchySharingEnabled: true, canStartHierarchyShare: false, hierarchyShareSource: "none" as const, participantLimit: 1, billingAvailable: true };
  const owner = { userId: "owner", email: "owner@example.test", role: "owner", direct: true, directRole: "owner", inheritanceSources: [], hasHiddenInheritance: false };
  const details = { target: { kind: "document", catalogNodeId: "node", sharedDocumentId: "shared" }, name: "問題", sharing: { role: "owner", placement: "owned", capabilities: { invite: true, manageEditorViewer: true, appointAdmin: false, stopRootShare: true, deleteRootShare: true } },
    members: [owner, { ...owner, userId: "editor", email: "editor@example.test", role: "editor", directRole: "editor" }] } as unknown as CatalogSharingDetails;
  const local = { source: "local" as const, local: { kind: "document" as const, fileId: "d" } };
  /** `getDesktopBridge` has nothing: all of it goes through what the app gives. */
  function app(capabilities: SharedCatalogStatus["capabilities"] = free) {
    vi.spyOn(bridgeModule, "getDesktopBridge").mockReturnValue(null);
    const catalog = { status: vi.fn(async () => ({ state: "ready" as const, actorId: "owner", revision: 1, capabilities })), refresh: vi.fn(), details: vi.fn(async () => null as CatalogSharingDetails | null),
      invite: vi.fn(async () => ({ token: "token", tokenHash: "hash" })), changeMember: vi.fn(), revokeInvitation: vi.fn(), end: vi.fn(async () => {}), onChange: vi.fn(() => () => {}) };
    const auth = { info: vi.fn(async () => ({ configured: true, user: null, sessions: [], restrictedFileIds: [] })), signInWithGoogle: vi.fn(), cancelSignIn: vi.fn() };
    return { catalog, auth, copy: vi.fn(async () => {}) } as unknown as SharingServices & { catalog: typeof catalog };
  }
  const show = async (services: SharingServices, props: Partial<ComponentProps<typeof WorkspaceSharingDialog>> = {}) => {
    act(() => root.render(<WorkspaceSharingDialog target={local} name="問題" onClose={vi.fn()} onChanged={vi.fn()} services={services} {...props} />));
    await settle();
  };
  const shown = () => document.querySelector('[role="dialog"]')!.textContent;
  const sold = /Pro|プロ|\$|円|アップグレード|トライアル/;

  it("says in words that the free share is used, without a plan, a price or a way to buy", async () => {
    await show(app({ ...free, canStartDocumentShare: false }));
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.querySelector('[role="status"]')?.textContent).toBe("無料プランで同時に共有できる教材は1件です。共有中の教材を停止すると、この教材を共有できます。");
    expect(Array.from(document.querySelectorAll("button")).map(item => item.textContent)).not.toContain("共有を開始");
    expect(shown()).not.toMatch(sold);
  });
  it("says the same when the server refuses, and tells apart what is too large or in conflict", async () => {
    const services = app();
    const startTarget = vi.fn(async () => { throw new Error("FREE_DOCUMENT_LIMIT"); });
    await show(services, { startTarget });
    await click(button("共有を開始"));
    expect(shown()).toContain("無料プランで同時に共有できる教材は1件です。");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    act(() => root.render(null));
    startTarget.mockImplementation(async () => { throw new Error("DOCUMENT_LIMIT"); });
    await show(services, { startTarget });
    await click(button("共有を開始"));
    expect(shown()).toContain("この教材は大きすぎるため共有できません");
    act(() => root.render(null));
    startTarget.mockImplementation(async () => { throw new Error("NOTE_IN_CONFLICT"); });
    await show(services, { startTarget });
    await click(button("共有を開始"));
    expect(shown()).toContain("この教材は同期に競合があるため共有できません");
  });
  it("says it as well when the server refuses without a reason, and the plan read again is what does not allow it", async () => {
    const services = app();
    services.catalog.refresh.mockImplementation(async () => {
      services.catalog.status.mockResolvedValue({ state: "ready", actorId: "owner", revision: 2, capabilities: { ...free, canStartDocumentShare: false } });
    });
    const startTarget = vi.fn(async () => { throw new Error("ACCESS_DENIED"); });
    await show(services, { startTarget });
    await click(button("共有を開始")); await settle();
    expect(document.querySelector('[role="status"]')?.textContent).toContain("無料プランで同時に共有できる教材は1件です。");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(shown()).not.toMatch(sold);
  });
  it("offers the roles a free owner can give, and stops a second invitation with the same words", async () => {
    const services = app();
    services.catalog.details.mockResolvedValue(details);
    await show(services, { target: { source: "shared", shared: details.target } });
    await click(document.querySelector('[aria-label="招待する人の権限"]')!);
    expect(Array.from(document.querySelectorAll('[role="option"]')).map(option => option.textContent)).toEqual(["編集者", "閲覧者"]);
    await click(button("招待リンクを作成"));
    expect(services.catalog.invite).not.toHaveBeenCalled();
    expect(shown()).toContain("無料プランで招待できるのは、所有者以外に閲覧者を含め1人までです");
    expect(shown()).not.toMatch(sold);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  });
  it("copies through the app, shows no link which the app cannot open, and ends the sharing there", async () => {
    const services = app({ ...free, participantLimit: 5 });
    services.catalog.details.mockResolvedValue(details);
    await show(services, { target: { source: "shared", shared: details.target } });
    expect(document.querySelector("a")).toBeNull();
    await click(button("招待リンクを作成"));
    await click(button("招待リンクをコピー"));
    expect(services.copy).toHaveBeenCalledWith(expect.stringMatching(/^sigma-studio:\/\/share\/document\/node#invitation=token$/));
    await click(button("共有を停止"));
    await click(button("共有を停止"));
    expect(services.catalog.end).toHaveBeenCalledWith(details.target, "stop");
  });
});

it("shows and copies distinct member and invitation links for the selected item", async () => {
  const { createShareLink } = await import("@/features/collaboration/model/share-link");
  const f = setupCatalog();
  const details = { target: { kind: "folder", catalogNodeId: "12345678-1234-4234-8234-123456789012" }, name: "数学", sharing: { role: "owner", capabilities: { invite: true } }, members: [] } as unknown as CatalogSharingDetails;
  vi.mocked(f.catalog.details).mockResolvedValue(details);
  vi.mocked(f.catalog.invite).mockResolvedValue({ token: "t".repeat(43), tokenHash: "hash" });
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  try {
    act(() => root.render(<WorkspaceSharingDialog target={{ source: "shared", shared: details.target }} name="数学" onClose={vi.fn()} onChanged={vi.fn()} />));
    await settle();
    expect(document.querySelector("a")?.getAttribute("href")).toBe(createShareLink(details.target));
    await click(document.querySelector('[aria-label="リンクをコピー"]')!);
    expect(writeText).toHaveBeenLastCalledWith(createShareLink(details.target));
    await click(button("招待リンクを作成"));
    await click(document.querySelector('[aria-label="招待リンクをコピー"]')!);
    expect(writeText).toHaveBeenLastCalledWith(createShareLink(details.target, "t".repeat(43)));
  } finally { vi.unstubAllGlobals(); }
});
it("opens a member link without accepting an invitation and preserves the target through login", async () => {
  const { WorkspaceJoinDialog } = await import("./WorkspaceJoinDialog");
  const { createShareLink } = await import("@/features/collaboration/model/share-link");
  const f = setupCatalog(); const onJoined = vi.fn();
  const target = { kind: "document", catalogNodeId: "12345678-1234-4234-8234-123456789012" } as CatalogSharingDetails["target"];
  const result = { target, workspaceId: "w", fileId: "device-specific-file" };
  f.catalog.openLink = vi.fn(async () => result);
  act(() => root.render(<WorkspaceJoinDialog initialValue={createShareLink(target)} onClose={vi.fn()} onJoined={onJoined} />));
  await settle(); await settle();
  expect(f.signInWithGoogle).not.toHaveBeenCalled(); expect(f.catalog.openLink).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("共有元の所有者を確認できません");
  await reviewSource();
  await click(button("共有項目を開く"));
  expect(f.signInWithGoogle).toHaveBeenCalledOnce(); expect(f.catalog.openLink).toHaveBeenCalledWith(target);
  expect(f.catalog.join).not.toHaveBeenCalled(); expect(onJoined).toHaveBeenCalledWith(result);
});

it("canceling a shared link has no membership or navigation side effects, and editing resets consent", async () => {
  const { WorkspaceJoinDialog } = await import("./WorkspaceJoinDialog");
  const f = setupCatalog(); const onClose = vi.fn(); const onJoined = vi.fn();
  act(() => root.render(<WorkspaceJoinDialog initialValue={"a".repeat(43)} onClose={onClose} onJoined={onJoined} />));
  await reviewSource();
  const input = document.querySelector('input:not([type="checkbox"])')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "b".repeat(43)); input.dispatchEvent(new Event("input", { bubbles: true })); });
  expect(button("参加する").disabled).toBe(true);
  await click(button("キャンセル"));
  expect(onClose).toHaveBeenCalledOnce();
  expect(f.signInWithGoogle).not.toHaveBeenCalled();
  expect(f.catalog.join).not.toHaveBeenCalled();
  expect(onJoined).not.toHaveBeenCalled();
});

it("shows server-owned metadata only for an accessible member link, not an invitation's unverified target", async () => {
  const { WorkspaceJoinDialog } = await import("./WorkspaceJoinDialog");
  const { createShareLink } = await import("@/features/collaboration/model/share-link");
  const f = setupCatalog();
  vi.mocked(bridgeModule.getDesktopBridge()!.collaboration!.info).mockResolvedValue({ configured: true, user: { actorId: "guest" }, sessions: [], restrictedFileIds: [] } as never);
  const target = { kind: "document", catalogNodeId: "12345678-1234-4234-8234-123456789012" } as CatalogSharingDetails["target"];
  vi.mocked(f.catalog.details).mockResolvedValue({ target, name: "数学教材", sharing: { ownerId: "owner" }, members: [{ userId: "owner", email: "owner@example.test" }] } as CatalogSharingDetails);
  act(() => root.render(<WorkspaceJoinDialog initialValue={createShareLink(target)} onClose={vi.fn()} onJoined={vi.fn()} />));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
  expect(document.body.textContent).toContain("数学教材");
  expect(document.body.textContent).toContain("owner@example.test");
  expect(f.catalog.join).not.toHaveBeenCalled();
  vi.mocked(f.catalog.details).mockClear();
  act(() => root.render(<WorkspaceJoinDialog key="invite" initialValue={createShareLink(target, "a".repeat(43))} onClose={vi.fn()} onJoined={vi.fn()} />));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
  expect(f.catalog.details).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("共有元の所有者を確認できません");
  expect(document.body.textContent).not.toContain("owner@example.test");
});

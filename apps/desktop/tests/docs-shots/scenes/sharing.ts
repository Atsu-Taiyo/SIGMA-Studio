import { randomUUID } from "node:crypto";
import { expect, type ElectronApplication, type Page } from "@playwright/test";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { toBase64 } from "@/features/collaboration/model/protocol";
import type { SessionInfo } from "@/features/collaboration/model/bridge";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { addDocument, body, FIXED_TIME, decorateOverview, openDocument, resetClock, scrollToTop, selectText, stubAccount, type Session } from "../harness";
import { finishedSample } from "../fixtures";
import { dropSampleMaterial, shortDocument, toWorkspace } from "../library";
import type { Scenes } from "./types";

/**
 * Sharing is shown with the real dialogs, menus and lists; only the sharing service's answers are
 * stubbed at the main-process IPC boundary (as `tests/electron/comment-mentions.spec.ts` does).
 */
const ME = { actorId: "takahashi", displayName: "高橋", email: "takahashi@example.jp" };
const DOCUMENT_NODE = "8c3a6a51-2f4b-4c1e-9d7a-3b5e2f1a6c40";
const WORKSPACE_NODE = "5d1f0c2e-7a4b-4e8d-a1c3-9f2b6e4d8a10";
const SHARED_ITEM_NODE = "2b7e9a14-3c5d-4f61-8e2a-7d9c1b3f5e20";
/** An invitation token has the server's shape: 43 URL-safe characters. */
const INVITATION = "Q2hvY29TY2hvb2xzRG9jc1NjcmVlbnNob3RJbnZpdGU";
const SHARED_WORKSPACE = "数学科（共有）";
const SHARED_FOLDERS = ["テスト", "2年", "1年"];
const SHARED_MATERIALS = [
  { title: "授業プリントの型", text: "毎回の授業プリントのひな形です。" },
  { title: "共通の小テスト（二次関数）", text: "学年共通の小テストです。" },
];

const ALL = {
  read: true, editDocument: true, createChildren: true, rename: true, move: true, deleteDescendants: true, invite: true,
  manageEditorViewer: true, appointAdmin: true, stopRootShare: true, deleteRootShare: true, restoreDocument: true, startHierarchyShare: true,
};
const EDITOR = { ...ALL, invite: false, manageEditorViewer: false, appointAdmin: false, stopRootShare: false, deleteRootShare: false, startHierarchyShare: false };

type Role = "owner" | "admin" | "editor" | "viewer";
const member = (userId: string, role: Role) => ({
  userId, email: `${userId}@example.jp`, role, direct: true, directRole: role, inheritanceSources: [], hasHiddenInheritance: false,
});
const sharing = (kind: "workspace" | "folder" | "document", catalogNodeId: string, placement: "owned" | "incoming", isShareRoot = true) => ({
  target: { kind, catalogNodeId },
  ownerId: placement === "owned" ? ME.actorId : "sato",
  createdBy: placement === "owned" ? ME.actorId : "sato",
  role: placement === "owned" ? "owner" : "editor",
  capabilities: placement === "owned" ? ALL : EDITOR,
  state: "active",
  placement,
  isShareRoot,
});
/** The sharing service lists every folder and material of a shared workspace as shared, not only the workspace. */
const sharedWorkspace = (placement: "owned" | "incoming") => Object.fromEntries([
  [SHARED_WORKSPACE, sharing("workspace", WORKSPACE_NODE, placement)],
  ...SHARED_FOLDERS.map((name) => [name, sharing("folder", randomUUID(), placement, false)]),
  ...SHARED_MATERIALS.map(({ title }) => [title, sharing("document", randomUUID(), placement, false)]),
]);

/** The sharing service's answers for a document and a workspace this account shares. */
export async function stubSharing(app: ElectronApplication, documentTitle: string): Promise<void> {
  const details = {
    document: {
      target: { kind: "document", catalogNodeId: DOCUMENT_NODE }, name: documentTitle,
      sharing: sharing("document", DOCUMENT_NODE, "owned"),
      members: [member("takahashi", "owner"), member("sato", "editor"), member("tanaka", "viewer")],
    },
    workspace: {
      target: { kind: "workspace", catalogNodeId: WORKSPACE_NODE }, name: SHARED_WORKSPACE,
      sharing: sharing("workspace", WORKSPACE_NODE, "owned"),
      members: [member("takahashi", "owner"), member("sato", "admin"), member("tanaka", "editor"), member("suzuki", "viewer")],
    },
  };
  await app.evaluate(({ ipcMain }, { details, invitation }) => {
    const answer = (route: string, handler: (...args: unknown[]) => unknown) => {
      ipcMain.removeHandler(route);
      ipcMain.handle(route, (_event, ...args) => handler(...args));
    };
    answer("shared-catalog:details", (target) => {
      const ref = target as { source: string; local?: { kind: string }; shared?: { kind: string } };
      const kind = ref.source === "local" ? ref.local?.kind : ref.shared?.kind;
      return kind === "document" ? details.document : details.workspace;
    });
    answer("shared-catalog:invite", () => ({ token: invitation, tokenHash: "docs-shots" }));
  }, { details, invitation: INVITATION });
}

/** The material is open as a shared document: its session, members and the comment mentions. */
async function stubSharedSession(app: ElectronApplication, fileId: string, document: ReturnType<typeof finishedSample>): Promise<void> {
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "docs-shots-shared", epoch: 1 });
  const session: SessionInfo = {
    binding: { localFileId: fileId, docId: document.docId, sharedDocumentId: "docs-shots-shared", epoch: 1, protocol: 1 } as SessionInfo["binding"],
    state: toBase64(shared.snapshot()), actorId: ME.actorId, role: "owner", status: "saved", assets: {},
  };
  await app.evaluate(({ ipcMain }, { session, me }) => {
    const answer = (name: string, handler: (...args: unknown[]) => unknown) => {
      ipcMain.removeHandler(`collaboration:${name}`);
      ipcMain.handle(`collaboration:${name}`, (_event, ...args) => handler(...args));
    };
    answer("info", () => ({ configured: true, user: me, sessions: [session], restrictedFileIds: [] }));
    answer("members", () => [
      { user_id: "takahashi", role: "owner", email: "takahashi@example.jp" },
      { user_id: "sato", role: "editor", email: "sato@example.jp" },
      { user_id: "tanaka", role: "viewer", email: "tanaka@example.jp" },
    ]);
    for (const name of ["update", "view", "visible-files", "presence", "flush"]) answer(name, () => undefined);
  }, { session, me: ME });
}

export const shareButton = (page: Page) => page.getByRole("banner").getByRole("button", { name: "共有", exact: true });

export async function signIn(session: Session): Promise<void> {
  await stubAccount(session.app, ME);
  await session.page.reload();
  await session.page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
  await resetClock(session);
  await dropSampleMaterial(session.page);
}

export const sharingScenes: Scenes = {
  "sharing-signed-out": async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await scrollToTop(page);
    await shareButton(page).click();
    const dialog = page.getByRole("dialog").filter({ hasText: "を共有" });
    await expect(dialog.getByText("共有にはGoogleアカウントを使います")).toBeVisible();
    await session.shot("ed-share.jpg", { marks: [{ target: dialog, label: "Googleでログインする", side: "right" }] });
  },

  sharing: async (session) => {
    const { page, app } = session;
    await signIn(session);
    const document = finishedSample();
    await stubSharing(app, document.metadata.title);
    const fileId = await openDocument(session, document);
    await scrollToTop(page);
    await shareButton(page).click();
    const dialog = page.getByRole("dialog").filter({ hasText: "を共有" });
    await expect(dialog.getByText("sato@example.jp")).toBeVisible();
    const createInvite = dialog.getByRole("button", { name: "招待リンクを作成" });
    await session.shot("share-dialog.jpg", {
      marks: [
        { target: dialog.getByRole("button", { name: /リンクをコピー/ }).first(), label: "教材へのリンク（参加者用）", side: "right" },
        { target: dialog.getByRole("combobox", { name: "招待する人の権限" }).or(dialog.getByRole("button", { name: "招待する人の権限" })).first(), label: "① 相手の権限（編集者／閲覧者）", side: "left" },
        { target: createInvite, label: "② 招待リンクを作成", side: "right" },
        { target: dialog.getByRole("combobox", { name: "sato@example.jp の権限" }).or(dialog.getByRole("button", { name: "sato@example.jp の権限" })).first(), label: "参加者の権限を変える", side: "right" },
        { target: dialog.getByRole("button", { name: "共有を停止" }), label: "共有をやめる", side: "bottom" },
      ],
    });
    await createInvite.click();
    const link = dialog.getByRole("textbox", { name: "招待リンク・コード" });
    await expect(link).toBeVisible();
    await session.shot("share-invite.jpg", {
      marks: [
        { target: link, label: "③ この招待リンクを相手に送る", side: "left" },
        { target: dialog.getByRole("button", { name: "招待リンクをコピー" }), label: "コピー", side: "top" },
      ],
    });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // The title row of a shared material, and @ in a comment.
    await stubSharedSession(app, fileId, document);
    await page.reload();
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await expect(body(page)).toBeVisible({ timeout: 60_000 });
    // The shared session opens after the window: wait until its text can be edited.
    await expect(page.getByText("共有教材を開いています")).toHaveCount(0);
    await page.waitForTimeout(1500);
    await scrollToTop(page);
    const account = page.getByRole("button", { name: /高橋 のアカウント/ }).first();
    await expect(account).toBeVisible();
    await session.shot("share-titlebar.jpg", {
      marks: [
        { target: page.getByRole("banner").getByRole("status", { name: "クラウド保存済み" }), label: "①", side: "left", badge: true },
        { target: shareButton(page), label: "② 共有", side: "bottom", badge: true },
        { target: account, label: "③ アカウント", side: "bottom", badge: true },
      ],
    });
    await selectText(page, "頂点と端点");
    await page.getByRole("button", { name: "コメントを追加" }).and(page.locator(":not(header *)")).first().click();
    const composer = page.locator(".comment-rich-text-editor").filter({ visible: true }).last();
    await composer.click();
    await page.keyboard.type("@");
    const mentions = page.locator("[data-comment-popover]");
    await expect(mentions.getByRole("option", { name: "sato@example.jp", exact: true })).toBeVisible();
    await session.shot("share-mention.jpg", { marks: [{ target: mentions, label: "共有中のメンバーやAIを呼ぶ", side: "left" }] });
    await page.keyboard.press("Escape");

    // Joining from the workspace screen, as the invited person.
    await toWorkspace(page);
    await page.getByRole("button", { name: "招待に参加" }).click();
    const join = page.getByRole("dialog", { name: "招待に参加" });
    await expect(join).toBeVisible();
    const input = join.getByRole("textbox", { name: "招待リンク・コード" });
    await input.fill(`sigma-studio://share/document/${DOCUMENT_NODE}#invitation=${INVITATION}`);
    const reviewed = join.getByRole("checkbox");
    await reviewed.check();
    await session.shot("share-join.jpg", {
      marks: [
        { target: input, label: "① 届いた招待リンクを貼り付け", side: "top" },
        { target: join.getByText("共有元と共有先を確認").first(), label: "② 共有元と共有先を確かめる", side: "left" },
        { target: reviewed, label: "③ 確認したらチェック", side: "left", pad: 4 },
        { target: join.getByRole("button", { name: "参加する" }), label: "④ 参加する", side: "right" },
      ],
    });
  },

  "sharing-workspace": async (session) => {
    const { page, app } = session;
    await signIn(session);
    await stubSharing(app, "");
    const workspaceId = await page.evaluate(async (name) => {
      const result = await window.desktopAPI!.storage.createWorkspace(name) as { state: string; overview: { workspaces: { id: string; name: string }[] } };
      return result.overview.workspaces.find((workspace) => workspace.name === name)!.id;
    }, SHARED_WORKSPACE);
    for (const name of SHARED_FOLDERS) {
      await page.evaluate(async ({ workspaceId, name }) => { await window.desktopAPI!.storage.createFolder(workspaceId, name); }, { workspaceId, name });
    }
    await dropSampleMaterial(page);
    for (const { title, text } of SHARED_MATERIALS) await addDocument(page, shortDocument(title, text), { workspaceId });
    await openDocument(session, finishedSample());
    await toWorkspace(page);
    const nav = page.getByRole("complementary", { name: "ワークスペース" });
    await nav.getByText(SHARED_WORKSPACE, { exact: true }).click();
    await expect(page.getByRole("region", { name: "教材とフォルダ" }).getByText("授業プリントの型")).toBeVisible();

    const more = nav.getByRole("button", { name: `${SHARED_WORKSPACE} の操作` });
    await more.click();
    const menu = page.getByRole("menu").last();
    const share = menu.getByRole("menuitem", { name: /共有する/ });
    await expect(share).toBeVisible();
    await session.shot("ws-menu.jpg", { marks: [{ target: more, label: "① …", side: "right" }, { target: share, label: "② 共有する", side: "right" }] });
    await share.click();
    const dialog = page.getByRole("dialog").filter({ hasText: "を共有" });
    await expect(dialog.getByText("suzuki@example.jp")).toBeVisible();
    await session.shot("ws-dialog.jpg", {
      marks: [
        { target: dialog.getByRole("combobox", { name: "招待する人の権限" }).or(dialog.getByRole("button", { name: "招待する人の権限" })).first(), label: "権限を選んで招待（管理者も選べる）", side: "left" },
        { target: dialog.getByRole("combobox", { name: "sato@example.jp の権限" }).or(dialog.getByRole("button", { name: "sato@example.jp の権限" })).first(), label: "管理者：招待や権限の変更ができる", side: "right" },
      ],
    });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    /** Reloads, so the screen lists the library through the new decoration. */
    const relist = async () => {
      await page.reload();
      await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
      await resetClock(session);
      const manager = page.getByRole("region", { name: "ワークスペース管理" });
      await expect(manager.or(body(page)).first()).toBeVisible({ timeout: 60_000 });
      if (!await manager.isVisible()) await toWorkspace(page);
    };
    await decorateOverview(app, { sharing: sharedWorkspace("owned"), workspaces: [], files: [] });
    await relist();
    await nav.getByText(SHARED_WORKSPACE, { exact: true }).click();
    const badge = nav.getByLabel("共有中").first();
    await expect(badge).toBeVisible();
    await expect(page.getByRole("region", { name: "教材とフォルダ" }).getByRole("img", { name: "共有中" })).toHaveCount(SHARED_FOLDERS.length + SHARED_MATERIALS.length);
    await session.shot("ws-owner.jpg", { marks: [{ target: badge, label: "共有中のワークスペース", side: "right", pad: 3 }] });

    await decorateOverview(app, { sharing: sharedWorkspace("incoming"), workspaces: [], files: [] });
    await relist();
    await nav.getByText(SHARED_WORKSPACE, { exact: true }).click();
    const item = nav.getByText(SHARED_WORKSPACE, { exact: true });
    await session.shot("ws-member.jpg", { marks: [{ target: item, label: "招待されたワークスペース", side: "right", pad: 6 }] });

    const now = FIXED_TIME.toISOString();
    await decorateOverview(app, {
      sharing: { [SHARED_WORKSPACE]: sharing("workspace", WORKSPACE_NODE, "owned") },
      workspaces: [{ id: "shared-items", name: "共有アイテム", createdAt: now, updatedAt: now } as never],
      files: [{
        fileId: "docs-shots-shared-item", workspaceId: "shared-items", folderId: null, docId: "docs-shots-shared-item",
        title: "佐藤先生から共有された教材", revision: 1, createdAt: now, updatedAt: now,
        sharing: sharing("document", SHARED_ITEM_NODE, "incoming"),
      }],
      active: "shared-items",
    });
    await relist();
    const sharedItems = nav.getByText("共有アイテム", { exact: true });
    await expect(page.getByRole("navigation", { name: "現在の場所" }).getByText("共有アイテム")).toBeVisible();
    await expect(page.getByRole("region", { name: "教材とフォルダ" }).getByText("佐藤先生から共有された教材")).toBeVisible();
    await session.shot("ws-shareditems.jpg", { marks: [{ target: sharedItems, label: "教材やフォルダを1つずつ共有されたもの", side: "bottom", pad: 6 }] });
  },
};

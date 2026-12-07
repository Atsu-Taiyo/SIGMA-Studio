import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout } from "@/lib/page-layout";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { toBase64, fromBase64 } from "@/features/collaboration/model/protocol";
import type { ObjectValue } from "@/features/collaboration/model/value";
import type { SessionInfo } from "@/features/collaboration/model/bridge";
import type { SigmaDocument } from "@/features/document";
import { openMaterial } from "./open-material";

const APP_ROOT = path.resolve(__dirname, "../..");

test("desktop comments select collaborators and retain recipients after shared reload", async ({}, testInfo) => {
  test.setTimeout(180_000);
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Build Electron first");
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-comment-mentions-"));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  const app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    if (env.SIGMA_STUDIO_DEV_SERVER_URL) expect(new URL(page.url()).origin).toBe(new URL(env.SIGMA_STUDIO_DEV_SERVER_URL).origin);
    const document = createBlankDocument("共同編集コメント確認");
    document.pageLayout = getDefaultPageLayout("whiteboard");
    document.content = [];
    document.comments = [{
      id: "thread", anchor: { type: "canvasRegion", bounds: { x: 100, y: 100, w: 200, h: 100 } }, createdAt: "2026-09-24T00:00:00Z",
      messages: [{ id: "first", authorName: "Collaborator", createdAt: "2026-09-24T00:00:00Z", body: [{ type: "text", text: "確認してください" }] }],
    }];
    const fileId = await page.evaluate(async (document) => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const storage = window.desktopAPI!.storage;
      const created = await storage.createFileFromDocument({ document });
      await storage.saveWorkspace({ openFileIds: [created.file.fileId], activeFileId: created.file.fileId });
      return created.file.fileId;
    }, document);
    const shared = new SharedDocument();
    shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared-mentions", epoch: 1 });
    const session: SessionInfo = { binding: { localFileId: fileId, docId: document.docId, sharedDocumentId: "shared-mentions", epoch: 1, protocol: 1 }, state: toBase64(shared.snapshot()), actorId: "author", role: "owner", status: "saved", assets: {} };
    // Stub the service at the main-process IPC boundary. Renderer, preload,
    // comment UI and shared-document CRDT are the actual desktop implementations.
    await app.evaluate(({ ipcMain }, session) => {
      const state = { session, updates: [] as string[], userId: "author", memberFiles: [] as string[] };
      (globalThis as unknown as { mentionTest: typeof state }).mentionTest = state;
      const replace = (name: string, handler: (...args: unknown[]) => unknown) => { ipcMain.removeHandler(`collaboration:${name}`); ipcMain.handle(`collaboration:${name}`, (_event, ...args) => handler(...args)); };
      replace("info", () => ({ configured: true, user: { actorId: state.userId, displayName: state.userId === "author" ? "投稿者" : "共同編集者" }, sessions: [state.session], restrictedFileIds: [] }));
      replace("members", (fileId) => { state.memberFiles.push(String(fileId)); return [{ user_id: "author", role: "owner", email: "self@example.test" }, { user_id: "recipient", role: "editor", email: "collaborator@example.test" }]; });
      replace("update", (_fileId, update) => { state.updates.push(String(update)); });
      for (const name of ["view", "visible-files", "presence", "flush"]) replace(name, () => undefined);
    }, session);
    await openMaterial(page, fileId);
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await page.getByRole("button", { name: "設定", exact: true }).click();
    const showComments = page.getByRole("menuitemcheckbox", { name: "コメント表示", exact: true });
    if (await showComments.getAttribute("aria-checked") === "false") await showComments.click();
    else await page.keyboard.press("Escape");
    const dock = page.locator("[data-comment-rail]");
    if (await dock.getAttribute("data-compact") === "true") {
      await dock.getByRole("button", { name: /^コメントを開く:/ }).click();
    }
    await dock.getByRole("button", { name: "返信する", exact: true }).click();
    const input = dock.locator(".comment-reply-composer .comment-rich-text-editor");
    await input.fill("@coll");
    // 候補は欄の中に差し込まず、キャレットの下に浮かべる (body に出る)。
    const mentionMenu = page.locator("[data-comment-popover]");
    await expect(mentionMenu.getByRole("option", { name: "collaborator@example.test", exact: true })).toBeVisible();
    await expect(mentionMenu.getByRole("option", { name: "self@example.test", exact: true })).toHaveCount(0);
    await input.press("Enter");
    await expect(input.locator('[data-comment-mention="recipient"]')).toHaveText("@collaborator@example.test");
    await input.pressSequentially(" 確認をお願いします");
    await dock.getByRole("button", { name: "返信", exact: true }).click();
    await expect(dock.locator('.comment-message-body [data-comment-mention="recipient"] .comment-mention-label')).toHaveText("@collaborator@example.test");
    await expect.poll(async () => app.evaluate(() => (globalThis as unknown as { mentionTest: { updates: string[] } }).mentionTest.updates.length)).toBeGreaterThan(0);
    const updates = await app.evaluate(() => (globalThis as unknown as { mentionTest: { updates: string[] } }).mentionTest.updates);
    updates.forEach((update) => shared.applyUpdate(fromBase64(update)));
    const saved = shared.project() as unknown as SigmaDocument;
    expect(saved.comments?.[0].messages[1].body.some((node) => node.type === "text" && node.mentionUserId === "recipient")).toBe(true);
    expect(saved.comments?.[0].messages[1].authorName).toBe("投稿者");
    await app.evaluate((_electron, state) => {
      const test = (globalThis as unknown as { mentionTest: { session: SessionInfo; userId: string } }).mentionTest;
      test.session.state = state;
      test.userId = "recipient";
      test.session.actorId = "recipient";
    }, toBase64(shared.snapshot()));
    await page.reload();
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    const mentions = page.getByRole("button", { name: "あなたへのメンション", exact: true });
    await expect(mentions).toHaveText("@1");
    await mentions.click();
    await dock.locator(".comment-reply-summary").click();
    // 宛先のチップは、保存してある文字 (@メール) ではなく、その人の今の名前で出す (名前を変えたら追従する)。
    await expect(dock.locator('.comment-mention.is-self .comment-mention-label')).toHaveText("@共同編集者");
    await page.screenshot({ path: testInfo.outputPath("comment-mention-desktop.png") });
    const memberFiles = await app.evaluate(() => (globalThis as unknown as { mentionTest: { memberFiles: string[] } }).mentionTest.memberFiles);
    // Saved mention chips also resolve avatars after remount/reload. Every
    // lookup must still be scoped to this document, never another file.
    expect([...new Set(memberFiles)]).toEqual([fileId]);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

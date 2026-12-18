import { expect } from "@playwright/test";
import { body, hoverSlowly, openDocument, resetClock, scrollToTop, selectText, stubAccount } from "../harness";
import { finishedSample, sampleDocument } from "../fixtures";
import { openMenu } from "./editor";
import type { Scenes } from "./types";

export const reviewScenes: Scenes = {
  comments: async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await scrollToTop(page);
    await selectText(page, "頂点と端点");
    const comment = page.getByRole("button", { name: "コメントを追加" }).and(page.locator(":not(header *)")).first();
    await session.shot("ed-comment-1.jpg", { marks: [{ target: comment, label: "コメント", side: "bottom" }] });
    await comment.click();
    const composer = page.locator(".comment-rich-text-editor").filter({ visible: true }).last();
    await expect(composer).toBeVisible();
    await composer.click();
    await page.keyboard.type("端点の y 座標も計算して比べる例を入れたい");
    await session.shot("ed-comment-2raw.jpg", { marks: [{ target: composer, label: "書いて Enter", side: "bottom" }] });
    await page.keyboard.press("Enter");
    const card = page.getByRole("region", { name: "コメントのカード" }).getByRole("complementary").first();
    await expect(card).toBeVisible();
    await page.mouse.click(1400, 900);
    await session.shot("ed-comment-3.jpg", { marks: [{ target: card, label: "コメントのカード", side: "left" }] });
    const outline = page.getByRole("button", { name: /^アウトライン/ });
    await hoverSlowly(page, outline);
    const list = page.getByRole("navigation", { name: /アウトライン/ }).or(page.getByRole("dialog", { name: /アウトライン/ })).first();
    await expect(list).toBeVisible();
    await session.shot("ed-outline.jpg", { marks: [{ target: outline, label: "マウスを乗せる", side: "right" }] });
  },

  history: async (session) => {
    const { page } = session;
    const fileId = await openDocument(session, sampleDocument());
    // Versions are kept by the app as a material changes: an early one, and the material now.
    await page.evaluate(async (fileId) => {
      const storage = window.desktopAPI!.storage;
      const file = (await storage.listFiles()).find((item) => item.fileId === fileId)!;
      const document = await storage.loadDocument(fileId);
      if (!document) throw new Error("the material is not saved");
      const result = await storage.captureDocumentVersion(fileId, document, { expectedRevision: file.revision, origin: "user" });
      if (!result.ok) throw new Error(result.error ?? "could not keep a version");
    }, fileId);
    await resetClock(session);
    await selectText(page, "二次関数の最大・最小");
    await page.keyboard.press("End");
    await page.keyboard.type("（演習）");
    await page.mouse.click(1400, 800);
    await expect(page.getByText("このPCに自動保存済み")).toBeVisible({ timeout: 30_000 });
    const historyButton = page.getByRole("banner").getByRole("button", { name: "過去の版" });
    await session.shot("ed-history-0.jpg", { marks: [{ target: historyButton, label: "過去の版", side: "bottom" }] });
    await historyButton.click();
    const panel = page.getByRole("complementary", { name: /過去の版/ }).or(page.getByRole("dialog", { name: /過去の版/ })).or(page.getByRole("region", { name: /過去の版/ })).first();
    await expect(panel).toBeVisible();
    const versions = panel.getByRole("button").filter({ hasText: /\d+:\d+/ });
    await expect(versions.first()).toBeVisible();
    await session.shot("ed-history-1.jpg", { marks: [{ target: panel, label: "版の一覧", side: "left" }] });
    await versions.last().click();
    const restore = page.getByRole("button", { name: "この版に戻す" });
    await expect(restore).toBeVisible();
    await session.shot("ed-history-2.jpg", { marks: [{ target: restore, label: "この版に戻す", side: "bottom" }, { target: page.getByRole("button", { name: "現在の版に戻る" }), label: "見るのをやめる", side: "bottom" }] });
  },

  pdf: async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await scrollToTop(page);
    const file = await openMenu(page, "ファイル");
    await hoverSlowly(page, file.getByRole("menuitem", { name: "エクスポート", exact: true }).first());
    const pdfItem = page.getByRole("menuitem", { name: "PDFを書き出し", exact: true });
    await expect(pdfItem).toBeVisible();
    await session.shot("ed-pdf-1.jpg", { marks: [{ target: file.getByRole("menuitem", { name: "エクスポート", exact: true }).first(), label: "① エクスポート", side: "left" }, { target: pdfItem, label: "② PDFを書き出し", side: "right" }] });
    await pdfItem.click();
    const preview = page.getByRole("dialog", { name: "PDFプレビュー" });
    await expect(preview.locator('.paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 60_000 });
    await session.shot("ed-pdf-2.jpg", { marks: [{ target: preview.getByRole("button", { name: "PDF保存", exact: true }), label: "PDF保存", side: "bottom" }] });
    await preview.getByRole("button", { name: /^(閉じる|キャンセル)$/ }).first().click();
    await expect(preview).toBeHidden();

    const settings = await openMenu(page, "設定");
    await hoverSlowly(page, settings.getByRole("menuitem", { name: "表示" }));
    const answers = page.getByRole("menuitemcheckbox", { name: "解答" });
    await expect(answers).toBeVisible();
    await session.shot("ed-view-1.jpg", { marks: [{ target: settings.getByRole("menuitem", { name: "表示" }), label: "① 表示", side: "left" }, { target: answers, label: "② 解答のチェックを外す", side: "right" }] });
    await answers.click();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    const reset = page.getByRole("button", { name: "すべて表示に戻す" });
    await expect(reset).toBeVisible();
    await session.shot("ed-view-2.jpg", { marks: [{ target: reset, label: "すべて表示に戻す", side: "bottom" }] });
  },

  settings: async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    // This build is not a signed release, so it cannot update itself and says so. Show the release's state.
    await session.app.evaluate(({ app, ipcMain }) => {
      ipcMain.removeHandler("app-updater:get-status");
      ipcMain.handle("app-updater:get-status", () => ({ phase: "idle", currentVersion: app.getVersion(), releaseUrl: "", supported: true }));
    });
    await (await openMenu(page, "設定")).getByRole("menuitem", { name: "アプリ設定" }).click();
    const app = page.getByRole("dialog").last();
    await expect(app).toBeVisible();
    // The data folder is this run's throwaway profile: show where the released Mac app keeps it.
    await expect(app.getByText(/sigma-docs-shots-/)).toBeVisible();
    await app.evaluate((dialog) => {
      const walker = document.createTreeWalker(dialog, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent?.includes("sigma-docs-shots-")) node.textContent = "/Users/sigma/Library/Application Support/Sigma Studio/data";
      }
    });
    await session.shot("ed-app-settings.jpg");
    await page.keyboard.press("Escape");
    await expect(app).toBeHidden();
    await (await openMenu(page, "設定")).getByRole("menuitem", { name: /ショートカット設定/ }).click();
    const shortcuts = page.getByRole("dialog").last();
    await expect(shortcuts).toBeVisible();
    await session.shot("ed-shortcuts.jpg");
    await page.keyboard.press("Escape");
    await expect(shortcuts).toBeHidden();
    await body(page).click();
    await page.keyboard.press("ControlOrMeta+p");
    const palette = page.getByRole("dialog").last();
    await expect(palette).toBeVisible();
    await page.keyboard.type("PDF");
    await session.shot("ed-palette.jpg", { marks: [{ target: palette, label: "やりたいことを打つ", side: "right" }] });
  },

  install: async (session) => {
    const { page } = session;
    // A new profile opens one empty material: the screen right after installing.
    await expect(body(page)).toBeVisible({ timeout: 60_000 });
    await page.mouse.move(1500, 800);
    await session.shot("install-first-launch.jpg");
  },

  mcp: async (session) => {
    const { page, app } = session;
    await stubAccount(app, { actorId: "docs-shots-user", displayName: "山田 太郎", email: "yamada@example.com" });
    await app.evaluate(({ ipcMain }) => {
      const answers: [string, unknown][] = [
        ["collaboration:agent-tokens-list", { tokens: [], unreadable: 0 }],
        ["collaboration:agent-tokens-targets", [{ id: "docs-shots-workspace", name: "マイ教材", kind: "workspace", parentId: null }]],
      ];
      for (const [route, value] of answers) {
        ipcMain.removeHandler(route);
        ipcMain.handle(route, () => value);
      }
    });
    await page.reload();
    await expect(body(page)).toBeVisible({ timeout: 60_000 });
    const account = page.getByRole("button", { name: /山田 太郎 のアカウント/ }).first();
    await account.click();
    const menu = page.getByRole("dialog", { name: /山田 太郎 のアカウント/ });
    await expect(menu).toBeVisible();
    const tokens = menu.getByRole("button", { name: /エージェント用トークン/ });
    await session.shot("mcp-token-menu.jpg", { marks: [{ target: tokens, label: "エージェント用トークン", side: "left" }] });
    await tokens.click();
    const dialog = page.getByRole("dialog").last();
    await expect(dialog).toBeVisible();
    const issue = dialog.getByRole("button", { name: /トークンを発行/ }).first();
    await issue.click();
    await page.waitForTimeout(500);
    await session.shot("mcp-token-issue.jpg");
  },
};

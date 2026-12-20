import { expect, type Page } from "@playwright/test";
import { createBlankDocument } from "@/lib/blank-document";
import type { OverlayShape, SigmaDocument } from "@/features/document";
import { listOfficialTemplates } from "@/lib/official-templates";
import { addDocument, body, openDocument, resetClock, stubAccount, type Session } from "../docs-shots/harness";
import { finishedSample, text } from "../docs-shots/fixtures";
import { dropSampleMaterial, seedLibrary, toWorkspace } from "../docs-shots/library";
import { openMaterial } from "../electron/open-material";

/**
 * The screens the usage guide has no picture of. `take(name, title)` records the window.
 * Everything shown is made here: no real material, name or address.
 */
export type Take = (name: string, title: string) => Promise<void>;
export type ExtraScene = (session: Session, take: Take) => Promise<void>;

const INK = { color: "#111111", labelColor: "#111111", dash: "solid", size: "m" } as const;
const box = (id: string, x: number, y: number, w: number, fillColor: string): OverlayShape =>
  ({ id, type: "geo", x, y, rotation: 0, props: { ...INK, w, h: 96, geo: "rectangle", fill: "solid", fillColor } }) as OverlayShape;
const label = (id: string, x: number, y: number, w: number, value: string): OverlayShape =>
  ({ id, type: "text", x, y, rotation: 0, props: { w, h: 32, blocks: [{ type: "paragraph", id: `${id}_p`, children: [text(value)] }], color: "#111111", size: "m", } }) as unknown as OverlayShape;
const arrow = (id: string, x: number, y: number, dx: number): OverlayShape =>
  ({ id, type: "arrow", x, y, rotation: 0, props: { ...INK, start: { x: 0, y: 0 }, end: { x: dx, y: 0 }, arrowheadStart: "none", arrowheadEnd: "triangle", fill: "none" } }) as OverlayShape;

export function whiteboard(shapes: OverlayShape[]): SigmaDocument {
  const document = createBlankDocument(shapes.length ? "二次関数の考え方" : "無題のホワイトボード");
  document.docId = `doc_figma_capture_whiteboard_${shapes.length}`;
  document.content = [];
  document.pageLayout = {
    preset: "whiteboard", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 }, marginsMm: { top: 0, right: 0, bottom: 0, left: 0 },
    flow: { type: "columns", columnCount: 1, columnGapMm: 0 }, background: "dots",
    overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } },
  } as SigmaDocument["pageLayout"];
  return document;
}

async function openWhiteboard(session: Session, document: SigmaDocument): Promise<Page> {
  await resetClock(session);
  await openMaterial(session.page, await addDocument(session.page, document));
  await expect(session.page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  await expect(session.page.locator(".whiteboard-page-canvas")).toBeVisible({ timeout: 60_000 });
  return session.page;
}

const chrome = (page: Page, name: string) => page.locator("header").getByRole("button", { name, exact: true }).first();

/** Opens a menu of the editor's menu bar and chooses `items` one after another. */
async function choose(page: Page, menu: string, ...items: string[]): Promise<void> {
  await chrome(page, menu).click();
  for (const item of items) await page.getByRole("menuitem", { name: item }).last().click();
}

/** Records the dialog that is open, then closes it. */
async function takeDialog(page: Page, take: Take, name: string, title: string): Promise<void> {
  const dialogs = page.getByRole("dialog");
  await expect(dialogs.last()).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(600);
  const open = await dialogs.count();
  await take(name, title);
  await page.keyboard.press("Escape");
  await expect.poll(() => dialogs.count()).toBeLessThan(open);
}

/** The editor's right-hand sidebar, with one of its tools open. */
async function openDock(page: Page, tool: string): Promise<void> {
  await page.getByRole("button", { name: "サイドバーを開く" }).click();
  await page.getByRole("complementary", { name: "サイドバー" }).getByRole("button", { name: tool }).first().click();
  await page.waitForTimeout(800);
}

export const EXTRA_SCENES: Record<string, ExtraScene> = {
  whiteboard: async (session, take) => {
    const page = await openWhiteboard(session, whiteboard([
      box("b1", 120, 160, 220, "#ffffff"), box("b2", 460, 160, 220, "#dbe7ff"), box("b3", 800, 160, 220, "#ffffff"),
      arrow("a1", 348, 208, 104), arrow("a2", 688, 208, 104),
      label("t1", 182, 200, 130, "平方完成する"), label("t2", 530, 200, 130, "軸を調べる"), label("t3", 854, 200, 170, "定義域と比べる"),
    ]));
    await expect(page.locator('[data-overlay-shape-id="b3"]').first()).toBeVisible();
    await take("wb-overview", "ホワイトボード（図形と矢印）");
  },
  "whiteboard-empty": async (session, take) => {
    await openWhiteboard(session, whiteboard([]));
    await take("wb-empty", "ホワイトボード（作った直後の空の状態）");
  },
  "official-templates": async (session, take) => {
    for (const template of listOfficialTemplates()) {
      await openDocument(session, { ...template.document, docId: `doc_figma_capture_${template.id}` });
      await session.page.waitForTimeout(1_500);
      await take(`tpl-${template.id.replace("official_template_", "").replaceAll("_", "-")}`, `公式テンプレート: ${template.name}`);
    }
  },
  "template-gallery": async ({ page, ...session }, take) => {
    await seedLibrary({ page, ...session });
    await toWorkspace(page);
    await page.getByRole("banner").getByRole("button", { name: "テンプレートギャラリー" }).click();
    await page.getByRole("dialog").getByRole("tab", { name: "公式" }).or(page.getByRole("dialog").getByRole("button", { name: "公式" })).first().click();
    await page.waitForTimeout(2_000);
    await takeDialog(page, take, "ws-template-official", "テンプレートギャラリー（公式）");
  },
  "workspace-states": async (session, take) => {
    const { page } = session;
    const { workspaceId } = await seedLibrary(session);
    await page.evaluate((id) => window.desktopAPI!.storage.createFolder(id, "空のフォルダ"), workspaceId);
    await toWorkspace(page);
    await page.getByRole("region", { name: "教材とフォルダ" }).getByRole("row").filter({ hasText: "空のフォルダ" }).first().dblclick();
    await page.mouse.move(800, 900);
    await take("ws-empty-folder", "教材一覧（空のフォルダ）");
    await page.getByRole("searchbox", { name: "教材を検索" }).fill("ありません");
    await page.waitForTimeout(1_000);
    await take("ws-empty-search", "教材一覧（検索の結果なし）");
    await page.getByRole("searchbox", { name: "教材を検索" }).fill("");
    const sidebar = page.getByRole("complementary", { name: "ワークスペース" });
    await sidebar.getByRole("button", { name: "コメント", exact: true }).click();
    await page.waitForTimeout(1_000);
    await take("ws-comments-empty", "教材一覧のコメント（未ログイン）");
    await sidebar.getByRole("button", { name: "ブックマーク", exact: true }).click();
    await page.waitForTimeout(500);
    await take("ws-bookmarks-empty", "教材一覧のブックマーク（空）");
    await sidebar.getByRole("button", { name: "新規", exact: true }).click();
    await page.getByRole("menuitem", { name: "新しいワークスペース" }).click();
    await takeDialog(page, take, "ws-new-workspace", "新しいワークスペース");
    await sidebar.getByRole("button", { name: "サイドバーを閉じる" }).click();
    await page.waitForTimeout(500);
    await take("ws-sidebar-closed", "教材一覧（サイドバーを閉じた）");
  },
  "workspace-empty": async (session, take) => {
    const { page } = session;
    await dropSampleMaterial(page);
    await toWorkspace(page);
    await page.waitForTimeout(800);
    await take("ws-empty", "教材一覧（教材がまだ無い）");
  },
  "editor-dialogs": async (session, take) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await choose(page, "ファイル", "テキストから取り込む");
    await takeDialog(page, take, "dlg-text-transfer", "テキストから取り込む");
    await choose(page, "設定", "数式コマンド確認");
    await takeDialog(page, take, "dlg-tex-commands", "数式コマンド確認");
    await choose(page, "設定", "TeX・TikZ環境設定");
    await takeDialog(page, take, "dlg-tex-environment", "TeX・TikZ環境設定");
    await choose(page, "設定", "拡張機能");
    await takeDialog(page, take, "dlg-extensions", "拡張機能");
  },
  "editor-report": async (session, take) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await chrome(page, "問題を報告").click();
    await takeDialog(page, take, "dlg-report", "外部のリンクを開く確認");
  },
  "editor-menus": async (session, take) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    for (const [name, label] of [["文字揃え: 左揃え", "align"], ["囲み文字の種類と上下余白 0px", "boxed"], ["その他のブロック", "more-blocks"], ["線", "line"], ["表", "table"]] as const) {
      await page.locator("header").getByRole("button", { name, exact: true }).first().click();
      await page.waitForTimeout(400);
      await take(`menu-${label}`, `ツールバーのメニュー: ${name.split(":")[0]}`);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
    }
    for (const [menu, label] of [["挿入", "insert"], ["AI", "ai"], ["設定", "settings"]] as const) {
      await chrome(page, menu).click();
      if (menu === "設定") await page.getByRole("menuitem", { name: "表示" }).last().hover();
      await page.waitForTimeout(400);
      await take(`appmenu-${label}`, `メニュー: ${menu}`);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
    }
    await chrome(page, "新規教材").click();
    await takeDialog(page, take, "dlg-material-created", "教材を作成しました");
  },
  "right-dock": async (session, take) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await openDock(page, "ファイル");
    await take("dock-files", "右サイドバー（ファイル）");
  },
  "open-failure": async (session, take) => {
    const { page, app } = session;
    const fileId = await openDocument(session, finishedSample());
    await app.evaluate(({ ipcMain }, fileId) => {
      // Held until the startup screen is recorded.
      const opened = new Promise<void>((resolve) => { (globalThis as { __figmaCaptureOpen?: () => void }).__figmaCaptureOpen = resolve; });
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
      for (const [route, original] of [...handlers]) {
        if (route !== "storage:load-document-with-recovery") continue;
        ipcMain.removeHandler(route);
        ipcMain.handle(route, async (...args) => {
          await opened;
          if (!JSON.stringify(args.slice(1)).includes(fileId)) return original(...args);
          return {
            ok: false, failureKind: "schema", title: "二次関数の最大・最小", documentPath: "/Users/sigma/Documents/二次関数の最大・最小.sigmadoc.json",
            error: "SigmaDocの必須構造を読み込めませんでした (pageLayout.preset): Invalid option",
            failures: [{ path: "pageLayout.preset", message: "Invalid option", code: "invalid_value", expected: '"A4" | "A3" | "B5" | "B4" | "custom"', received: '"unknown"' }],
          };
        });
      }
    }, fileId);
    await page.reload();
    await expect(page.locator(".startup-splash")).toBeVisible({ timeout: 60_000 });
    await take("startup-splash", "起動画面");
    await app.evaluate(() => (globalThis as { __figmaCaptureOpen?: () => void }).__figmaCaptureOpen!());
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await expect(page.getByTestId("document-open-failure")).toBeVisible({ timeout: 60_000 });
    await take("ed-open-failure", "教材を開けなかったとき");
  },
  account: async (session, take) => {
    const { page, app } = session;
    await stubAccount(app, { actorId: "figma-capture-user", displayName: "山田 太郎", email: "yamada@example.com" });
    await page.reload();
    await expect(body(page)).toBeVisible({ timeout: 60_000 });
    const open = async (item: RegExp) => {
      await page.getByRole("button", { name: /山田 太郎 のアカウント/ }).first().click();
      const menu = page.getByRole("dialog", { name: /山田 太郎 のアカウント/ });
      await expect(menu).toBeVisible();
      await menu.getByRole("button", { name: item }).first().click();
    };
    await open(/名前とアイコンを変更/);
    await takeDialog(page, take, "acct-profile", "名前とアイコンを変更");
    await open(/アカウントを削除/);
    await takeDialog(page, take, "acct-delete", "アカウントの削除");
  },
};

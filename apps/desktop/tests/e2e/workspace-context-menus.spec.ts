import { expect, test, type Locator, type Page } from "@playwright/test";

import { commitCompositionWithEnter, startComposition } from "./dialog-checks";
import {
  createDefaultWorkspaceMockSeed,
  installWorkspaceRuntimeMock,
  MOCK_FILE_K2_ID,
  MOCK_FILE_K2_TITLE,
  MOCK_FOLDER_A_ID,
  MOCK_FOLDER_A_NAME,
  MOCK_FOLDER_EMPTY_ID,
  MOCK_FOLDER_EMPTY_NAME,
  MOCK_WORKSPACE_1_NAME,
} from "./workspace-runtime-mock";

// 教材一覧の右クリックメニュー (フォルダ・教材・ワークスペース・新規) は共通の ContextMenu。どれも、開く・項目を
// 実行する・Esc で開く前の焦点へ戻る・開いた右ボタンを項目の上で離しただけでは実行しない、を確かめる。

function appUrl(path: string): string {
  return process.env.SIGMA_STUDIO_E2E_BASE_URL ? new URL(path, process.env.SIGMA_STUDIO_E2E_BASE_URL).toString() : path;
}

async function gotoWorkspace(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installWorkspaceRuntimeMock(page, createDefaultWorkspaceMockSeed());
  await page.goto(appUrl("/workspace"), { waitUntil: "domcontentloaded" });
  // 行は読み込んだ一覧から描くので、画面が動き出してから右クリックする。
  await expect(page.locator("tr[data-item-key]").first()).toBeVisible();
}

async function centerOf(target: Locator): Promise<{ x: number; y: number }> {
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
}

/** `start` で右ボタンを押してメニューを開き、押したまま約7pxずつ項目 `itemName` の上まで動かして離す。 */
async function pressRightAndReleaseOver(page: Page, start: { x: number; y: number }, menu: Locator, itemName: string): Promise<void> {
  await page.mouse.move(start.x, start.y);
  await page.mouse.down({ button: "right" });
  await expect(menu).toBeVisible();
  const box = await menu.getByRole("menuitem", { name: itemName, exact: true }).boundingBox();
  expect(box).not.toBeNull();
  const target = { x: box!.x + 28, y: box!.y + box!.height / 2 };
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(target.x - start.x), Math.abs(target.y - start.y)) / 7));
  await page.mouse.move(target.x, target.y, { steps });
  await page.mouse.up({ button: "right" });
}

/** 開いているメニューの項目 `fromName` の上で右ボタンを押し直し、押したまま約7pxずつ項目 `toName` の上まで動かして離す。 */
async function pressRightAgainInside(page: Page, menu: Locator, fromName: string, toName: string): Promise<void> {
  const fromBox = await menu.getByRole("menuitem", { name: fromName, exact: true }).boundingBox();
  const toBox = await menu.getByRole("menuitem", { name: toName, exact: true }).boundingBox();
  expect(fromBox).not.toBeNull();
  expect(toBox).not.toBeNull();
  const start = { x: fromBox!.x + 28, y: fromBox!.y + fromBox!.height / 2 };
  const target = { x: toBox!.x + 28, y: toBox!.y + toBox!.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(target.x, target.y, { steps: Math.max(1, Math.ceil(Math.abs(target.y - start.y) / 7)) });
  await page.mouse.up({ button: "right" });
}

test("the folder menu ignores right-button releases over its items, gives focus back to the row on Escape, and renames from a click", async ({ page }) => {
  await gotoWorkspace(page);
  const row = page.locator(`tr[data-item-key="folder:${MOCK_FOLDER_A_ID}"]`);
  const menu = page.getByRole("menu", { name: `${MOCK_FOLDER_A_NAME} の操作` });
  const folderInput = page.getByLabel("フォルダ名");

  await pressRightAndReleaseOver(page, await centerOf(row.locator(".workspace-list-name-text")), menu, "名前を変更");
  // 開いた操作から続く解放では実行しない。メニューは開いたまま。
  await expect(menu).toBeVisible();
  await expect(folderInput).toHaveCount(0);

  // 開いているメニューの「新しいフォルダ」の上で右ボタンを押し直し、「名前を変更」の上で離しても実行しない。
  await pressRightAgainInside(page, menu, "新しいフォルダ", "名前を変更");
  await expect(menu).toBeVisible();
  await expect(folderInput).toHaveCount(0);

  // Esc はメニューだけを閉じ、右クリックした行へ焦点を戻す。
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(row).toBeFocused();

  // 開き直して項目を押すと実行する。名前の入力欄へ移った焦点は、閉じたメニューが奪わない。
  await row.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "名前を変更" }).click();
  await expect(menu).toHaveCount(0);
  await expect(folderInput).toBeFocused();
});

test("renames the open folder in its heading, and an item chosen in the tree in its own row", async ({ page }) => {
  await gotoWorkspace(page);
  const nameInput = page.getByLabel("フォルダ名");
  const heading = page.locator(".workspace-breadcrumb [data-current]");
  const rename = page.getByRole("menuitem", { name: "名前を変更" });

  // 開いているフォルダは一覧に行が無いので、見出しの名前を直す。変換を確定する Enter では決めない。
  await page.locator(`tr[data-item-key="folder:${MOCK_FOLDER_A_ID}"]`).dblclick();
  await expect(heading).toHaveText(MOCK_FOLDER_A_NAME);
  await heading.click({ button: "right" });
  await rename.click();
  await expect(nameInput).toBeFocused();
  await commitCompositionWithEnter(await startComposition(page, ["か", "かき"]), "柿");
  await expect(nameInput).toHaveValue("柿");
  await page.keyboard.type("の問題");
  await page.keyboard.press("Enter");
  await expect(heading).toHaveText("柿の問題");

  // 左のツリーで選んだ物の行が一覧に無ければ、入っている場所を開いて、その行で直す。
  await page.locator(".workspace-nav-entry .workspace-nav-item").first().click();
  const treeItem = page.locator(".workspace-tree-item").filter({ hasText: MOCK_FOLDER_EMPTY_NAME });
  await treeItem.click({ button: "right" });
  await rename.click();
  await expect(page.locator(`tr[data-item-key="folder:${MOCK_FOLDER_EMPTY_ID}"]`).getByLabel("フォルダ名")).toBeFocused();
  await page.keyboard.type("確認テスト");
  await page.keyboard.press("Enter");
  await expect(page.locator(".workspace-tree-item").filter({ hasText: "確認テスト" })).toBeVisible();
  await expect(treeItem).toHaveCount(0);
});

test("the new menu opens from the 新規 button, runs an item from the keyboard, and gives focus back to the button on Escape", async ({ page }) => {
  await gotoWorkspace(page);
  const newButton = page.getByRole("button", { name: "新規", exact: true }).first();
  const menu = page.getByRole("menu", { name: "新規" });

  // フォルダを開いていても、並ぶのは作る操作だけ (そのフォルダの操作は、フォルダのメニューにある)。
  await page.locator(`tr[data-item-key="folder:${MOCK_FOLDER_A_ID}"]`).dblclick();
  await expect(page.locator(".workspace-breadcrumb [data-current]")).toHaveText(MOCK_FOLDER_A_NAME);
  await newButton.click();
  await expect(menu).toBeVisible();
  await expect(menu).toBeFocused();
  await expect(menu.getByRole("menuitem")).toHaveText(["新しい教材", "取り込む…", "新しいフォルダ", "新しいワークスペース"]);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(newButton).toBeFocused();

  // キーボードで開いても焦点はまずメニューに入り (右クリックで開いたときと同じ)、矢印キーで項目へ移って Enter で実行する。
  await newButton.press("Enter");
  await expect(menu).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "新しい教材" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "取り込む…" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "取り込む", exact: true })).toContainText(`「${MOCK_FOLDER_A_NAME}」の新しい教材`);
});

test("the file menu ignores the release of the opening right button, gives focus back on Escape, and bookmarks from a click", async ({ page }) => {
  await gotoWorkspace(page);
  const menu = page.getByRole("menu", { name: `${MOCK_FILE_K2_TITLE} の操作` });

  // 行の「…」から開く: Esc で「…」へ焦点が戻る。
  const fileRow = page.locator(`tr[data-item-key="file:${MOCK_FILE_K2_ID}"]`);
  await fileRow.hover();
  const moreButton = fileRow.getByRole("button", { name: `${MOCK_FILE_K2_TITLE} の操作` });
  await moreButton.click();
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(moreButton).toBeFocused();

  // 左の一覧の木で教材を右クリックして開く: 押したまま項目の上で離しても実行しない。
  const workspaceButton = page.locator(".workspace-nav-entry .workspace-nav-item").first();
  await workspaceButton.click();
  const treeFile = page.locator(".workspace-tree-file").filter({ hasText: MOCK_FILE_K2_TITLE }).first();
  await expect(treeFile).toBeVisible();
  const bookmarkButton = fileRow.getByRole("button", { name: `${MOCK_FILE_K2_TITLE} をブックマークに追加` });
  await expect(bookmarkButton).toHaveAttribute("aria-pressed", "false");
  await pressRightAndReleaseOver(page, await centerOf(treeFile), menu, "ブックマークに追加");
  await expect(menu).toBeVisible();
  await expect(bookmarkButton).toHaveAttribute("aria-pressed", "false");

  // 押すと実行する。
  await menu.getByRole("menuitem", { name: "ブックマークに追加" }).click();
  await expect(menu).toHaveCount(0);
  await expect(fileRow.getByRole("button", { name: `${MOCK_FILE_K2_TITLE} のブックマークを外す` })).toHaveAttribute("aria-pressed", "true");
});

test("the workspace menu ignores the release of the opening right button, gives focus back on Escape, and renames from the keyboard", async ({ page }) => {
  await gotoWorkspace(page);
  const workspaceButton = page.locator(".workspace-nav-entry .workspace-nav-item").first();
  const menu = page.getByRole("menu", { name: `${MOCK_WORKSPACE_1_NAME} の操作` });
  const nameInput = page.getByLabel("ワークスペース名");

  await pressRightAndReleaseOver(page, await centerOf(workspaceButton), menu, "名前を変更");
  await expect(menu).toBeVisible();
  await expect(nameInput).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(workspaceButton).toBeFocused();

  // 右クリックで開くと焦点はメニューに入り、矢印キーで項目へ移って Enter で実行する。
  await workspaceButton.click({ button: "right" });
  await expect(menu).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "名前を変更" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(nameInput).toBeFocused();
});

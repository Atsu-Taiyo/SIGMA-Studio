import { expect, test, type Page } from "@playwright/test";

import {
  cancelCompositionWithEscape,
  commitCompositionWithEnter,
  expectPaintedInFront,
  expectTabStaysInside,
  focusedDescription,
  openDialogs,
  startComposition,
} from "./dialog-checks";
import {
  createDefaultWorkspaceMockSeed,
  installWorkspaceRuntimeMock,
  MOCK_FILE_K10_ID,
  MOCK_FILE_K10_TITLE,
  MOCK_FILE_K2_ID,
  MOCK_FOLDER_A_ID,
  MOCK_FOLDER_A_NAME,
  MOCK_WORKSPACE_1_NAME,
  MOCK_WORKSPACE_2_NAME,
} from "./workspace-runtime-mock";

// 教材一覧の作成・取り込み・削除の確かめ・ワークスペースの削除 (どれも ModalFrame)。開く・焦点・Tab・Esc・重なり・
// 閉じたあとに一覧のキー操作を続けられることを、行・ボタン・メニューのそれぞれから開いて確かめる。

function appUrl(path: string): string {
  return process.env.SIGMA_STUDIO_E2E_BASE_URL ? new URL(path, process.env.SIGMA_STUDIO_E2E_BASE_URL).toString() : path;
}

async function gotoWorkspace(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installWorkspaceRuntimeMock(page, createDefaultWorkspaceMockSeed());
  await page.goto(appUrl("/workspace"), { waitUntil: "domcontentloaded" });
  await expect(page.locator("tr[data-item-key]").first()).toBeVisible();
}

function row(page: Page, fileId: string) {
  return page.locator(`tr[data-item-key="file:${fileId}"]`);
}

async function rowKeys(page: Page): Promise<string[]> {
  return page.locator("tr[data-item-key]").evaluateAll((rows) => rows.map((element) => element.getAttribute("data-item-key") ?? ""));
}

async function focusedRowKey(page: Page): Promise<string | null> {
  return page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-item-key") ?? null);
}

test("Delete で開く削除の確かめは「キャンセル」に焦点を置き、キーを一覧へ渡さず、Esc で閉じて行へ戻る", async ({ page }) => {
  await gotoWorkspace(page);
  const target = row(page, MOCK_FILE_K2_ID);
  await target.locator(".workspace-list-name-text").click();
  await expect(target).toBeFocused();
  await page.keyboard.press("Delete");

  const dialog = page.getByRole("dialog", { name: "まとめて削除" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "キャンセル" })).toBeFocused();
  expect(await openDialogs(page)).toEqual([{ name: "まとめて削除", modal: true, inert: false, zIndex: "5000" }]);
  await expectPaintedInFront(dialog);
  // 背面 (一覧) は隔離し、矢印キーも一覧の選択を動かさない。
  expect(await page.locator("tr[data-item-key]").first().evaluate((element) => element.closest("[inert]") !== null)).toBe(true);
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('tr[data-item-key][aria-selected="true"]')).toHaveCount(1);
  await expect(target).toHaveAttribute("aria-selected", "true");
  await expectTabStaysInside(page, dialog);

  // Esc はダイアログだけを閉じる (一覧の選択は解除しない)。焦点は開いた行へ戻り、一覧のキー操作を続けられる。
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(target).toBeFocused();
  await expect(target).toHaveAttribute("aria-selected", "true");
  const keys = await rowKeys(page);
  await page.keyboard.press("ArrowUp");
  expect(await focusedRowKey(page)).toBe(keys[keys.indexOf(`file:${MOCK_FILE_K2_ID}`) - 1]);
});

test("消したあとは、消した行の位置の行へ焦点を移し、一覧のキー操作を続けられる", async ({ page }) => {
  await gotoWorkspace(page);
  const before = await rowKeys(page);
  const deletedKey = `file:${MOCK_FILE_K10_ID}`;
  const deletedIndex = before.indexOf(deletedKey);
  await row(page, MOCK_FILE_K10_ID).locator(".workspace-list-name-text").click();
  await page.keyboard.press("Delete");
  const dialog = page.getByRole("dialog", { name: "まとめて削除" });
  await expect(dialog.getByRole("button", { name: "キャンセル" })).toBeFocused();
  // 「キャンセル」に焦点があるので、続けて押した Enter では消さない。
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(row(page, MOCK_FILE_K10_ID)).toHaveCount(1);

  await page.keyboard.press("Delete");
  await expect(dialog.getByRole("button", { name: "キャンセル" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "削除する" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(row(page, MOCK_FILE_K10_ID)).toHaveCount(0);

  const after = await rowKeys(page);
  const expectedKey = after[Math.min(deletedIndex, after.length - 1)];
  await expect.poll(() => focusedRowKey(page)).toBe(expectedKey);
  const expectedIndex = after.indexOf(expectedKey);
  await page.keyboard.press(expectedIndex > 0 ? "ArrowUp" : "ArrowDown");
  expect(await focusedRowKey(page)).toBe(after[expectedIndex > 0 ? expectedIndex - 1 : expectedIndex + 1]);
});

test("行の「…」と右クリックのメニューから開いた削除の確かめは、閉じるとメニューを開いた所へ戻る", async ({ page }) => {
  await gotoWorkspace(page);
  const target = row(page, MOCK_FILE_K10_ID);
  const menuButton = target.getByRole("button", { name: `${MOCK_FILE_K10_TITLE} の操作` });
  const dialog = page.getByRole("dialog", { name: "教材を削除" });

  await target.hover();
  await menuButton.click();
  await page.getByRole("menuitem", { name: "削除", exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "キャンセル" })).toBeFocused();
  await expectPaintedInFront(dialog);
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(dialog).toBeHidden();
  await expect(menuButton).toBeFocused();

  await menuButton.click();
  await page.getByRole("menuitem", { name: "削除", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "キャンセル" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(menuButton).toBeFocused();

  // 右クリック (フォルダの行) で開いたときは、右クリックした行へ戻り、矢印キーで一覧を移れる。
  const folderRow = page.locator(`tr[data-item-key="folder:${MOCK_FOLDER_A_ID}"]`);
  const folderDialog = page.getByRole("dialog", { name: "フォルダを削除" });
  await folderRow.locator(".workspace-list-name-text").click({ button: "right" });
  await page.getByRole("menu", { name: `${MOCK_FOLDER_A_NAME} の操作` }).getByRole("menuitem", { name: "削除", exact: true }).click();
  await expect(folderDialog).toContainText(MOCK_FOLDER_A_NAME);
  await expect(folderDialog.getByRole("button", { name: "キャンセル" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(folderDialog).toBeHidden();
  await expect(folderRow).toBeFocused();
  const keys = await rowKeys(page);
  const index = keys.indexOf(`folder:${MOCK_FOLDER_A_ID}`);
  await page.keyboard.press(index > 0 ? "ArrowUp" : "ArrowDown");
  expect(await focusedRowKey(page)).toBe(keys[index > 0 ? index - 1 : index + 1]);
});

test("作成のダイアログは名前を全選択して開き、変換中の Enter・Esc では送らず閉じず、Esc で閉じて「新規」へ戻る", async ({ page }) => {
  await gotoWorkspace(page);
  const newButton = page.getByRole("button", { name: "新規", exact: true }).first();
  const dialog = page.getByRole("dialog", { name: "新しいフォルダ" });
  const input = dialog.getByLabel("フォルダ名");
  const rowCount = await page.locator("tr[data-item-key]").count();

  await newButton.click();
  await page.getByRole("menuitem", { name: "新しいフォルダ" }).click();
  await expect(dialog).toBeVisible();
  await expect(input).toBeFocused();
  expect(await input.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd, element.value.length]))
    .toEqual([0, "新しいフォルダ".length, "新しいフォルダ".length]);
  expect(await openDialogs(page)).toEqual([{ name: "新しいフォルダ", modal: true, inert: false, zIndex: "5000" }]);
  await expectPaintedInFront(dialog);

  // 変換を確定する Enter では作らない。変換を取り消す Esc では閉じない。
  await page.keyboard.press("End");
  const composition = await startComposition(page, ["か", "かき"]);
  await commitCompositionWithEnter(composition, "柿");
  await expect(input).toHaveValue("新しいフォルダ柿");
  await expect(dialog).toBeVisible();
  await composition.send("Input.imeSetComposition", { text: "く", selectionStart: 1, selectionEnd: 1 });
  await cancelCompositionWithEscape(composition);
  await expect(dialog).toBeVisible();
  await expect(input).toHaveValue("新しいフォルダ柿");
  await expect(page.locator("tr[data-item-key]")).toHaveCount(rowCount);
  await expectTabStaysInside(page, dialog, 8);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(newButton).toBeFocused();

  // Enter で作る。閉じたら「新規」へ戻る。
  await newButton.click();
  await page.getByRole("menuitem", { name: "新しいフォルダ" }).click();
  await expect(input).toBeFocused();
  await page.keyboard.type("キーで作るフォルダ");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.locator("tr[data-item-key]", { hasText: "キーで作るフォルダ" })).toHaveCount(1);
  await expect.poll(() => focusedDescription(page)).toBe("BUTTON:新規");
});

test("「取り込む」は入る場所の名前を見せ、Esc で閉じて開いた所へ戻る", async ({ page }) => {
  await gotoWorkspace(page);
  const newButton = page.getByRole("button", { name: "新規", exact: true }).first();
  const dialog = page.getByRole("dialog", { name: "取り込む", exact: true });
  await newButton.click();
  await page.getByRole("menuitem", { name: "取り込む…", exact: true }).click();
  await expect(dialog).toContainText(`「${MOCK_WORKSPACE_1_NAME}」の新しい教材`);
  await expectPaintedInFront(dialog);
  await expectTabStaysInside(page, dialog, 8);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(newButton).toBeFocused();

  // フォルダの右クリックからは、そのフォルダへ。
  const folderRow = page.locator(`tr[data-item-key="folder:${MOCK_FOLDER_A_ID}"]`);
  await folderRow.locator(".workspace-list-name-text").click({ button: "right" });
  await page.getByRole("menu", { name: `${MOCK_FOLDER_A_NAME} の操作` }).getByRole("menuitem", { name: "取り込む…", exact: true }).click();
  await expect(dialog).toContainText(`「${MOCK_FOLDER_A_NAME}」の新しい教材`);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(folderRow).toBeFocused();
});

test("ワークスペースの削除の確かめは「キャンセル」に焦点を置き、Esc で閉じて「…」へ戻る", async ({ page }) => {
  await gotoWorkspace(page);
  const menuButton = page.getByRole("button", { name: `${MOCK_WORKSPACE_2_NAME} の操作` });
  await menuButton.click();
  await page.getByRole("menuitem", { name: "ワークスペースを削除" }).click();

  const dialog = page.getByRole("dialog", { name: "ワークスペースを削除" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(MOCK_WORKSPACE_2_NAME);
  await expect(dialog.getByRole("button", { name: "キャンセル" })).toBeFocused();
  expect(await openDialogs(page)).toEqual([{ name: "ワークスペースを削除", modal: true, inert: false, zIndex: "5000" }]);
  await expectPaintedInFront(dialog);
  await expectTabStaysInside(page, dialog, 6);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(menuButton).toBeFocused();
  await expect(page.getByRole("button", { name: MOCK_WORKSPACE_2_NAME, exact: true })).toBeVisible();
});

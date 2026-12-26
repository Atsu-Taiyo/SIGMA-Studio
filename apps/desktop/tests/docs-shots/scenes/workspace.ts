import { writeFileSync } from "node:fs";
import path from "node:path";
import { expect } from "@playwright/test";
import { openOutput, pressImport } from "../../e2e/paged-surface";
import { body, boxOf, resetClock, type Mark } from "../harness";
import { finishedSample, SAMPLE_TITLE } from "../fixtures";
import { row, seedLibrary, toWorkspace, workspaceButton } from "../library";
import type { Scenes } from "./types";

export const workspaceScenes: Scenes = {
  "workspace-overview": async (session) => {
    const { page } = session;
    await seedLibrary(session);
    await toWorkspace(page);
    await session.shot("ws-filled.jpg");
    const sidebar = page.getByRole("complementary", { name: "ワークスペース" });
    const header = page.getByRole("banner");
    const parts: Mark[] = [
      { target: sidebar.getByRole("button", { name: "新規", exact: true }), label: "①", side: "right" },
      { target: header.getByRole("searchbox", { name: "教材を検索" }), label: "②", side: "right" },
      { target: header.getByRole("button", { name: "招待に参加" }), label: "③", side: "bottom" },
      { target: header.getByRole("button", { name: "テンプレートギャラリー" }), label: "④", side: "bottom" },
      { target: header.getByRole("button", { name: "編集画面に戻る" }), label: "⑤", side: "bottom" },
      { target: header.getByRole("button", { name: "ログイン" }), label: "⑥", side: "bottom" },
      { target: sidebar.getByRole("button", { name: "コメント", exact: true }), label: "⑦", side: "right" },
      { target: sidebar.getByRole("button", { name: "ブックマーク", exact: true }), label: "⑧", side: "right" },
      { target: sidebar.getByRole("button", { name: "マイ教材", exact: true }), label: "⑨", side: "right" },
      { target: sidebar.getByRole("button", { name: "サイドバーを閉じる" }), label: "⑪", side: "bottom" },
      { target: page.getByRole("region", { name: "教材とフォルダ" }).getByRole("table"), label: "⑫", side: "bottom", pad: 0 },
    ];
    await session.shot("ws-overview.jpg", { marks: parts });
  },

  create: async (session) => {
    const { page } = session;
    await seedLibrary(session);
    await toWorkspace(page);
    const sidebar = page.getByRole("complementary", { name: "ワークスペース" });
    await sidebar.getByRole("button", { name: "新規", exact: true }).click();
    const newDocument = page.getByRole("menu", { name: "新規" }).getByRole("menuitem", { name: "新しい教材" });
    await session.shot("ws-newdoc-1.jpg", { marks: [{ target: newDocument, label: "教材を作る" }] });
    await newDocument.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("textbox").first().fill("二次関数の演習");
    await session.shot("ws-newdoc-2.jpg", {
      marks: [
        { target: dialog.getByRole("textbox").first(), label: "教材名を入れる", side: "top" },
        { target: dialog.getByRole("button", { name: "作成して開く" }), label: "開いて編集する", side: "bottom" },
      ],
    });
    await resetClock(session);
    await dialog.getByRole("button", { name: "作成のみ" }).click();
    await expect(dialog).toBeHidden();
    const created = row(page, "二次関数の演習");
    await expect(created).toBeVisible();
    await page.mouse.move(800, 900);
    await session.shot("ws-newdoc-3.jpg", { marks: [{ target: created, label: "新しい教材", side: "inside", pad: 0 }] });
    await expect(page.getByText("教材を作成しました")).toBeHidden({ timeout: 15_000 });
    const sample = row(page, SAMPLE_TITLE);
    await session.shot("ws-open-1.jpg", { marks: [{ target: sample.getByRole("cell").first(), label: "ダブルクリックで開く" }] });
    await sample.dblclick();
    await expect(body(page)).toContainText("二次関数のグラフは放物線");
    // The text is there before the editor is: the start-up screen covers it for a moment.
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await page.mouse.move(800, 900);
    await session.shot("ws-open-2.jpg");
    await session.shot("ed-to-ws.jpg", { marks: [{ target: workspaceButton(page), label: "教材の一覧へ", side: "bottom" }] });
    await toWorkspace(page);
    await session.shot("ws-to-ed.jpg", { marks: [{ target: page.getByRole("banner").getByRole("button", { name: "編集画面に戻る" }), label: "編集中の教材へ", side: "bottom" }] });
  },

  folders: async (session) => {
    const { page } = session;
    await seedLibrary(session);
    await toWorkspace(page);
    const sidebar = page.getByRole("complementary", { name: "ワークスペース" });
    const newButton = sidebar.getByRole("button", { name: "新規", exact: true });
    await session.shot("ws-folder-1.jpg", { marks: [{ target: newButton, label: "新規" }] });
    await newButton.click();
    const newFolder = page.getByRole("menu", { name: "新規" }).getByRole("menuitem", { name: "新しいフォルダ" });
    await session.shot("ws-folder-2.jpg", { marks: [{ target: newFolder, label: "フォルダを作る" }] });
    await newFolder.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("textbox").first().fill("数学A");
    const create = dialog.getByRole("button", { name: /作成/ }).last();
    await session.shot("ws-folder-3.jpg", { marks: [{ target: dialog.getByRole("textbox").first(), label: "名前を入れる", side: "top" }, { target: create, label: "作成", side: "bottom" }] });
    await resetClock(session);
    await create.click();
    await expect(dialog).toBeHidden();
    await expect(row(page, "数学A")).toBeVisible();
    await page.mouse.move(800, 900);
    await session.shot("ws-folder-4.jpg", { marks: [{ target: row(page, "数学A"), label: "できたフォルダ", side: "inside", pad: 0 }] });

    await page.mouse.click(900, 700, { button: "right" });
    const context = page.getByRole("menu");
    await expect(context).toBeVisible();
    await session.shot("ws-ctx.jpg", { marks: [{ target: context, label: "右クリックのメニュー", side: "right" }] });
    await page.keyboard.press("Escape");

    // Drag the sample onto the folder 数学I.
    const source = row(page, SAMPLE_TITLE).getByRole("cell").first();
    const target = row(page, "数学I").getByRole("cell").first();
    const from = await boxOf(source);
    const to = await boxOf(target);
    await page.mouse.move(from.x + 60, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 80, to.y + to.height / 2, { steps: 12 });
    await page.mouse.move(to.x + 90, to.y + to.height / 2, { steps: 2 });
    await session.shot("ws-move-1.jpg", { marks: [{ target, label: "ここへドラッグ", pad: 2 }] });
    await page.mouse.up();
    const moved = page.getByText("教材を移動しました");
    await expect(moved).toBeVisible();
    await session.shot("ws-move-2.jpg", { marks: [{ target: moved, label: "移動した", side: "right" }] });

    await row(page, "数学I").dblclick();
    await expect(page.getByRole("navigation", { name: "現在の場所" })).toContainText("数学I");
    await sidebar.getByRole("button", { name: "マイ教材", exact: true }).click();
    await page.mouse.move(800, 900);
    await session.shot("ws-infolder-tree.jpg", {
      marks: [
        { target: page.getByRole("navigation", { name: "現在の場所" }), label: "パンくず", side: "right" },
        { target: sidebar.getByRole("navigation", { name: "ワークスペース一覧" }), label: "ツリー", side: "bottom" },
      ],
    });

    await row(page, "三角比の基本").getByRole("button", { name: "三角比の基本 の操作" }).click();
    const fileMenu = page.getByRole("menu", { name: "三角比の基本 の操作" });
    await session.shot("ws-filemenu.jpg", { marks: [{ target: fileMenu, label: "教材の操作" }] });
    await session.shot("ws-rename-1.jpg", { marks: [{ target: fileMenu.getByRole("menuitem", { name: "名前を変更" }), label: "名前を変更" }] });
    await session.shot("ws-delete-1.jpg", { marks: [{ target: fileMenu.getByRole("menuitem", { name: "削除" }), label: "削除" }] });
    await fileMenu.getByRole("menuitem", { name: "削除" }).click();
    const confirm = page.getByRole("dialog");
    await expect(confirm).toBeVisible();
    await session.shot("ws-delete-2.jpg", { marks: [{ target: confirm.getByRole("button", { name: /削除/ }).last(), label: "削除する", side: "bottom" }] });
    await confirm.getByRole("button", { name: /^キャンセル$/ }).click();

    await row(page, "数と式の計算").getByRole("cell").first().click();
    await page.keyboard.press("F2");
    const inline = page.getByRole("region", { name: "教材とフォルダ" }).getByRole("textbox", { name: "教材名" });
    await expect(inline).toBeVisible();
    await session.shot("ws-rename-f2.jpg", { marks: [{ target: inline, label: "その場で名前を変える" }] });
    await page.keyboard.press("Escape");

    await page.getByRole("navigation", { name: "現在の場所" }).getByText("マイ教材").click();
    await row(page, "数学II").getByRole("button", { name: "数学II の操作" }).click();
    const folderMenu = page.getByRole("menu", { name: "数学II の操作" });
    await session.shot("ws-foldermenu.jpg", { marks: [{ target: folderMenu, label: "フォルダの操作" }] });
    await page.keyboard.press("Escape");
    await row(page, "数学II").dblclick();
    await expect(page.getByRole("navigation", { name: "現在の場所" })).toContainText("数学II");
    await page.getByRole("button", { name: "フォルダを移動" }).click();
    const folderForm = page.getByRole("button", { name: "保存" }).locator("xpath=ancestor::*[.//input][1]");
    await expect(folderForm).toBeVisible();
    await page.mouse.move(800, 900);
    await session.shot("ws-foldermove.jpg", { marks: [{ target: folderForm, label: "名前と移動先", side: "bottom" }] });
    await page.getByRole("button", { name: /^キャンセル$/ }).click();
    await page.getByRole("navigation", { name: "現在の場所" }).getByText("マイ教材").click();

    await sidebar.getByRole("button", { name: "マイ教材 の操作" }).click();
    const workspaceMenu = page.getByRole("menu");
    await expect(workspaceMenu).toBeVisible();
    await session.shot("ws-wsmenu.jpg", { marks: [{ target: workspaceMenu, label: "ワークスペースの操作" }] });
  },

  find: async (session) => {
    const { page } = session;
    await seedLibrary(session);
    await toWorkspace(page);
    const search = page.getByRole("banner").getByRole("searchbox", { name: "教材を検索" });
    await search.fill("三角");
    await expect(page.getByText("三角比の基本").first()).toBeVisible();
    await page.mouse.move(800, 900);
    await session.shot("ws-search.jpg", { marks: [{ target: search, label: "言葉を入れる", side: "bottom" }] });
    await search.fill("");
    await page.keyboard.press("Escape");
    const table = page.getByRole("region", { name: "教材とフォルダ" }).getByRole("table");
    await expect(row(page, SAMPLE_TITLE)).toBeVisible();
    await session.shot("ws-list-1.jpg", { marks: [{ target: table.getByRole("row").first(), label: "名前・更新日時・場所", side: "bottom", pad: 0 }] });
    const byName = table.getByRole("button", { name: "名前", exact: true });
    await byName.click();
    await page.mouse.move(800, 900);
    await session.shot("ws-list-2.jpg", { marks: [{ target: byName, label: "押すと並べ替え", side: "right" }] });
    const bookmark = row(page, SAMPLE_TITLE).getByRole("button", { name: `${SAMPLE_TITLE} をブックマークに追加` });
    await row(page, SAMPLE_TITLE).hover();
    await session.shot("ws-bookmark-1.jpg", { marks: [{ target: bookmark, label: "しおりを付ける", side: "left" }] });
    await bookmark.click();
    await row(page, "数学I").hover();
    await row(page, "数学I").getByRole("button", { name: "数学I をブックマークに追加" }).click();
    const bookmarks = page.getByRole("complementary", { name: "ワークスペース" }).getByRole("button", { name: "ブックマーク", exact: true });
    await bookmarks.click();
    await page.mouse.move(800, 900);
    await session.shot("ws-bookmark-2.jpg", { marks: [{ target: bookmarks, label: "しおりの一覧" }] });
  },

  files: async (session) => {
    const { page, app } = session;
    await seedLibrary(session);
    const output = await openOutput(page, "sigmaファイル");
    await session.shot("ed-export-1.jpg", { marks: [{ target: output.getByRole("radiogroup"), label: "形式を選ぶ", side: "left" }] });
    await page.keyboard.press("Escape");

    // The OS file picker is the one thing a test cannot click: answer it with a .sigma file.
    const sigmaFile = path.join(session.profile, `${SAMPLE_TITLE}.sigma`);
    writeFileSync(sigmaFile, JSON.stringify(finishedSample()));
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [filePath] })) as typeof dialog.showOpenDialog;
    }, sigmaFile);
    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    const importItem = page.getByRole("menuitem", { name: "取り込む…", exact: true });
    await session.shot("ed-import-1.jpg", { marks: [{ target: importItem, label: "取り込む" }] });
    await importItem.click();
    const input = page.getByRole("dialog", { name: "取り込む", exact: true });
    await input.getByRole("radio", { name: "sigmaファイル", exact: true }).click();
    await input.getByRole("button", { name: "新しい教材", exact: true }).click();
    await resetClock(session);
    await pressImport(input);
    const importedTab = page.getByRole("tab", { name: `${SAMPLE_TITLE}-2` });
    await expect(importedTab).toBeVisible({ timeout: 30_000 });
    await page.mouse.move(800, 900);
    await session.shot("ed-import-2.jpg", { marks: [{ target: importedTab, label: "新しい教材として開いた", side: "bottom" }] });
    await toWorkspace(page);
    await session.shot("ws-import.jpg", { marks: [{ target: row(page, `${SAMPLE_TITLE}-2`), label: "取り込んだ教材", side: "inside", pad: 0 }] });
  },

  templates: async (session) => {
    const { page } = session;
    await seedLibrary(session);
    await toWorkspace(page);
    await row(page, SAMPLE_TITLE).getByRole("button", { name: `${SAMPLE_TITLE} の操作` }).click();
    const add = page.getByRole("menu", { name: `${SAMPLE_TITLE} の操作` }).getByRole("menuitem", { name: "テンプレートに追加" });
    await session.shot("ws-template-1.jpg", { marks: [{ target: add, label: "ひな形にする" }] });
    await add.click();
    const done = page.getByRole("dialog");
    if (await done.isVisible().catch(() => false)) {
      const confirm = done.getByRole("button", { name: /追加|保存|OK/ }).last();
      if (await confirm.isVisible().catch(() => false)) await confirm.click();
    }
    await page.keyboard.press("Escape");
    await page.getByRole("banner").getByRole("button", { name: "テンプレートギャラリー" }).click();
    const gallery = page.getByRole("dialog");
    await expect(gallery).toBeVisible();
    await expect(gallery).toContainText(SAMPLE_TITLE);
    // The small picture of the page is grey until it is drawn.
    await expect(gallery.locator("img").first()).toBeVisible({ timeout: 60_000 });
    await session.shot("ws-template-2.jpg");
  },
};

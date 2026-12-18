import { expect } from "@playwright/test";
import { body, clickAfterText, hoverSlowly, openDocument, scrollToTop } from "../harness";
import { finishedSample } from "../fixtures";
import { newLineAtEnd, openMenu } from "./editor";
import type { Scenes } from "./types";

export const layoutScenes: Scenes = {
  "layout-body": async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await clickAfterText(page, "最大値・最小値を求めましょう。");
    await page.keyboard.press("ControlOrMeta+Enter");
    const marker = page.locator(".page-break-marker").first();
    await expect(marker).toBeVisible();
    await page.mouse.click(1400, 800);
    await scrollToTop(page);
    await hoverSlowly(page, marker);
    await session.shot("ed-break.jpg", { marks: [{ target: marker, label: "改ページの印", side: "right" }] });
    await page.keyboard.press("ControlOrMeta+z");
    await page.mouse.click(1400, 800);
    await scrollToTop(page);

    await clickAfterText(page, "最大値・最小値を求めましょう。", body(page), { button: "right" });
    const context = page.getByRole("menu").first();
    await expect(context).toBeVisible();
    const columns = context.getByRole("menuitem", { name: /ここを段組にする/ });
    await hoverSlowly(page, columns);
    const two = page.getByRole("menuitem", { name: "2段組", exact: true });
    await expect(two).toBeVisible();
    await session.shot("ed-columns-1.jpg", { marks: [{ target: columns, label: "① ここを段組にする", side: "left" }, { target: two, label: "② 2段組", side: "right" }] });
    await two.click();
    await page.keyboard.press("End");
    await page.mouse.click(1400, 800);
    await scrollToTop(page);
    const section = page.locator("[data-sigma-doc-type='layoutSection']").first();
    await expect(section).toBeVisible();
    await session.shot("ed-columns-2.jpg", { marks: [{ target: section, label: "2段組", side: "right", pad: 4 }] });
    await page.keyboard.press("ControlOrMeta+z");
    await page.mouse.click(1400, 800);
    await scrollToTop(page);

    const line = body(page).locator(`[data-sigma-doc-id="p_point"]`);
    await hoverSlowly(page, line);
    const grip = page.getByRole("button", { name: "ブロックを選択" }).first();
    await expect(grip).toBeVisible();
    await hoverSlowly(page, grip);
    await session.shot("ed-grip.jpg", { marks: [{ target: grip, label: "⋮⋮ ドラッグで移動・クリックで選択", side: "left" }] });
  },

  "layout-page": async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    // Two pages, so the header shows 「1 / 2」.
    await newLineAtEnd(page);
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.keyboard.type("（次のページ）");
    await page.mouse.click(1400, 800);
    await scrollToTop(page);
    const settingsMenu = await openMenu(page, "設定");
    const pageSetup = settingsMenu.getByRole("menuitem", { name: "ページ設定" });
    await session.shot("ed-pagesetup-1.jpg", { marks: [{ target: pageSetup, label: "ページ設定", side: "right" }] });
    await pageSetup.click();
    const dialog = page.getByRole("dialog").last();
    await expect(dialog).toBeVisible();
    const part = (name: RegExp) => dialog.getByText(name).first();
    await session.shot("ed-pagesetup-2.jpg", {
      marks: [
        { target: part(/^用紙/), label: "①", side: "left", badge: true },
        { target: part(/^余白/), label: "②", side: "left", badge: true },
        { target: part(/^段組/), label: "③", side: "left", badge: true },
        { target: part(/^ヘッダー/), label: "④", side: "left", badge: true },
      ],
    });
    const header = dialog.getByRole("switch", { name: /ヘッダー/ }).or(dialog.getByRole("checkbox", { name: /ヘッダー/ })).first();
    await header.scrollIntoViewIfNeeded();
    await header.click();
    const apply = dialog.getByRole("button", { name: "適用", exact: true });
    await session.shot("ed-pagesetup-3.jpg", { marks: [{ target: header, label: "① ヘッダーをオン", side: "left" }, { target: apply, label: "② 適用", side: "top" }] });
    await apply.click();
    await expect(dialog).toBeHidden();
    await scrollToTop(page);
    const band = page.locator(".page-running-editor-band.header").first();
    await expect(band).toBeVisible();
    await band.dblclick();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("数学I 二次関数　");
    const insert = page.getByRole("button", { name: "ヘッダーの設定" }).first();
    await insert.click();
    const options = page.locator(".page-running-options-card").first();
    await expect(options).toBeVisible();
    await session.shot("ed-header-opts.jpg", { marks: [{ target: insert, label: "① 丸いボタン", side: "left" }, { target: options, label: "② 差し込むものを選ぶ", side: "right" }] });
    await options.locator(".page-running-options-item").filter({ hasText: "ページ番号 / 総ページ数" }).first().click();
    await page.keyboard.press("Escape");
    await page.mouse.click(1400, 800);
    await scrollToTop(page);
    await session.shot("ed-header-done.jpg", { marks: [{ target: band, label: "ヘッダー", side: "right", pad: 2 }] });
  },
};

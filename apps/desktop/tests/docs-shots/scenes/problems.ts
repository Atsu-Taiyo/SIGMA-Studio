import { expect, type Page } from "@playwright/test";
import { around, boxOf, type Box, clickAfterText, hoverSlowly, openDocument, scrollToTop } from "../harness";
import { finishedSample } from "../fixtures";
import { newLineAtEnd, openMenu } from "./editor";
import type { Scenes } from "./types";

/** The areas of the first problem (number, prompt, answer), each its own section. */
const areas = (page: Page) => page.locator("section.problem-area-flow-unit");
async function problemBox(page: Page): Promise<Box> {
  const boxes: Box[] = [];
  for (const area of await areas(page).all()) boxes.push(await boxOf(area));
  return around(...boxes);
}

export const problemScenes: Scenes = {
  problems: async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await newLineAtEnd(page);
    const insert = await openMenu(page, "挿入");
    await session.shot("ed-prob-1.jpg", { marks: [{ target: insert.getByRole("menuitem", { name: "問題" }), label: "問題を入れる", side: "right" }] });
    await insert.getByRole("menuitem", { name: "問題" }).click();
    await expect(areas(page).first()).toBeVisible();
    // Three clicks take the whole line, so the text a new problem starts with is replaced.
    await areas(page).nth(1).locator(".problem-area-paper-body p").first().click({ clickCount: 3 });
    await page.keyboard.type("y = x² − 4x + 3（0 ≦ x ≦ 3）の最大値と最小値を求めよ。");
    await page.mouse.move(1400, 800);
    await scrollToTop(page);
    await session.shot("ed-prob-2.jpg", { marks: [{ target: await problemBox(page), label: "番号付きの問題", side: "right", pad: 6 }] });
    await clickAfterText(page, "最小値を求めよ。", areas(page).nth(1), { button: "right" });
    const context = page.getByRole("menu").last();
    await expect(context).toBeVisible();
    await session.shot("ed-prob-ctx.jpg", { marks: [{ target: context, label: "問題のメニュー", side: "right" }] });
    await context.getByRole("menuitem", { name: /問題の設定/ }).click();
    const settings = page.getByRole("dialog").last();
    await expect(settings).toBeVisible();
    // The last one: the sample on the left has a 導入文 too.
    const setting = (name: string) => settings.getByText(name, { exact: true }).last();
    await session.shot("ed-prob-settings.jpg", {
      marks: [
        { target: setting("書体"), label: "②", side: "left", badge: true },
        { target: setting("問題番号"), label: "③", side: "left", badge: true },
        { target: setting("導入文"), label: "④", side: "left", badge: true },
        { target: setting("問題の枠線"), label: "⑤", side: "left", badge: true },
      ],
    });
    await settings.getByRole("group", { name: "問題の枠線候補" }).getByRole("button", { name: /^標準/ }).click();
    await settings.getByRole("button", { name: "閉じる", exact: true }).first().click();
    await expect(settings).toBeHidden();
    await page.mouse.click(1400, 800);
    await scrollToTop(page);
    await session.shot("ed-prob-frame-2.jpg", { marks: [{ target: await problemBox(page), label: "「標準」の枠", side: "right", pad: 6 }] });
  },

  "problem-library": async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await page.getByRole("navigation", { name: "メニュー" }).getByRole("button", { name: "問題", exact: true }).click();
    const library = page.getByRole("dialog").last();
    await expect(library).toBeVisible();
    await page.waitForTimeout(1000);
    await session.shot("ed-prob-library.jpg");
  },

  boxes: async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await newLineAtEnd(page);
    await page.keyboard.type("/titlebox");
    const candidates = page.getByRole("listbox", { name: "挿入候補" });
    await expect(candidates.getByRole("option", { name: /^\/titlebox/ })).toBeVisible();
    await session.shot("ed-box-1raw.jpg", { marks: [{ target: candidates.getByRole("option", { name: /^\/titlebox/ }), label: "Enter で箱が入る", side: "right" }] });
    await page.keyboard.press("Enter");
    // The caret is before the words a new box starts with; take them, so the title replaces them. On a Mac the End key
    // scrolls the paper, and ⌘ with an arrow goes to the end of the line.
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+ArrowRight" : "Shift+End");
    await page.keyboard.type("まとめ");
    await page.keyboard.press("Enter");
    await page.keyboard.type("軸と定義域の位置関係で3つの場合に分けて、頂点と端点の y 座標を比べる。");
    await page.mouse.click(1400, 800);
    await scrollToTop(page);
    const box = page.locator('[data-sigma-doc-type="boxBlock"], .box-block, [class*="box-block-"]').first();
    await hoverSlowly(page, box);
    const operations = page.getByRole("button", { name: /囲み枠の操作/ }).first();
    await expect(operations).toBeVisible();
    await operations.click();
    const menu = page.getByRole("dialog", { name: "囲み枠の操作" });
    await expect(menu).toBeVisible();
    await session.shot("ed-box-menu.jpg", { marks: [{ target: operations, label: "① 囲み枠の操作", side: "left" }, { target: menu.getByRole("button", { name: /囲み枠の設定/ }), label: "② 囲み枠の設定", side: "right" }] });
    await menu.getByRole("button", { name: /囲み枠の設定/ }).click();
    const settings = page.getByRole("dialog").last();
    await expect(settings).toBeVisible();
    await session.shot("ed-box-settings.jpg");
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    const boxBox = await boxOf(box);
    await page.mouse.move(boxBox.x + boxBox.width / 2, boxBox.y + boxBox.height - 4);
    await page.mouse.move(boxBox.x + boxBox.width / 2, boxBox.y + boxBox.height + 10, { steps: 4 });
    const add = page.getByRole("button", { name: /ここに本文を追加/ }).first();
    await expect(add).toBeVisible();
    await session.shot("ed-addpara.jpg", { marks: [{ target: add, label: "箱の後ろに書く", side: "right" }] });
  },
};


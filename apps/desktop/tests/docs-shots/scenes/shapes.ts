import { expect, type Page } from "@playwright/test";
import { boxOf, openDocument, scrollToTop } from "../harness";
import { finishedSample } from "../fixtures";
import { toolbarButton } from "./editor";
import type { Scenes } from "./types";

/** An empty spot of the paper below the sample text, in window pixels. */
async function paperSpot(page: Page, dx: number, dy: number): Promise<{ x: number; y: number }> {
  const paper = await boxOf(page.locator(".page-flow").first());
  return { x: paper.x + dx, y: paper.y + dy };
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

export const shapeScenes: Scenes = {
  shapes: async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await scrollToTop(page);
    await toolbarButton(page, "図形").click();
    const shapes = page.getByRole("menu").or(page.getByRole("dialog")).last();
    await expect(shapes).toBeVisible();
    const rectangle = shapes.getByRole("menuitem", { name: "四角形", exact: true });
    await session.shot("ed-shape-1.jpg", { marks: [{ target: toolbarButton(page, "図形"), label: "① 図形", side: "bottom" }, { target: rectangle, label: "② 形を選ぶ", side: "right" }] });
    await rectangle.click();
    const from = await paperSpot(page, 140, 420);
    const to = await paperSpot(page, 340, 540);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x - 30, to.y - 20, { steps: 10 });
    await session.shot("ed-shape-2.jpg", { marks: [{ target: { x: from.x, y: from.y, width: to.x - 30 - from.x, height: to.y - 20 - from.y }, label: "ドラッグして大きさを決める", side: "right", pad: 8 }] });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
    const fill = page.getByRole("button", { name: /塗りつぶし/ }).and(page.locator(":not(header *)")).first();
    await expect(fill).toBeVisible();
    const shape = { x: from.x, y: from.y, width: to.x - from.x, height: to.y - from.y };
    await session.shot("ed-shape-selbar.jpg", { marks: [{ target: shape, label: "つまみで大きさ・回転", side: "right", pad: 10 }] });
    await fill.click();
    const palette = page.getByRole("dialog").last();
    await expect(palette).toBeVisible();
    const lightBlue = palette.getByRole("option", { name: "#94c8f5" }).first();
    await session.shot("ed-shape-fill-1.jpg", { marks: [{ target: fill, label: "① 塗りつぶし", side: "top" }, { target: lightBlue, label: "② 水色", side: "right", pad: 2 }] });
    await lightBlue.click();
    await page.keyboard.press("Escape");
    await session.shot("ed-shape-fill-2.jpg", { marks: [{ target: shape, label: "水色に塗られた", side: "right", pad: 10 }] });
    const more = page.getByRole("button", { name: /その他|…|⋯/ }).and(page.locator(":not(header *)")).last();
    await more.click();
    const moreMenu = page.getByRole("menu").last();
    await expect(moreMenu).toBeVisible();
    await session.shot("ed-shape-more.jpg", { marks: [{ target: moreMenu, label: "「…」の中身", side: "right" }] });
    await page.keyboard.press("Escape");
    await page.mouse.click(shape.x + shape.width / 2, shape.y + shape.height / 2, { button: "right" });
    const context = page.getByRole("menu").last();
    await expect(context).toBeVisible();
    await session.shot("ed-shape-ctx.jpg", { marks: [{ target: context, label: "右クリックのメニュー", side: "right" }] });
  },

  lines: async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await scrollToTop(page);
    await toolbarButton(page, "線").click();
    const lines = page.getByRole("menu").or(page.getByRole("dialog")).last();
    await expect(lines).toBeVisible();
    const arrow = lines.getByRole("menuitem", { name: /^矢印/ }).or(lines.getByRole("button", { name: /^矢印/ })).first();
    await session.shot("ed-line-1.jpg", { marks: [{ target: toolbarButton(page, "線"), label: "① 線", side: "bottom" }, { target: arrow, label: "② 矢印", side: "right" }] });
    await arrow.click();
    const from = await paperSpot(page, 160, 480);
    const to = await paperSpot(page, 420, 420);
    await drag(page, from, to);
    await session.shot("ed-line-2.jpg", { marks: [{ target: { x: from.x, y: to.y, width: to.x - from.x, height: from.y - to.y }, label: "始点から終点へドラッグ", side: "right", pad: 12 }] });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await toolbarButton(page, "テキスト").click();
    await expect(page.locator(".overlay-canvas-editor.inserting").first()).toBeVisible();
    const at = await paperSpot(page, 120, 560);
    await drag(page, at, { x: at.x + 180, y: at.y + 40 });
    await expect(page.locator(".ProseMirror.overlay-text-shape-content")).toBeFocused();
    await page.keyboard.type("頂点 (2, −1)");
    await session.shot("ed-text-1.jpg", { marks: [{ target: toolbarButton(page, "テキスト"), label: "① テキスト", side: "bottom" }, { target: { x: at.x, y: at.y, width: 180, height: 40 }, label: "② ドラッグして入力", side: "bottom", pad: 6 }] });
  },
};

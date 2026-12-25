import { writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { body, boxOf, openDocument, scrollToTop, selectText } from "../harness";
import { finishedSample } from "../fixtures";
import { openMenu, toolbarButton } from "./editor";
import type { Scenes } from "./types";

async function paperSpot(page: Page, dx: number, dy: number): Promise<{ x: number; y: number }> {
  const paper = await boxOf(page.locator(".page-flow").first());
  return { x: paper.x + dx, y: paper.y + dy };
}

/** The figure of 図形に変換: a parabola with its axis, vertex and a label, five parts. */
const PARABOLA_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 180">
<line x1="20" y1="150" x2="220" y2="150" stroke="#111111" stroke-width="1.5"/>
<line x1="120" y1="10" x2="120" y2="170" stroke="#111111" stroke-width="1.5" stroke-dasharray="4 3"/>
<path d="M 40 30 Q 120 250 200 30" fill="none" stroke="#1f5fbf" stroke-width="2"/>
<circle cx="120" cy="140" r="4" fill="#d32f2f"/>
<text x="128" y="136" font-size="14" fill="#111111">頂点</text>
</svg>`;

export const figureScenes: Scenes = {
  graphs: async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await scrollToTop(page);
    await toolbarButton(page, "グラフ").click();
    const from = await paperSpot(page, 120, 400);
    const to = await paperSpot(page, 420, 640);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x - 20, to.y - 20, { steps: 10 });
    await session.shot("ed-graph-1.jpg", { marks: [{ target: toolbarButton(page, "グラフ"), label: "① グラフ", side: "bottom" }, { target: { x: from.x, y: from.y, width: to.x - 20 - from.x, height: to.y - 20 - from.y }, label: "② ドラッグで範囲", side: "right", pad: 6 }] });
    await page.mouse.move(to.x, to.y, { steps: 3 });
    await page.mouse.up();
    const origin = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 + 40 };
    await page.mouse.move(origin.x, origin.y, { steps: 4 });
    await session.shot("ed-graph-2.jpg", { marks: [{ target: { x: origin.x - 10, y: origin.y - 10, width: 20, height: 20 }, label: "原点にしたい所をクリック", side: "right" }] });
    await page.mouse.click(origin.x, origin.y);
    const settingsButton = page.getByRole("button", { name: "グラフの設定" }).first();
    await expect(settingsButton).toBeVisible();
    await session.shot("ed-graph-3.jpg", { marks: [{ target: settingsButton, label: "グラフの設定", side: "top" }] });
    await settingsButton.click();
    const panel = page.getByRole("dialog", { name: "グラフの設定", exact: true });
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: "関数を追加" }).click();
    const expression = panel.getByTestId("overlay-graph-expr-input");
    await expression.click();
    await expect(panel.getByTestId("overlay-graph-expr-input-field")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    // MathLive: `^` opens the exponent, ArrowRight leaves it.
    await page.keyboard.type("x^2");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type("-4x+3");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(800);
    await session.shot("ed-graph-4.jpg", { marks: [{ target: expression, label: "式を入れる", side: "bottom" }] });
  },

  graph3d: async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await scrollToTop(page);
    await toolbarButton(page, "3D教材").click();
    const from = await paperSpot(page, 140, 400);
    const to = await paperSpot(page, 440, 660);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(1500);
    // Placing opens the settings; the first picture shows the placed figure alone.
    const opened = page.getByRole("dialog", { name: "3D教材の設定" });
    if (await opened.isVisible()) await opened.getByRole("button", { name: /閉じる/ }).first().click();
    await expect(opened).toBeHidden();
    await scrollToTop(page);
    const area = { x: from.x, y: from.y, width: to.x - from.x, height: to.y - from.y };
    await session.shot("ed-3d-1.jpg", { marks: [{ target: toolbarButton(page, "3D教材"), label: "① 3D教材", side: "bottom" }, { target: area, label: "② ドラッグで置く", side: "right", pad: 6 }] });
    await page.mouse.dblclick(area.x + area.width / 2, area.y + area.height / 2);
    const settings = page.getByRole("dialog").last();
    await expect(settings).toBeVisible();
    await page.waitForTimeout(1500);
    await session.shot("ed-3d-2.jpg");
  },

  tables: async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await scrollToTop(page);
    await toolbarButton(page, "表").click();
    const from = await paperSpot(page, 120, 400);
    const to = await paperSpot(page, 520, 520);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });
    await session.shot("ed-table-1.jpg", { marks: [{ target: toolbarButton(page, "表"), label: "① 表", side: "bottom" }, { target: { x: from.x, y: from.y, width: to.x - from.x, height: to.y - from.y }, label: "② ドラッグで行と列", side: "right", pad: 6 }] });
    await page.mouse.up();
    const cells = page.locator(".overlay-table-shape td, .overlay-table td, [role='gridcell'], table td").filter({ visible: true });
    await expect(cells.first()).toBeVisible();
    // y = x² − 4x + 3, as many columns as the drag made.
    const rows = [["x", "0", "1", "2", "3", "4", "5"], ["y", "3", "0", "−1", "0", "3", "8"]];
    const columns = await page.locator("table tr").filter({ visible: true }).first().locator("td, th").count();
    for (let row = 0; row < 2; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        await cells.nth(row * columns + column).dblclick();
        await page.keyboard.type(rows[row]![column] ?? "");
        await page.keyboard.press("Escape");
      }
    }
    await scrollToTop(page);
    await cells.nth(1).dblclick();
    await cells.nth(1).click({ button: "right" });
    const context = page.getByRole("menu").last();
    await expect(context).toBeVisible();
    await session.shot("ed-table-ctx.jpg", { marks: [{ target: context, label: "行・列・罫線・グラフ", side: "right" }] });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.mouse.click(1400, 800);
    await scrollToTop(page);
    await session.shot("ed-table-3.jpg", { marks: [{ target: await boxOf(cells.first()).then((first) => ({ ...first })), label: "できた表", side: "left" }] });
  },

  images: async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await scrollToTop(page);
    const file = path.join(session.profile, "放物線.svg");
    writeFileSync(file, PARABOLA_SVG);
    const insert = await openMenu(page, "挿入");
    await session.shot("ed-image-1.jpg", { marks: [{ target: insert.getByRole("menuitem", { name: "画像" }), label: "画像を選ぶ", side: "right" }] });
    const chooser = page.waitForEvent("filechooser");
    await insert.getByRole("menuitem", { name: "画像" }).click();
    await (await chooser).setFiles(file);
    const image = page.locator("img.overlay-image-shape").first();
    await expect(image).toBeVisible({ timeout: 30_000 });
    // It lands in the middle of what is on screen; move it just below the text, as a user would.
    const placed = await boxOf(image);
    const center = { x: placed.x + placed.width / 2, y: placed.y + placed.height / 2 };
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await page.mouse.move(center.x + 40, 660, { steps: 12 });
    await page.mouse.up();
    await page.mouse.click(1400, 800);
    await session.shot("ed-image-2.jpg", { marks: [{ target: image, label: "入れたSVG画像", side: "right", pad: 6 }] });
    await image.click({ button: "right", modifiers: ["ControlOrMeta"] });
    const context = page.getByRole("menu").last();
    await expect(context).toBeVisible();
    const convert = context.getByRole("menuitem", { name: /図形に変換/ });
    await session.shot("ed-svg-convert-1.jpg", { marks: [{ target: convert, label: "図形に変換", side: "right" }] });
    await convert.click();
    const done = page.getByText(/個の図形に変換しました/).first();
    await expect(done).toBeVisible({ timeout: 30_000 });
    const ungroup = page.getByRole("button", { name: /グループ解除/ }).first();
    await session.shot("ed-svg-convert-2.jpg", { marks: [{ target: done, label: "変換した", side: "right" }, { target: ungroup, label: "部品ごとに編集", side: "top" }] });
  },

  materials: async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await scrollToTop(page);
    await selectText(page, "ポイント：グラフをかいて、頂点と端点の y 座標を比べる");
    const pocketButton = page.getByRole("button", { name: "ポケットに追加" }).and(page.locator(":not(header *)")).first();
    await session.shot("ed-pocket-1.jpg", { marks: [{ target: pocketButton, label: "ポケットに追加", side: "bottom" }] });
    await pocketButton.click();
    const pocket = page.getByRole("region", { name: /ポケット/ }).or(page.locator("[class*='pocket']").filter({ visible: true })).first();
    await expect(pocket).toBeVisible();
    await page.mouse.click(1400, 800);
    await session.shot("ed-pocket-2.jpg", { marks: [{ target: pocket, label: "ポケットのカード", side: "bottom" }] });
    await page.getByRole("button", { name: /ポケットを(畳む|閉じる)|畳む/ }).first().click();
    const folded = page.getByRole("button", { name: /ポケット 1件/ }).first();
    await expect(folded).toBeVisible();
    await session.shot("ed-pocket-3.jpg", { marks: [{ target: folded, label: "押すとまた開く", side: "bottom" }] });

    // The modal hides the toolbar from the accessibility tree: measure the button first.
    const materialsButton = await boxOf(toolbarButton(page, "素材"));
    await toolbarButton(page, "素材").click();
    const library = page.getByRole("dialog", { name: "素材" });
    await expect(library).toBeVisible();
    await session.shot("ed-material.jpg", { marks: [{ target: materialsButton, label: "素材", side: "bottom" }] });
    await page.keyboard.press("Escape");
    await expect(library).toBeHidden();

    const heading = await boxOf(body(page).getByRole("heading").first());
    await page.keyboard.down("Alt");
    await page.keyboard.down("Shift");
    await page.mouse.move(heading.x - 10, heading.y - 10);
    await page.mouse.down();
    await page.mouse.move(heading.x + 520, heading.y + 150, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await page.keyboard.up("Alt");
    const capture = page.locator(".region-capture-root").first();
    await expect(capture.getByRole("button").first()).toBeVisible();
    await session.shot("ed-region.jpg", { marks: [{ target: { x: heading.x - 10, y: heading.y - 10, width: 530, height: 160 }, label: "⌥⇧＋ドラッグで撮影", side: "right", pad: 4 }] });
    await page.keyboard.press("Escape");

    await toolbarButton(page, "検索置換").scrollIntoViewIfNeeded();
    await toolbarButton(page, "検索置換").click();
    const search = page.getByRole("searchbox").or(page.getByRole("textbox", { name: /検索/ })).last();
    await search.fill("軸");
    await page.waitForTimeout(500);
    await session.shot("ed-search.jpg", { marks: [{ target: search, label: "見つかった所が黄色く光る", side: "bottom" }] });
  },
};

import { expect, test, type Page } from "@playwright/test";
import { apart, hold, item, library, note, panel, start, material, touch } from "./material";
import { bodyOf, button, glyph, LONG, stylus, text } from "./notebook";

/**
 * The parts of the body: a finger which rests on one opens the menu which the editor of the material has under the
 * second button of a mouse. What is changed here is saved, opened with the code of the desktop app, and looks the same.
 */
const heading = (id: string, value: string) => ({ ...text(id, value), type: "heading", level: 1 });
const box = (id: string, title: string, value: string) => ({ type: "boxBlock", id, styleId: "itembox", title: [{ type: "text", text: title }], blocks: [text(id + "-1", value)] });
const problem = (id: string, value: string, solution?: string) => ({ type: "problem", id, tags: [], lead: [], prompt: [text(id + "-1", value)], hints: [], solution: solution ? [text(id + "-2", solution)] : [] });
const content = () => [heading("h", "数列の復習"), text("p1", "単調に増える数列"), box("b", "定理", "上に有界なら収束する"), problem("q", "次の極限を求めよ。"), text("p2", LONG)];

const menu = (page: Page, name: "本文操作" | "問題操作") => page.getByRole("menu", { name });
const types = async (page: Page) => bodyOf(await note(page)).map(block => block.type);
const press = async (page: Page, value: string) => { const { x, y } = await glyph(page, value); await hold(page, [x, y], "touch"); };
const rows = (page: Page) => page.getByRole("menuitem").allTextContents();

test("本文を指で長押しすると、PC の右クリックと同じメニューが、指で押せる大きさで開く", async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, content());
  await press(page, "単調に");
  await expect(menu(page, "本文操作")).toBeVisible();
  // There is no shelf of materials here.
  expect(await rows(page)).toEqual(["書式", "下に追加", "ここを段組にする", "改ページを挿入", "この段落を削除"]);
  for (const { height } of await page.getByRole("menuitem").evaluateAll(items => items.map(i => i.getBoundingClientRect().toJSON()))) expect(height).toBeGreaterThanOrEqual(44);
  await item(page, "この段落を削除").tap();
  await expect.poll(() => types(page)).toEqual(["heading", "boxBlock", "problem", "paragraph"]);
  await button(page, "取り消す").tap();
  await expect.poll(() => types(page)).toEqual(["heading", "paragraph", "boxBlock", "problem", "paragraph"]);
  await lib.roundTrip();
});

test("段組にして、段数を変え、解除できる。改ページも入れて外せる", async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, content());
  const section = async () => bodyOf(await note(page)).find(block => block.type === "layoutSection");
  await press(page, "単調に");
  await item(page, "ここを段組にする").tap(); await item(page, "2段").tap();
  await expect.poll(async () => (await section())?.layout.columnCount).toBe(2);
  await press(page, "単調に");
  await item(page, "段組を変更").tap(); await page.getByRole("menuitemradio", { name: "3段" }).tap();
  await expect.poll(async () => (await section())?.layout.columnCount).toBe(3);
  await press(page, "単調に");
  await item(page, "段組を解除").tap();
  await expect.poll(section).toBeUndefined();
  await press(page, "単調性");
  await item(page, "改ページを挿入").tap();
  await expect.poll(() => page.locator(".page-canvas").first().getAttribute("data-page-count")).toBe("2");
  await press(page, "単調性");
  await item(page, "改ページを解除").tap();
  await expect.poll(() => page.locator(".page-canvas").first().getAttribute("data-page-count")).toBe("1");
  await lib.roundTrip();
});

test("囲み枠は題と見た目を変えられ、枠だけ外せる。問題は設定・ヒント・コピーができる", async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, content());
  await press(page, "上に有界");
  await item(page, "タイトルを編集…").tap();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("ControlOrMeta+a"); await page.keyboard.type("単調収束定理");
  await page.keyboard.press("Escape");
  await expect.poll(async () => JSON.stringify(bodyOf(await note(page)).find(block => block.type === "boxBlock")?.title)).toContain("単調収束定理");
  await press(page, "上に有界");
  await item(page, "枠だけ外す").tap();
  await expect.poll(() => types(page)).not.toContain("boxBlock");
  await press(page, "次の極限");
  await expect(menu(page, "問題操作")).toBeVisible();
  await item(page, "ヒントを追加").tap();
  await expect.poll(async () => bodyOf(await note(page)).find(block => block.type === "problem")?.hints.length).toBe(1);
  await press(page, "次の極限");
  await item(page, "問題をコピー").tap();
  await press(page, "次の極限");
  await item(page, "問題を後に貼り付け").tap();
  await expect.poll(async () => (await types(page)).filter(type => type === "problem").length).toBe(2);
  await lib.roundTrip();
});

test("押した所の下に本文・見出し・問題を足して、そのまま打てる", async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, content());
  await press(page, "単調に");
  await item(page, "下に追加").tap(); await item(page, "見出し").tap();
  await page.waitForTimeout(500);
  await page.keyboard.type("収束の条件");
  await expect.poll(async () => bodyOf(await note(page)).slice(0, 3).map(block => [block.type, block.children?.[0]?.text])).toEqual([["heading", "数列の復習"], ["paragraph", "単調に増える数列"], ["heading", "収束の条件"]]);
  // The pencil is back in hand as soon as it lands.
  await page.keyboard.press("Escape");
  await lib.roundTrip();
});

test("打っている間は「書式」から同じメニューが開き、選んだ段落をまとめて扱える", async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, content());
  const at = await glyph(page, "単調に");
  await touch(page, at.x, at.y); await page.waitForTimeout(400);
  await button(page, "書式").tap();
  await panel(page).getByRole("button", { name: "段落の操作" }).tap();
  await expect(menu(page, "本文操作")).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await item(page, "書式").tap();
  await expect(panel(page)).toBeVisible();
  await page.waitForTimeout(250);
  const line = await glyph(page, "単調に");
  expect(apart((await panel(page).boundingBox())!, { x: line.x - 4, y: line.y - 8, width: 8, height: 16 })).toBe(true);
  await lib.roundTrip();
});

test("図形の上とペンの長押しでは、本文のメニューを開かない", async ({ page }) => {
  await start(page, material([], {}, content()));
  await button(page, "書く").tap();
  const { x, y } = await glyph(page, "単調に");
  await stylus(page, [[x, y]], { hold: 700 });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await hold(page, [x, 900], "touch");
  await expect(page.getByRole("menu")).toHaveCount(0);
});

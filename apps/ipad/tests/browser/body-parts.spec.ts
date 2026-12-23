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
/** The keyboard is put away. While text is written, a finger which rests there has the menu of the iPad. */
const written = async (page: Page) => { await page.evaluate(() => (document.activeElement as HTMLElement).blur()); await page.waitForTimeout(450); };
/** The part just added has the caret, and the words it begins with are chosen. */
const begun = (page: Page, words: string) => expect.poll(() => page.evaluate(() => {
  const chosen = getSelection()!;
  return [chosen.anchorNode?.textContent, String(chosen)];
})).toEqual([words, words]);
const rows = (page: Page) => page.getByRole("menuitem").allTextContents();
/** The things in a dialog which are lower than a finger needs. A switch is pressed around it, too. */
const small = (page: Page) => page.getByRole("dialog").last().locator("button:not([role=switch]), select, input:not([type=checkbox]), [role=combobox]")
  .evaluateAll(all => all.filter(el => el.checkVisibility() && el.getBoundingClientRect().height < 44).map(el => el.getAttribute("aria-label") ?? el.id ?? el.textContent));

test("本文を指で長押しすると、PC の右クリックと同じメニューが、指で押せる大きさで開く", async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, content());
  await press(page, "単調に");
  await expect(menu(page, "本文操作")).toBeVisible();
  // There is no shelf of materials here.
  expect(await rows(page)).toEqual(["書式", "下に追加", "ここを段組にする", "改ページを挿入", "この段落を削除"]);
  for (const { height } of await page.getByRole("menuitem").evaluateAll(items => items.map(i => i.getBoundingClientRect().toJSON()))) expect(height).toBeGreaterThanOrEqual(44);
  // What it is of stays in sight.
  expect(apart((await menu(page, "本文操作").boundingBox())!, await glyph(page, "単調に"))).toBe(true);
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
  await item(page, "ここを段組にする").tap(); await item(page, "2段組").tap();
  await expect.poll(async () => (await section())?.layout.columnCount).toBe(2);
  await press(page, "単調に");
  await item(page, "段組を変更").tap(); await page.getByRole("menuitemradio", { name: "3段" }).tap();
  await expect.poll(async () => (await section())?.layout.columnCount).toBe(3);
  await press(page, "単調に");
  await item(page, "段間の線").tap();
  await expect(page.getByRole("dialog", { name: "段間の線" })).toBeVisible();
  await expect.poll(() => small(page)).toEqual([]);
  await page.keyboard.press("Escape");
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
  await expect.poll(() => small(page)).toEqual([]);
  await dialog.locator(".ProseMirror").selectText(); await page.keyboard.type("単調収束定理");
  await page.keyboard.press("Escape");
  await expect.poll(async () => JSON.stringify(bodyOf(await note(page)).find(block => block.type === "boxBlock")?.title)).toContain('"単調収束定理"');
  await press(page, "上に有界");
  await item(page, "枠だけ外す").tap();
  await expect.poll(() => types(page)).not.toContain("boxBlock");
  await press(page, "次の極限");
  await expect(menu(page, "問題操作")).toBeVisible();
  await item(page, "問題の設定…").tap();
  await expect(dialog).toBeVisible();
  await expect.poll(() => small(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await press(page, "次の極限");
  await item(page, "解答を追加").tap();
  await expect.poll(async () => bodyOf(await note(page)).find(block => block.type === "problem")?.solution.length).toBe(1);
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
  // The words it begins with are written over.
  await begun(page, "新しい見出し");
  await page.keyboard.type("収束の条件");
  await expect.poll(async () => bodyOf(await note(page)).slice(0, 3).map(block => [block.type, block.children?.[0]?.text])).toEqual([["heading", "数列の復習"], ["paragraph", "単調に増える数列"], ["heading", "収束の条件"]]);
  await written(page);
  await press(page, "収束の条件");
  await item(page, "下に追加").tap(); await item(page, "問題").tap();
  await begun(page, "問題文を入力");
  await page.keyboard.type("極限を求めよ。");
  const added = async () => bodyOf(await note(page))[3];
  await expect.poll(async () => { const { type, prompt } = await added(); return [type, prompt?.map((b: { children: { text: string }[] }) => b.children[0].text)]; }).toEqual(["problem", ["極限を求めよ。"]]);
  await written(page);
  await press(page, "単調に");
  await item(page, "下に追加").tap(); await item(page, "本文").tap();
  await begun(page, "");
  await page.keyboard.type("上に有界でもある。");
  await expect.poll(async () => bodyOf(await note(page)).slice(1, 4).map(block => [block.type, block.children?.[0]?.text])).toEqual([["paragraph", "単調に増える数列"], ["paragraph", "上に有界でもある。"], ["heading", "収束の条件"]]);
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
  expect(apart((await panel(page).boundingBox())!, await glyph(page, "単調に"))).toBe(true);
  // Two paragraphs chosen together are handled together.
  await page.evaluate(() => {
    const [first, last] = [..."hp"].map((_, i) => document.getElementById(["h", "p1"][i])!);
    getSelection()!.setBaseAndExtent(first.firstChild!, 1, last.firstChild!, 3);
  });
  await page.waitForTimeout(300);
  await panel(page).getByRole("button", { name: "段落の操作" }).tap();
  await item(page, "選択範囲を段組にする").tap(); await item(page, "2段組").tap();
  await expect.poll(async () => (await types(page))[0]).toBe("layoutSection");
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

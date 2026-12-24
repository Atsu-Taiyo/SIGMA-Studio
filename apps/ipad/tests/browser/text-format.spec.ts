import { expect, test, type Page } from "@playwright/test";
import { bodyOf, button, glyph, LONG, shape, text, writeAt } from "./notebook";
import { action, actions, apart, colors, kept, library, make, note, one, panel, row, tab, tap, touch, type Kept } from "./material";

/**
 * The letters: in a box chosen as a whole, in a box being written in, in the body and in a cell of a table. The
 * settings are those of the toolbar of the editor of the material. What is changed here is saved, opened with the code
 * of the desktop app, and looks the same there.
 */
const letters = (id: string, x: number, y: number, value: string, w = 150): Kept => {
  const box = make("text", id, x, y, w, 32) as unknown as Kept;
  return { ...box, props: { ...box.props, w, blocks: [text(id + "-1", value)] } };
};
const press = (page: Page, name: string) => panel(page).getByRole("button", { name, exact: true }).tap();
/** The panel finds its place again when another page of it has another height. */
const settled = (page: Page) => page.waitForTimeout(250);
const back = async (page: Page) => { await press(page, "戻る"); await settled(page); };
const runs = (shape: Kept) => (shape.props.blocks as { children: Record<string, unknown>[] }[]).flatMap(block => block.children);
/** The box, once the note knows how high the paper draws it. */
async function fitted(page: Page, id: string) {
  const drawn = () => page.locator(`.page-canvas [data-overlay-shape-id="${id}"]`).evaluate(box => (box as HTMLElement).offsetHeight);
  await expect.poll(async () => (await one(page, id)).props.h === await drawn()).toBe(true);
  return one(page, id);
}
/** Whether the caret, or what is selected, is still in the text. */
const selected = (page: Page) => page.evaluate(() => document.activeElement?.closest("[contenteditable=true]") ? getSelection()!.toString() : null);
const writing = (page: Page) => page.evaluate(() => { const r = document.activeElement!.closest(".notebook-shape-editor td, .notebook-shape-editor, [data-overlay-shape-id]")!.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
const select = async (page: Page, letters: number) => { for (let i = 0; i < letters; i++) await page.keyboard.press("Shift+ArrowLeft"); };
const beside = async (page: Page, text: { x: number; y: number; width: number; height: number }) => { await settled(page); expect(apart((await panel(page).boundingBox())!, text)).toBe(true); };
/** The tools of a table or a text which is open to be written: "done" stays in reach. */
const toolbar = (page: Page) => page.locator(".overlay-table-floating-toolbar");

test("選んだ文字の箱は、書体・大きさ・色・揃え・行間・囲みを全部の文字で変えられ、1行のまま広がり、PC でも同じに見える", async ({ page }, info) => {
  const lib = await library(page, info, [letters("note", 90, 420, "数列の極限", 92)]);
  await tap(page, "note");
  const { h } = (await one(page, "note")).props as { h: number };
  await action(page, "書式").tap();
  // All settings of the letters are at once in sight. One with many choices takes their place, and there is a way back.
  await press(page, "文字色"); await settled(page);
  await expect(panel(page).getByRole("region", { name: "文字色" })).toBeVisible();
  await panel(page).locator(".color-palette-row .color-palette-swatch").nth(2).tap();
  const { color } = (await one(page, "note")).props;
  expect(color).toMatch(/^#/); expect(color).not.toBe("#111111");
  await back(page);
  await beside(page, await shape(page, "note"));
  await press(page, "フォントサイズを大きく");
  await expect(panel(page).getByRole("button", { name: /^フォントサイズ: / })).toHaveText("13");
  await panel(page).getByRole("button", { name: /^フォントサイズ: / }).tap();
  await press(page, "24");
  // It stays on one line, and the frame around it goes with it.
  await expect.poll(async () => Math.round(((await one(page, "note")).props.h as number) / h)).toBe(2);
  expect((await one(page, "note")).props.w).toBeGreaterThan(150);
  await back(page);
  await press(page, "太字"); await press(page, "下線");
  await press(page, "中央揃え");
  await press(page, "行間を広げる");
  await panel(page).getByRole("button", { name: /^フォント: / }).tap();
  await settled(page);
  // The list comes without the keyboard over it.
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("INPUT");
  await panel(page).getByRole("menuitemradio", { name: "Noto Serif JP" }).first().tap();
  await back(page);
  await expect(panel(page).getByRole("button", { name: "フォント: Noto Serif JP" })).toBeVisible();
  await press(page, "囲み文字の種類"); await settled(page);
  await panel(page).getByRole("group", { name: "囲み文字の種類" }).getByRole("button").nth(2).tap();
  const padding = panel(page).getByRole("group", { name: "上下余白" });
  await expect(padding.getByRole("status")).toHaveText("0px");
  await press(page, "上下余白を1px増やす"); await press(page, "上下余白を1px増やす");
  await expect(padding.getByRole("status")).toHaveText("2px");
  await expect(panel(page).getByRole("group", { name: "角の丸み" })).toHaveCount(0);
  await back(page);
  await press(page, "文字背景色"); await settled(page);
  await panel(page).locator(".color-palette-row .color-palette-swatch").nth(3).tap();
  await beside(page, await shape(page, "note"));
  // The note knows the height which the paper draws, also with the frames around the letters.
  const box = await fitted(page, "note");
  expect(runs(box)).toEqual([expect.objectContaining({ text: "数列の極限", marks: expect.arrayContaining(["bold", "underline", "boxed"]), boxedVariant: "double", boxedPaddingY: 2, fontSize: 24,
    fontFamily: expect.stringContaining("Noto Serif JP"), backgroundColor: expect.stringMatching(/^#/) })]);
  expect(box.props).toMatchObject({ color, fontSize: 24, blocks: [{ align: "center", lineHeight: "1.8" }] });
  // It is a figure as well, with an inside and a frame.
  await tab(page, "塗り");
  await panel(page).locator(".color-palette-row .color-palette-swatch").nth(1).tap();
  expect((await one(page, "note")).props.fill).toBe("solid");
  await button(page, "取り消す").tap(); await button(page, "取り消す").tap();
  expect(runs(await one(page, "note"))[0]).not.toHaveProperty("backgroundColor");
  await lib.roundTrip();
});

test("選んだ文字の箱は、帯の道具でも全部の文字を変えられ、PC でも同じに見える", async ({ page }, info) => {
  const lib = await library(page, info, [letters("note", 200, 420, "数列の極限", 92)]);
  await tap(page, "note");
  for (const name of ["選択範囲を太字に", "選択範囲を斜体に", "選択範囲に下線"]) await action(page, name).tap();
  // The bar says how the letters are now, and takes it back.
  await expect(action(page, "選択範囲の太字を解除")).toHaveAttribute("aria-pressed", "true");
  await action(page, "選択範囲の斜体を解除").tap();
  await action(page, "文字色").tap();
  await colors(page).getByRole("option", { name: "#3b6ef7" }).tap();
  await expect(colors(page)).toHaveCount(0);
  await action(page, "文字背景色").tap();
  await colors(page).locator(".color-palette-row .color-palette-swatch").nth(3).tap();
  await actions(page).getByRole("button", { name: /^囲み文字の種類/ }).tap();
  const frames = page.getByRole("dialog", { name: "囲み文字", exact: true });
  await frames.getByRole("group", { name: "囲み文字の種類" }).getByRole("button").nth(2).tap();
  await frames.getByRole("button", { name: "上下余白を1px増やす" }).tap();
  await actions(page).getByRole("button", { name: /^フォント: / }).tap();
  const fonts = page.getByRole("menu", { name: "フォント", exact: true });
  // The list comes without the keyboard over it.
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("INPUT");
  await fonts.getByRole("menuitemradio", { name: "Noto Serif JP" }).first().tap();
  await expect(action(page, "フォント: Noto Serif JP")).toBeVisible();
  await action(page, "フォントサイズ").tap();
  await page.getByRole("menuitemradio", { name: "24", exact: true }).tap();
  await action(page, "フォントサイズを大きく").tap();
  await expect(action(page, "フォントサイズ")).toHaveText("25");
  // It stays on one line, and the frame around it goes with it.
  const box = await fitted(page, "note");
  expect(box.props.w).toBeGreaterThan(150);
  expect(box.props).toMatchObject({ color: "#3b6ef7", fontSize: 25 });
  expect(runs(box)).toEqual([expect.objectContaining({ text: "数列の極限", marks: ["bold", "underline", "boxed"], boxedVariant: "double", boxedPaddingY: 1, fontSize: 25,
    fontFamily: expect.stringContaining("Noto Serif JP"), backgroundColor: expect.stringMatching(/^#/) })]);
  await lib.roundTrip();
});

test("帯の道具で変えた文字は、1つずつ取り消せる", async ({ page }, info) => {
  await library(page, info, [letters("note", 200, 420, "数列の極限", 92)]);
  await tap(page, "note");
  // The height is not chosen: it is found once the page has drawn the box.
  const chosen = async () => ({ ...(await one(page, "note")).props, h: 0 }), states = [await chosen()];
  for (const name of ["選択範囲を太字に", "選択範囲を枠で囲む", "フォントサイズを大きく"]) { await action(page, name).tap(); states.push(await chosen()); }
  for (const before of states.slice(0, -1).reverse()) { await button(page, "取り消す").tap(); expect(await chosen()).toEqual(before); }
});

test("吹き出しは、文字が入る間は大きさを変えず、入らなくなった分だけ伸びる", async ({ page }, info) => {
  const box = make("callout", "note", 200, 420, 240, 140) as unknown as Kept;
  const lib = await library(page, info, [{ ...box, props: { ...box.props, blocks: [text("note-1", "三角形の内角の和は？")] } }]);
  await tap(page, "note");
  const { h } = (await one(page, "note")).props as { h: number };
  await action(page, "書式").tap();
  await press(page, "太字");
  // Its height is found after the page has drawn it: the tail is not a part of it.
  await page.waitForTimeout(700);
  expect((await one(page, "note")).props.h).toBe(h);
  await panel(page).getByRole("button", { name: /^フォントサイズ: / }).tap();
  await press(page, "48");
  await expect.poll(async () => (await one(page, "note")).props.h as number).toBeGreaterThan(h);
  const { props } = await one(page, "note");
  // As much as the lines need, and the space around them.
  const lines = await page.locator('.page-canvas [data-overlay-shape-id="note"] .overlay-text-shape-content').first().evaluate(el => (el as HTMLElement).scrollHeight);
  expect(Math.abs(props.h as number - lines - 24)).toBeLessThanOrEqual(2);
  await lib.roundTrip();
});

test("文字の道具で書いている間、選んだ範囲とキャレットを残したまま書式を変えられ、パネルは箱を隠さない", async ({ page }, info) => {
  const lib = await library(page, info, []);
  await button(page, "テキスト・数式").tap();
  const tools = page.locator('.notebook-row[data-row="text"]');
  // Nothing is written yet: there is nothing to set, and the way to the tools of the editor of the material is there.
  await tools.getByRole("button", { name: "書式", exact: true }).tap();
  await expect(panel(page).getByRole("button", { name: "太字", exact: true })).toBeDisabled();
  await expect(tools.getByRole("button", { name: "色 3", exact: true })).toBeDisabled();
  await expect(panel(page).getByRole("button", { name: "書式・数式ツール" })).toBeEnabled();
  await tools.getByRole("button", { name: "書式", exact: true }).tap();
  await page.waitForTimeout(600);
  await writeAt(page, 200, 620, "limit abc");
  await select(page, 3);
  await tools.getByRole("button", { name: "太字", exact: true }).tap();
  await tools.getByRole("button", { name: "色 3", exact: true }).tap();
  await tools.getByRole("button", { name: /^文字の大きさ/ }).tap();
  await beside(page, await writing(page));
  await press(page, "20");
  expect(await selected(page)).toBe("abc");
  await back(page);
  await press(page, "文字背景色"); await settled(page);
  await panel(page).locator(".color-palette-row .color-palette-swatch").nth(3).tap();
  expect(await selected(page)).toBe("abc");
  await back(page);
  await press(page, "右揃え");
  await expect(panel(page).getByRole("button", { name: "右揃え" })).toHaveAttribute("aria-pressed", "true");
  await press(page, "行間を広げる");
  await press(page, "箇条書き");
  await expect(panel(page).getByRole("button", { name: "箇条書き" })).toHaveAttribute("aria-pressed", "true");
  // A frame around blocks belongs to the body.
  await expect(panel(page).getByRole("button", { name: /fancybox/ })).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type("de");
  await beside(page, await writing(page));
  await touch(page, 300, 1050);
  const [box] = await kept(page);
  const [block] = box.props.blocks as { type: string; items: { align?: string; children: Record<string, unknown>[] }[] }[];
  expect(block).toMatchObject({ type: "list", items: [{ align: "right" }] });
  expect(block.items[0].children).toEqual([expect.objectContaining({ text: "limit " }), expect.objectContaining({ text: "abcde", marks: ["bold"], fontSize: 20, color: "#ce4751", backgroundColor: expect.stringMatching(/^#/) })]);
  await lib.roundTrip();
});

for (const place of ["本文", "文字の箱"]) test(`${place}を書いている間に、フォントを名前で探せる。探す字はノートに入らず、どう終えても、書いていた所に続けて書ける`, async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, [text("p1", "数列の極限"), text("p2", LONG)]);
  await button(page, "テキスト・数式").tap();
  const inBody = place === "本文", at = inBody ? await glyph(page, "極限") : { x: 200, y: 620 };
  await writeAt(page, at.x, at.y, "ab");
  /** What is written there, with the letters in the font in brackets. */
  const written = async () => (inBody ? bodyOf(await note(page))[0].children : runs((await kept(page))[0]))
    .map((run: Record<string, unknown>) => String(run.fontFamily).includes("Noto Serif JP") ? `[${run.text}]` : run.text).join("");
  const own = (typed: string) => inBody ? `数列の${typed}極限` : typed;
  const format = page.locator('.notebook-row[data-row="text"]').getByRole("button", { name: "書式", exact: true });
  const find = async () => {
    await panel(page).getByRole("button", { name: /^フォント: / }).tap();
    const search = panel(page).getByRole("searchbox", { name: "フォントを検索" });
    await search.tap();
    await page.keyboard.type("Serif JP");
    await expect(search).toHaveValue("Serif JP");
  };
  await format.tap();
  await settled(page);
  await find();
  await panel(page).getByRole("menuitemradio", { name: "Noto Serif JP" }).first().tap();
  // As from the list: at the caret the font is for what is written next.
  await page.keyboard.type("c");
  await expect.poll(written).toBe(own("ab[c]"));
  await back(page);
  await find();
  await back(page);
  await page.keyboard.type("d");
  await find();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await page.keyboard.type("e");
  await format.tap();
  await settled(page);
  await find();
  await format.tap();
  await expect(panel(page)).toHaveCount(0);
  await page.keyboard.type("f");
  await expect.poll(written).toBe(own("ab[cdef]"));
  if (!inBody) await touch(page, 300, 1050);
  await button(page, "なげなわ").tap();
  await lib.roundTrip();
});

test("本文では、見出し・揃え・引用・囲み枠まで変えられ、選んだ行はパネルに隠れない", async ({ page }, info) => {
  const lib = await library(page, info, [], undefined, [text("p1", "数列の極限"), text("p2", LONG), text("p3", "最後の行")]);
  await button(page, "テキスト・数式").tap();
  const place = async (value: string) => { const at = await glyph(page, value); await touch(page, at.x, at.y); await page.waitForTimeout(400); };
  await place("極限");
  await button(page, "書式").tap();
  await settled(page);
  const line = await glyph(page, "極限"), over = (await panel(page).boundingBox())!;
  expect(apart(over, { x: line.x - 4, y: line.y - 8, width: 8, height: 16 })).toBe(true);
  await press(page, "見出し 2");
  await press(page, "中央揃え");
  await expect.poll(async () => bodyOf(await note(page))[0]).toMatchObject({ type: "heading", level: 2, align: "center" });
  await place("単調性");
  // The panel has gone from the line before the finger comes to it: the button which is pressed is the one which acts.
  await press(page, "引用");
  await expect.poll(async () => bodyOf(await note(page))[1].type).toBe("quote");
  await place("最後");
  await panel(page).getByRole("button", { name: /fancybox/ }).tap();
  await expect.poll(async () => bodyOf(await note(page)).map(block => block.type)).toContain("boxBlock");
  await lib.roundTrip();
});

test("表のセルは、編集している間に書式を変えられる。行間とリストは PC と同じで出ない", async ({ page }, info) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  const lib = await library(page, info, [make("table", "grid", 90, 420, 360, 160)]);
  await tap(page, "grid");
  await action(page, "編集").tap();
  await expect(toolbar(page).getByRole("button", { name: "書式" })).toHaveCount(0);
  const cell = (await page.locator(".notebook-shape-editor td").nth(4).boundingBox())!;
  await writeAt(page, cell.x + cell.width / 2, cell.y + cell.height / 2, "x=12");
  await select(page, 2);
  await toolbar(page).getByRole("button", { name: "書式", exact: true }).tap();
  await beside(page, await writing(page));
  await beside(page, (await toolbar(page).boundingBox())!);
  await press(page, "太字");
  await press(page, "フォントサイズを大きく");
  await press(page, "文字色"); await settled(page);
  await panel(page).locator(".color-palette-row .color-palette-swatch").nth(2).tap();
  expect(await selected(page)).toBe("12");
  await back(page);
  await press(page, "中央揃え");
  await expect(row(page, "行間")).toHaveCount(0);
  await expect(panel(page).getByRole("button", { name: "箇条書き" })).toHaveCount(0);
  await panel(page).getByRole("button", { name: "閉じる" }).tap();
  await page.locator(".overlay-table-floating-toolbar").getByRole("button", { name: "閉じる" }).tap();
  const table = JSON.stringify((await one(page, "grid")).props.table);
  expect(table).toMatch(/"text":"12"[^}]*"marks":\["bold"\]|"marks":\["bold"\][^}]*"text":"12"/);
  expect(table).toContain('"align":"center"');
  await lib.roundTrip();
});

test("選んだ文字の「編集」でも書式を変えられ、画面のキーボードの上に収まる", async ({ page }, info) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  const lib = await library(page, info, [letters("note", 90, 500, "極限を求めよ", 300)]);
  await tap(page, "note");
  await action(page, "編集").tap();
  await page.waitForTimeout(400);
  // WebKit in the test has no keyboard of its own. The part of the page which is seen gets as low as over one.
  await page.evaluate(() => {
    Object.defineProperty(visualViewport!, "height", { value: 430, configurable: true });
    visualViewport!.dispatchEvent(new Event("resize"));
  });
  await page.keyboard.press("End");
  await select(page, 3);
  await toolbar(page).getByRole("button", { name: "書式", exact: true }).tap();
  await beside(page, await writing(page));
  await beside(page, (await toolbar(page).boundingBox())!);
  const box = (await panel(page).boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(430);
  expect(box.height).toBeGreaterThan(200);
  await press(page, "斜体");
  await press(page, "番号付きリスト");
  expect(await selected(page)).toBe("求めよ");
  await page.locator(".overlay-table-floating-toolbar").getByRole("button", { name: "閉じる" }).tap();
  await expect(panel(page)).toHaveCount(0);
  await expect(actions(page)).toBeVisible();
  expect((await one(page, "note")).props.blocks).toMatchObject([{ type: "list", items: [{ children: [{ text: "極限を" }, { text: "求めよ", marks: ["italic"] }] }] }]);
  await lib.roundTrip();
});

import { expect, test, type Page } from "@playwright/test";
import { button, line, LONG, open, reopen, sample, saved, strokes, stylus, text } from "./notebook";
import { openInApp } from "./fixtures";

/**
 * The tool in the bar is the tool of the pencil. While a tool which draws is in hand, nothing on the page takes
 * text: no editable body, no caret or selection, no focused field, and the app is told to keep Scribble away.
 */
const note = () => sample([text("p_a", LONG), text("p_b", LONG)], [], "2.1");
const emit = (page: Page, name: string, detail: unknown) =>
  page.evaluate(([type, value]) => { window.dispatchEvent(new CustomEvent(type as string, { detail: value })); }, [name, detail] as const);
const pencilAction = (page: Page, system: string) => emit(page, "sigma-pencil-action", { gesture: "tap", system });
const pressed = (page: Page) => page.locator(".notebook-primary-tools [aria-pressed=true]").evaluateAll(els => els.map(el => el.getAttribute("aria-label")).filter(Boolean));
const body = (page: Page) => page.locator(".editor-canvas .ProseMirror").innerText();

/** Everything which could take text from the pencil, on the whole page. */
const typing = (page: Page) => page.evaluate(() => {
  const canvas = document.querySelector(".editor-canvas")!;
  const editable = Array.from(canvas.querySelectorAll<HTMLElement>("[contenteditable], input, textarea"))
    .filter(el => el.isContentEditable || ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && !el.readOnly && !el.disabled))
    .map(el => el.className || el.tagName);
  const active = document.activeElement as HTMLElement | null;
  const focused = active && active !== document.body && (active.isContentEditable || active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)
    ? active.className || active.tagName : null;
  const selection = getSelection();
  const caret = !!selection?.rangeCount && canvas.contains(selection.getRangeAt(0).startContainer);
  return { editable, focused, caret };
});
const nothingTypes = { editable: [], focused: null, caret: false };

/** Writes over the first paragraph and expects a stroke, with the text as it was. */
async function writesInk(page: Page) {
  const before = (await strokes(page)).length, words = await body(page);
  const box = (await page.locator('.editor-canvas [data-sigma-doc-id="p_a"]').boundingBox())!;
  await stylus(page, line(box.x + 40, box.y + 10, box.x + 160, box.y + 30));
  await expect.poll(async () => (await strokes(page)).length).toBe(before + 1);
  expect(await body(page)).toBe(words);
  expect(await typing(page)).toEqual(nothingTypes);
}

test("書式・数式ツールからペンのボタンで戻ると、ペンで書ける", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await page.getByRole("button", { name: "書式・数式ツール" }).click();
  await page.locator(".notebook-activate").click();
  expect(await pressed(page)).toEqual(["ペン"]);
  await writesInk(page);
});

test("テキストの後でペンシルのダブルタップを2回しても、テキストに戻らない", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await pencilAction(page, "eraser");
  expect(await pressed(page)).toEqual(["消しゴム"]);
  await pencilAction(page, "eraser");
  expect(await pressed(page)).toEqual(["ペン"]);
  await writesInk(page);
  await pencilAction(page, "previous");
  await pencilAction(page, "previous");
  expect(await pressed(page)).toEqual(["ペン"]);
});

test("文字を打った後でペンにすると、カーソルも選択も入力できる所も残らない", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await page.locator('.editor-canvas [data-sigma-doc-id="p_a"]').click();
  await page.keyboard.type("あ");
  expect((await typing(page)).caret).toBe(true);
  await button(page, "ペン").click();
  expect(await typing(page)).toEqual(nothingTypes);
  await writesInk(page);
  // Undoing the stroke and the letter does not bring the caret back.
  await emit(page, "sigma-undo", true);
  await emit(page, "sigma-undo", true);
  await expect.poll(() => body(page)).not.toContain("あ");
  // The history puts the selection back. It is taken away again before the next frame.
  await expect.poll(() => typing(page), { timeout: 300 }).toEqual(nothingTypes);
  await writesInk(page);
});

test("ペンのまま、ページを移しても、メニューを閉じても、アプリを切り替えて戻っても、書ける", async ({ page }) => {
  await open(page, note());
  await button(page, "その他").click();
  await button(page, "その他").click();
  await writesInk(page);
  await page.evaluate(() => { document.querySelector(".editor-canvas")!.scrollTop = 400; });
  await page.waitForTimeout(200);
  await page.evaluate(() => { document.querySelector(".editor-canvas")!.scrollTop = 0; });
  await page.waitForTimeout(200);
  await writesInk(page);
  await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")); });
  await writesInk(page);
  expect(await pressed(page)).toEqual(["ペン"]);
});

test("テキストのまま閉じたノートは、ペンで開く", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await reopen(page);
  expect(await pressed(page)).toEqual(["ペン"]);
  await writesInk(page);
  expect((await saved(page)).content).toHaveLength(2);
});

test("アプリには、テキストのときだけ手書きの文字入力を使わせる", async ({ page }) => {
  await openInApp(page, note());
  const last = () => page.evaluate(() => window.tablet.sent.filter(m => m.action === "tool" && m.rect).at(-1));
  await expect.poll(last).toMatchObject({ scribble: false });
  await button(page, "テキスト・数式").click();
  await expect.poll(last).toMatchObject({ scribble: true });
  await button(page, "蛍光ペン").click();
  await expect.poll(last).toMatchObject({ scribble: false });
});

test("帯の道具には、選んだ色と太さが出て、ペンシルで替えたときも分かる", async ({ page }) => {
  await open(page, note());
  const mark = (name: string) => button(page, name).locator("[data-tool-ink]");
  await expect(mark("ペン")).toHaveAttribute("data-tool-ink", /#[0-9a-f]{6} \d/);
  await button(page, "ペン").click();
  await page.getByRole("button", { name: /^色 3/ }).first().click().catch(() => {});
  await pencilAction(page, "eraser");
  await expect(button(page, "消しゴム")).toHaveAttribute("data-switched", "");
  await expect(mark("ペン")).toHaveCount(0);
});

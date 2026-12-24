import { expect, test, type Page } from "@playwright/test";
import { bodyOf, button, line, LONG, open, pick, reopen, sample, saved, strokes, stylus, text } from "./notebook";
import { openInApp } from "./fixtures";
import { island } from "./writing-aids";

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
  await button(page, "書式・数式ツール").click();
  await page.locator(".notebook-activate").click();
  expect(await pressed(page)).toEqual(["書く"]);
  await writesInk(page);
});

test("テキストの後でペンシルのダブルタップを2回しても、テキストに戻らない", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await pencilAction(page, "eraser");
  expect(await pressed(page)).toEqual(["消しゴム"]);
  await pencilAction(page, "eraser");
  expect(await pressed(page)).toEqual(["書く"]);
  await writesInk(page);
  await pencilAction(page, "previous");
  await pencilAction(page, "previous");
  expect(await pressed(page)).toEqual(["書く"]);
});

test("文字を打った後でペンにすると、カーソルも選択も入力できる所も残らない", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await page.locator('.editor-canvas [data-sigma-doc-id="p_a"]').click();
  await page.keyboard.type("あ");
  expect((await typing(page)).caret).toBe(true);
  await button(page, "書く").click();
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
  expect(await pressed(page)).toEqual(["書く"]);
});

test("テキストのまま閉じたノートは、ペンで開く", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await reopen(page);
  expect(await pressed(page)).toEqual(["書く"]);
  await writesInk(page);
  expect(bodyOf(await saved(page))).toHaveLength(2);
});

test("アプリには、テキストのときだけ手書きの文字入力を使わせる", async ({ page }) => {
  await openInApp(page, note());
  const last = () => page.evaluate(() => window.tablet.sent.filter(m => m.action === "tool" && m.rect).at(-1));
  await expect.poll(last).toMatchObject({ scribble: false });
  await button(page, "テキスト・数式").click();
  await expect.poll(last).toMatchObject({ scribble: true });
  await pick(page, "蛍光ペン");
  await expect.poll(last).toMatchObject({ scribble: false });
});

test("「書く」には、いまの種類の色が出て、ペンシルで消しゴムに替えても残る", async ({ page }) => {
  await open(page, note());
  const mark = button(page, "書く").locator("[data-tool-ink]");
  await expect(mark).toHaveAttribute("data-tool-ink", /^#1e263b \d/);
  await button(page, "色 3").click();
  await expect(mark).toHaveAttribute("data-tool-ink", /^#ce4751 /);
  await pick(page, "蛍光ペン");
  await expect(mark).toHaveAttribute("data-tool-ink", /^#ffcb16 /);
  await pencilAction(page, "eraser");
  await expect(button(page, "消しゴム")).toHaveAttribute("data-switched", "");
  await expect(mark).toHaveAttribute("data-tool-ink", /^#ffcb16 /);
});

const BRUSHES: Record<string, string> = { ボールペン: "pen", 万年筆: "fountain", 鉛筆: "pencil", 蛍光ペン: "highlighter", マスキングテープ: "tape" };
test("書くの種類を替えても、手書きは線のままで、本文にも図形にもならない", async ({ page }) => {
  await open(page, note());
  for (const [kind, brush] of Object.entries(BRUSHES)) {
    await pick(page, kind);
    expect(await pressed(page)).toEqual(["書く"]);
    await writesInk(page);
    const last = (await strokes(page)).at(-1);
    expect(last.props.ink.brush, kind).toBe(brush);
  }
  expect(bodyOf(await saved(page))).toHaveLength(2);
});

/** Landscape and portrait of an 11-inch iPad, and the narrow side of Split View. */
for (const [name, size] of [["横", { width: 1194, height: 834 }], ["縦", { width: 834, height: 1194 }], ["狭い幅", { width: 375, height: 834 }]] as const) {
  test(`${name}: 書くの種類を替えても、種類と太さのボタンの位置は変わらない`, async ({ page }) => {
    await page.setViewportSize(size);
    await open(page, note());
    const row = page.locator('.notebook-row[data-row="write"]');
    // The kinds, then the widths: the same number of them for every kind.
    const places = () => row.getByRole("button").evaluateAll(els => els.map(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { name: el.getAttribute("aria-label"), x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
    }).filter(b => !/^色|ほか/.test(b.name ?? "")));
    const first = await places();
    // In a narrow window all kinds are under one button, with the picture and the name of the one in hand.
    const kinds = size.width < 600 ? 1 : 5;
    expect(first.slice(0, kinds).map(b => b.name)).toEqual(kinds === 1 ? ["ペンの種類 ボールペン"] : Object.keys(BRUSHES));
    for (const b of first) {
      expect(b.width).toBeGreaterThanOrEqual(44); expect(b.height).toBeGreaterThanOrEqual(44);
      expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x + b.width).toBeLessThanOrEqual(size.width);
    }
    for (const kind of [...Object.keys(BRUSHES).slice(1), "ボールペン"]) {
      await pick(page, kind);
      const now = await places();
      if (kinds > 1) expect(now.slice(0, 5), kind).toEqual(first.slice(0, 5));
      expect(now.map(({ x, y }) => ({ x, y })), kind).toEqual(first.map(({ x, y }) => ({ x, y })));
    }
    // The two rows of the bar take the room above the paper, and every button of an island is on the screen.
    for (const tool of ["消しゴム", "なげなわ", "書く"]) {
      await pick(page, tool);
      const edges = await page.locator(".notebook-island button:visible").evaluateAll(els => els.map(el => el.getBoundingClientRect().right));
      expect(Math.max(...edges), tool).toBeLessThanOrEqual(size.width);
      const bar = (await page.locator(".notebook-tools").boundingBox())!;
      expect(bar.height, tool).toBe(92);
      expect((await page.locator(".editor-canvas .page-canvas").first().boundingBox())!.y).toBeGreaterThan(bar.height);
    }
    // Nothing on the bar scrolls sideways.
    expect(await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>(".notebook-tools *"))
      .filter(el => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "visible").map(el => el.className))).toEqual([]);
  });
}

const barShots = process.env.SIGMA_BAR_SHOTS;
test("帯と下の段の見本（SIGMA_BAR_SHOTS を付けたときだけ）", async ({ page }) => {
  test.skip(!barShots, "Only for pictures of the bar.");
  for (const [name, size] of [["landscape", { width: 1194, height: 834 }], ["portrait", { width: 834, height: 1194 }], ["narrow", { width: 375, height: 834 }]] as const) {
    await page.setViewportSize(size);
    await open(page, note());
    for (const tool of ["書く", "消しゴム", "テキスト・数式"]) {
      await pick(page, tool);
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${barShots}/${name}-${tool === "書く" ? "write" : tool === "消しゴム" ? "eraser" : "text"}.png`, clip: { x: 0, y: 0, width: size.width, height: 260 } });
    }
  }
});

test("選んだ文字の色・大きさ・太字を、そのそばの島で変えられる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await expect(island(page)).toHaveCount(0);
  // The first words of the first paragraph.
  await page.evaluate(() => {
    const node = document.querySelector('.editor-canvas [data-sigma-doc-id="p_a"]')!;
    const walker = document.createTreeWalker(node, NodeFilter.SHOWTEXT ?? 4);
    const text = walker.nextNode()!;
    (node.closest("[contenteditable]") as HTMLElement | null)?.focus();
    const range = document.createRange(); range.setStart(text, 0); range.setEnd(text, 4);
    getSelection()!.removeAllRanges(); getSelection()!.addRange(range);
  });
  await island(page).getByRole("button", { name: "文字色", exact: true }).click();
  await page.locator(".color-popover").getByRole("option", { name: "#3b6ef7" }).first().click();
  await island(page).getByRole("button", { name: "フォントサイズを大きく" }).click();
  await island(page).getByRole("button", { name: "選択範囲を太字に" }).click();
  await expect.poll(async () => JSON.stringify(bodyOf(await saved(page))[0])).toContain("#3b6ef7");
  const first = JSON.stringify(bodyOf(await saved(page))[0]);
  expect(first).toMatch(/bold/);
  expect(first).toMatch(/fontSize/);
  expect(JSON.stringify(bodyOf(await saved(page))[1])).not.toContain("#3b6ef7");
});

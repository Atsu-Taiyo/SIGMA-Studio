import { expect, test, type Locator, type Page } from "@playwright/test";
import { addPage, atRest, button, givePen, line, listPlaces, LONG, open, pencil, reopen, sample, saved, stylus, text, writeAt } from "./notebook";
import { asked, idle, ORIGIN } from "./placing";

/** Whatever is done with the pages of a note, a figure stays on the page it is seen on: with its text, or on a page without any. */
const WORD = "memo";
const cell = (page: Page, number: number) => button(page, number + " ページ");
const count = (page: Page) => page.locator(".notebook-count");
const side = (page: Page) => page.getByRole("complementary", { name: "ページ一覧" });
/** A picture as the app makes it ready. */
const photo = (page: Page) => page.evaluate(() => {
  const canvas = document.createElement("canvas");
  canvas.width = 400; canvas.height = 300;
  const c = canvas.getContext("2d")!;
  c.fillStyle = "hsl(200 60% 70%)"; c.fillRect(0, 0, 400, 300);
  const src = canvas.toDataURL("image/jpeg", .8);
  window.dispatchEvent(new CustomEvent("sigma-photos", { detail: { photos: [{ src, width: 400, height: 300, mimeType: "image/jpeg", bytes: Math.round(src.length * .75) }], scan: false } }));
});
/** A finger which rests on something takes it, and moves it from then on. */
async function finger(page: Page, points: [number, number][], hold = 0) {
  await page.waitForTimeout(600);
  await givePen(page);
  await page.evaluate(async ([list, wait]) => {
    const target = document.elementFromPoint(...list[0])!;
    const send = (name: string, [clientX, clientY]: [number, number]) => target.dispatchEvent(new PointerEvent(name,
      { pointerId: 31, pointerType: "touch", clientX, clientY, bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1 }));
    send("pointerdown", list[0]);
    if (wait) await new Promise(r => setTimeout(r, wait));
    for (const p of list.slice(1)) { send("pointermove", p); await new Promise(r => setTimeout(r, 8)); }
    send("pointerup", list[list.length - 1]);
  }, [points, hold] as const);
  await page.waitForTimeout(300);
}
/** A box, a figure, a graph, a photo which was moved by hand, and a stroke, on the page seen now. */
async function fill(page: Page) {
  await button(page, "テキスト・数式").click();
  await writeAt(page, 300, 330, WORD);
  await page.waitForTimeout(300);
  await button(page, "図形").click();
  await button(page, "四角形").click();
  await stylus(page, line(200, 420, 320, 500));
  await button(page, "グラフ").click();
  await stylus(page, line(380, 420, 560, 560));
  await expect(asked(page, ORIGIN)).toBeVisible();
  await stylus(page, [[470, 490]]);
  await idle(page);
  await photo(page);
  const image = page.locator(".page-overlay-background-layer .overlay-shape-image").last();
  await expect(image).toBeVisible();
  await button(page, "書く").click();
  const box = (await image.boundingBox())!, at: [number, number] = [box.x + box.width * .1, box.y + box.height * .9];
  await finger(page, [at], 600);
  await finger(page, line(at[0], at[1], at[0], at[1] + 90, 10));
  await page.waitForTimeout(400);
  await button(page, "書く").click();
  await pencil(page, line(560, 330, 660, 330));
  await page.waitForTimeout(700);
}
/** A figure or a stroke, and where it lies on its page in px of the note (a box is as high as its text). */
type Mark = (string | number)[];
type Look = Mark[];
type Shape = { id: string; type: string; y: number; anchor?: object };
const marks = (at: Locator, onPaper: boolean) => at.evaluateAll((all, onPaper) => all.flatMap(paper => {
  const { x, y, width } = paper.getBoundingClientRect(), scale = parseFloat(getComputedStyle(paper).width) / width;
  const { pageCount, pageStride } = (paper as HTMLElement).dataset, pages: (string | number)[][][] = Array.from({ length: onPaper ? Number(pageCount) : 1 }, () => []);
  for (const shape of paper.querySelectorAll(".overlay-shape:not(.overlay-shape-hit-target), .notebook-page-lines > g")) {
    // A stroke is where its line is: in the list it has no box of its own. A drawing without a size is not shown by every browser.
    const line = shape.hasAttribute("data-ink-brush") && shape.querySelector("path")!;
    if (line && parseFloat(getComputedStyle(line.ownerSVGElement!).width) < 1) continue;
    const box = (line || shape).getBoundingClientRect(), kind = line ? "line" : /overlay-shape-(\w+)/.exec(shape.getAttribute("class")!)![1], top = (box.y - y) * scale;
    const page = onPaper ? Math.floor(top / Number(pageStride)) : 0;
    (pages[page] ??= []).push([kind, (box.x - x) * scale, top - page * Number(pageStride ?? 0), box.width * scale, ...kind === "text" ? [] : [box.height * scale]]);
  }
  return pages.map(page => page.sort((a, b) => a.join() < b.join() ? -1 : 1));
}), onPaper);
/** What the list shows on each page, and what the paper has there. */
const looks = (page: Page): Promise<Look[]> => marks(side(page).locator(".notebook-thumb-page"), false);
const drawn = (page: Page): Promise<Look[]> => marks(page.locator(".editor-canvas .page-canvas"), true);
const like = (look: Look) => look.map(mark => mark.map(v => typeof v === "number" ? expect.closeTo(v, 0) : v));
const kinds = (look: Look) => look.map(([kind]) => kind).join(" ");
/** The list and the paper show these pages, and go on showing them once the text is laid out. */
async function see(page: Page, ...pages: Look[]) {
  for (const wait of [0, 700]) {
    await page.waitForTimeout(wait);
    await expect.poll(() => looks(page), { timeout: 10_000 }).toEqual(pages.map(like));
    await expect.poll(() => drawn(page), { timeout: 10_000 }).toEqual(pages.map(like));
  }
}
async function show(page: Page) {
  if (!await side(page).count()) await button(page, "ページ一覧").click();
  await expect.poll(() => side(page).evaluate(el => el.getAnimations().length)).toBe(0);
}
async function fromMenu(page: Page, number: number, name: string) {
  await cell(page, number).click({ button: "right" });
  await page.getByRole("menuitem", { name, exact: true }).click();
}
/** Holds a page of the list, and lets it go before or after another one. */
async function carry(page: Page, from: number, to: number, at: number) {
  const [a, b] = await listPlaces(page, from, to);
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await expect(page.locator(".notebook-lift")).toBeVisible();
  await page.mouse.move(b.x + b.width * at, b.y + b.height / 2, { steps: 6 });
  await page.mouse.up();
}
const store = async (page: Page, doc: object) => { await page.evaluate(json => localStorage.setItem("sigma-ipad", json), JSON.stringify(doc)); await reopen(page); };

/** A note with a line on its page, and an added page with one of everything. */
async function filled(page: Page) {
  await page.setViewportSize({ width: 1194, height: 834 });
  await open(page, sample([text("p_a", LONG)], [], "2.1"));
  await pencil(page, line(300, 500, 420, 520));
  await addPage(page);
  await expect(count(page)).toHaveText("2 / 2");
  await page.waitForTimeout(900);
  await fill(page);
}
/** The same note as 1.0 (13) kept it: the added page has no text, the box hangs on the text of the page before, and the others on nothing. */
async function filledBefore(page: Page) {
  await filled(page);
  const doc = await saved(page), snapshot = doc.pageLayout.overlay.overlaySnapshot, top = 70.031, line = 101.574;
  doc.content = doc.content.slice(0, 3);
  snapshot.shapes = snapshot.shapes.map(({ anchor, ...shape }: Shape) => anchor && shape.type === "text" ? { ...shape, anchor: { type: "block", blockId: "p_a", dy: shape.y - top, line: { index: 1, dy: shape.y - line } } } : shape);
  await store(page, doc);
}

for (const [name, start] of [["足したページ", filled], ["1.0 (13) で足した、段落の無いページ", filledBefore]] as const) {
  test(`${name}に置いた箱・図形・グラフ・動かした写真は、前のページを消しても、並べ替えても、複製しても、見えていたページに残る。取り消しとやり直しで元どおりに戻る`, async ({ page }) => {
    test.setTimeout(150_000);
    await start(page);
    await show(page);
    await expect.poll(async () => (await looks(page)).map(kinds)).toEqual(["line", "geo graph2dShape image line text"]);
    const [first, second] = await looks(page);
    // Left alone, the note is not written again.
    const { updatedAt } = await saved(page);
    await page.waitForTimeout(1500);
    expect((await saved(page)).updatedAt).toBe(updatedAt);
    /** What is done shows these pages. One undo brings the note back, and it can be done again. */
    const does = async (act: () => Promise<void>, ...pages: Look[]) => {
      await act();
      await see(page, ...pages);
      await button(page, "取り消す").click();
      await see(page, first, second);
      await button(page, "やり直す").click();
      await see(page, ...pages);
      await button(page, "取り消す").click();
      await see(page, first, second);
    };
    await does(() => fromMenu(page, 1, "削除"), second);
    await does(() => fromMenu(page, 2, "削除"), first);
    await does(() => carry(page, 1, 2, .9), second, first);
    await does(() => carry(page, 2, 1, .1), second, first);
    await does(() => fromMenu(page, 1, "複製"), first, first, second);
    await does(() => fromMenu(page, 2, "複製"), first, second, second);
    // It is kept so.
    await fromMenu(page, 1, "削除");
    await see(page, second);
    await reopen(page);
    await show(page);
    await see(page, second);
  });
}

for (const [name, tool] of [["ペンに持ち替えてから", "書く"], ["文字の道具のまま", "テキスト・数式"]] as const) {
  test(`箱を書いたページを${name}消すと、箱も手書きも画面に残らず、次のページの線と、その後に書いた線が見える`, async ({ page }) => {
    await page.setViewportSize({ width: 1194, height: 834 });
    await open(page, sample([text("p_a", LONG)], [], "2.1"));
    await pencil(page, line(300, 500, 420, 520));
    await addPage(page);
    await expect(count(page)).toHaveText("2 / 2");
    await page.waitForTimeout(900);
    await pencil(page, line(560, 330, 660, 330));
    await show(page);
    await expect.poll(async () => (await looks(page)).map(kinds)).toEqual(["line", "line"]);
    const [, second] = await looks(page);
    await cell(page, 1).click();
    await expect(count(page)).toHaveText("1 / 2");
    await page.waitForTimeout(900);
    await button(page, "テキスト・数式").click();
    await writeAt(page, 700, 600, WORD);
    await expect.poll(async () => (await looks(page)).map(kinds)).toEqual(["line text", "line"]);
    await button(page, tool).click();
    await fromMenu(page, 1, "削除");
    await see(page, second);
    await button(page, "書く").click();
    await pencil(page, line(560, 430, 660, 450));
    await expect.poll(async () => (await looks(page)).map(kinds)).toEqual(["line line"]);
    // The paper has what the note has: it is the same after the note was read again.
    const now = await looks(page);
    await see(page, ...now);
    await reopen(page);
    await show(page);
    await see(page, ...now);
  });
}

test("前のページに行を足しても、足したページの物は動かない", async ({ page }) => {
  await filled(page);
  await show(page);
  await expect.poll(async () => (await looks(page)).map(kinds)).toEqual(["line", "geo graph2dShape image line text"]);
  const [, second] = await looks(page);
  await cell(page, 1).click();
  await expect(count(page)).toHaveText("1 / 2");
  await page.waitForTimeout(900);
  await button(page, "テキスト・数式").click();
  const at = (await page.locator(".page-flow .ProseMirror p", { hasText: LONG.slice(0, 8) }).first().boundingBox())!;
  await writeAt(page, at.x + 60, at.y + 10);
  for (let i = 0; i < 4; i++) await page.keyboard.press("Enter");
  await expect.poll(async () => (await saved(page)).content.length).toBe(8);
  await page.waitForTimeout(900);
  expect((await looks(page))[1]).toEqual(like(second));
});

test("足したページの空の段落は、ページの数も、本文・手書き・図形の位置も変えない", async ({ page }) => {
  const S = (id: string) => ({ type: "pageSection", id }), blank = { type: "paragraph", id: "p_blank", children: [] };
  const stroke = (id: string, sectionId: string) => ({ id, type: "line", x: 200, y: 300, props: { kind: "freehand", closed: false, color: "#1f4e9e", dash: "solid", size: "m",
    points: [{ x: 0, y: 0 }, { x: 60, y: 20 }, { x: 120, y: 0 }], ink: { brush: "pen", width: 3, pin: { type: "sheet", sectionId, leaf: 0, dx: 200, dy: 300 } } } });
  const box = { id: "box", type: "geo", x: 120, y: 2700, anchor: { type: "block", blockId: "p_c", dx: 40, dy: 200 }, props: { geo: "rectangle", w: 90, h: 60, fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" } };
  const note = (...added: object[]) => sample([S("s1"), text("p_a", LONG), S("s2"), ...added, S("s3"), text("p_c", LONG)], [stroke("on-1", "s1"), stroke("on-2", "s2"), stroke("on-3", "s3"), box], "2.1");
  await page.setViewportSize({ width: 1194, height: 834 });
  /** The pages, and all that is on them with its place, once the list is at rest: it is drawn at once, and again when nothing changed on the paper for half a second. */
  const paper = async () => {
    await show(page);
    await expect.poll(async () => (await looks(page)).map(look => look.length)).toEqual([1, 1, 2]);
    return atRest(page, async () => ({ count: await count(page).textContent(), looks: await looks(page), text: await side(page).locator(".notebook-page-text").evaluateAll(all => all.map(el => {
      const of = el.closest(".notebook-thumb-page")!.getBoundingClientRect();
      return Array.from(el.querySelectorAll("p")).filter(p => p.textContent!.trim()).map(p => { const b = p.getBoundingClientRect(); return [b.x - of.x, b.y - of.y, b.width, b.height]; });
    })) }), 700);
  };
  await open(page, note());
  const without = await paper();
  expect(without.text.map(all => all.length)).toEqual([1, 0, 1]);
  // The small picture has the lines of the paper: they break at the same places, and are as high.
  const high = (text: Locator, sheet: string) => text.filter({ hasText: LONG }).first().evaluate((p, of) => p.getBoundingClientRect().height / p.closest(of)!.getBoundingClientRect().width, sheet);
  expect(await high(side(page).locator("p"), ".notebook-thumb-page")).toBeCloseTo(await high(page.locator(".page-flow p"), ".page-canvas"), 2);
  // The marks of the editor, such as the end of a paragraph, are on neither.
  const marks = page.locator(":is(.page-flow, .notebook-side) .text-formatting-mark");
  expect(await marks.evaluateAll(all => [all.length > 0, all.some(mark => mark.getClientRects().length > 0)])).toEqual([true, false]);
  await store(page, note(blank));
  expect((await saved(page)).content.map((block: { id: string }) => block.id)).toEqual(["s1", "p_a", "s2", "p_blank", "s3", "p_c"]);
  // The pictures are not made anew for less than half a px.
  const lines = without.text.map(all => all.map(line => line.map(v => expect.closeTo(v, 0))));
  expect(await paper()).toEqual({ ...without, looks: without.looks.map(like), text: lines });
});

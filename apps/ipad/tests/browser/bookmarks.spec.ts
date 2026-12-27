import { expect, test, type Page } from "@playwright/test";
import { touch } from "./fingers";
import { filledNote, openInApp } from "./fixtures";
import { library, note as noteIn, showSolutions } from "./material";
import { atRest, bodyOf, button, glyph, listPlaces, LONG, open, reopen, sample, saved, text, writeAt } from "./notebook";

/** Bookmarks on the pages of a note: put there from the bar and from the list of pages, and listed alone. */
const LANDSCAPE = { width: 1194, height: 834 };
/** Sheets with a word on each. */
function note(count: number) {
  const doc = filledNote(count, 0);
  doc.content = doc.content.map((block, i) => ({ ...block, ...text("p_" + i, "紙" + (i + 1)) }));
  return doc;
}
/** A material whose text goes on over the pages of one sheet: 40 paragraphs of two lines each, with their numbers. */
const lines = (count: number) => Array.from({ length: count }, (_, i) => text("t" + (i + 1), `段${i + 1}。` + LONG));

const side = (page: Page) => page.getByRole("complementary", { name: "ページ一覧" });
const cell = (page: Page, number: number) => button(page, number + " ページ");
const list = (page: Page, name: "ページ" | "しおり" | "見出し") => side(page).getByRole("group", { name: "ページ一覧" }).getByRole("button", { name, exact: true });
const count = (page: Page) => page.locator(".notebook-count");
const mark = (page: Page, number: number) => side(page).getByRole("button", { name: new RegExp(`^${number} ページ(に|の)しおりを`) });
const here = (page: Page) => page.locator(".notebook-tools [data-hint=bookmark]");
async function show(page: Page) {
  if (!await side(page).count()) await button(page, "ページ一覧").tap();
  await expect.poll(() => side(page).evaluate(el => el.getAnimations().length)).toBe(0);
}
/** The pages which are listed: their numbers, and a star for a bookmark. */
const listed = (page: Page) => side(page).locator(".notebook-cell").evaluateAll(cells => cells.map(cell =>
  cell.querySelector("[data-index] > :last-child")!.textContent + (cell.querySelector(".notebook-mark")!.getAttribute("aria-pressed") === "true" ? "*" : "")).join(" "));
/** What is written on the sheets with a bookmark. */
const words = (page: Page) => side(page).locator(".notebook-cell:has(.notebook-mark[aria-pressed=true]) .notebook-thumb").allTextContents();
/** The page with a bookmark, where there is one, and the page of the paper on which a word stands. */
const starred = async (page: Page) => (await listed(page)).split(" ").filter(name => name.endsWith("*")).join(" ");
const pageOf = async (page: Page, word: string) => {
  const { y } = await glyph(page, word);
  return page.locator(".editor-canvas .page-canvas").first().evaluate((el, y) => {
    const { top, height } = el.getBoundingClientRect();
    return Math.floor((y - top) / height * Number(el.dataset.pageCount)) + 1;
  }, y);
};
/** The rows of the bookmarks in the file. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rows = (doc: any): Record<string, unknown> | undefined => doc.pageLayout.overlay?.overlaySnapshot.extensions?.["sigma.bookmarks"];
async function fromMenu(page: Page, number: number, name: string) {
  await cell(page, number).click({ button: "right" });
  await page.getByRole("menuitem", { name, exact: true }).click();
}

test("帯のボタン1回で付き、一覧の番号の横と「しおり」に出る。押すとそのページへ飛び、開き直しても残る", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  await open(page, note(6));
  expect(rows(await saved(page))).toBeUndefined();
  await button(page, "このページにしおりを付ける").tap();
  await expect(here(page)).toHaveAccessibleName("このページのしおりを外す");
  await expect(here(page)).toHaveAttribute("aria-pressed", "true");
  // It is in the file at once: there is nothing to finish.
  expect(rows(await saved(page))).toEqual({ section_0: { blocks: ["p_0"] } });

  await show(page);
  await expect.poll(() => listed(page)).toBe("1* 2 3 4 5 6");
  // Each is large enough for a finger, and takes nothing from the page beside it.
  const [target, second] = [await mark(page, 1).evaluate(el => { const { width, height } = getComputedStyle(el, "::after"); return [parseFloat(width), parseFloat(height)]; }), await mark(page, 1).boundingBox()];
  expect(Math.min(...target)).toBeGreaterThanOrEqual(44);
  expect(second!.x + second!.width / 2 + target[0] / 2).toBeLessThan((await cell(page, 2).boundingBox())!.x);
  // A bookmark from the list does not turn the page.
  await mark(page, 4).tap();
  await expect.poll(() => listed(page)).toBe("1* 2 3 4* 5 6");
  await expect(count(page)).toHaveText("1 / 6");

  await list(page, "しおり").tap();
  await expect.poll(() => listed(page)).toBe("1* 4*");
  await expect(button(page, "選ぶ")).toHaveCount(0);
  await cell(page, 4).tap();
  await expect(count(page)).toHaveText("4 / 6");
  await expect(here(page)).toHaveAttribute("aria-pressed", "true");
  await expect(cell(page, 4)).toHaveAttribute("aria-current", "page");
  // Taken away here it leaves the list, and comes back with the step of undo.
  await mark(page, 4).tap();
  await expect.poll(() => listed(page)).toBe("1*");
  await expect(here(page)).toHaveAccessibleName("このページにしおりを付ける");
  await button(page, "取り消す").tap();
  await expect.poll(() => listed(page)).toBe("1* 4*");

  await reopen(page);
  await show(page);
  await expect.poll(() => listed(page)).toBe("1* 2 3 4* 5 6");
  await list(page, "しおり").tap();
  await mark(page, 1).tap();
  await mark(page, 4).tap();
  await expect(side(page)).toContainText("しおりはありませんページ番号の横のしおりで付けられます。");
  // Without any the note is as it was.
  expect(rows(await saved(page))).toBeUndefined();
});

test("ページを足しても、動かしても、複製しても、しおりは付けたページに付いていく。消したページは、取り消すとしおりごと戻る", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  await open(page, note(5));
  await show(page);
  await mark(page, 3).tap();
  await expect.poll(() => listed(page)).toBe("1 2 3* 4 5");
  await fromMenu(page, 1, "次に追加");
  await expect.poll(() => listed(page)).toBe("1 2 3 4* 5 6");
  await expect.poll(() => words(page)).toEqual(["紙3"]);

  // Pulled to the front of the note.
  const [from, to] = await listPlaces(page, 4, 1);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await expect(page.locator(".notebook-lift")).toBeVisible();
  await page.mouse.move(to.x + to.width * .2, to.y + to.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => listed(page)).toBe("1* 2 3 4 5 6");
  await expect.poll(() => words(page)).toEqual(["紙3"]);

  // A copy is another page.
  await fromMenu(page, 1, "複製");
  await expect.poll(() => listed(page)).toBe("1* 2 3 4 5 6 7");
  await fromMenu(page, 3, "削除");
  await expect.poll(() => listed(page)).toBe("1* 2 3 4 5 6");
  await fromMenu(page, 1, "削除");
  await expect.poll(() => listed(page)).toBe("1 2 3 4 5");
  await button(page, "取り消す").tap();
  await expect.poll(() => listed(page)).toBe("1* 2 3 4 5 6");
  await expect.poll(() => words(page)).toEqual(["紙3"]);

  // The step which put it there is the first of all of them.
  for (let i = 0; i < 4; i++) await button(page, "取り消す").tap();
  await expect.poll(() => listed(page)).toBe("1 2 3* 4 5");
  await button(page, "取り消す").tap();
  await expect.poll(() => listed(page)).toBe("1 2 3 4 5");
  await button(page, "やり直す").tap();
  await expect.poll(() => listed(page)).toBe("1 2 3* 4 5");
  await reopen(page);
  await expect.poll(() => listed(page)).toBe("1 2 3* 4 5");
});

test("教材の続きのページに付けたしおりは、前に文が増えても同じ文のページにあり、開き直しても同じ", async ({ page }, info) => {
  await page.setViewportSize(LANDSCAPE);
  const { roundTrip } = await library(page, info, [], undefined, lines(60));
  const pages: number[] = [];
  for (let n = 1; n <= 60; n++) pages.push(await pageOf(page, `段${n}。`));
  /** The paragraph in the middle of the third page. */
  const middle = `段${Math.round((pages.indexOf(3) + pages.lastIndexOf(3)) / 2) + 1}。`;
  await show(page);
  await mark(page, 3).tap();
  await expect.poll(() => starred(page)).toBe("3*");
  expect(await pageOf(page, middle)).toBe(3);

  // A page of blank lines before all of it.
  const at = await glyph(page, "段1。");
  await button(page, "テキスト・数式").tap();
  await writeAt(page, at.x + 2, at.y + at.height / 2);
  await page.keyboard.press("Home");
  for (let i = 0; i < 34; i++) await page.keyboard.press("Enter");
  await expect.poll(() => pageOf(page, middle)).toBe(4);
  await expect.poll(() => starred(page)).toBe("4*");

  // Kept by the app and by the desktop app, and read again.
  await page.keyboard.press("Escape");
  expect(Object.keys(rows(await noteIn(page))!)).toHaveLength(1);
  await roundTrip();
  await show(page);
  await expect.poll(() => starred(page)).toBe("4*");
  expect(await pageOf(page, middle)).toBe(4);
});

test("解答を隠して枚数が変わっても、しおりは同じ問題のページに出て、そこでも付け外しできる", async ({ page }, info) => {
  await page.setViewportSize(LANDSCAPE);
  const problem = (n: number) => ({ type: "problem", id: `q${n}`, tags: [], lead: [], prompt: [text(`ask${n}`, `第${n}問を解け。`), ...Array.from({ length: 9 }, (_, i) => text(`ask${n}-${i}`, LONG))], hints: [],
    solution: Array.from({ length: 10 }, (_, i) => text(`answer${n}-${i}`, `答え${n}。` + LONG)) });
  await library(page, info, [], undefined, [1, 2, 3, 4, 5].map(problem));
  await show(page);
  // It opens with the problems alone, on fewer pages.
  const pages = async () => (await listed(page)).split(" ").length, fewer = await atRest(page, pages);
  await showSolutions(page);
  await expect.poll(pages).toBeGreaterThan(fewer);
  const all = await atRest(page, pages), third = await pageOf(page, "第3問");
  expect(third).toBeGreaterThan(2);
  await mark(page, third).tap();
  await expect.poll(() => starred(page)).toBe(third + "*");

  await button(page, "その他").tap();
  await button(page, "問題と解答の表示").tap();
  const answers = page.getByRole("switch", { name: "解答", exact: true });
  await answers.tap();
  await expect.poll(pages).toBeLessThan(all);
  const now = await pageOf(page, "第3問");
  expect(now).toBeLessThan(third);
  await expect.poll(() => starred(page)).toBe(now + "*");
  await mark(page, now).tap();
  await expect.poll(() => starred(page)).toBe("");
  await mark(page, 1).tap();
  await expect.poll(() => starred(page)).toBe("1*");
  await page.locator("[data-problem-display-chip]").getByRole("button", { name: "すべて表示に戻す" }).tap();
  await expect.poll(pages).toBe(all);
  await expect.poll(() => starred(page)).toBe("1*");
  for (let i = 0; i < 2; i++) await button(page, "取り消す").tap();
  await expect.poll(() => starred(page)).toBe(third + "*");
});

test("まだページになっていない次の白紙に付けると、その紙がページになって残る", async ({ page }) => {
  await open(page, note(1));
  await page.locator(".editor-canvas").evaluate(el => { el.scrollTop = el.scrollHeight; });
  const y = 1000;
  await touch(page, "touchStart", [400, y]);
  for (let i = 1; i <= 20; i++) { await touch(page, "touchMove", [400, y - i * 45]); await page.waitForTimeout(12); }
  await page.waitForTimeout(120);
  await touch(page, "touchEnd", [400, y - 900]);
  await expect(page.locator(".editor-canvas .page-canvas")).toHaveAttribute("data-page-count", "2");
  await expect.poll(async () => bodyOf(await saved(page)).length).toBe(1);
  await expect(here(page)).toHaveAccessibleName("このページにしおりを付ける");
  await here(page).tap();
  await expect(here(page)).toHaveAccessibleName("このページのしおりを外す");
  await expect(count(page)).toHaveText("2 / 2");
  await show(page);
  await expect.poll(() => listed(page)).toBe("1 2*");
  await reopen(page);
  await expect.poll(() => listed(page)).toBe("1 2*");
});

test("狭い窓では「…」から付け外しする。「しおり」で押すと一覧が閉じ、そのページが見える", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await open(page, note(6));
  await expect(here(page)).toHaveCount(0);
  await button(page, "その他").tap();
  await button(page, "このページにしおりを付ける").tap();
  await button(page, "その他").tap();
  await expect(button(page, "このページのしおりを外す")).toBeVisible();
  await button(page, "ページ一覧").tap();
  await expect.poll(() => side(page).evaluate(el => el.getAnimations().length)).toBe(0);
  await mark(page, 5).scrollIntoViewIfNeeded();
  await mark(page, 5).tap();
  await list(page, "しおり").tap();
  await expect.poll(() => listed(page)).toBe("1* 5*");
  await cell(page, 5).tap();
  await expect(side(page)).toHaveCount(0);
  await expect.poll(async () => (await glyph(page, "紙5")).y).toBeLessThan(400);
});

test("ホワイトボードはページを持たないので、しおりもページ一覧も出ない", async ({ page }) => {
  const doc = sample([], [], "2.1");
  await open(page, { ...doc, pageLayout: { preset: "whiteboard", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 }, marginsMm: { top: 18, right: 17, bottom: 18, left: 17 },
    flow: { type: "columns", columnCount: 1, columnGapMm: 8 }, canvas: { type: "whiteboard" }, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [],
      // Written by hand, or by an app which does not know better.
      extensions: { "sigma.bookmarks": { gone: { blocks: ["gone"] } } } } } } });
  await expect(here(page)).toHaveCount(0);
  await expect(button(page, "ページ一覧")).toHaveCount(0);
  await page.setViewportSize({ width: 375, height: 800 });
  await button(page, "その他").tap();
  await expect(page.locator(".notebook-pop").getByRole("button", { name: /しおり|ページ/ })).toHaveCount(0);
});

test("300問の教材でも、遠いページのしおりと見出しへすぐ飛べ、一覧は見えている分だけを描く", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(LANDSCAPE);
  const problem = (n: number) => ({ type: "problem", id: `q${n}`, tags: [], lead: [], prompt: [text(`ask${n}`, `第${n}問。` + LONG)], hints: [], solution: [text(`answer${n}`, `答え${n}。` + LONG)] });
  const heading = (n: number) => ({ ...text(`h${n}`, `第${n}章`), type: "heading", level: 1 });
  const content = Array.from({ length: 300 }, (_, i) => [...i % 50 ? [] : [heading(i / 50 + 1)], problem(i + 1)]).flat();
  await openInApp(page, { ...sample(content), pageLayout: note(1).pageLayout });
  await show(page);
  const pages = (await listed(page)).split(" ").length;
  expect(pages).toBeGreaterThan(30);
  await cell(page, pages - 2).scrollIntoViewIfNeeded();
  const took = async (act: () => Promise<unknown>, done: () => Promise<void>) => { const start = Date.now(); await act(); await done(); return Date.now() - start; };
  const marking = await took(() => mark(page, pages - 2).tap(), () => expect(mark(page, pages - 2)).toHaveAttribute("aria-pressed", "true"));
  const listing = await took(() => list(page, "しおり").tap(), () => expect(side(page).locator(".notebook-cell")).toHaveCount(1));
  const jumping = await took(() => cell(page, pages - 2).tap(), () => expect(count(page)).toHaveText(`${pages - 2} / ${pages}`));
  const heads = await took(() => list(page, "見出し").tap(), () => expect(side(page).locator("nav button")).toHaveCount(306));
  console.log({ pages, marking, listing, jumping, heads });
  await side(page).getByRole("button", { name: "問題 251", exact: true }).tap();
  await expect.poll(async () => { const at = await glyph(page, "第251問"); return at.y > 0 && at.y < LANDSCAPE.height * .5; }).toBe(true);
  await side(page).getByRole("button", { name: "第1章", exact: true }).tap();
  await expect.poll(async () => { const at = await glyph(page, "第1章"); return at.y > 0 && at.y < LANDSCAPE.height * .5; }).toBe(true);
  await list(page, "ページ").tap();
  await expect(cell(page, 1)).toBeInViewport();
  expect(await page.locator(".notebook-thumb-page").count()).toBeLessThan(30);
});

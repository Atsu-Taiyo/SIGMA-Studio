import { expect, test, type Page } from "@playwright/test";
import { openInApp } from "./fixtures";
import { kept, library, make, material, note, one, touch, type Kept } from "./material";
import { bodyOf, button, LONG, shape, text } from "./notebook";

/** Words in the body and in the boxes on the paper, replaced one by one or all at once. */
const box = (id: string, y: number, lines: string[], more: object = {}, w = 74) => {
  const made = make("text", id, 420, y, w, 27) as unknown as Kept;
  return { ...made, ...more, props: { ...made.props, blocks: lines.map((words, i) => text(`${id}-${i}`, words)) } };
};
const mixed = { id: "mixed", type: "paragraph", children: [{ type: "text", text: "次の関" }, { type: "text", text: "数を", marks: ["bold"] }, { type: "mathInline", id: "f", tex: "x\\text{関数}", display: "inline" }, { type: "text", text: "とする。関数" }] };
const content = () => [text("first", "関数の関数"), text("long", LONG), mixed, text("last", "おわり")];

const opened = (page: Page) => page.locator(".notebook-pop[data-menu=search]");
const count = (page: Page) => opened(page).getByRole("status");
const press = (page: Page, name: string) => opened(page).getByRole("button", { name, exact: true }).tap();
const search = async (page: Page, words: string) => {
  await button(page, "検索").tap();
  await page.getByRole("searchbox").fill(words);
};
const other = (page: Page) => opened(page).getByRole("textbox", { name: "置換", exact: true });
/** What is marked on the paper, and the words which are drawn there: those of a box, if the body has some behind it. */
const marked = (page: Page, now: boolean) => page.evaluate(now => Array.from(document.querySelectorAll(`.page-canvas > .notebook-found${now ? "[data-now]" : ":not([data-now])"}`), mark => {
  const { x, y, width, height } = mark.getBoundingClientRect(), walker = document.createTreeWalker(mark.parentElement!, NodeFilter.SHOW_TEXT), range = document.createRange();
  let words = "", at: Element | null = null, box: Element | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) for (let i = 0; i < node.length; i++) {
    range.setStart(node, i); range.setEnd(node, i + 1);
    const glyph = range.getBoundingClientRect(), [cx, cy] = [glyph.x + glyph.width / 2, glyph.y + glyph.height / 2];
    if (!glyph.width || cx <= x || cx >= x + width || cy <= y || cy >= y + height) continue;
    const own = node.parentElement!.closest("[data-overlay-shape-id]");
    if (own !== box) { words = ""; box = own; }
    words += node.data[i]; at = node.parentElement;
  }
  return { words, box: box?.getAttribute("data-overlay-shape-id") ?? null, line: at?.closest("p")?.textContent, x, y, width, height };
}), now);
const now = async (page: Page) => { const at = await marked(page, true); return at[0] && [at.map(m => m.words).join(""), at[0].box ?? at[0].line]; };
const lines = (blocks: { children: { text?: string; tex?: string }[] }[]) => blocks.map(b => b.children.map(c => c.text ?? c.tex).join("|"));
const body = async (page: Page) => lines(bodyOf(await note(page)));
const words = async (page: Page, id: string) => lines((await one(page, id)).props.blocks as never);

for (const [name, viewport] of [["縦", { width: 834, height: 1194 }], ["横", { width: 1194, height: 834 }]] as const) {
  test(`${name}向き: 見せている1つだけを置き換え、次へ進む。本文も箱も、紙の上から順に`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const store = await library(page, info, [box("note", 120, ["関数の箱"])], undefined, content());
    await search(page, "関数");
    await expect(count(page)).toHaveText("6 件");
    // Until something is shown, nothing has the color of that.
    expect(await now(page)).toBeUndefined();
    await press(page, "置換を開く");
    await expect(other(page)).toBeFocused();
    await expect(count(page)).toHaveText("1 / 6 件");
    await expect.poll(() => now(page)).toEqual(["関数", "関数の関数"]);
    for (const control of [opened(page).getByRole("button", { name: "置換", exact: true }), other(page)]) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await other(page).fill("函数");
    await press(page, "置換");
    await expect.poll(() => body(page)).toEqual(["函数の関数", LONG, "次の関|数を|x\\text{関数}|とする。関数", "おわり"]);
    await expect.poll(() => now(page)).toEqual(["関数", "函数の関数"]);
    await expect(count(page)).toHaveText("1 / 5 件");
    // One is left out. It goes on with the box, which lies above the next line of the body.
    await press(page, "次を検索");
    await expect.poll(() => now(page)).toEqual(["関数", "note"]);
    await other(page).press("Enter");
    await expect.poll(() => words(page, "note")).toEqual(["函数の箱"]);
    // Half of the word is bold: it takes the format it begins with.
    await expect.poll(() => now(page)).toEqual(["関数", expect.stringContaining("次の関数を")]);
    const [at, ...more] = await marked(page, true);
    expect(more).toEqual([]);
    expect(at.y).toBeGreaterThan(0);
    expect(at.y + at.height).toBeLessThan(viewport.height);
    await press(page, "置換");
    await expect.poll(() => body(page)).toEqual(["函数の関数", LONG, "次の函数|を|x\\text{関数}|とする。関数", "おわり"]);
    // The formula is passed over, for it is not changed. After the last one it begins again with the one which was left out.
    await expect.poll(() => now(page)).toEqual(["関数", expect.stringContaining("とする。関数")]);
    await press(page, "置換");
    await expect.poll(() => now(page)).toEqual(["関数", "函数の関数"]);
    await press(page, "置換");
    await expect.poll(() => body(page)).toEqual(["函数の函数", LONG, "次の函数|を|x\\text{関数}|とする。函数", "おわり"]);
    // Only the formula is left.
    await expect(count(page)).toHaveText("1 件");
    await expect(opened(page)).toContainText("数式の中と、ロックしたテキストボックスの文字は置き換えられません");
    await expect(opened(page).getByRole("button", { name: "すべて置換" })).toBeDisabled();

    await touch(page, 20, 700);
    await expect(opened(page)).toHaveCount(0);
    expect([...await marked(page, true), ...await marked(page, false)]).toEqual([]);
    await store.roundTrip();
  });
}

test("すべて置き換えると、箱は文字に合った大きさになり、一度で元に戻せる", async ({ page }, info) => {
  const store = await library(page, info, [box("tight", 420, ["関数の箱"], {}, 66), box("wide", 500, ["関数", "と関数と関数"], { x: 380 }), box("locked", 620, ["関数"], { locked: true })], undefined, content());
  const drawn = await shape(page, "tight"), before = await kept(page), text = await body(page);
  const paragraph = () => page.locator('[data-overlay-shape-id="tight"] p').first().evaluate(el => el.getBoundingClientRect().height), line = await paragraph();
  await search(page, "関数");
  await expect(count(page)).toHaveText("10 件");
  // In the boxes all of them are marked, as in the body.
  await expect.poll(async () => (await marked(page, false)).map(m => [m.box, m.words])).toEqual(["tight", "wide", "wide", "wide", "locked"].map(id => [id, "関数"]));
  const replaceAll = async (words: string) => { await press(page, "置換を開く"); await other(page).fill(words); await press(page, "すべて置換"); };
  /** The words of the boxes, and the size each of them has. */
  const own = (all: Kept[]) => all.map(({ id, props }) => ({ id, props }));
  const original = async () => {
    await expect.poll(async () => own(await kept(page))).toEqual(own(before));
    expect(await body(page)).toEqual(text);
  };
  await replaceAll("とても長い名前の関数");
  await expect(page.getByText("8件を置き換えました")).toBeVisible();
  await expect.poll(() => words(page, "wide")).toEqual(["とても長い名前の関数", "ととても長い名前の関数ととても長い名前の関数"]);
  expect((await body(page))[0]).toBe("とても長い名前の関数のとても長い名前の関数");
  expect(await words(page, "locked")).toEqual(["関数"]);
  // A box as wide as its text stays so: no letter goes to a new line.
  await expect.poll(async () => (await shape(page, "tight")).width).toBeGreaterThan(drawn.width + 100);
  expect(await paragraph()).toBeCloseTo(line, 0);
  // How high a box is, the app measures a moment later, and the note knows it.
  await expect.poll(async () => (await shape(page, "tight")).height).toBeCloseTo(drawn.height, 0);
  await expect.poll(async () => { const { props } = await one(page, "wide"); return Math.abs((props.h as number) - (await page.locator('[data-overlay-shape-id="wide"]').first().evaluate(el => (el as HTMLElement).offsetHeight))); }).toBeLessThanOrEqual(2);

  await button(page, "取り消す").tap();
  await original();

  // Another way back is offered until something else is written. It is taken at once here, before the app has written the new size of the boxes.
  await search(page, "関数");
  await replaceAll("とても長い名前の関数");
  await page.getByRole("button", { name: "置き換える前に戻す" }).tap({ force: true });
  await original();
  await expect(page.getByText("8件を置き換えました")).toHaveCount(0);
  // The paper has been looked at for the last time by then, and the size it had for the other words is not written.
  await page.waitForTimeout(1000);
  await original();

  // The same again, kept and opened with the code of the desktop app.
  await search(page, "関数");
  await replaceAll("函数");
  await expect.poll(() => words(page, "tight")).toEqual(["函数の箱"]);
  // Later than that it is still offered: the size belongs to what was replaced.
  await page.waitForTimeout(1000);
  await expect(page.getByRole("button", { name: "置き換える前に戻す" })).toBeVisible();
  await touch(page, 20, 700);
  await store.roundTrip();
});

test("隠している解答の文字は、置き換えても変わらない", async ({ page }, info) => {
  await library(page, info, [], undefined, [{ type: "problem", id: "q", tags: [], lead: [], prompt: [text("ask", "関数を求めよ。")], hints: [], solution: [text("answer", "関数は次の通り。")] }, text("last", "関数")]);
  await button(page, "その他").tap();
  await button(page, "問題と解答の表示").tap();
  await page.getByRole("switch", { name: "解答", exact: true }).tap();
  await touch(page, 20, 700);
  await search(page, "関数");
  await expect(count(page)).toHaveText("2 件");
  await press(page, "置換を開く");
  await other(page).fill("函数");
  await press(page, "すべて置換");
  await expect(page.getByText("2件を置き換えました")).toBeVisible();
  const [problem, last] = bodyOf(await note(page)) as { prompt: never; solution: never }[];
  expect([...lines(problem.prompt), ...lines(problem.solution), ...lines([last as never])]).toEqual(["函数を求めよ。", "関数は次の通り。", "函数"]);
});

test("ホワイトボードでも箱の文字を探し、見つけた箱を画面の中央へ運んで、その1つだけを置き換える", async ({ page }) => {
  const doc = material([box("here", 80, ["関数"]), box("away", 2600, ["遠い関数"], { x: 3000 })], {}, []);
  await openInApp(page, { ...doc, pageLayout: { ...doc.pageLayout, preset: "whiteboard", canvas: { type: "whiteboard" } } });
  await search(page, "関数");
  await expect(count(page)).toHaveText("2 件");
  const field = page.getByRole("searchbox"), now = page.locator(".whiteboard-canvas > .notebook-found[data-now]");
  /** How far the words lie from the middle of the board. */
  const off = async () => {
    const [mark, board] = await Promise.all([now, page.locator(".whiteboard-page-canvas")].map(async at => (await at.boundingBox())!));
    return Math.round(Math.hypot(mark.x + mark.width / 2 - board.x - board.width / 2, mark.y + mark.height / 2 - board.y - board.height / 2));
  };
  for (const at of [1, 2]) {
    await field.press("Enter");
    await expect(count(page)).toHaveText(`${at} / 2 件`);
    await expect.poll(off).toBeLessThanOrEqual(2);
  }
  await press(page, "置換を開く");
  await other(page).fill("函数");
  await press(page, "置換");
  await expect.poll(() => words(page, "away")).toEqual(["遠い函数"]);
  expect(await words(page, "here")).toEqual(["関数"]);
  await expect(count(page)).toHaveText("1 / 1 件");
  await expect.poll(off).toBeLessThanOrEqual(2);
});

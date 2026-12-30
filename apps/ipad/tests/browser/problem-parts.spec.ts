import { expect, test, type Page } from "@playwright/test";
import { action, around, kept, library, note, showSolutions, touch } from "./material";
import { bodyOf, button, glyph, line, LONG, openTransfer, shape, stylus, text, transfer } from "./notebook";
import { openAgain } from "./fixtures";
import { press, take } from "./placing";

/** The parts of the problems which a note shows, as under 「設定 > 表示」 of the editor of the material: what was written and drawn there goes with them. */
const figure = (id: string, blockId: string, x: number, y: number, dy: number) => ({ id, type: "geo", x, y, anchor: { type: "block", blockId, dy },
  props: { w: 70, h: 44, geo: "rectangle", fill: "none", color: "#1c1c1e", labelColor: "#1c1c1e", dash: "solid", size: "m" } });
const problem = (n: number, hints: object[] = []) => ({ type: "problem", id: `q${n}`, tags: [], lead: [],
  prompt: [text(`ask${n}`, `第${n}問を解け。`), text(`ask${n}b`, LONG)], hints, solution: [text(`answer${n}`, `答え${n}は次の通り。`), text(`answer${n}b`, LONG)] });
const content = (hints?: object[]) => [text("top", "はじめに"), problem(1, hints), problem(2), text("last", "おわり")];

const chip = (page: Page) => page.locator("[data-problem-display-chip]");
const part = (page: Page, name: string) => page.getByRole("switch", { name, exact: true });
const parts = async (page: Page) => { await button(page, "その他").tap(); await button(page, "問題と解答の表示").tap(); };
const strokes = (page: Page) => page.locator(".page-canvas [data-ink-brush]").evaluateAll(all => all.map(el => ({ id: el.getAttribute("data-overlay-shape-id"), seen: getComputedStyle(el).visibility === "visible" })));

for (const [name, viewport] of [["縦", { width: 834, height: 1194 }], ["横", { width: 1194, height: 834 }]] as const) {
  test(`${name}向き: 解答を隠すと、そこに書いた線と図形も隠れ、触れず、戻すと元の所にある`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const store = await library(page, info, [figure("by-ask", "ask1", 560, 130, 0), figure("by-answer", "answer1", 560, 210, 0)], undefined, content());
    await showSolutions(page);
    await button(page, "書く").tap();
    const ask = await glyph(page, "第1問"), answer = await glyph(page, "答え1");
    await stylus(page, line(ask.x, ask.y + ask.height + 2, ask.x + 90, ask.y + ask.height + 2));
    await stylus(page, line(answer.x, answer.y + answer.height + 2, answer.x + 90, answer.y + answer.height + 2));
    await expect.poll(() => strokes(page)).toHaveLength(2);
    const before = await kept(page), whole = bodyOf(await note(page));

    await parts(page);
    // Only what the problems of this note have. There are no comments in them.
    await expect(page.getByRole("switch")).toHaveCount(2);
    await part(page, "解答").tap();
    await expect(chip(page)).toContainText("問題・コメントだけを表示中");
    await expect(part(page, "問題")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(page.locator(".page-canvas").first()).not.toContainText("答え1");
    await expect(page.locator(".page-canvas").first()).toContainText("第2問");
    await expect.poll(async () => (await strokes(page)).map(s => s.seen)).toEqual([true, false]);
    await expect(page.locator('.page-canvas [data-overlay-shape-id="by-ask"]').first()).toBeVisible();
    await expect(page.locator('.page-canvas [data-overlay-shape-id="by-answer"]').first()).toBeHidden();

    // Where the hidden figure and stroke would be, nothing is taken, rubbed out or joined.
    await button(page, "なげなわ").tap();
    const paper = (await page.locator(".page-canvas").first().boundingBox())!;
    await around(page, [paper.x + 4, paper.y + 60, paper.x + paper.width - 4, Math.min(paper.y + paper.height, viewport.height) - 90]);
    await action(page, "削除").tap();
    await expect.poll(async () => (await kept(page)).map(s => s.id).sort()).toEqual(before.map(s => s.id).filter(id => id === "by-answer" || id === before.filter(s => s.type === "line")[1].id).sort());
    await button(page, "取り消す").tap();
    await expect.poll(async () => (await kept(page)).length).toBe(before.length);

    const all = chip(page).getByRole("button", { name: "すべて表示に戻す" }), { width, height } = (await all.boundingBox())!;
    expect(width).toBeGreaterThanOrEqual(44);
    expect(height).toBeGreaterThanOrEqual(44);
    await all.tap();
    await expect(chip(page)).toHaveCount(0);
    await expect(page.locator(".page-canvas").first()).toContainText("答え1");
    await expect.poll(async () => (await strokes(page)).map(s => s.seen)).toEqual([true, true]);
    // Showing and hiding writes nothing.
    expect(bodyOf(await note(page))).toEqual(whole);
    await store.roundTrip();
  });
}

/** How far a figure stands from a word. */
const beside = async (page: Page, id: string, word: string) => { const f = await shape(page, id), g = await glyph(page, word); return [Math.round(f.x - g.x), Math.round(f.y - g.y)]; };

test("解答を隠している間に動かした図形・入れた部品・書いた線は、見えている文について行く", async ({ page }, info) => {
  const store = await library(page, info, [figure("mine", "top", 560, 80, 0)], undefined, content());
  // Moved next to the second problem, which is higher up than with the answers.
  const from = await shape(page, "mine"), to = await glyph(page, "第2問");
  await touch(page, from.x + 2, from.y + from.height / 2);
  await expect(page.locator(".notebook-selection")).toBeVisible();
  await stylus(page, line(from.x + 30, from.y + 20, to.x + 330, to.y + 30));
  await expect.poll(async () => Math.abs((await shape(page, "mine")).y - to.y)).toBeLessThan(40);
  await expect.poll(async () => (await kept(page)).find(s => s.id === "mine")).toMatchObject({ anchor: { type: "block" } });
  await take(page, "表");
  await press(page, [300, 500]);
  await expect.poll(async () => (await kept(page)).filter(s => s.type === "tableShape")).toHaveLength(1);
  const table = (await kept(page)).find(s => s.type === "tableShape")! as unknown as { id: string; anchor?: { type: string; blockId: string } };
  expect(table.anchor?.type).toBe("block");
  await button(page, "書く").tap();
  const ask = await glyph(page, "第2問");
  await stylus(page, line(ask.x, ask.y + ask.height + 2, ask.x + 90, ask.y + ask.height + 2));
  await expect.poll(async () => (await kept(page)).filter(s => s.type === "line")).toHaveLength(1);
  const underlined = (await shape(page, (await kept(page)).find(s => s.type === "line")!.id)).y - ask.y;
  const word = ({ blockId }: { blockId: string }) => blockId === "last" ? "おわり" : blockId === "top" ? "はじめに" : `第${/\d/.exec(blockId)![0]}問`;
  const near = word(table.anchor!), places = async () => [await beside(page, "mine", "第2問"), await beside(page, table.id, near)], hidden = await places();

  await chip(page).getByRole("button", { name: "すべて表示に戻す" }).tap();
  await expect(page.locator(".page-canvas").first()).toContainText("答え1");
  await expect.poll(places).toEqual(hidden);
  expect((await glyph(page, "第2問")).y).toBeGreaterThan(to.y + 40);
  // The stroke too: its pin puts it there.
  const under = await glyph(page, "第2問"), stroke = (await kept(page)).find(s => s.type === "line")!;
  expect((await shape(page, stroke.id)).y - under.y).toBeCloseTo(underlined, 0);
  await button(page, "なげなわ").tap();
  await store.roundTrip();
});

test("解答を隠している間に書いた文字の箱と、その前からある線は、見えている文について行く", async ({ page }, info) => {
  await library(page, info, [], undefined, content());
  await showSolutions(page);
  await button(page, "書く").tap();
  const whole = await glyph(page, "第2問");
  await stylus(page, line(whole.x, whole.y + whole.height + 2, whole.x + 90, whole.y + whole.height + 2));
  await expect.poll(async () => (await kept(page)).length).toBe(1);
  const [stroke] = await kept(page), underlined = await beside(page, stroke.id, "第2問");
  await parts(page);
  await part(page, "解答").tap();
  await touch(page, 20, 700);
  await expect.poll(() => beside(page, stroke.id, "第2問")).toEqual(underlined);

  await button(page, "テキスト・数式").tap();
  const ask = await glyph(page, "第2問");
  await touch(page, ask.x + 240, ask.y + 8);
  await expect(page.locator(".page-canvas [data-overlay-shape-id] .ProseMirror")).toBeFocused();
  await page.keyboard.type("memo");
  await touch(page, 300, 1000);
  await expect.poll(async () => (await kept(page)).find(s => s.type === "text")).toMatchObject({ anchor: { type: "block" } });
  const memo = (await kept(page)).find(s => s.type === "text")!, noted = await beside(page, memo.id, "第2問");
  expect(await beside(page, stroke.id, "第2問")).toEqual(underlined);

  await chip(page).getByRole("button", { name: "すべて表示に戻す" }).tap();
  await expect.poll(async () => (await glyph(page, "第2問")).y).toBeGreaterThan(ask.y + 40);
  await expect.poll(() => beside(page, memo.id, "第2問")).toEqual(noted);
  await expect.poll(() => beside(page, stroke.id, "第2問")).toEqual(underlined);
});

test("解答を隠している間は、ページを最後に足せるだけで選べず、隠した文と箱は検索にかからない", async ({ page }, info) => {
  const box = (id: string, blockId: string, y: number) => ({ id, type: "text", x: 560, y, anchor: { type: "block", blockId, dy: 0 },
    props: { w: 120, h: 28, blocks: [text(`${id}_p`, "書き込み")], color: "#1c1c1e", size: "m" } });
  await library(page, info, [box("by-ask", "ask1", 130), box("by-answer", "answer1", 210)], undefined, content());
  await showSolutions(page);
  await button(page, "ページ一覧").tap();
  const side = page.getByRole("complementary", { name: "ページ一覧" });
  await expect(side.getByRole("button", { name: "選ぶ" })).toBeVisible();
  await parts(page);
  await part(page, "解答").tap();
  await expect(side.getByRole("button", { name: "選ぶ" })).toHaveCount(0);
  await expect(side.getByRole("button", { name: "1 ページ", exact: true })).toBeVisible();
  // One can be put at the end, to solve them on. While the problems are hidden, not even that.
  await side.getByRole("button", { name: "ページを追加" }).tap();
  await expect(side.getByRole("button", { name: "2 ページ", exact: true })).toBeVisible();
  // The file of this material says so with a page break.
  const saved = (await note(page)).content;
  expect(saved.map(({ type }) => type)).toEqual(["paragraph", "problem", "problem", "paragraph", "paragraph"]);
  expect(saved.at(-1)).toMatchObject({ pagination: { break: true } });
  await parts(page);
  await part(page, "解答").tap();
  await part(page, "問題").tap();
  await expect(side.getByRole("button", { name: "ページを追加" })).toHaveCount(0);
  await button(page, "その他").tap();
  await expect(button(page, "ページを追加")).toHaveCount(0);
  await button(page, "問題と解答の表示").tap();
  await part(page, "問題").tap();
  await part(page, "解答").tap();
  await button(page, "その他").tap();
  await expect(button(page, "ページを追加")).toBeVisible();
  await button(page, "検索").tap();
  await page.getByRole("searchbox").fill("答え1");
  await expect(page.locator(".notebook-pop [role=status]")).toHaveText("0 件");
  for (const [word, count] of [["第1問", "1 件"], ["書き込み", "1 件"]]) {
    await page.getByRole("searchbox").fill(word);
    await expect(page.locator(".notebook-pop [role=status]")).toHaveText(count);
  }
  // One press puts the list and the search away, and another one shows all.
  await button(page, "ページ一覧").tap();
  await expect(side.getByRole("button", { name: "1 ページ" })).toHaveCount(0);
  await expect(page.locator(".notebook-pop")).toHaveCount(0);
  await chip(page).getByRole("button", { name: "すべて表示に戻す" }).tap();
  await expect(chip(page)).toHaveCount(0);
  await button(page, "検索").tap();
  await page.getByRole("searchbox").fill("書き込み");
  await expect(page.locator(".notebook-pop [role=status]")).toHaveText("2 件");
});

test("解答を隠している間のPDFのプレビューにも、解答とそこに書いた線と図形は出ない", async ({ page }, info) => {
  await library(page, info, [figure("by-ask", "ask1", 560, 130, 0), figure("by-answer", "answer1", 560, 210, 0)], undefined, content());
  await showSolutions(page);
  await button(page, "書く").tap();
  const ask = await glyph(page, "第1問"), answer = await glyph(page, "答え1");
  await stylus(page, line(ask.x, ask.y + ask.height + 2, ask.x + 90, ask.y + ask.height + 2));
  await stylus(page, line(answer.x, answer.y + answer.height + 2, answer.x + 90, answer.y + answer.height + 2));
  await expect.poll(() => strokes(page)).toHaveLength(2);
  const paper = page.locator(".preview-drawer .paged-surface-page").first();
  const preview = async () => { await openTransfer(page, "出力する"); await expect(paper).toContainText("おわり"); };
  const drawn = () => paper.evaluate(el => ["[data-ink-brush]", '[data-overlay-shape-id="by-ask"]', '[data-overlay-shape-id="by-answer"]'].map(one => [...el.querySelectorAll(one)].filter(node => getComputedStyle(node).visibility === "visible").length > 0));
  const written = () => paper.locator("[data-ink-brush]").count();

  await parts(page);
  await part(page, "解答").tap();
  await touch(page, 20, 700);
  await preview();
  await expect(paper).toContainText("第2問");
  await expect(paper).not.toContainText("答え");
  await expect.poll(drawn).toEqual([true, true, false]);
  expect(await written()).toBe(1);

  await transfer(page, "出力する").getByRole("button", { name: "閉じる" }).tap();
  await chip(page).getByRole("button", { name: "すべて表示に戻す" }).tap();
  await preview();
  await expect(paper).toContainText("答え1");
  await expect.poll(drawn).toEqual([true, true, true]);
  expect(await written()).toBe(2);
});

test("模範解答のある教材は問題だけで開き、空の解答欄は残る。そこに書いた答案も、選んだ表示も、開き直して変わらない", async ({ page }, info) => {
  const room = { type: "problem", id: "q3", tags: [], lead: [], prompt: [text("ask3", "第3問を解け。")], hints: [], solution: [], areaLayout: { solution: { minHeightMm: 40 } } };
  await library(page, info, [], undefined, [...content([text("hint1", "因数分解する。")]), room, text("end", "つづき")]);
  const paper = page.locator(".page-canvas").first(), solutions = /答え|因数分解/;
  await expect(chip(page)).toContainText("問題だけを表示中");
  await expect(paper).toContainText("第2問");
  await expect(paper).not.toContainText(solutions);
  const [ask, below] = [await glyph(page, "第3問"), await glyph(page, "つづき")];
  // 40 mm of the paper, which fills the width of the screen.
  expect(below.y - ask.y).toBeGreaterThan(130);
  await button(page, "書く").tap();
  await stylus(page, line(ask.x + 60, ask.y + 70, ask.x + 160, ask.y + 80));
  await expect.poll(() => strokes(page)).toMatchObject([{ seen: true }]);
  const doc = await note(page);
  await openAgain(page, doc, "again");
  await expect(paper).not.toContainText(solutions);
  await expect.poll(() => strokes(page)).toMatchObject([{ seen: true }]);
  await showSolutions(page);
  await expect(paper).toContainText("答え1");
  await openAgain(page, doc, "shown");
  await expect(paper).toContainText("答え1");
  await expect(chip(page)).toHaveCount(0);
});

test("お知らせは、見せている部分の札より上に出る。細い窓でも「すべて表示に戻す」を隠さない", async ({ page }, info) => {
  await library(page, info, [], undefined, content());
  const notice = page.locator("[data-toast]:not([data-toast=empty])");
  /** How much room is left between the notice and what is said below it. */
  const between = async () => { const above = (await notice.boundingBox())!; return (await chip(page).boundingBox())!.y - above.y - above.height; };
  // This one lies on the sheet, over the note.
  await button(page, "赤シート").tap();
  await expect(notice).toContainText("赤い字は");
  await expect.poll(between).toBeGreaterThan(0);
  await notice.getByRole("button", { name: "閉じる" }).tap();
  // This one is of the app. It comes with the first stroke in a file of the PC, and it stays until it is closed.
  await page.setViewportSize({ width: 590, height: 834 });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-separated", { detail: { from: "確認テスト", to: "確認テスト（iPad）" } })));
  await expect(notice).toContainText("変えずに残しています");
  await expect.poll(between).toBeGreaterThan(0);
  await showSolutions(page);
});

test("解答もコメントも無いノートには、入り口を出さない", async ({ page }, info) => {
  await library(page, info, [], undefined, [text("top", "はじめに"), { ...problem(1), solution: [] }]);
  await button(page, "その他").tap();
  await expect(button(page, "出力する…")).toBeVisible();
  await expect(button(page, "問題と解答の表示")).toHaveCount(0);
});

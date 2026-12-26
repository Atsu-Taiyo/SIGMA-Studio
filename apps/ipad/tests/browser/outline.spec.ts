import { expect, test, type Page } from "@playwright/test";
import { library, start, material, showSolutions, touch } from "./material";
import { button, glyph, LONG, text, writeAt } from "./notebook";

/** The headings and the problems of a note in the place of its pages: the rows which the editor of the material lists. */
const heading = (id: string, value: string, level = 1) => ({ ...text(id, value), type: "heading", level });
const problem = (id: string, value: string) => ({ type: "problem", id, tags: [], lead: [], prompt: [text(id + "-1", value)], hints: [], solution: [] });
const filled = (id: string, count = 12) => Array.from({ length: count }, (_, i) => text(id + i, LONG));
const content = () => [heading("h1", "数列の極限"), ...filled("a"), heading("h2", "はさみうちの原理", 2), ...filled("b"), problem("q", "次の極限を求めよ。"), ...filled("c"), heading("h3", "無限級数"), text("last", "おわり")];

const side = (page: Page) => page.getByRole("complementary", { name: "ページ一覧" });
const rows = (page: Page) => side(page).getByRole("navigation", { name: "アウトライン" }).getByRole("button");
const list = (page: Page, name: "ページ" | "しおり" | "見出し") => side(page).getByRole("group", { name: "ページ一覧" }).getByRole("button", { name, exact: true });
const current = (page: Page) => side(page).locator("nav [aria-current]").allTextContents();
/** Where a word stands below the bar, in parts of the paper in sight. */
const height = async (page: Page, word: string) => {
  const { y } = await glyph(page, word);
  return page.locator(".editor-canvas").first().evaluate((view, y) => { const { top, height } = view.getBoundingClientRect(); return (y - top) / height; }, y);
};

for (const [name, viewport] of [["縦", { width: 834, height: 1194 }], ["横", { width: 1194, height: 834 }]] as const) {
  test(`${name}向き: ページ一覧の中で見出しと問題の一覧に切り替え、押した所へ移る`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await library(page, info, [], undefined, content());
    // The dashes at the corner of the paper are too small for a finger.
    await expect(page.locator("[data-outline-dock]")).toHaveCount(0);
    await button(page, "ページ一覧").tap();
    await expect(rows(page)).toHaveCount(0);
    await list(page, "見出し").tap();
    await expect(rows(page)).toHaveText(["数列の極限", "はさみうちの原理", "問題 1", "無限級数"]);
    expect(await rows(page).evaluateAll(all => all.map(el => el.getAttribute("data-depth")))).toEqual(["0", "1", "2", "0"]);
    // Only what belongs to it is at the head of the list, and each part is large enough for a finger.
    await expect(side(page).locator("header").getByRole("button")).toHaveText(["ページ", "しおり", "見出し", ""]);
    for (const { width, height } of await side(page).getByRole("button").evaluateAll(all => all.map(el => el.getBoundingClientRect().toJSON()))) {
      expect(width).toBeGreaterThanOrEqual(44);
      expect(height).toBeGreaterThanOrEqual(44);
    }
    expect(await current(page)).toEqual(["数列の極限"]);

    await rows(page).nth(1).tap();
    await expect.poll(() => height(page, "はさみうち")).toBeGreaterThan(0);
    await expect.poll(() => height(page, "はさみうち")).toBeLessThan(.3);
    await expect.poll(() => current(page)).toEqual(["はさみうちの原理"]);
    // At the end of the note it cannot come up as far, and is marked all the same.
    await rows(page).nth(3).tap();
    await expect.poll(() => height(page, "無限級数")).toBeLessThan(1);
    expect(await current(page)).toEqual(["無限級数"]);
    // The mark goes with what is read.
    await page.locator(".editor-canvas").first().evaluate(view => { view.scrollTop = 0; });
    const box = (await page.locator(".editor-canvas .page-canvas").first().boundingBox())!;
    await touch(page, box.x + box.width - 20, box.y + 400);
    if (name === "横") {
      await expect.poll(() => current(page)).toEqual(["数列の極限"]);
      await list(page, "ページ").tap();
      await expect(rows(page)).toHaveCount(0);
      await expect(button(page, "1 ページ")).toBeVisible();
    } else {
      // Over the paper the list goes away with a press on it, and comes back as it was left.
      await expect(side(page)).toHaveCount(0);
      await button(page, "ページ一覧").tap();
      await expect(rows(page)).toHaveCount(4);
      await expect.poll(() => current(page)).toEqual(["数列の極限"]);
    }
  });
}

test("狭い窓では、押すと一覧が閉じて本文が見える", async ({ page }, info) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await library(page, info, [], undefined, content());
  await button(page, "その他").tap();
  await button(page, "ページ一覧").tap();
  await list(page, "見出し").tap();
  await rows(page).nth(1).tap();
  await expect(side(page)).toHaveCount(0);
  await expect.poll(() => height(page, "はさみうち")).toBeLessThan(.3);
});

test("紙に置いた文字の箱の見出しも、紙の上の順に並び、遠くの箱でも、その中の見出しの所へ移る", async ({ page }, info) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  const box = (id: string, blockId: string, blocks: object[]) => ({ id, type: "text", x: 420, y: 60, anchor: { type: "block", blockId, dy: 4 }, props: { w: 300, h: 60, blocks, color: "#1c1c1e", size: "m" } });
  const answer = { ...problem("q", "次の極限を求めよ。"), solution: [text("s1", "解答は次の通り。"), text("s2", LONG)] };
  // As they were made, not as they lie on the paper.
  await library(page, info, [
    box("far", "b70", [heading("x1", "解き方"), ...filled("x", 6), heading("x2", "検算のしかた", 2)]),
    box("by-answer", "s1", [heading("x3", "別解", 2)]),
    box("first", "a0", [heading("x4", "章のはじめ")]),
  ], undefined, [...filled("a"), heading("h2", "はさみうちの原理", 2), ...filled("b", 80), answer, ...filled("c")]);
  await showSolutions(page);
  await button(page, "ページ一覧").tap();
  await list(page, "見出し").tap();
  await expect(rows(page)).toHaveText(["章のはじめ", "はさみうちの原理", "解き方", "検算のしかた", "問題 1", "別解"]);
  expect(await rows(page).evaluateAll(all => all.map(el => el.getAttribute("data-depth")))).toEqual(["0", "1", "0", "1", "2", "1"]);
  await expect.poll(() => current(page)).toEqual(["章のはじめ"]);

  // A box so far away is not drawn yet.
  await expect(page.locator('.page-canvas [data-overlay-shape-id="far"]')).toHaveCount(0);
  await rows(page).nth(3).tap();
  await expect.poll(() => height(page, "検算のしかた").catch(() => 1)).toBeLessThan(.2);
  expect(await height(page, "検算のしかた")).toBeGreaterThan(0);
  // It goes on to be the one which is read when the paper is touched.
  const paper = (await page.locator(".editor-canvas .page-canvas").first().boundingBox())!;
  await touch(page, paper.x + paper.width - 10, 700);
  await expect.poll(() => current(page)).toEqual(["検算のしかた"]);
  await rows(page).nth(2).tap();
  await expect.poll(() => height(page, "解き方")).toBeGreaterThan(0);
  await expect.poll(() => current(page)).toEqual(["解き方"]);

  // What is hidden with the solution is not listed either.
  await button(page, "その他").tap();
  await button(page, "問題と解答の表示").tap();
  await page.getByRole("switch", { name: "解答", exact: true }).tap();
  await expect(rows(page)).toHaveText(["章のはじめ", "はさみうちの原理", "解き方", "検算のしかた", "問題 1"]);
});

test("見出しも問題も無いノートでは見出しの作り方だけを言い、そのとおりに打つとすぐ並ぶ", async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  await start(page, material([], {}, [text("p", LONG)]));
  await button(page, "ページ一覧").tap();
  await expect(button(page, "1 ページ")).toBeVisible();
  await list(page, "見出し").tap();
  await expect(side(page)).toContainText("見出しや問題がまだありません半角の「# 」で始めた行が見出しになります。");
  await expect(rows(page)).toHaveCount(0);
  await expect(button(page, "1 ページ")).toHaveCount(0);
  await button(page, "テキスト・数式").tap();
  await writeAt(page, 700, 500);
  await page.keyboard.type("# 章のはじめ");
  await expect(rows(page)).toHaveText(["章のはじめ"]);
  await expect(side(page)).not.toContainText("まだありません");
  await list(page, "ページ").tap();
  await expect(button(page, "1 ページ")).toBeVisible();
});

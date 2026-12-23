import { expect, test, type Page } from "@playwright/test";
import { library, start, material, touch } from "./material";
import { button, glyph, LONG, text } from "./notebook";

/** The headings and the problems of a note in the place of its pages: the rows which the editor of the material lists. */
const heading = (id: string, value: string, level = 1) => ({ ...text(id, value), type: "heading", level });
const problem = (id: string, value: string) => ({ type: "problem", id, tags: [], lead: [], prompt: [text(id + "-1", value)], hints: [], solution: [] });
const filled = (id: string, count = 12) => Array.from({ length: count }, (_, i) => text(id + i, LONG));
const content = () => [heading("h1", "数列の極限"), ...filled("a"), heading("h2", "はさみうちの原理", 2), ...filled("b"), problem("q", "次の極限を求めよ。"), ...filled("c"), heading("h3", "無限級数"), text("last", "おわり")];

const side = (page: Page) => page.getByRole("complementary", { name: "ページ一覧" });
const rows = (page: Page) => side(page).getByRole("navigation", { name: "アウトライン" }).getByRole("button");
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
    await side(page).getByRole("button", { name: "アウトライン" }).tap();
    await expect(rows(page)).toHaveText(["数列の極限", "はさみうちの原理", "問題 1", "無限級数"]);
    expect(await rows(page).evaluateAll(all => all.map(el => el.getAttribute("data-depth")))).toEqual(["0", "1", "2", "0"]);
    // Only what belongs to it is at the head of the list, and each part is large enough for a finger.
    await expect(side(page).locator("header").getByRole("button")).toHaveCount(3);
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
      await side(page).getByRole("button", { name: "ページ", exact: true }).tap();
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
  await side(page).getByRole("button", { name: "アウトライン" }).tap();
  await rows(page).nth(1).tap();
  await expect(side(page)).toHaveCount(0);
  await expect.poll(() => height(page, "はさみうち")).toBeLessThan(.3);
});

test("見出しも問題も無いノートには、切り替えを出さない", async ({ page }) => {
  await start(page, material([], {}, [text("p", LONG)]));
  await button(page, "ページ一覧").tap();
  await expect(button(page, "1 ページ")).toBeVisible();
  await expect(side(page).getByRole("button", { name: "アウトライン" })).toHaveCount(0);
});

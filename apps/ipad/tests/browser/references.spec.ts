import { expect, test, type Page } from "@playwright/test";
import { button, line, LONG, open, opened, reopen, sample, saved, shape, strokes, stylus, text } from "./notebook";

/**
 * References: what to look at for more about something on the paper. They are attached from the menu of a selection,
 * shown by a small mark beside it, and followed from there and back with one press each.
 */
const PAGE = 1123 + 24;
const box = (id: string, x: number, y: number) => ({ id, type: "geo", x, y,
  props: { w: 160, h: 100, geo: "rectangle", fill: "none", color: "#1e263b", labelColor: "#1e263b", dash: "solid", size: "m" } });
const note = () => sample([text("p_a", LONG), { ...text("p_b", LONG), pagination: { break: true } }, { ...text("p_c", LONG), pagination: { break: true } }],
  [box("box_a", 120, 420), box("box_b", 420, 2 * PAGE + 420)], "2.1");
const actions = (page: Page) => page.locator(".notebook-actions");
const more = async (page: Page, name: string) => {
  await actions(page).getByRole("button", { name: "その他", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
};
const scroller = (page: Page) => page.locator(".editor-canvas");
/** The lasso takes a figure by a tap on its left side. */
async function choose(page: Page, id: string) {
  if (await button(page, "なげなわ").getAttribute("aria-pressed") !== "true") await button(page, "なげなわ").click();
  await page.locator(`.editor-canvas [data-overlay-shape-id="${id}"]`).scrollIntoViewIfNeeded();
  const { x, y, height } = await shape(page, id);
  await stylus(page, [[x + 1, y + height / 2]]);
  await expect(actions(page)).toBeVisible();
}
type Row = { owner: string; kind: string; order: number; url?: string; title?: string; page?: string; problem?: string; shapeId?: string };
const rows = async (page: Page): Promise<Record<string, Row>> => (await saved(page)).pageLayout?.overlay?.overlaySnapshot?.extensions?.["sigma.references"] ?? {};

test("参照先を付けると印が出て、押すと名前と場所が出て、そこへ移り、1回で戻れる", async ({ page }) => {
  await open(page, note());
  // The place to point at: copied from the figure on the third page.
  await choose(page, "box_b");
  await more(page, "場所をコピー");
  await scroller(page).evaluate(el => el.scrollTo({ top: 0 }));
  await choose(page, "box_a");
  await more(page, "参照先に貼る");
  await more(page, "参照先");
  const dialog = await opened(page.getByRole("dialog"));
  await dialog.getByRole("textbox", { name: "URL" }).fill("javascript:alert(1)");
  await dialog.getByRole("button", { name: "付ける", exact: true }).first().click();
  await expect(dialog.getByRole("textbox", { name: "URL" })).toHaveAttribute("aria-invalid", "true");
  await dialog.getByRole("textbox", { name: "URL" }).fill("https://example.com/limits");
  await dialog.getByRole("button", { name: "付ける", exact: true }).first().click();
  await dialog.getByRole("textbox", { name: "書名・資料名" }).fill("基礎の問題集");
  await dialog.getByRole("textbox", { name: "ページ" }).fill("12");
  await dialog.getByRole("textbox", { name: "問題番号" }).fill("3");
  await dialog.getByRole("button", { name: "付ける", exact: true }).last().click();
  await expect(dialog.getByRole("listitem")).toHaveCount(3);
  // The place is attached already: it is not offered again.
  await expect(dialog.getByRole("button", { name: "参照先に貼る" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  const kept = Object.values(await rows(page)).sort((a, b) => a.order - b.order);
  expect(kept.map(({ owner, kind }) => [owner, kind])).toEqual([["shape:box_a", "place"], ["shape:box_a", "url"], ["shape:box_a", "source"]]);
  expect(kept[0]).toMatchObject({ shapeId: "box_b", label: "図形" });
  expect(kept[2]).toMatchObject({ title: "基礎の問題集", page: "12", problem: "3" });
  // Adding references does not change the version of the file, nor the figures.
  const file = await saved(page);
  expect(file.version).toBe("2.1");
  expect(file.pageLayout.overlay.overlaySnapshot.shapes.map((s: { id: string }) => s.id)).toEqual(["box_a", "box_b"]);

  // The mark lies beside the figure, outside of it.
  await stylus(page, [[700, 1000]]);
  await expect(actions(page)).toHaveCount(0);
  const mark = page.locator('[data-reference-owner="shape:box_a"]');
  await expect(mark).toBeVisible();
  const at = (await mark.boundingBox())!, figure = await shape(page, "box_a");
  expect(at.x).toBeGreaterThanOrEqual(figure.x + figure.width - 1);
  expect(at.y + at.height).toBeLessThanOrEqual(figure.y + 1);
  expect(at.width).toBeLessThan(28);

  await mark.click();
  const items = page.getByRole("menuitem");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText("このノート");
  await expect(items.nth(1)).toContainText("example.com");
  await expect(items.nth(2)).toContainText("p.12 問3");
  const before = await scroller(page).evaluate(el => el.scrollTop);
  await items.nth(0).click();
  await expect.poll(() => scroller(page).evaluate(el => el.scrollTop)).toBeGreaterThan(before + PAGE);
  // The figure it went to is chosen.
  await expect(actions(page)).toBeVisible();
  // The way back is an island below undo and redo, and neither the other islands nor the bar of the figure lie on it.
  for (const [width, height] of [[1194, 834], [375, 834], [834, 1194]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(200);
    const boxes = await page.evaluate(() => Array.from(document.querySelectorAll(".notebook-tools > .notebook-file, .notebook-island, .notebook-actions"), el => {
      const { left, top, right, bottom } = el.getBoundingClientRect();
      return { left, top, right, bottom };
    }));
    expect(boxes.length, `${width}`).toBeGreaterThanOrEqual(4);
    for (const [i, one] of boxes.entries()) for (const other of boxes.slice(i + 1))
      expect(Math.min(one.right, other.right) - Math.max(one.left, other.left) > 1 && Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top) > 1, `${width}: ${JSON.stringify([one, other])}`).toBe(false);
    const back = (await button(page, "元の場所に戻る").boundingBox())!, undo = (await button(page, "取り消す").boundingBox())!;
    expect(back.height).toBeGreaterThanOrEqual(44);
    expect(back.x).toBeGreaterThanOrEqual(0); expect(back.x + back.width).toBeLessThanOrEqual(width);
    expect(back.y).toBeGreaterThanOrEqual(undo.y + undo.height);
  }
  await button(page, "元の場所に戻る").click();
  await expect.poll(() => scroller(page).evaluate((el, top) => Math.abs(el.scrollTop - top), before)).toBeLessThan(4);
  await expect(button(page, "元の場所に戻る")).toHaveCount(0);

  await reopen(page);
  await expect(page.locator('[data-reference-owner="shape:box_a"]')).toBeVisible();
});

test("参照先は、欄に打ったまま閉じても付く。リンクでないものは付かない", async ({ page }) => {
  await open(page, note());
  const dialog = page.getByRole("dialog"), close = async () => { await dialog.getByRole("button", { name: "閉じる" }).click(); await expect(dialog).toHaveCount(0); };
  await choose(page, "box_a");
  await more(page, "参照先");
  await opened(dialog);
  await dialog.getByRole("textbox", { name: "URL" }).fill("https://example.com/limits");
  await dialog.getByRole("textbox", { name: "書名・資料名" }).fill("基礎の問題集");
  await close();
  expect(Object.values(await rows(page)).map(row => row.url ?? row.title).sort()).toEqual(["https://example.com/limits", "基礎の問題集"]);
  await more(page, "参照先");
  await opened(dialog);
  await dialog.getByRole("textbox", { name: "URL" }).fill("javascript:alert(1)");
  await close();
  expect(Object.values(await rows(page))).toHaveLength(2);
});

test("複製に参照先が付いて行き、相手を消すと「見つかりません」になり、元に戻すと戻る", async ({ page }) => {
  await open(page, note());
  await choose(page, "box_b");
  await more(page, "場所をコピー");
  await scroller(page).evaluate(el => el.scrollTo({ top: 0 }));
  await choose(page, "box_a");
  await more(page, "参照先に貼る");
  await actions(page).getByRole("button", { name: "複製", exact: true }).click();
  await expect.poll(async () => Object.keys(await rows(page)).length).toBe(2);
  const copy = (await strokes(page)).find((s: { id: string }) => s.id !== "box_a" && s.id !== "box_b") as { id: string };
  const owners = Object.values(await rows(page)).map(r => r.owner).sort();
  expect(owners).toEqual(["shape:box_a", `shape:${copy.id}`].sort());

  await choose(page, "box_b");
  await actions(page).getByRole("button", { name: "削除", exact: true }).click();
  await scroller(page).evaluate(el => el.scrollTo({ top: 0 }));
  await page.locator('[data-reference-owner="shape:box_a"]').click();
  await expect(page.getByRole("menuitem")).toContainText("見つかりません");
  await expect(page.getByRole("menuitem")).toBeDisabled();
  await page.keyboard.press("Escape");
  // The rows stay in the file while what they point at is gone.
  expect(Object.keys(await rows(page))).toHaveLength(2);
  await button(page, "取り消す").click();
  await page.locator('[data-reference-owner="shape:box_a"]').click();
  await expect(page.getByRole("menuitem")).toContainText("このノート");
});

test("ペンで書いている間は、印の上にも書ける", async ({ page }) => {
  const start = note();
  const snapshot = start.pageLayout!.overlay.overlaySnapshot as { extensions?: object };
  snapshot.extensions = { "sigma.references": { r1: { owner: "shape:box_a", kind: "url", url: "https://example.com/", order: 0 } } };
  await open(page, start);
  const mark = page.locator('[data-reference-owner="shape:box_a"]');
  await expect(mark).toBeVisible();
  await button(page, "書く").click();
  const { x, y, width, height } = (await mark.boundingBox())!;
  await stylus(page, line(x - 30, y + height / 2, x + width + 30, y + height / 2));
  await expect.poll(async () => (await strokes(page)).length).toBe(3);
  await expect(page.getByRole("menu")).toHaveCount(0);
  // A finger opens it, with the pen still in hand.
  await mark.tap();
  await expect(page.getByRole("menuitem")).toContainText("example.com");
});

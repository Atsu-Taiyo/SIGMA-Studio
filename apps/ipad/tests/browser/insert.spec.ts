import { expect, test, type Page } from "@playwright/test";
import { button, LONG, open, reopen, sample, saved, shape, strokes, stylus, text } from "./notebook";

/**
 * "挿入" at the right of the bar: the parts of the editor of the material, put on the paper as things of their own and
 * edited with the same panel as on the Mac.
 */
const note = () => sample([text("p_a", LONG), text("p_b", LONG)], [], "2.1");
type Kept = { id: string; type: string; x: number; y: number; props: { w: number; h: number; spec: { curves: { expr: string }[]; viewBox: Record<string, string> } } };
const graphs = async (page: Page) => (await strokes(page) as Kept[]).filter(s => s.type === "graph2dShape");
const panel = (page: Page) => page.getByRole("dialog", { name: "グラフの設定" });
async function insertGraph(page: Page) {
  await button(page, "挿入").click();
  await page.getByRole("button", { name: "グラフ", exact: true }).click();
  await expect(panel(page)).toBeVisible();
}
/** The middle of the paper below the bar, on the screen. */
const seen = (page: Page) => page.evaluate(() => {
  const paper = document.querySelector(".editor-canvas .page-canvas")!.getBoundingClientRect();
  const bar = document.querySelector(".notebook-tools")!.getBoundingClientRect().bottom;
  const top = Math.max(paper.top, bar), bottom = Math.min(paper.bottom, innerHeight);
  return { x: (Math.max(paper.left, 0) + Math.min(paper.right, innerWidth)) / 2, y: (top + bottom) / 2 };
});

test("「挿入」の一覧に、パソコンの挿入メニューと同じ名前でグラフがある", async ({ page }) => {
  await open(page, note());
  await button(page, "挿入").click();
  await expect(page.locator(".notebook-pop[data-menu=insert]").getByRole("button")).toHaveText(["グラフ"]);
  await page.keyboard.press("Escape");
});

test("グラフは見えている紙の中央に、本文に入れずに置かれ、選んだままパソコンと同じ設定が開く", async ({ page }) => {
  await open(page, note());
  const middle = await seen(page);
  await insertGraph(page);
  const [graph] = await graphs(page);
  // A thing of its own on the paper: the text has the same two paragraphs as before.
  expect((await saved(page)).content.map((block: { id: string }) => block.id)).toEqual(["p_a", "p_b"]);
  expect(graph.props.spec.curves).toEqual([]);
  const box = await shape(page, graph.id);
  expect(Math.abs(box.x + box.width / 2 - middle.x)).toBeLessThan(40);
  expect(Math.abs(box.y + box.height / 2 - middle.y)).toBeLessThan(40);
  await expect(page.locator(".notebook-selection")).toBeVisible();
  // The parts of the panel of the Mac, each as large as a finger needs.
  const small = await page.locator("[data-graph-settings-panel] button:visible:not([role=switch])").evaluateAll(list =>
    list.map(b => b.getBoundingClientRect()).filter(r => r.width < 44 || r.height < 44).length);
  expect(small).toBe(0);
  // A switch looks as on the Mac, and is pressed 44pt around.
  const switches = await page.locator("[data-graph-settings-panel] [role=switch]:visible").evaluateAll(list =>
    list.map(b => {
      b.scrollIntoView({ block: "center" });
      const r = b.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      // Its own name beside it turns it too.
      const own = b.closest("label") ?? b;
      const hit = (dx: number, dy: number) => own.contains(document.elementFromPoint(x + dx, y + dy));
      return { width: Math.round(r.width), height: Math.round(r.height), hit: hit(0, -21.5) && hit(0, 21.5) && hit(-21.5, 0) && hit(21.5, 0) };
    }));
  expect(switches.length).toBeGreaterThan(0);
  for (const s of switches) expect(s).toEqual({ width: 34, height: 20, hit: true });
});

test("設定で足した関数は紙と保存に入る。取り消し1回で設定の分が戻り、もう1回でグラフが消え、やり直すと開き直しても残る", async ({ page }) => {
  await open(page, note());
  await insertGraph(page);
  const lines = () => page.locator(".editor-canvas .graph-shape path").count(), axes = await lines();
  await panel(page).getByRole("button", { name: "関数を追加" }).click();
  await expect.poll(async () => (await graphs(page))[0]?.props.spec.curves.length).toBe(1);
  await expect.poll(lines).toBeGreaterThan(axes);
  await panel(page).getByRole("button", { name: "閉じる" }).click();
  await expect(panel(page)).toBeHidden();
  await button(page, "取り消す").click();
  await expect.poll(async () => (await graphs(page))[0]?.props.spec.curves.length).toBe(0);
  await button(page, "取り消す").click();
  await expect.poll(async () => (await graphs(page)).length).toBe(0);
  await button(page, "やり直す").click(); await button(page, "やり直す").click();
  await expect.poll(async () => (await graphs(page))[0]?.props.spec.curves.length).toBe(1);
  await reopen(page);
  expect((await graphs(page))[0].props.spec.curves.map(c => c.expr)).toEqual(["sin(x)"]);
});

test("置いたグラフはそのまま動かせ、もう一度押すか「編集」で設定が開く", async ({ page }) => {
  await open(page, note());
  await insertGraph(page);
  await panel(page).getByRole("button", { name: "閉じる" }).click();
  const [{ id }] = await graphs(page), before = await shape(page, id);
  const from: [number, number] = [before.x + before.width / 2 + 20, before.y + before.height / 2 + 20];
  await stylus(page, [from, [from[0] + 20, from[1] + 30], [from[0] + 40, from[1] + 60]]);
  await page.waitForTimeout(500);
  const after = await shape(page, id);
  expect(after.x - before.x).toBeCloseTo(40, 0); expect(after.y - before.y).toBeCloseTo(60, 0);
  await page.locator(".notebook-actions").getByRole("button", { name: "編集", exact: true }).click();
  await expect(panel(page)).toBeVisible();
  await panel(page).getByRole("button", { name: "閉じる" }).click();
  await page.touchscreen.tap(after.x + after.width / 2, after.y + after.height / 2);
  await expect(panel(page)).toBeVisible();
});

test("原点は、パネルのボタンの後にグラフをたたいた所になる", async ({ page }) => {
  await open(page, note());
  await insertGraph(page);
  const [{ id, props: { spec: { viewBox } } }] = await graphs(page), box = await shape(page, id);
  await panel(page).getByRole("button", { name: "原点をクリックで指定" }).click();
  await page.touchscreen.tap(box.x + box.width * .25, box.y + box.height * .75);
  await expect.poll(async () => (await graphs(page))[0].props.spec.viewBox.xMin).not.toBe(viewBox.xMin);
  const next = (await graphs(page))[0].props.spec.viewBox;
  // The origin is now left of the middle and below it.
  expect(Number(next.xMin)).toBeGreaterThan(Number(viewBox.xMin));
  expect(Number(next.yMin)).toBeGreaterThan(Number(viewBox.yMin));
  await expect(panel(page).getByRole("button", { name: "原点をクリックで指定" })).toHaveAttribute("aria-pressed", "false");
});

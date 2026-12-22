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

test("「挿入」の一覧に、パソコンの挿入メニューと同じ名前と順でグラフと3D教材がある", async ({ page }) => {
  await open(page, note());
  await button(page, "挿入").click();
  await expect(page.locator(".notebook-pop[data-menu=insert]").getByRole("button")).toHaveText(["グラフ", "3D教材"]);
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

type Figure = { id: string; type: string; props: { w: number; h: number; previewAssetId?: string; spec: { objects: { id: string }[]; camera: { position: number[] } } } };
const figures = async (page: Page) => (await strokes(page) as Figure[]).filter(s => s.type === "graph3dShape");
const panel3D = (page: Page) => page.getByRole("dialog", { name: "3D教材の設定" });
async function insertGraph3D(page: Page) {
  await button(page, "挿入").click();
  await page.getByRole("button", { name: "3D教材", exact: true }).click();
  await expect(panel3D(page)).toBeVisible();
}
/** One finger on the glass, along a path, as the iPad sends it. */
async function finger(page: Page, path: [number, number][]) {
  await page.evaluate(async list => {
    // A made-up pointer cannot be captured.
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    const target = document.elementFromPoint(list[0][0], list[0][1])!;
    const send = (type: string, [x, y]: number[]) => target.dispatchEvent(new PointerEvent(type,
      { pointerId: 61, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1 }));
    send("pointerdown", list[0]);
    for (const p of list.slice(1)) { send("pointermove", p); await new Promise(r => requestAnimationFrame(r)); }
    send("pointerup", list[list.length - 1]);
  }, path);
  await page.waitForTimeout(200);
}

test("3D教材はパソコンと同じ形と大きさで紙の中央に置かれ、同じ設定が開き、絵が残る", async ({ page }) => {
  await open(page, note());
  const middle = await seen(page);
  await insertGraph3D(page);
  const [figure] = await figures(page);
  expect((await saved(page)).content.map((block: { id: string }) => block.id)).toEqual(["p_a", "p_b"]);
  expect([figure.props.w, figure.props.h]).toEqual([360, 280]);
  expect(figure.props.spec.objects.length).toBeGreaterThan(0);
  const box = await shape(page, figure.id);
  expect(Math.abs(box.x + box.width / 2 - middle.x)).toBeLessThan(40);
  expect(Math.abs(box.y + box.height / 2 - middle.y)).toBeLessThan(40);
  await expect(page.locator(".notebook-selection")).toBeVisible();
  // The live view of the Mac is over the figure while the settings are open.
  await expect(page.getByTestId("notebook-graph3d-live").locator("canvas")).toBeVisible();
  // Its help speaks of fingers; the Mac keeps its words of the mouse.
  await expect(page.getByTestId("notebook-graph3d-live").locator(".graph3d-preview-help")).toHaveText("指1本: 視点を回す · 2本指: 拡大・移動 · 立体をタップ: 操作軸");
  // Its picture is written to the figure, for the paper, the PDF and the Mac.
  await expect.poll(async () => (await figures(page))[0].props.previewAssetId, { timeout: 15_000 }).toBeTruthy();
  // The panel of the Mac, each part as large as a finger needs; a video cannot be saved here yet.
  const small = await panel3D(page).locator("button:visible:not([role=switch])").evaluateAll(list =>
    list.map(b => b.getBoundingClientRect()).filter(r => r.width < 44 || r.height < 44).length);
  expect(small).toBe(0);
  await expect(panel3D(page).getByRole("button", { name: /動画/ })).toHaveCount(0);
  await panel3D(page).getByRole("button", { name: "閉じる" }).first().click();
  await expect(panel3D(page)).toBeHidden();
  await expect(page.getByTestId("notebook-graph3d-live")).toHaveCount(0);
  await reopen(page);
  expect((await figures(page))[0].props.previewAssetId).toBeTruthy();
});

test("3D教材は設定を開いている間、指1本で回せ、紙は動かない。取り消し1回で戻る", async ({ page }) => {
  await open(page, note());
  await insertGraph3D(page);
  const live = page.getByTestId("notebook-graph3d-live");
  await expect(live.locator("canvas")).toBeVisible();
  const before = (await figures(page))[0].props.spec.camera.position;
  const box = (await live.boundingBox())!, paper = await page.locator(".editor-canvas .page-canvas").boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await finger(page, [[x - 60, y], [x - 30, y + 10], [x, y + 20], [x + 30, y + 20], [x + 60, y + 20]]);
  await expect.poll(async () => (await figures(page))[0].props.spec.camera.position).not.toEqual(before);
  expect(await page.locator(".editor-canvas .page-canvas").boundingBox()).toEqual(paper);
  expect((await strokes(page)).filter(s => s.type !== "graph3dShape")).toEqual([]);
  await panel3D(page).getByRole("button", { name: "閉じる" }).first().click();
  await button(page, "取り消す").click();
  await expect.poll(async () => (await figures(page))[0]?.props.spec.camera.position).toEqual(before);
});

test("置いた3D教材は、もう一度押すか「編集」で設定が開く", async ({ page }) => {
  await open(page, note());
  await insertGraph3D(page);
  await panel3D(page).getByRole("button", { name: "閉じる" }).first().click();
  await expect(page.getByTestId("notebook-graph3d-live")).toHaveCount(0);
  const [{ id }] = await figures(page), box = await shape(page, id);
  await page.locator(".notebook-actions").getByRole("button", { name: "編集", exact: true }).click();
  await expect(panel3D(page)).toBeVisible();
  await panel3D(page).getByRole("button", { name: "閉じる" }).first().click();
  await expect(page.getByTestId("notebook-graph3d-live")).toHaveCount(0);
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await expect(panel3D(page)).toBeVisible();
});

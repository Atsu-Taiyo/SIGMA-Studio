import { expect, test, type Page } from "@playwright/test";
import { openInApp } from "./fixtures";
import { bodyOf, button, formula, givePen, LONG, named, onScreen, open, reopen, sample, saved, shape, strokes, stylus, text, type At } from "./notebook";
import { press, put } from "./placing";

/**
 * "挿入" at the right of the bar: the parts of the editor of the material, put on the paper as things of their own and
 * edited with the same panel as on the Mac. The steps by which they go there are in `placing.spec.ts`.
 */
const note = () => sample([text("p_a", LONG), text("p_b", LONG)], [], "2.1");
type Kept = { id: string; type: string; x: number; y: number; props: { w: number; h: number; spec: { curves: { expr: string }[]; viewBox: Record<string, string> } } };
const graphs = async (page: Page) => (await strokes(page) as Kept[]).filter(s => s.type === "graph2dShape");
const panel = (page: Page) => page.getByRole("dialog", { name: "グラフの設定" });
/** The area which is pulled for a part, on the paper, and its middle. */
const FROM: At = [240, 340], TO: At = [560, 580], MIDDLE: At = [400, 460];
/** A graph with its origin in the middle. Its settings open from the bar of what is chosen, as in the editor of the material. */
async function insertGraph(page: Page) {
  await put(page, "グラフ", FROM, TO, MIDDLE);
  await page.locator(".notebook-actions").getByRole("button", { name: "グラフの設定", exact: true }).click();
  await expect(panel(page)).toBeVisible();
}
/** What a finger can hardly press or write in (a switch and a tick are pressed around), and pictures which a button squeezes. */
const tooSmall = (page: Page, root: string) => page.locator(root).locator("button:not([role=switch]), input:not([type=checkbox]), [role=combobox], [role=option]").locator("visible=true").evaluateAll(list =>
  list.filter(el => {
    const { width, height } = el.getBoundingClientRect();
    return width < 44 || height < 44 || [...el.querySelectorAll("svg[width]")].some(s => s.getBoundingClientRect().width < Number(s.getAttribute("width")) - .5);
  }).map(el => el.getAttribute("aria-label") ?? el.textContent));
/** The card which a line, a point or a solid of the panel opens beside it. */
const CARD = ".graph-item-actions-menu";
/** It lies on the screen where the area was pulled. */
async function lies(page: Page, id: string) {
  const box = await shape(page, id), [a, b] = await onScreen(page, [FROM, TO]);
  for (const [at, to] of [[box.x, a[0]], [box.y, a[1]], [box.x + box.width, b[0]], [box.y + box.height, b[1]]]) expect(Math.abs(at - to)).toBeLessThan(2);
}

test("「挿入」の一覧に、写真、パソコンの挿入メニューと同じ名前と順の部品、動画がこの順にある", async ({ page }) => {
  await open(page, note());
  await button(page, "挿入").click();
  await expect(page.locator(".notebook-pop[data-menu=insert]").getByRole("button")).toHaveText(["写真から選ぶ", "写真を撮る", "書類をスキャン", "数式", "化学反応式", "グラフ", "3D教材", "実験装置", "構造式", "表", "増減表", "図形", "素材", "動画"]);
  await page.keyboard.press("Escape");
});

test("グラフは引いた範囲に、本文に入れずに置かれ、選んだままパソコンと同じ設定を開ける", async ({ page }) => {
  await open(page, note());
  await insertGraph(page);
  const [graph] = await graphs(page);
  // A thing of its own on the paper: the text has the same two paragraphs as before.
  expect(bodyOf(await saved(page)).map((block: { id: string }) => block.id)).toEqual(["p_a", "p_b"]);
  expect(graph.props.spec.curves).toEqual([]);
  await lies(page, graph.id);
  await expect(page.locator(".notebook-selection")).toBeVisible();
  // The parts of the panel of the Mac, each as large as a finger needs.
  expect(await tooSmall(page, "[data-graph-settings-panel]")).toEqual([]);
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
  await panel(page).getByRole("button", { name: "点を追加" }).tap();
  await panel(page).getByRole("button", { name: "点 1 の操作" }).tap();
  await expect(page.locator(CARD)).toBeVisible();
  await expect.poll(() => tooSmall(page, CARD)).toEqual([]);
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

test("置いたグラフはそのまま動かせ、もう一度押すか「グラフの設定」で設定が開く", async ({ page }) => {
  await open(page, note());
  await insertGraph(page);
  await panel(page).getByRole("button", { name: "閉じる" }).click();
  const [{ id }] = await graphs(page), before = await shape(page, id);
  const from: [number, number] = [before.x + before.width / 2 + 20, before.y + before.height / 2 + 20];
  await stylus(page, [from, [from[0] + 20, from[1] + 30], [from[0] + 40, from[1] + 60]]);
  await page.waitForTimeout(500);
  const after = await shape(page, id);
  expect(after.x - before.x).toBeCloseTo(40, 0); expect(after.y - before.y).toBeCloseTo(60, 0);
  await page.locator(".notebook-actions").getByRole("button", { name: "グラフの設定", exact: true }).click();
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
  await put(page, "3D教材", FROM, TO);
  await expect(panel3D(page)).toBeVisible();
}
/** One finger on the glass, along a path, as the iPad sends it. */
async function finger(page: Page, path: [number, number][]) {
  await givePen(page);
  await page.evaluate(async list => {
    const target = document.elementFromPoint(list[0][0], list[0][1])!;
    const send = (type: string, [x, y]: number[]) => target.dispatchEvent(new PointerEvent(type,
      { pointerId: 61, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1 }));
    send("pointerdown", list[0]);
    for (const p of list.slice(1)) { send("pointermove", p); await new Promise(r => requestAnimationFrame(r)); }
    send("pointerup", list[list.length - 1]);
  }, path);
  await page.waitForTimeout(200);
}

test("3D教材は引いた範囲にパソコンと同じ形で置かれ、同じ設定が開き、絵が残る", async ({ page }) => {
  await open(page, note());
  await insertGraph3D(page);
  const [figure] = await figures(page);
  expect(bodyOf(await saved(page)).map((block: { id: string }) => block.id)).toEqual(["p_a", "p_b"]);
  expect(figure.props.spec.objects.length).toBeGreaterThan(0);
  await lies(page, figure.id);
  await expect(page.locator(".notebook-selection")).toBeVisible();
  // The live view of the Mac is over the figure while the settings are open.
  await expect(page.getByTestId("notebook-graph3d-live").locator("canvas")).toBeVisible();
  // Its help speaks of fingers; the Mac keeps its words of the mouse.
  await expect(page.getByTestId("notebook-graph3d-live").locator(".graph3d-preview-help")).toHaveText("指1本: 視点を回す · 2本指: 拡大・移動 · 立体をタップ: 操作軸");
  // Its picture is written to the figure, for the paper, the PDF and the Mac.
  await expect.poll(async () => (await figures(page))[0].props.previewAssetId, { timeout: 15_000 }).toBeTruthy();
  // The panel of the Mac, each part as large as a finger needs; a video cannot be saved here yet.
  expect(await tooSmall(page, "[data-graph-settings-panel]")).toEqual([]);
  await expect(panel3D(page).getByRole("button", { name: /動画/ })).toHaveCount(0);
  // A solid opens the rest of its settings beside it, and a choice there a list.
  await panel3D(page).locator(".graph-curve-editor", { hasText: "平面" }).first().tap();
  await expect(page.locator(CARD)).toBeVisible();
  await expect.poll(() => tooSmall(page, CARD)).toEqual([]);
  await page.locator(CARD).getByRole("combobox").first().tap();
  await expect.poll(() => tooSmall(page, "[role=listbox]")).toEqual([]);
  await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
  await expect(page.locator(CARD)).toHaveCount(0);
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
  expect((await strokes(page)).filter((s: { type: string }) => s.type !== "graph3dShape")).toEqual([]);
  await panel3D(page).getByRole("button", { name: "閉じる" }).first().click();
  await button(page, "取り消す").click();
  await expect.poll(async () => (await figures(page))[0]?.props.spec.camera.position).toEqual(before);
});

test("置いた3D教材は、もう一度押すか「3D教材の設定」で設定が開く", async ({ page }) => {
  await open(page, note());
  await insertGraph3D(page);
  await panel3D(page).getByRole("button", { name: "閉じる" }).first().click();
  await expect(page.getByTestId("notebook-graph3d-live")).toHaveCount(0);
  const [{ id }] = await figures(page), box = await shape(page, id);
  await page.locator(".notebook-actions").getByRole("button", { name: "3D教材の設定…", exact: true }).click();
  await expect(panel3D(page)).toBeVisible();
  await panel3D(page).getByRole("button", { name: "閉じる" }).first().click();
  await expect(page.getByTestId("notebook-graph3d-live")).toHaveCount(0);
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await expect(panel3D(page)).toBeVisible();
});

const live = (page: Page) => page.locator(".notebook-shape-editor");
const finish = (page: Page) => page.locator(".overlay-table-floating-toolbar").getByRole("button", { name: "閉じる" }).tap();
async function insertPart(page: Page, name: string) {
  await button(page, "挿入").tap();
  await page.locator(".notebook-pop[data-menu=insert]").getByRole("button", { name, exact: true }).tap();
}
async function cellMenu(page: Page, name: string) {
  await button(page, "行と列の操作").tap();
  await page.getByRole("menuitem", { name, exact: true }).tap();
}

test("表を押した所に置き、セルに書き、行と列を増減し、開き直しても残る", async ({ page }) => {
  await open(page, note());
  await insertPart(page, "表");
  await press(page, FROM);
  const cells = live(page).locator("td");
  await expect(cells).toHaveCount(4);
  const box = (await live(page).boundingBox())!, [corner] = await onScreen(page, [FROM]);
  expect(Math.hypot(box.x - corner[0], box.y - corner[1])).toBeLessThan(2);
  await cells.last().tap();
  await expect(cells.last().locator("[contenteditable=true]")).toBeFocused();
  await page.keyboard.insertText("極大");
  await expect(cells.last()).toContainText("極大");
  await cellMenu(page, "下に行を追加");
  await expect(cells).toHaveCount(6);
  await cells.first().tap();
  await cellMenu(page, "右に列を追加");
  await expect(cells).toHaveCount(9);
  await cells.first().tap();
  await cellMenu(page, "選択範囲の行を削除");
  await expect(cells).toHaveCount(6);
  await cells.first().tap();
  await cellMenu(page, "選択範囲の列を削除");
  await expect(cells).toHaveCount(4);
  await finish(page);
  await expect(live(page)).toHaveCount(0);
  // In the middle: around the corners a finger takes hold of the grips.
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await expect(cells.nth(1)).toContainText("極大");
  await cells.nth(1).tap();
  await finish(page);
  // Merely reopening and focusing a cell does not record another change.
  await button(page, "取り消す").tap();
  await expect(page.locator(".editor-canvas td")).toHaveCount(4);
  await expect(page.locator(".editor-canvas td").nth(1)).toHaveText("");
  await button(page, "やり直す").tap();
  await reopen(page);
  await expect(page.locator(".editor-canvas td").nth(1)).toContainText("極大");
  expect(bodyOf(await saved(page)).map((b: { id: string }) => b.id)).toEqual(["p_a", "p_b"]);
});

test("増減表の数式と空欄は編集でき、ペンで触っても線にならない", async ({ page }) => {
  await open(page, note());
  await insertPart(page, "増減表");
  await press(page, FROM);
  const cells = live(page).locator("td");
  await expect(cells).toHaveCount(12);
  const label = cells.nth(4);
  await expect.poll(() => label.evaluate(td => {
    const formula = td.querySelector(".ML__latex");
    if (!formula) return false;
    const rect = formula.getBoundingClientRect(), cell = td.getBoundingClientRect();
    return rect.width > 0 && rect.left >= cell.left && rect.right <= cell.right;
  })).toBe(true);
  const box = (await cells.nth(1).boundingBox())!;
  await stylus(page, [[box.x + 12, box.y + 15], [box.x + 24, box.y + 16]]);
  await cells.nth(1).tap();
  await expect(cells.nth(1).locator("[contenteditable=true]")).toBeFocused();
  await page.keyboard.insertText("区間");
  await cells.nth(2).tap();
  await cells.nth(2).locator(".inline-math-node").tap();
  await expect(live(page).locator("math-field, textarea.inline-math-tex-field")).toBeFocused();
  await page.keyboard.press("End");
  await formula(page, "+1", "a+1");
  await finish(page);
  await reopen(page);
  const parts = await strokes(page);
  expect(parts).toHaveLength(1);
  expect(parts[0].props.table.cells[2].content[0].children[0].tex).toBe("a+1");
  await expect(page.locator(".editor-canvas td").nth(1)).toContainText("区間");
});

test("数式の箱には段落のつまみが出ず、閉じた後は文字の選択が外れてすべての選択操作を押せる", async ({ page }) => {
  await open(page, sample([text("p_a", "増減表の読み方")], [], "2.1"));
  await insertPart(page, "数式");
  const field = live(page).locator("math-field, textarea.inline-math-tex-field");
  await expect(field).toBeFocused();
  await formula(page, "y=2x+1");
  await expect.soft(live(page).getByTestId("overlay-text-space-handle")).toBeHidden();
  await expect(live(page).locator(".inline-math-node.editing")).toHaveCSS("outline-style", "none");
  await finish(page);
  const bar = page.locator(".notebook-action-row"), actions = bar.getByRole("button");
  // A formula lies in a box for letters: its tools are those of such a box.
  await expect.poll(async () => (await named(bar)).map(name => name.replace("!", ""))).toEqual(["SIGMA AI に質問", "編集",
    "選択範囲を太字に", "選択範囲を斜体に", "選択範囲に下線", "選択範囲を枠で囲む", "囲み文字の種類と上下余白 0px", "文字色", "文字背景色", "フォント: M PLUS 1p", "フォントサイズを小さく", "フォントサイズ", "フォントサイズを大きく",
    "枠線", "内部塗りつぶし", "線種（現在: 実線）", "線幅（現在: 細）", "コメントを追加", "書式", "複製", "削除", "その他"]);
  expect(await page.evaluate(() => window.getSelection()?.rangeCount)).toBe(0);
  await expect(page.locator(".editor-canvas .inline-math-node.text-selected")).toHaveCount(0);
  await expect(page.locator(".selection-action-popover:not(.notebook-actions)")).toBeHidden();
  for (const action of await actions.all()) await action.tap({ trial: true });
  await bar.getByRole("button", { name: "編集", exact: true }).tap();
  await expect(field).toBeFocused();
});

test("数式とグラフの式の欄に入るとアプリに知らせ、ほかの欄に移ると取り消す", async ({ page }) => {
  await openInApp(page, note());
  const told = () => page.evaluate(() => window.tablet.sent.filter(message => message.action === "field").map(message => message.formula));
  await insertPart(page, "数式");
  await expect.poll(told).toContain(true);
  expect((await told()).at(-1)).toBe(true);
  await formula(page, "x");
  await finish(page);
  await insertGraph(page);
  await panel(page).getByRole("button", { name: "関数を追加" }).click();
  await panel(page).getByLabel("関数 1 の式").first().click();
  await expect(panel(page).locator("math-field")).toBeFocused();
  await expect.poll(async () => (await told()).at(-1)).toBe(true);
  // The range of the graph is written with numbers, in a field like any other.
  await panel(page).getByRole("textbox").or(panel(page).getByRole("spinbutton")).last().click();
  await expect.poll(async () => (await told()).at(-1)).toBe(false);
});

test("数式は本文に入らず、文字の箱に保存される", async ({ page }) => {
  await open(page, note());
  await insertPart(page, "数式");
  const field = live(page).locator("math-field, textarea.inline-math-tex-field");
  await expect(field).toBeFocused();
  await formula(page, "x+2");
  await expect(page.locator(".selection-action-popover:not(.notebook-actions)")).not.toBeVisible();
  await finish(page);
  await reopen(page);
  const [box] = await strokes(page);
  expect(box.type).toBe("text");
  expect(box.props.blocks[0].children).toMatchObject([{ type: "mathInline", tex: "x+2" }]);
  expect(bodyOf(await saved(page)).map((b: { id: string }) => b.id)).toEqual(["p_a", "p_b"]);
});

for (const [how, leave] of [
  ["指で紙に触れて", (page: Page) => page.touchscreen.tap(400, 230)],
  ["別の道具を選んで", (page: Page) => button(page, "消しゴム").tap()],
] as const) test(`打ちかけの数式は、${how}離れても残る`, async ({ page }) => {
  await open(page, note());
  await insertPart(page, "数式");
  await expect(live(page).locator("math-field, textarea.inline-math-tex-field")).toBeFocused();
  await formula(page, "x+2");
  await page.waitForTimeout(100);
  await leave(page);
  await expect(live(page)).toHaveCount(0);
  const tex = async () => (await strokes(page))[0]?.props.blocks[0].children[0]?.tex;
  await expect.poll(tex).toBe("x+2");
  await reopen(page);
  expect(await tex()).toBe("x+2");
});

test("描き直しが遅い iPad でも、「数式」を選ぶとそのまま数式の欄に打てる", async ({ page }) => {
  await open(page, note());
  // The editor of the box takes the focus once more in a later frame. The formula has to come after it.
  await page.evaluate(() => {
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = run => frame(() => window.setTimeout(() => run(performance.now()), 250));
  });
  await insertPart(page, "数式");
  const field = live(page).locator("math-field, textarea.inline-math-tex-field");
  await expect(field).toBeFocused();
  await page.waitForTimeout(900);
  await expect(field).toBeFocused();
});

test("横向きでキーボードが出ても、グラフの式の欄は縮んだ設定の中に見えている", async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 810 });
  await open(page, note());
  await insertGraph(page);
  await panel(page).getByRole("button", { name: "関数を追加" }).tap();
  const field = panel(page).getByLabel("関数 1 の式").first();
  await field.tap();
  await expect(panel(page).locator("math-field")).toBeFocused();
  await page.evaluate(() => {
    Object.defineProperty(visualViewport!, "height", { value: 390, configurable: true });
    visualViewport!.dispatchEvent(new Event("resize"));
  });
  await expect.poll(async () => { const box = (await panel(page).boundingBox())!; return box.y + box.height; }).toBeLessThanOrEqual(390);
  await expect.poll(async () => {
    const [box, own] = [(await panel(page).boundingBox())!, (await field.boundingBox())!];
    // The frame around the field is 44pt high.
    return own.y - 12 >= box.y && own.y + own.height + 12 <= box.y + box.height;
  }).toBe(true);
});

test("拡大した紙でセルがずれず、キーボードの上で変換を続けられる", async ({ page }) => {
  await open(page, note());
  await insertPart(page, "表");
  await press(page, FROM);
  const cell = live(page).locator("td").last();
  await cell.tap();
  const editor = cell.locator("[contenteditable=true]");
  await expect(editor).toBeFocused();
  const [{ id }] = await strokes(page);
  const before = await shape(page, id);
  await editor.dispatchEvent("compositionstart", { data: "" });
  await page.keyboard.insertText("へんかん");
  await editor.dispatchEvent("keydown", { key: "ArrowUp", isComposing: true });
  for (const phase of ["began", "changed", "ended"]) {
    await page.evaluate(phase => window.dispatchEvent(new CustomEvent("sigma-pinch", {
      detail: { phase, scale: phase === "began" ? 1 : 1.6, x: 420, y: 480 },
    })), phase);
  }
  await expect.poll(async () => (await shape(page, id)).width / before.width).toBeCloseTo(1.6, 1);
  // WebKit in the test has no software keyboard. Shorten only the visible viewport as the keyboard does.
  await page.evaluate(() => {
    Object.defineProperty(visualViewport!, "height", { value: 380, configurable: true });
    visualViewport!.dispatchEvent(new Event("resize"));
  });
  await expect.poll(async () => (await cell.evaluate(el => el.getBoundingClientRect().bottom))).toBeLessThan(380);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText("へんかん");
  // The paper still grows for a moment: both are looked at in the same one.
  const apart = await live(page).evaluate((layer, id) => {
    const paper = document.querySelector(`.editor-canvas .page-canvas [data-overlay-shape-id="${id}"]`)!.getBoundingClientRect(), edit = layer.getBoundingClientRect();
    return [edit.x - paper.x, edit.y - paper.y, edit.width - paper.width].map(Math.abs);
  }, id);
  expect(Math.max(...apart)).toBeLessThan(.5);
  await editor.selectText();
  await page.keyboard.insertText("変換");
  await editor.dispatchEvent("compositionend", { data: "変換" });
  await finish(page);
  await button(page, "取り消す").tap();
  await expect(page.locator(".editor-canvas td").last()).toHaveText("");
  await button(page, "やり直す").tap();
  await reopen(page);
  await expect(page.locator(".editor-canvas td").last()).toHaveText("変換");
});

test("挿入の図形から図形の一覧を開ける", async ({ page }) => {
  await open(page, note());
  await insertPart(page, "図形");
  await expect(button(page, "図形")).toHaveAttribute("aria-pressed", "true");
  const rest = button(page, "ほかの図形"), list = page.getByRole("menu", { name: "ほかの図形" }), take = (name: string) => list.getByRole("menuitem", { name, exact: true }).tap();
  await take("折れ線");
  // One is enough: the list goes, and its button shows which one was taken.
  await expect(list).toHaveCount(0);
  await expect(rest).toHaveAttribute("aria-pressed", "true"); await expect(rest).toHaveAttribute("title", "折れ線");
  // Its button closes it as well, and so does another one, which opens what is its own.
  await rest.tap(); await expect(list.locator("[data-current]")).toHaveAccessibleName("折れ線");
  await rest.tap(); await expect(list).toHaveCount(0);
  await rest.tap(); await expect(list).toBeVisible();
  await button(page, "挿入").tap(); await expect(list).toHaveCount(0);
  // While the settings of the tool are folded away the list opens from the tool.
  await page.locator(".notebook-pop[data-menu=insert]").getByRole("button", { name: "数式", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await button(page, "書く").tap(); await button(page, "設定を閉じる").tap(); await expect(rest).toHaveCount(0);
  await insertPart(page, "図形");
  const [tool, below] = [(await button(page, "図形").boundingBox())!, (await list.boundingBox())!];
  expect(below.y).toBeGreaterThanOrEqual(tool.y + tool.height); expect(below.y).toBeLessThan(tool.y + tool.height + 16);
  await take("円弧"); await expect(list).toHaveCount(0);
  await button(page, "設定を開く").tap();
  await expect(rest).toHaveAttribute("title", "円弧");
});

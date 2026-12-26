import { expect, test, type Page } from "@playwright/test";
import { compare, drawn, handwriting, play, quantiles } from "./handwriting";
import { filledNote, inkInApp, openInApp } from "./fixtures";
import { bodyOf, button, givePen, glyph, line, listPlaces, LONG, open, pencil, reopen, sample, saved, shapesOf, sheetsOf, slowPage, stylus, text } from "./notebook";

const LANDSCAPE = { width: 1194, height: 834 }, PORTRAIT = { width: 834, height: 1194 };

function pages(count: number, strokes: number) {
  const doc = filledNote(count, strokes);
  // A sheet pin stores a local offset, whereas the shape's fallback y is in the whole note.
  for (const s of doc.pageLayout.overlay.overlaySnapshot.shapes) s.props.ink.pin.dy = s.y % 1147;
  return doc;
}
function written(count: number, strokes: number) {
  const doc = pages(count, strokes);
  doc.content = doc.content.map((block, i) => ({ ...block, ...text("p_" + i, "紙" + (i + 1) + "の文章") }));
  return doc;
}
/** The pictures of the list leave out the names of what is on the paper: a figure is found there as a drawing which is not ink. */
const FIGURE = ".notebook-page-marks .overlay-vector-svg:not([data-ink-brush], [data-ink-brush] *)";
/** The list of pages beside the paper. The button which opens it has the same name. */
const side = (page: Page) => page.getByRole("complementary", { name: "ページ一覧" });
const cell = (page: Page, number: number) => button(page, number + " ページ");
const count = (page: Page) => page.locator(".notebook-count");
const boxOf = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;
/** The paper comes to its new size once, a moment after the list has opened or closed. */
async function settled(page: Page) {
  await expect.poll(() => page.locator(".page-stack").evaluate(el => el.style.transform + el.getAnimations().length)).toBe("0");
  await page.waitForTimeout(80);
}
async function show(page: Page) {
  if (!await side(page).count()) await button(page, "ページ一覧").click();
  await expect.poll(() => side(page).evaluate(el => el.getAnimations().length)).toBe(0);
}
async function hide(page: Page) {
  await button(page, "ページ一覧").click();
  await expect(side(page)).toHaveCount(0);
}
async function select(page: Page, number: number) {
  await show(page);
  await button(page, "選ぶ").click();
  await cell(page, number).click();
}
async function fromMenu(page: Page, number: number, name: string) {
  await show(page);
  await cell(page, number).click({ button: "right" });
  await page.getByRole("menuitem", { name, exact: true }).click();
}
const undo = (page: Page) => button(page, "取り消す").click();
/** Holds a page of the list until it is lifted, and brings it over another one, `at` this part of its width. It is not let go yet. */
async function carry(page: Page, from: number, to: number, at: number) {
  // The list may have gone on under the page pulled before.
  await cell(page, from).scrollIntoViewIfNeeded();
  const [a, b] = await listPlaces(page, from, to);
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await expect(page.locator(".notebook-lift")).toBeVisible();
  await page.mouse.move(b.x + b.width * at, b.y + b.height / 2, { steps: 6 });
}
const order = async (page: Page) => bodyOf(await saved(page)).map(block => block.id).join(" ");
const orderBack = (page: Page) => button(page, "ページの順番を戻す");
/** What the app says while two fingers pinch: the phase, the scale, and how far from the left they are. */
const pinch = (page: Page, steps: ["began" | "changed" | "ended", number, number][]) => page.evaluate(steps => {
  for (const [phase, scale, x] of steps) window.dispatchEvent(new CustomEvent("sigma-pinch", { detail: { phase, scale, x, y: 500 } }));
}, steps);

test("紙の左に2列で開き、開いたまま書ける。書いた線は少しして小さい絵に出る。もう一度押すと閉じ、開いているかを覚える", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  await open(page, written(12, 4));
  const paper = await boxOf(page, ".page-canvas");
  await button(page, "ページ一覧").click();
  await settled(page);
  const list = await boxOf(page, ".notebook-side"), room = await boxOf(page, ".editor-canvas"), beside = await boxOf(page, ".page-canvas");
  expect([list.x, list.width]).toEqual([0, 280]);
  // The paper has the rest of the screen for itself, and fills it.
  expect([room.x, room.x + room.width]).toEqual([280, LANDSCAPE.width]);
  expect(beside.x).toBeGreaterThanOrEqual(280);
  expect(beside.width).toBeLessThan(paper.width);
  expect(beside.width).toBeGreaterThan(room.width - 40);
  const [one, two, three] = await Promise.all([1, 2, 3].map(async n => (await cell(page, n).boundingBox())!));
  expect([two.y, three.x]).toEqual([one.y, one.x]);
  expect(two.x).toBeGreaterThan(one.x + one.width);
  expect(three.y).toBeGreaterThanOrEqual(one.y + one.height);
  await expect(cell(page, 1)).toHaveAttribute("aria-current", "page");
  await expect(cell(page, 1)).toContainText("紙1の文章");
  await expect(cell(page, 1).locator("[data-ink-brush]")).toHaveCount(4);

  await stylus(page, line(500, 400, 700, 460));
  await stylus(page, line(500, 480, 700, 520));
  await expect(cell(page, 1).locator("[data-ink-brush]")).toHaveCount(6);
  await expect(side(page)).toBeVisible();
  expect(shapesOf(await saved(page))).toHaveLength(50);

  await reopen(page);
  await expect(side(page)).toBeVisible();
  await expect(cell(page, 1).locator("[data-ink-brush]")).toHaveCount(6);
  expect(await boxOf(page, ".page-canvas")).toEqual(beside);
  await button(page, "ページ一覧").click();
  await expect(side(page)).toHaveCount(0);
  await settled(page);
  expect(await boxOf(page, ".page-canvas")).toEqual(paper);
  await reopen(page);
  await expect(side(page)).toHaveCount(0);
});

test("紙を動かすと一覧が追いかけ、押すとそのページへ移る。手で動かした一覧は、紙のページが変わるまでそのまま", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  await open(page, written(40, 2));
  await show(page);
  await page.locator(".editor-canvas").evaluate(el => { el.scrollTop = el.scrollHeight * 30.4 / 40; });
  await expect(count(page)).toHaveText("31 / 40");
  await expect(cell(page, 31)).toHaveAttribute("aria-current", "page");
  await expect(cell(page, 31)).toBeInViewport({ ratio: .95 });
  await expect(cell(page, 31)).toContainText("紙31の文章");
  const list = page.locator(".notebook-thumbs");
  const layers = () => page.locator(".editor-canvas .page-stack").evaluate(stack =>
    [stack, stack.querySelector(".page-flow")!].map(el => getComputedStyle(el).willChange));
  await expect.poll(layers).not.toEqual(["transform", "transform"]);
  const rest = await layers();
  const moving = await list.evaluate(el => new Promise<string[]>(resolve => {
    el.addEventListener("scroll", () => {
      const stack = document.querySelector(".editor-canvas .page-stack")!;
      resolve([stack, stack.querySelector(".page-flow")!].map(node => getComputedStyle(node).willChange));
    }, { once: true });
    el.scrollTop = 0;
  }));
  expect(moving).toEqual(["transform", "transform"]);
  await page.waitForTimeout(700);
  expect(await layers()).toEqual(rest);
  expect(await list.evaluate(el => el.scrollTop)).toBe(0);
  await cell(page, 3).click();
  await expect(count(page)).toHaveText("3 / 40");
  await expect(cell(page, 3)).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".notebook-thumbs [aria-current]")).toHaveCount(1);
  await expect(side(page)).toBeVisible();
  // Opened anew, it begins at the page which is seen.
  await hide(page);
  await page.locator(".editor-canvas").evaluate(el => { el.scrollTop = el.scrollHeight * 24.4 / 40; });
  await expect(count(page)).toHaveText("25 / 40");
  await show(page);
  await expect(cell(page, 25)).toBeInViewport({ ratio: .95 });
  await expect(cell(page, 25).locator("[data-ink-brush]")).toHaveCount(2);
  // Only what is near is drawn.
  expect(await page.locator(".notebook-thumb-page").count()).toBeLessThan(30);
});

test("一覧を開閉する途中で字体が載っても、後ろのページの本文が紙からずれない", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  await open(page, written(40, 2));
  const positions = () => page.locator(".page-flow").evaluate(flow => {
    const paper = flow.getBoundingClientRect(), scale = paper.width / parseFloat(getComputedStyle(flow).width);
    return Array.from({ length: 40 }, (_, i) =>
      (flow.querySelector(`[data-sigma-doc-id=p_${i}]`)!.getBoundingClientRect().top - paper.top) / scale);
  });
  const before = await positions();
  for (const open of [true, false]) {
    await page.evaluate(async () => {
      document.querySelector<HTMLElement>(".notebook-count")!.click();
      const [glide] = document.querySelector(".page-stack")!.getAnimations();
      await glide.ready;
      document.fonts.dispatchEvent(new Event("loadingdone"));
    });
    await settled(page);
    const after = await positions();
    for (const [i, top] of after.entries()) {
      expect(Math.abs(top - before[i]), `${open ? "開" : "閉"}・${i + 1}ページ`).toBeLessThan(1);
    }
  }
});

test("縦向きは紙を縮めずに上に重なり、外を押すと閉じる。ペンで押せば、その線も書ける", async ({ page }) => {
  await page.setViewportSize(PORTRAIT);
  await open(page, written(6, 0));
  const paper = await boxOf(page, ".page-canvas");
  await show(page);
  await settled(page);
  expect(await boxOf(page, ".page-canvas")).toEqual(paper);
  await cell(page, 2).click();
  await expect(count(page)).toHaveText("2 / 6");
  await expect(side(page)).toBeVisible();
  await page.touchscreen.tap(600, 700);
  await expect(side(page)).toHaveCount(0);
  // Fingers which pinch the list do not pinch the paper under it, also when they slide off it.
  await show(page);
  await pinch(page, [["began", 1, 120], ["changed", 1.6, 120], ["changed", 1.8, 500], ["ended", 1.8, 500]]);
  await settled(page);
  expect((await boxOf(page, ".page-canvas")).width).toBe(paper.width);
  await stylus(page, line(400, 500, 600, 560));
  await expect(side(page)).toHaveCount(0);
  await expect.poll(async () => shapesOf(await saved(page)).length).toBe(1);
  // Beside the paper it is open or closed by itself: the list over the page does not come back when the iPad is turned.
  await page.setViewportSize(LANDSCAPE);
  await show(page);
  await page.setViewportSize(PORTRAIT);
  await expect(side(page)).toHaveCount(0);
  await page.setViewportSize(LANDSCAPE);
  await expect(side(page)).toBeVisible();
});

test("重なった一覧の外を指で押すと閉じるだけで、下の文字の編集は始まらない", async ({ page }) => {
  await page.setViewportSize(PORTRAIT);
  await open(page, sample([text("p_a", LONG)], [], "2.1"));
  await show(page);
  const at = await glyph(page, "有界性"), editing = () => page.evaluate(() => !!document.activeElement?.closest(".ProseMirror"));
  expect(at.x).toBeGreaterThan(280);
  const tap = () => page.touchscreen.tap(at.x + at.width - 1, at.y + at.height / 2);
  await tap();
  await expect(side(page)).toHaveCount(0);
  await page.waitForTimeout(600);
  expect(await editing()).toBe(false);
  await tap();
  await expect.poll(editing).toBe(true);
});

test("Split View の細い幅では「…」から開き、ページを選ぶとそこへ移って閉じる", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await open(page, written(8, 1));
  const toggle = async () => { await button(page, "その他").click(); await button(page, "ページ一覧").click(); };
  await toggle();
  const list = await boxOf(page, ".notebook-side");
  // The paper is still seen beside it, where a press closes the list.
  expect(list.x + list.width).toBeLessThanOrEqual(375 - 44);
  expect(await page.locator(".notebook-thumbs").evaluate(el => [el.scrollWidth - el.clientWidth, getComputedStyle(el).gridTemplateColumns.split(" ").length])).toEqual([0, 2]);
  await cell(page, 5).click({ button: "right" });
  const menu = (await page.getByRole("menu").boundingBox())!;
  expect(menu.x).toBeGreaterThanOrEqual(0);
  expect(menu.x + menu.width).toBeLessThanOrEqual(375);
  await page.getByRole("menuitem", { name: "選ぶ", exact: true }).click();
  await expect(page.getByText("1枚選択中")).toBeVisible();
  for (const label of ["複製", "用紙", "削除"]) expect((await button(page, label).boundingBox())!.width).toBeGreaterThanOrEqual(44);
  await button(page, "選択解除").click();
  await cell(page, 5).click();
  await expect(side(page)).toHaveCount(0);
  await toggle();
  await expect(cell(page, 5)).toHaveAttribute("aria-current", "page");
  await page.touchscreen.tap(360, 500);
  await expect(side(page)).toHaveCount(0);
});

test("視差効果を減らす設定では、一覧も紙も動かさずに切り替える", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(LANDSCAPE);
  await open(page, written(3, 1));
  const animations = () => page.evaluate(() => {
    document.querySelector<HTMLElement>(".notebook-count")!.click();
    return [".notebook-side", ".page-stack"].map(selector => document.querySelector(selector)!.getAnimations().length);
  });
  expect(await animations()).toEqual([0, 0]);
  await expect(side(page)).toBeVisible();
  await settled(page);
  expect(await animations()).toEqual([0, 0]);
  await expect(side(page)).toHaveCount(0);
});

test("拡大した紙は、一覧を開いて閉じても見ている所に留まる", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  await open(page, written(4, 4));
  await pinch(page, [["began", 1, 700], ["changed", 1.8, 700], ["ended", 1.8, 700]]);
  await settled(page);
  const seen = () => boxOf(page, "[data-overlay-shape-id=stroke_fixture_1]"), before = await seen();
  await show(page);
  await settled(page);
  const beside = await seen();
  expect(beside.width).toBeCloseTo(before.width, 0);
  expect(Math.abs(beside.x - before.x)).toBeLessThan(1.5);
  expect(Math.abs(beside.y - before.y)).toBeLessThan(1.5);
  await button(page, "ページ一覧").click();
  await settled(page);
  expect(Math.abs((await seen()).x - before.x)).toBeLessThan(1.5);
});

test("開いたままの「書式」は、一覧が紙を動かしても、つまんで大きさが変わっても、選んだ図形を覆わない", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  await open(page, sample([text("p_a", "文章")], [{ id: "box", type: "geo", x: 80, y: 240,
    props: { geo: "rectangle", w: 180, h: 160, fill: "none", color: "#2563eb", labelColor: "#2563eb", dash: "solid", size: "m" } }], "2.1"));
  await button(page, "なげなわ").click();
  const figure = () => boxOf(page, '.editor-canvas [data-overlay-shape-id="box"]'), at = await figure();
  await page.touchscreen.tap(at.x + 2, at.y + at.height / 2);
  await page.locator(".notebook-actions").getByRole("button", { name: "書式", exact: true }).tap();
  const free = () => expect.poll(async () => {
    const a = await figure(), b = (await page.getByRole("dialog", { name: "書式" }).boundingBox())!;
    return a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
  }).toBe(true);
  await free();
  await show(page);
  await settled(page);
  expect((await figure()).x).toBeGreaterThan(at.x + 100);
  await free();
  await hide(page);
  await settled(page);
  await free();
  await pinch(page, [["began", 1, 300], ["changed", .8, 300], ["changed", .6, 300], ["ended", .6, 300]]);
  await settled(page);
  expect((await figure()).width).toBeLessThan(at.width * .7);
  await free();
});

test("区間のない教材は、続くページを全部まとめて1枚の紙として扱う", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  await open(page, sample(Array.from({ length: 32 }, (_, i) => text("p_"+i, LONG.repeat(2)))));
  await show(page);
  await cell(page, 2).click();
  await expect(count(page)).toHaveText(/^2 /);
  const all = await page.locator("[data-index]").count(), before = await order(page);
  await cell(page, 2).click({ button: "right" });
  await expect(page.getByRole("menu", { name: `1〜${all} ページ` })).toBeVisible();
  // To delete it would delete the whole note. That is done at home.
  await expect(page.getByRole("menuitem", { name: "削除", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "選ぶ", exact: true }).click();
  await expect(page.getByText(all + "枚選択中")).toBeVisible();
  await expect(button(page, "複製")).toBeEnabled();
  await expect(button(page, "削除")).toHaveCount(0);
  await expect(page.locator("[data-index][aria-pressed=true]")).toHaveCount(all);
  // There is no other place for it.
  await carry(page, 2, 1, .1);
  await expect(page.locator(".notebook-lift")).toHaveAttribute("data-count", String(all));
  await expect(page.locator("[data-destination]")).toHaveCount(0);
  await page.mouse.up();
  expect(await order(page)).toBe(before);
});

function illustrated() {
  const doc = pages(6, 2);
  doc.content = doc.content.map((block, i) => ({ ...block, ...text("p_"+i, (i+1) + "　" + LONG.repeat(i+1)) }));
  const snapshot = doc.pageLayout.overlay.overlaySnapshot;
  const figure = { type:"geo", id:"figure", x:150, y:300, stackLayer:"foreground", anchor:{ type:"page" }, locked:true,
    props:{ geo:"rectangle", w:240, h:140, color:"#1e263b", fill:"none", labelColor:"black", dash:"solid", size:"m" } };
  Object.assign(snapshot.shapes[1].props.ink, { pin:{ type:"figure", shapeId:"figure", rx:.5, ry:.5 } });
  return { ...doc, pageLayout: { ...doc.pageLayout, background:"lines", overlay:{ overlaySnapshot:{
    ...snapshot, shapes:[figure,...snapshot.shapes],
  } } } };
}

test("長押しで1枚目を4枚目へ移動し、図と線が同じ紙に残る。取り消しは1回", async ({ page }) => {
  await open(page, illustrated());
  await show(page);
  const first = cell(page, 1), last = cell(page, 4), figure = (on: typeof first) => on.locator(FIGURE);
  await expect(figure(first)).toHaveCount(1);
  const a = (await first.boundingBox())!, b = (await last.boundingBox())!;
  await page.mouse.move(a.x + a.width*.82, a.y + a.height/2);
  await page.mouse.down();
  await expect(page.locator(".notebook-lift")).toBeVisible();
  await page.mouse.move(b.x + b.width*.58, b.y + b.height*.7, { steps:8 });
  await expect(last).toHaveAttribute("data-destination","after");
  await page.mouse.up();
  const order = async () => bodyOf(await saved(page)).map(b => b.id);
  await expect.poll(order).toEqual(["p_1","p_2","p_3","p_0","p_4","p_5"]);
  await expect(side(page)).toBeVisible();
  await expect(first).toContainText("2　数列");
  await expect(figure(first)).toHaveCount(0);
  await expect(last).toContainText("1　数列");
  await expect(figure(last)).toHaveCount(1);
  await expect(last.locator("[data-ink-brush]")).toHaveCount(2);
  await undo(page);
  await expect.poll(order).toEqual(["p_0","p_1","p_2","p_3","p_4","p_5"]);
  await expect(figure(first)).toHaveCount(1);
  await expect(figure(last)).toHaveCount(0);
  await button(page, "やり直す").click();
  await expect(figure(last)).toHaveCount(1);
  await undo(page);
  await expect(figure(first)).toHaveCount(1);
  await reopen(page);
  await show(page);
  await expect(figure(first)).toHaveCount(1);
  await expect(first.locator("[data-ink-brush]")).toHaveCount(2);
});

// The text which comes first is drawn by an editor of its own. After its sheet was moved there, the paper
// waited for that editor for good, and no page which was added later appeared.
test("先頭の紙を入れ替えた後も、追加と複製で紙が増え、線は元の紙に残る", async ({ page }) => {
  const doc = pages(2, 1);
  doc.pageLayout.overlay.overlaySnapshot.shapes.pop();
  await open(page, doc);
  const ink = async () => page.locator(".notebook-thumbs [data-index]").evaluateAll(cells => cells.map(cell => cell.querySelectorAll("[data-ink-brush]").length));
  await show(page);
  const a = (await button(page, "1 ページ").boundingBox())!, b = (await button(page, "2 ページ").boundingBox())!;
  await page.mouse.move(a.x + a.width/2, a.y + a.height/2);
  await page.mouse.down();
  await expect(page.locator(".notebook-lift")).toBeVisible();
  await page.mouse.move(b.x + b.width*.8, b.y + b.height/2, { steps:5 });
  await page.mouse.up();
  // The screen goes with the paper which was seen, unless a hand takes hold of something first.
  await expect(count(page)).toHaveText("2 / 2");
  await select(page, 2);
  await button(page, "複製").click();
  await expect(count(page)).toHaveText(/\/ 3$/);
  await expect.poll(ink).toEqual([0,1,1]);
  await hide(page);
  await button(page, "その他").click();
  await button(page, "ページを追加").click();
  await expect(count(page)).toHaveText(/\/ 4$/);
  await saved(page);
  await reopen(page);
  await expect(count(page)).toHaveText(/\/ 4$/);
  await show(page);
  // The page was added after the one on the screen, which is still the one that was moved.
  await expect.poll(ink).toEqual([0,1,0,1]);
});

test("長い一覧でも、動かした紙と複製した紙が見える所に残り、文章だけの紙も新しい並びで描かれる", async ({ page }) => {
  await page.setViewportSize({ width:834, height:1194 });
  const doc = pages(40, 0);
  doc.content = doc.content.map((block, i) => ({ ...block, ...text("p_"+i, "紙" + (i+1) + "の文章") }));
  await open(page, doc);
  await show(page);
  const list = page.locator(".notebook-thumbs"), cell = (n: number) => button(page, n + " ページ");
  await cell(38).scrollIntoViewIfNeeded();
  await expect(cell(38)).toContainText("紙38の文章");
  const place = await list.evaluate(node => node.scrollTop);
  expect(place).toBeGreaterThan(200);
  const a = (await cell(38).boundingBox())!, b = (await cell(36).boundingBox())!;
  await page.mouse.move(a.x + a.width/2, a.y + a.height/2);
  await page.mouse.down();
  await expect(page.locator(".notebook-lift")).toBeVisible();
  await page.mouse.move(b.x + b.width*.2, b.y + b.height/2, { steps:5 });
  await page.mouse.up();
  await expect(cell(36)).toContainText("紙38の文章");
  await expect(cell(37)).toContainText("紙36の文章");
  await expect(cell(36)).toBeInViewport();
  expect(Math.abs(await list.evaluate(node => node.scrollTop) - place)).toBeLessThan(5);
  await select(page, 40);
  await button(page, "複製").click();
  await expect(cell(41)).toContainText("紙40の文章");
  await expect(cell(41)).toBeInViewport();
  await cell(41).click();
  await expect(page.locator(".notebook-count")).toHaveText("41 / 41");
});

test("行末の右と次の行頭の左は同じ挿入位置になる", async ({ page }) => {
  await page.setViewportSize({ width:834, height:1194 });
  await open(page, pages(9, 1));
  await show(page);
  const cells = page.locator(".notebook-thumbs [data-index]");
  const row = await cells.evaluateAll(nodes => nodes.filter(n => n.getBoundingClientRect().top === nodes[0].getBoundingClientRect().top).length);
  expect(row).toBe(2);
  await cells.last().hover();
  await page.mouse.down();
  await expect(page.locator(".notebook-lift")).toBeVisible();
  for (const [index, side] of [[row-1,"after"], [row,"before"]] as const) {
    const cell = cells.nth(index);
    const box = (await cell.boundingBox())!;
    await page.mouse.move(box.x + box.width * (side === "after" ? .85 : .15), box.y + box.height/2);
    await expect(cell).toHaveAttribute("data-destination",side);
    await expect(page.locator("[data-destination]")).toHaveCount(1);
    expect(await cell.evaluate((node, side) => {
      const line = getComputedStyle(node, "::after");
      return parseFloat(line[side === "after" ? "right" : "left"]) < 0 && parseFloat(line.height) > 100 && parseFloat(line.width) <= 4;
    }, side)).toBe(true);
  }
  await page.mouse.up();
  const order = Array.from({length:8}, (_, i) => "p_"+i);
  order.splice(row, 0, "p_8");
  await expect.poll(async () => bodyOf(await saved(page)).map(b => b.id)).toEqual(order);
});

test("複製の参照先、途中への追加と削除、取り消し、保存と再読込", async ({ page }) => {
  await open(page, illustrated());
  await select(page, 1);
  await button(page, "複製").click();
  await expect(page.locator(".notebook-count")).toHaveText(/\/ 7$/);
  const doc = await saved(page);
  const shapes = shapesOf(doc);
  const copy = shapes.find((s:{type:string; id:string}) => s.type === "geo" && s.id !== "figure");
  const stride = Number(await page.locator(".editor-canvas .page-canvas").getAttribute("data-page-stride"));
  expect(copy.y).toBeCloseTo(300 + stride, 1);
  expect(shapes.some((s:typeof copy) => s.props.ink?.pin?.shapeId === copy.id)).toBe(true);
  expect(shapes.some((s:typeof copy) => s.props.ink?.pin?.sectionId === sheetsOf(doc)[1].id)).toBe(true);
  await fromMenu(page, 2, "次に追加");
  await expect(page.locator(".notebook-count")).toHaveText(/\/ 8$/);
  await select(page, 2);
  await button(page, "削除").click();
  await expect(page.locator(".notebook-count")).toHaveText(/\/ 7$/);
  expect(shapesOf(await saved(page))).toHaveLength(13);
  await undo(page);
  await expect(page.locator(".notebook-count")).toHaveText(/\/ 8$/);
  await saved(page);
  await reopen(page);
  await show(page);
  await expect(button(page, "2 ページ").locator("[data-ink-brush]")).toHaveCount(2);
  await expect(button(page, "3 ページ").locator("[data-ink-brush]")).toHaveCount(0);
  await expect(cell(page, 4)).toContainText("2　数列");
});

test("ページを削除した直後は「削除したページを戻す」で戻せ、ほかのことを書くと消える", async ({ page }) => {
  const notice = page.locator("[data-toast]:not([data-toast=empty])");
  await open(page, written(3, 1));
  await fromMenu(page, 2, "削除");
  await expect(notice).toContainText("ページを削除しました");
  expect(sheetsOf(await saved(page))).toHaveLength(2);
  await button(page, "削除したページを戻す").click();
  await expect(notice).toHaveCount(0);
  expect(sheetsOf(await saved(page))).toHaveLength(3);
  // After something else was done, the button would take that back instead.
  await fromMenu(page, 2, "削除");
  await expect(notice).toBeVisible();
  await page.waitForTimeout(700);
  await stylus(page, line(420, 500, 560, 520));
  await expect(notice).toHaveCount(0);
  expect(sheetsOf(await saved(page))).toHaveLength(2);
});

test("離れたページをまとめて複製・削除し、各1回で取り消せる。全部を選ぶと「削除」は出ない", async ({ page }) => {
  await open(page, illustrated());
  const checkCount = (n:number) => expect(page.locator(".notebook-count")).toHaveText(new RegExp("/ " + n + "$"));
  const original = await saved(page);
  const selectPair = async () => {
    await select(page, 3);
    await button(page, "1 ページ").tap();
  };
  const undone = async () => {
    await undo(page);
    await checkCount(6);
    const restored = await saved(page);
    expect(restored.content).toEqual(original.content);
    expect(restored.ink).toEqual(original.ink);
    expect(restored.pageLayout.overlay).toEqual(original.pageLayout.overlay);
  };
  await selectPair();
  await button(page, "複製").click();
  await checkCount(8);
  const copy = await saved(page);
  expect(bodyOf(copy).slice(3,5).map(b => b.children)).toEqual([0,2].map(i => bodyOf(original)[i].children));
  for (const n of [1,3,4,5]) await expect(button(page,n+" ページ").locator("[data-ink-brush]")).toHaveCount(2);
  await expect(cell(page, 6)).toContainText("4　数列");
  await undone();
  await selectPair();
  await button(page, "削除").click();
  await checkCount(4);
  const reduced = await saved(page);
  expect(bodyOf(reduced).map(b => b.id)).toEqual(["p_1","p_3","p_4","p_5"]);
  expect(shapesOf(reduced)).toHaveLength(8);
  await undone();
  await select(page, 1);
  for (let n=2; n<=5; n++) await button(page,n+" ページ").click();
  await expect(button(page, "削除")).toBeEnabled();
  const place = await button(page, "複製").boundingBox();
  await cell(page, 6).click();
  await expect(button(page, "削除")).toHaveCount(0);
  expect(await button(page, "複製").boundingBox()).toEqual(place);
  await cell(page, 6).click();
  await button(page, "削除").click();
  await checkCount(1);
  expect(bodyOf(await saved(page)).map(b => b.id)).toEqual(["p_5"]);
  // The one which is left has nothing to be deleted for either.
  await cell(page, 1).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "選ぶ", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "削除", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await undone();
  await reopen(page);
  await checkCount(6);
});

test("選んだ紙の画像とPDFは印刷面が整ってからページ順でアプリへ渡す", async ({ page }) => {
  await openInApp(page, illustrated());
  await select(page, 3);
  for (const chosen of [2, 1, 2]) {
    await cell(page, 1).tap();
    await expect(page.getByText(chosen + "枚選択中")).toBeVisible();
  }
  await expect(button(page,"削除")).toHaveCSS("border-top-color","rgba(0, 0, 0, 0)");
  for (const [label, format] of [["画像","png"],["PDF","pdf"]]) {
    await button(page,label).click();
    const message = () => page.evaluate(format => window.tablet.sent.find(m => m.action === "pageOutput" && (m.output as {format:string}).format === format)?.output as { surface:string; pages:number[]; revision:number }, format);
    await expect.poll(message, {timeout:15000}).toMatchObject({ pages:[0,2], format });
    const { surface, revision } = await message();
    const rendered = page.locator(`[data-paged-surface-id="${surface}"]`);
    await expect(rendered).toHaveAttribute("data-paged-surface-state","ready");
    await expect(rendered).toHaveAttribute("data-paged-surface-revision",String(revision));
    for (const i of [0,2]) {
      await expect(rendered.locator(".paged-surface-pages .paged-surface-page").nth(i).locator(`[data-overlay-shape-id=stroke_fixture_${i*2}]`)).toHaveCount(1);
    }
    await page.evaluate(detail => window.dispatchEvent(new CustomEvent("sigma-page-output",{detail})), surface);
    await expect(rendered).toHaveCount(0);
  }
});

test("本文が次のページへ続く紙は、どのページを引いてもまとめて動き、間には何も入らない", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  const doc = pages(3, 0), long = Array.from({ length: 16 }, (_, i) => text(i ? "p_0_" + i : "p_0", LONG.repeat(2)));
  doc.content = [...long, ...doc.content.slice(1).map((block, i) => ({ ...block, ...text(block.id, "紙" + (i + 2) + "の文章") }))] as typeof doc.content;
  await open(page, doc);
  await show(page);
  await expect(count(page)).toHaveText("1 / 4");
  const flow = long.map(block => block.id).join(" "), before = await saved(page);
  await carry(page, 2, 4, .8);
  await expect(page.locator(".notebook-lift")).toHaveAttribute("data-count", "2");
  await expect(page.locator("[data-lifted]")).toHaveCount(2);
  await page.mouse.up();
  await expect.poll(() => order(page)).toBe("p_1 p_2 " + flow);
  await expect(cell(page, 1)).toContainText("紙2の文章");
  // Between its two pages there is no place: the line is at the nearer end of them.
  await carry(page, 1, 3, .8);
  await expect(cell(page, 3)).toHaveAttribute("data-destination", "before");
  await page.mouse.up();
  await expect.poll(() => order(page)).toBe("p_2 p_1 " + flow);
  await orderBack(page).click();
  await expect.poll(() => order(page)).toBe("p_1 p_2 " + flow);
  await undo(page);
  await expect.poll(() => order(page)).toBe(bodyOf(before).map(block => block.id).join(" "));
  expect((await saved(page)).content).toEqual(before.content);
  // The other things done with a page are done with both as well.
  await select(page, 1);
  await expect(page.getByText("2枚選択中")).toBeVisible();
  await button(page, "削除").click();
  await expect(count(page)).toHaveText("1 / 2");
  await undo(page);
  await expect(count(page)).toHaveText(/ 4$/);
});

test("選んだ何枚かは、そのどれを引いてもまとめて動く。「ページの順番を戻す」は1回で元に戻し、ほかの変更の後には出ない", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  const doc = written(8, 2), own = { type: "paragraph", id: "own", children: [{ type: "text", text: "2枚目だけの見出し" }] };
  // A header of its own is kept by the number of the page.
  Object.assign(doc.pageLayout, { header: { enabled: true, heightMm: 12, offsetMm: 8, showOnFirstPage: true, blocks: [], pageContents: [{ page: 2, blocks: [own] }] } });
  await open(page, doc);
  const headers = async () => (await saved(page)).pageLayout.header.pageContents.map((content: { page: number }) => content.page);
  const whole = async () => { const { content, ink, pageLayout: { header, overlay } } = await saved(page); return { content, ink, header, overlay }; };
  const original = await whole(), before = await order(page);
  await select(page, 2);
  await cell(page, 5).click();
  await carry(page, 5, 4, .8);
  await expect(page.locator(".notebook-lift")).toHaveAttribute("data-count", "2");
  await expect(page.locator("[data-lifted]")).toHaveCount(2);
  await expect(page.locator("[data-destination]")).toHaveCount(1);
  const to = (await cell(page, 7).boundingBox())!;
  await page.mouse.move(to.x + to.width * .8, Math.min(to.y + 60, LANDSCAPE.height - 100), { steps: 6 });
  await expect(cell(page, 7)).toHaveAttribute("data-destination", "after");
  await page.mouse.up();
  await expect.poll(() => order(page)).toBe("p_0 p_2 p_3 p_5 p_6 p_1 p_4 p_7");
  await expect(cell(page, 6)).toContainText("紙2の文章");
  await expect(cell(page, 7)).toContainText("紙5の文章");
  await expect(cell(page, 6).locator("[data-ink-brush]")).toHaveCount(2);
  expect(await headers()).toEqual([6]);
  await expect(button(page, "選ぶ")).toBeVisible();
  await orderBack(page).click();
  await expect.poll(() => order(page)).toBe(before);
  expect(await whole()).toEqual(original);
  await expect(orderBack(page)).toHaveCount(0);
  // Where it lies already there is no line, and letting go there changes nothing.
  await carry(page, 3, 2, .8);
  await expect(page.locator("[data-destination]")).toHaveCount(0);
  await page.mouse.up();
  expect(await order(page)).toBe(before);
  await expect(orderBack(page)).toHaveCount(0);
  // Its undo would take back what was written since.
  await carry(page, 1, 3, .8);
  await page.mouse.up();
  await expect(orderBack(page)).toBeVisible();
  await stylus(page, line(500, 400, 700, 460));
  await expect(orderBack(page)).toHaveCount(0);
  await undo(page);
  await undo(page);
  await expect.poll(() => order(page)).toBe(before);
});

test("ペンで長押ししても動かせる。手が横に載っても落とさず、端へ持っていくと一覧が動いて、見えていなかった所へ置ける", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  await open(page, written(24, 1));
  await show(page);
  const list = page.locator(".notebook-thumbs"), left = () => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
  const room = (await list.boundingBox())!, a = (await cell(page, 2).boundingBox())!, x = a.x + a.width * .8;
  await givePen(page);
  const pen = (name: string, y: number) => page.evaluate(([name, x, y]) => window.pen(name, [x, y]), [name, x, y] as const);
  await pen("pointerdown", a.y + 60);
  await expect(page.locator(".notebook-lift")).toBeVisible();
  await page.evaluate(() => {
    for (const name of ["pointerdown", "pointerup"]) document.querySelector('[data-index="4"]')!.dispatchEvent(new PointerEvent(name,
      { pointerId: 5, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true, button: 0, clientX: 60, clientY: 500 }));
  });
  await expect.poll(left).toBeGreaterThan(1000);
  await pen("pointermove", room.y + room.height - 8);
  await expect.poll(left).toBeLessThan(2);
  const last = (await cell(page, 24).boundingBox())!;
  await pen("pointermove", last.y + last.height / 2);
  await expect(cell(page, 24)).toHaveAttribute("data-destination", "after");
  await pen("pointerup", last.y + last.height / 2);
  await expect.poll(() => order(page)).toBe(["p_0", ...Array.from({ length: 22 }, (_, i) => "p_" + (i + 2)), "p_1"].join(" "));
  await expect(cell(page, 24)).toContainText("紙2の文章");
  await expect(cell(page, 24)).toBeInViewport();
  await expect(page.locator(".notebook-lift")).toHaveCount(0);
});

test("× は選ぶのを終え、もう一度で一覧を閉じる。外を押しても選ぶのが終わり、そこでは何も起きない", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  await open(page, written(4, 1));
  await show(page);
  const corner = async (name: string) => {
    const box = (await button(page, name).boundingBox())!, list = await boxOf(page, ".notebook-side");
    expect(list.x + list.width - box.x - box.width).toBeLessThan(12);
    expect(box.y - list.y).toBeLessThan(12);
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  };
  await corner("ページ一覧を閉じる");
  await select(page, 2);
  await expect(page.getByText("1枚選択中")).toBeVisible();
  await expect(button(page, "完了")).toHaveCount(0);
  await corner("選択解除");
  await button(page, "選択解除").click();
  await expect(page.locator("[data-index][aria-pressed]")).toHaveCount(0);
  await expect(side(page)).toHaveCount(1);
  await select(page, 2);
  const at = await glyph(page, "文章"), editing = () => page.evaluate(() => !!document.activeElement?.closest(".ProseMirror"));
  await page.touchscreen.tap(at.x + at.width - 1, at.y + at.height / 2);
  await expect(button(page, "選ぶ")).toBeVisible();
  await page.waitForTimeout(600);
  expect(await editing()).toBe(false);
  await expect(side(page)).toHaveCount(1);
  await select(page, 2);
  await page.keyboard.press("Escape");
  await expect(button(page, "選ぶ")).toBeVisible();
  await button(page, "ページ一覧を閉じる").click();
  await expect(side(page)).toHaveCount(0);
});

test("用紙は、選んだ紙をまとめても、長押しから1枚だけでも変えられる", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  await open(page, written(4, 1));
  const papers = async () => sheetsOf(await saved(page)).map((s: { background?: string }) => s.background ?? "none");
  const choose = async (name: string) => { await page.getByRole("radio", { name, exact: true }).click(); await page.keyboard.press("Escape"); };
  await select(page, 2);
  await cell(page, 4).click();
  await button(page, "用紙").click();
  await choose("方眼");
  await expect.poll(papers).toEqual(["none", "grid", "none", "grid"]);
  // Those chosen stay so, for what comes next.
  await expect(page.getByText("2枚選択中")).toBeVisible();
  await button(page, "選択解除").click();
  await expect(cell(page, 4).locator(".notebook-page-pattern")).toHaveCount(1);
  await undo(page);
  await expect.poll(papers).toEqual(["none", "none", "none", "none"]);
  await fromMenu(page, 3, "用紙");
  await choose("横罫");
  await expect.poll(papers).toEqual(["none", "none", "lines", "none"]);
  await expect(cell(page, 3).locator(".notebook-page-pattern")).toHaveCount(1);
});

test("指で長押しして離すとメニューが出て、そのまま引くとメニューは出ずに動く", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  await open(page, written(6, 1));
  await show(page);
  const at = (await cell(page, 4).boundingBox())!, x = at.x + 60, y = at.y + 80;
  const touch = (name: string, dx = 0, dy = 0) => page.evaluate(([name, clientX, clientY]) => {
    const target = name === "pointerdown" ? document.elementFromPoint(clientX as number, clientY as number)! : document.querySelector('[data-index="3"]')!;
    target.dispatchEvent(new PointerEvent(name as string, { pointerId: 5, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: clientX as number, clientY: clientY as number }));
  }, [name, x + dx, y + dy] as const);
  await touch("pointerdown");
  await expect(page.locator(".notebook-lift")).toBeVisible();
  await touch("pointerup");
  await expect(page.getByRole("menu", { name: "4 ページ" })).toBeVisible();
  await expect(page.locator(".notebook-lift")).toHaveCount(0);
  await page.getByRole("menuitem", { name: "削除", exact: true }).click();
  await expect(count(page)).toHaveText("1 / 5");
  await expect(cell(page, 4)).toContainText("紙5の文章");
  // Scrolling with a finger is not a hold.
  await touch("pointerdown");
  await touch("pointermove", 0, -30);
  await page.waitForTimeout(600);
  await expect(page.locator(".notebook-lift")).toHaveCount(0);
  await touch("pointerup", 0, -30);
  await touch("pointerdown");
  await expect(page.locator(".notebook-lift")).toBeVisible();
  await touch("pointermove", -20, -250);
  await expect(page.locator("[data-destination]")).toHaveCount(1);
  await expect(page.getByRole("menu")).toHaveCount(0);
  // Far out of the list the page goes back to its place.
  await touch("pointermove", 500, 0);
  await expect(page.locator("[data-destination]")).toHaveCount(0);
  await touch("pointerup", 500, 0);
  await expect(page.locator(".notebook-lift")).toHaveCount(0);
  expect(bodyOf(await saved(page)).map(b => b.id)).toEqual(["p_0", "p_1", "p_2", "p_4", "p_5"]);
});

test("ペンで書いている手が一覧に載っても、押したことにも、一覧を動かしたことにもならない", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  await open(page, written(6, 1));
  await show(page);
  const rest = () => page.evaluate(async () => {
    const cell = document.querySelector('[data-index="3"]')!, box = cell.getBoundingClientRect();
    const touch = { pointerId: 5, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true, button: 0, detail: 1, clientX: box.x + 60, clientY: box.y + 80 };
    cell.dispatchEvent(new PointerEvent("pointerdown", touch));
    const scrolls = cell.dispatchEvent(new Event("touchmove", { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 600));
    const lifted = !!document.querySelector(".notebook-lift");
    cell.dispatchEvent(new PointerEvent("pointerup", touch));
    cell.dispatchEvent(new MouseEvent("click", touch));
    return { scrolls, lifted };
  });
  const writing = (down: boolean) => page.evaluate(down => { window.dispatchEvent(new CustomEvent("sigma-writing", { detail: down })); }, down);
  await writing(true);
  expect(await rest()).toEqual({ scrolls: false, lifted: false });
  await writing(false);
  await page.waitForTimeout(600);
  await expect(count(page)).toHaveText("1 / 6");
  expect(await rest()).toEqual({ scrolls: true, lifted: true });
});

test("紙に近づけたままのペンは、紙の動きも小さい絵も待たせない", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  await open(page, written(6, 2));
  await stylus(page, line(500, 400, 700, 460));
  // Above the glass the tip is never quite still, and what it would write is on the paper all the time.
  await page.evaluate(() => {
    let i = 0;
    setInterval(() => {
      const at = { clientX: 700 + i++ % 5, clientY: 600 };
      document.elementFromPoint(at.clientX, at.clientY)!.dispatchEvent(new PointerEvent("pointermove",
        { ...at, pointerType: "pen", pointerId: 21, button: -1, buttons: 0, bubbles: true, composed: true }));
    }, 50);
  });
  const mark = page.locator(".notebook-live[data-hover]");
  await expect(mark).toHaveCount(1);
  await show(page);
  await settled(page);
  await expect(cell(page, 1).locator("[data-ink-brush]")).toHaveCount(3);
  await undo(page);
  await expect(cell(page, 1).locator("[data-ink-brush]")).toHaveCount(2);
  await expect(mark).toHaveCount(1);
});

test("前のページが増えても減っても、見ている紙は動かず、一覧は直した所に留まる", async ({ page }) => {
  test.skip(slowPage, "It looks at every frame.");
  await page.setViewportSize(LANDSCAPE);
  await open(page, written(30, 2));
  await show(page);
  await cell(page, 20).scrollIntoViewIfNeeded();
  await cell(page, 20).click();
  await expect(count(page)).toHaveText("20 / 30");
  const list = page.locator(".notebook-thumbs"), place = () => boxOf(page, ".page-flow [data-sigma-doc-id=p_19]");
  await page.waitForTimeout(300);
  const before = await place();
  /** Where the text of the page lies in each frame as it is painted. In between, the paper may have its new text already and not its new place: only a new observer is told the place of the frame. */
  const steady = async (change: () => Promise<void>) => {
    await page.evaluate(() => {
      const places: number[] = [], until = performance.now() + 1500;
      const look = () => new IntersectionObserver(([{ boundingClientRect }], self) => {
        self.disconnect();
        places.push(boundingClientRect.y);
        if (performance.now() < until) look();
      }).observe(document.querySelector(".page-flow [data-sigma-doc-id=p_19]")!);
      Object.assign(window, { places });
      look();
    });
    await change();
    await page.waitForTimeout(1500);
    for (const y of await page.evaluate(() => (window as unknown as { places: number[] }).places)) expect(Math.abs(y - before.y)).toBeLessThan(3);
  };
  await list.evaluate(el => { el.scrollTop = 0; });
  await cell(page, 3).click({ button: "right" });
  await steady(() => page.getByRole("menuitem", { name: "複製", exact: true }).click());
  await expect(count(page)).toHaveText("21 / 31");
  await expect(cell(page, 4)).toContainText("紙3の文章");
  await expect(cell(page, 4)).toBeInViewport();
  await select(page, 1);
  await cell(page, 5).click();
  await steady(() => button(page, "削除").click());
  await expect(count(page)).toHaveText("19 / 29");
  await expect(cell(page, 1)).toBeInViewport();
  // Its own place is taken by the page after it.
  await cell(page, 19).scrollIntoViewIfNeeded();
  await fromMenu(page, 19, "削除");
  await expect(count(page)).toHaveText("19 / 28");
  await expect.poll(async () => Math.abs((await boxOf(page, ".page-flow [data-sigma-doc-id=p_20]")).y - before.y)).toBeLessThan(3);
});

test("横向きの用紙も同じ幅の2列に、紙の形で並ぶ", async ({ page }) => {
  await page.setViewportSize(LANDSCAPE);
  const doc = written(6, 0);
  Object.assign(doc.pageLayout, { orientation: "landscape", pageSize: { widthMm: 297, heightMm: 210 } });
  await open(page, doc);
  await show(page);
  const thumb = await boxOf(page, ".notebook-thumb"), [one, two, three] = await Promise.all([1, 2, 3].map(async n => (await cell(page, n).boundingBox())!));
  expect(thumb.width).toBe(116);
  expect(thumb.width / thumb.height).toBeCloseTo(297 / 210, 1);
  expect(two.y).toBe(one.y);
  expect(three.y - one.y).toBeLessThan(140);
  await expect(cell(page, 5)).toContainText("紙5の文章");
});

test("300ページのノートでも一覧は軽く、開いたまま速く書いても線が抜けない", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(LANDSCAPE);
  const doc = written(300, 20);
  await openInApp(page, doc);
  const opened = await page.evaluate(async () => {
    const start = performance.now(), frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    document.querySelector<HTMLButtonElement>(".notebook-count")!.click();
    while (document.querySelectorAll(".notebook-thumbs [aria-current] [data-ink-brush]").length < 20) await frame();
    return performance.now() - start;
  });
  console.log({ opened });
  await settled(page);
  expect(await page.locator(".notebook-thumb-page").count()).toBeLessThan(30);
  // WebKit goes through whatever sticks out of the paper in each frame of a stroke: 300 of these made it four times as slow.
  await expect(page.locator(".text-flow-side-selection-gutter").first()).toBeHidden();
  const before = new Set(doc.pageLayout.overlay.overlaySnapshot.shapes.map(s => s.id));
  const { strokes, steps } = handwriting(24, { left: 420 });
  const played = await play(page, steps);
  await expect(cell(page, 1).locator("[data-ink-brush]")).toHaveCount(44);
  await expect.poll(async () => (await inkInApp(page)).length).toBe(6024);
  expect(compare(strokes, await drawn(page, before), 6 * 1.35)).toMatchObject({ missing: 0, joined: 0, short: 0, extra: 0 });
  const next = quantiles(played.events.filter(e => e.type === "down").slice(1).map(e => e.late));
  console.log({ nextStroke: next });
  if (slowPage) return;
  expect(next.median).toBeLessThan(50);
  expect(next.p95).toBeLessThan(250);
});

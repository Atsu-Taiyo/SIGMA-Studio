import { expect, test, type Locator, type Page } from "@playwright/test";
import { ask, open as openToAsk } from "./ask-page";
import { filledNote } from "./fixtures";
import { hold } from "./material";
import { button, KINDS, line, named, open, pick, reopen, sample, saved, shapesOf, strokes, stylus, text } from "./notebook";

/** Undo and redo, and the settings of the tool in hand, in islands over the paper. */
const history = (page: Page) => page.locator("[data-island=history]"), island = (page: Page) => page.locator("[data-island=tool]");
const box = async (at: Locator) => (await at.boundingBox())!;
const note = () => sample([text("p_a", "等差数列の和"), text("p_b", "初項 a、公差 d の数列")]);
/** Landscape and portrait of an 11 inch iPad, of the mini, of the owner's, and the narrow windows beside another app. */
const WINDOWS = [[1194, 834], [834, 1194], [820, 1180], [1133, 744], [744, 1133], [507, 834], [375, 834], [320, 834]] as const;
const TOOLS = ["書く", "消しゴム", "なげなわ", "図形", "テキスト・数式"];

/** What is wrong with the islands as they are: too small, beyond the window or its island, on another one, without a name or a hint. */
const faults = (page: Page) => page.evaluate(() => {
  const found: string[] = [], seen = (el: Element) => el.getClientRects().length > 0;
  const islands = Array.from(document.querySelectorAll<HTMLElement>(".notebook-island"));
  const boxes = islands.map(el => el.getBoundingClientRect()), bar = document.querySelector(".notebook-file")!.getBoundingClientRect();
  if (boxes.length !== 2) found.push(`${boxes.length} islands`);
  if (boxes[1].left < boxes[0].right + 4) found.push("one island on the other");
  islands.forEach((el, i) => {
    const own = boxes[i], sign = innerWidth < 360 && el.matches("[data-island=history]") && el.children.length > 2;
    if (own.left < 4 || own.right > innerWidth - 4) found.push(`${el.dataset.island} beyond the window: ${own.left}–${own.right}`);
    if (own.top < bar.bottom + 4 || own.height !== (sign ? 92 : 48)) found.push(`${el.dataset.island} at ${own.top}, ${own.height} high`);
    let last = own.left - 1, line = 0;
    for (const one of Array.from(el.querySelectorAll<HTMLElement>("button")).filter(seen)) {
      const { left, right, top, bottom, width, height } = one.getBoundingClientRect(), name = one.getAttribute("aria-label");
      // Only the sign that a finger writes begins a line of its own, in the narrowest windows.
      if (sign && line && top >= line) last = own.left - 1;
      line = bottom - 1;
      if (top < own.top || bottom > own.bottom) found.push(`${name}: ${top}–${bottom} in ${own.top}–${own.bottom}`);
      // The grip is reached from the edge of the island as well (`::before`).
      if (height < 44 || width < (one.matches(".notebook-grip") ? 28 : 44)) found.push(`${name}: ${width}×${height}`);
      if (left < last - .5 || right > own.right + .5) found.push(`${name}: ${left}–${right} after ${last}, in ${own.left}–${own.right}`);
      if (!name || one.textContent!.trim() && !one.matches(".notebook-text-size")) found.push(`${name || "?"}: shows “${one.textContent}”`);
      last = right;
    }
  });
  return found;
});

for (const [width, height] of WINDOWS) test(`${width}×${height}: the settings of every tool are in one line, inside the window, as pictures with a name`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await open(page, note());
  // With a tape on the paper there is a button more for it.
  await pick(page, "マスキングテープ");
  await stylus(page, line(120, 420, 260, 420));
  await expect(page.getByRole("button", { name: "テープをすべて開く" })).toBeVisible();
  const first = () => island(page).locator(".notebook-row button").first();
  const start = (await box(first())).x;
  for (const kind of KINDS) {
    await pick(page, kind);
    expect(await faults(page), kind).toEqual([]);
    expect((await box(first())).x, kind).toBeCloseTo(start, 0);
  }
  // Three added colors take the place of widths or kinds, and never reach beyond the window.
  await pick(page, "ボールペン");
  for (const added of ["色 6", "色 8", "色 10"]) { await button(page, "色を追加").click(); await pop(page, added).click(); expect(await faults(page), added).toEqual([]); }
  for (const name of TOOLS) { await pick(page, name); expect(await faults(page), name).toEqual([]); }
  // The paper goes on under the islands.
  expect((await box(page.locator(".editor-canvas"))).y).toBeLessThan((await box(history(page))).y);
});

test("while a finger writes, its sign is with undo and redo in every window, and the settings of every tool still have their room", async ({ page }) => {
  await open(page, note());
  await pick(page, "マスキングテープ");
  await stylus(page, line(120, 420, 260, 420));
  await expect(page.getByRole("button", { name: "テープをすべて開く" })).toBeVisible();
  await button(page, "その他").click();
  await page.getByRole("switch", { name: "指で書く" }).click();
  await button(page, "その他").click();
  for (const [width, height] of [...WINDOWS, [360, 834]]) {
    await page.setViewportSize({ width, height });
    await expect(history(page).getByRole("button")).toHaveCount(3);
    for (const name of [...KINDS, ...TOOLS]) {
      await pick(page, name);
      expect(await faults(page), `${name}, ${width}`).toEqual([]);
    }
  }
});

test("the settings fold to one button and stay so, for every tool and the next time as well, until they are opened", async ({ page }) => {
  await open(page, note());
  await button(page, "設定を閉じる").click();
  await expect(island(page).getByRole("button")).toHaveCount(1);
  const small = await box(island(page));
  expect([small.width, small.height]).toEqual([48, 48]);
  await pick(page, "消しゴム");
  await expect(island(page).getByRole("button")).toHaveCount(1);
  await page.reload();
  await expect(page.locator(".editor-canvas .page-canvas")).toBeVisible();
  await button(page, "設定を開く").click();
  await expect(island(page).locator('[data-row="eraser"]')).toBeVisible();
});

test("the island is dragged by its grip, stays in the window and off undo, and goes back with a press or beside its place", async ({ page }) => {
  await open(page, note());
  const { width, height } = page.viewportSize()!, home = await box(island(page));
  const drag = async (to: [number, number], by = page.locator(".notebook-grip")) => {
    const at = await box(by);
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 8 });
    await page.mouse.up();
  };
  await drag([width * .4, height * .6]);
  const lower = await box(island(page));
  expect(lower.y).toBeGreaterThan(height * .5);
  await page.locator(".notebook-grip").click();
  expect(await box(island(page))).toEqual(home);
  await drag([-50, -50]);
  const undo = await box(history(page)), beside = await box(island(page));
  expect(beside.x >= undo.x + undo.width || beside.y >= undo.y + undo.height).toBe(true);
  expect(beside.x).toBeGreaterThanOrEqual(0);
  // Folded, its one button moves it: it is not opened by that.
  await page.locator(".notebook-grip").click();
  await button(page, "設定を閉じる").click();
  await drag([width - 60, height * .7], button(page, "設定を開く"));
  await expect(button(page, "設定を開く")).toBeVisible();
  expect((await box(island(page))).x).toBeGreaterThan(width - 120);
  // Opened at the edge, it grows into the window.
  await button(page, "設定を開く").click();
  const open_ = await box(island(page));
  expect(open_.x + open_.width).toBeLessThanOrEqual(width);
  expect(open_.width).toBeGreaterThan(300);
  // Let go beside its place, it is back in it.
  await drag([home.x + 40, home.y + 40]);
  expect(await box(island(page))).toEqual(home);
});

/** The colors in the island, the one in hand with a star. */
const colors = (page: Page) => island(page).locator(".notebook-color").evaluateAll(all => all.map(el => el.getAttribute("aria-label")! + (el.getAttribute("aria-pressed") === "true" ? "*" : "")));
const widths = (page: Page) => island(page).locator(".notebook-size").evaluateAll(all => all.map(el => el.getAttribute("aria-label")! + (el.getAttribute("aria-pressed") === "true" ? "*" : "")));
const pop = (page: Page, name: string) => page.locator(".notebook-pop").getByRole("button", { name, exact: true });
/** A finger rests on a color of the island until its menu opens. */
const menuOf = async (page: Page, name: string, item: string) => {
  const at = await box(island(page).getByRole("button", { name, exact: true }));
  await hold(page, [at.x + 22, at.y + 22], "touch");
  await page.getByRole("menuitem", { name: item, exact: true }).click();
};

test("a few basic colors are there; one is added with ＋, stays, and is replaced or taken away from its menu", async ({ page }) => {
  await open(page, note());
  expect(await colors(page)).toEqual(["色 1*", "色 2", "色 3", "色 4"]);
  await button(page, "色を追加").click();
  await expect(page.locator(".notebook-pop .notebook-color")).toHaveCount(10);
  await pop(page, "色 7").click();
  await expect(page.locator(".notebook-pop")).toHaveCount(0);
  expect(await colors(page)).toEqual(["色 1", "色 2", "色 3", "色 4", "色 7*"]);
  await stylus(page, line(200, 500, 320, 500));
  expect((await strokes(page)).at(-1).props.color).toBe("#8a5a3c");
  // The other pens have it too, and keep what they had in hand. The marker has colors of its own.
  await pick(page, "万年筆");
  expect(await colors(page)).toEqual(["色 1*", "色 2", "色 3", "色 4", "色 7"]);
  await pick(page, "蛍光ペン");
  expect(await colors(page)).toEqual(["色 1*", "色 2", "色 3"]);
  await pick(page, "ボールペン");
  await reopen(page);
  expect(await colors(page)).toEqual(["色 1", "色 2", "色 3", "色 4", "色 7*"]);

  await menuOf(page, "色 7", "入れ替える");
  await page.getByRole("dialog", { name: "色を入れ替える" }).getByRole("button", { name: "色 9", exact: true }).click();
  expect(await colors(page)).toEqual(["色 1", "色 2", "色 3", "色 4", "色 9*"]);
  // A free color, from the same button.
  await button(page, "色を追加").click();
  await pop(page, "自由な色").click();
  const picker = page.locator(".notebook-pop .color-picker-dialog");
  const seen = await box(picker), window_ = page.viewportSize()!;
  expect(seen.x >= 0 && seen.x + seen.width <= window_.width && seen.y + seen.height <= window_.height).toBe(true);
  await picker.locator(".color-picker-field-hex input").fill("#123456");
  await picker.getByRole("button", { name: "OK" }).click();
  expect((await colors(page)).at(-1)).toBe("色 #123456*");
  await stylus(page, line(200, 560, 320, 560));
  expect((await strokes(page)).at(-1).props.color).toBe("#123456");
  await menuOf(page, "色 #123456", "削除");
  expect(await colors(page)).toEqual(["色 1*", "色 2", "色 3", "色 4", "色 9"]);
  // A basic color has no menu: held down, it says its name like the other buttons.
  const basic = await box(island(page).getByRole("button", { name: "色 2", exact: true }));
  await hold(page, [basic.x + 22, basic.y + 22], "touch");
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("three widths are there; the one in hand is set finely when it is pressed again, and stays so", async ({ page }) => {
  await open(page, note());
  expect(await widths(page)).toEqual(["太さ 2", "太さ 3.5*", "太さ 6"]);
  await button(page, "太さ 2").click();
  await expect(page.locator(".notebook-pop")).toHaveCount(0);
  await button(page, "太さ 2").click();
  await page.getByRole("slider", { name: "太さを細かく変える" }).fill("1.4");
  expect(await widths(page)).toEqual(["太さ 1.4*", "太さ 3.5", "太さ 6"]);
  await page.keyboard.press("Escape");
  await stylus(page, line(200, 500, 320, 500));
  expect((await strokes(page)).at(-1).props.ink.width).toBe(1.4);
  await reopen(page);
  expect(await widths(page)).toEqual(["太さ 1.4*", "太さ 3.5", "太さ 6"]);
  // The lines of figures have five widths, as on the PC.
  await pick(page, "図形");
  await button(page, "太さ 3.5").click();
  await page.getByRole("slider", { name: "太さを細かく変える" }).fill("4");
  await page.keyboard.press("Escape");
  await stylus(page, line(200, 560, 420, 560));
  await expect.poll(async () => shapesOf(await saved(page)).at(-1).props.size).toBe("xl");
});

for (const [name, width, height] of [["landscape", 1194, 834], ["portrait", 834, 1194]] as const) test(`${name}: the islands lie beside the list of pages and beside the questions to SIGMA AI`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  const beside = async (panel: Locator) => {
    const own = await box(panel);
    for (const one of [history(page), island(page)]) {
      const at = await box(one);
      expect(at.x >= own.x + own.width || at.x + at.width <= own.x || at.y >= own.y + own.height || at.y + at.height <= own.y).toBe(true);
    }
    expect(await faults(page)).toEqual([]);
  };
  await openToAsk(page);
  const asked = await ask(page);
  await beside(asked);
  await asked.getByRole("button", { name: "閉じる" }).click();
  await button(page, "ページ一覧").click();
  await expect(page.locator(".notebook-side[data-open]")).toBeVisible();
  await pick(page, "書く");
  await expect.poll(async () => (await box(history(page))).x).toBeGreaterThan(100);
  await beside(page.locator(".notebook-side[data-open]"));
});

test("while the pencil writes, an island beside it turns faint and none takes a touch; they come back after it", async ({ page }) => {
  await open(page, note());
  const own = await box(island(page)), y = own.y + own.height + 24;
  const opacity = (at: Locator) => at.evaluate(el => Number(getComputedStyle(el).opacity));
  await stylus(page, line(own.x + 60, y, own.x + 200, y), { lift: false });
  await expect.poll(() => opacity(island(page))).toBeLessThan(.2);
  expect(await island(page).evaluate(el => getComputedStyle(el).pointerEvents)).toBe("none");
  // A stroke goes on below it.
  await stylus(page, line(own.x + 200, y, own.x + 260, own.y + 20), { down: false });
  await expect.poll(async () => shapesOf(await saved(page)).length).toBe(1);
  await expect.poll(() => opacity(island(page))).toBe(1);
  // Far from it, nothing changes but that it takes no touch.
  await stylus(page, line(own.x + 60, y + 500, own.x + 200, y + 500), { lift: false });
  await page.waitForTimeout(250);
  expect(await opacity(island(page))).toBe(1);
  expect(await island(page).evaluate(el => getComputedStyle(el).pointerEvents)).toBe("none");
  await stylus(page, [[own.x + 200, y + 500]], { down: false });
  expect(await island(page).evaluate(el => getComputedStyle(el).pointerEvents)).toBe("auto");
});

test("a page begins under the islands with its blank edge, and can be pulled out from under them", async ({ page }) => {
  await open(page, filledNote(3, 0));
  const bar = await box(page.locator(".notebook-tools")), paper = await box(page.locator(".page-canvas").first());
  expect(paper.y).toBeGreaterThanOrEqual(bar.y + bar.height);
  const undo = await box(history(page));
  expect(paper.y).toBeLessThan(undo.y + undo.height);
  await page.locator(".editor-canvas").evaluate(el => el.scrollTo(0, 0));
  await expect.poll(async () => (await box(page.locator(".page-canvas").first())).y).toBeGreaterThan(undo.y + undo.height + 8);
});

test("the arrows say what comes back, and what is done once more; so do their hints", async ({ page }) => {
  await open(page, note());
  const arrows = () => named(history(page)), back = history(page).getByRole("button").first(), again = history(page).getByRole("button").last();
  expect(await arrows()).toEqual(["直前の操作を戻す", "戻した操作をやり直す"]);
  // Pressed before the stroke has come into the note: the name changes between the touch and the click, which still counts.
  await stylus(page, line(300, 420, 460, 470));
  await back.click();
  await expect.poll(async () => (await strokes(page)).length).toBe(0);
  await stylus(page, line(300, 420, 460, 470));
  await expect.poll(arrows).toEqual(["書いた線を戻す", "戻した操作をやり直す"]);
  await back.click();
  await expect.poll(arrows).toEqual(["直前の操作を戻す", "線の書き込みをやり直す"]);
  await again.click();
  await button(page, "図形").click();
  await pick(page, "四角形");
  await stylus(page, line(300, 620, 460, 720));
  await expect.poll(arrows).toEqual(["足した図形を戻す", "戻した操作をやり直す"]);
  await stylus(page, [[300, 670]]);
  await stylus(page, line(380, 670, 440, 700));
  await expect.poll(arrows).toEqual(["動かした図形を戻す", "戻した操作をやり直す"]);
  await back.click();
  await expect.poll(arrows).toEqual(["足した図形を戻す", "図形の移動をやり直す"]);
  await button(page, "消しゴム").click();
  await stylus(page, line(380, 400, 380, 500));
  await expect.poll(arrows).toEqual(["消した線を戻す", "戻した操作をやり直す"]);
  const { x, y, width, height } = await box(back);
  await hold(page, [x + width / 2, y + height / 2], "touch");
  await expect(page.getByRole("tooltip")).toHaveText("消した線を戻す2本指のタップでも戻せる");
});

test("what is chosen has pictures alone, with names and hints, and the colors and widths of its kind", async ({ page }) => {
  await open(page, note());
  await stylus(page, line(300, 420, 460, 470));
  await button(page, "なげなわ").click();
  await stylus(page, [[270, 390], [500, 390], [500, 500], [270, 500], [270, 392]]);
  const bar = page.getByRole("toolbar", { name: "選んだものの操作" }), of = (name: string) => bar.getByRole("button", { name, exact: true });
  await expect(bar).toBeVisible();
  await expect.poll(() => named(bar)).toEqual(["SIGMA AI に質問", "色", "コピー", "複製", "削除", "その他"]);
  for (const one of await bar.getByRole("button").all()) expect(await box(one)).toMatchObject({ width: expect.closeTo(44, 1), height: expect.closeTo(44, 1) });
  await of("色").click();
  const chosen = () => bar.locator(".notebook-action-style button").evaluateAll(all => all.map(el => el.getAttribute("aria-label")! + (el.getAttribute("aria-pressed") === "true" ? "*" : "")));
  expect(await chosen()).toEqual(["色 1*", "色 2", "色 3", "色 4", "色を追加", "太さ 2", "太さ 3.5*", "太さ 6"]);
  // A color from "＋" comes to the chosen strokes and stands beside the basic ones, here and in the island of the pen.
  await of("色を追加").click();
  await pop(page, "色 6").click();
  await expect.poll(async () => (await strokes(page)).map(s => s.props.color)).toEqual(["#d97b1f"]);
  expect((await chosen()).slice(0, 6)).toEqual(["色 1", "色 2", "色 3", "色 4", "色 6*", "色を追加"]);
  // The width it has, pressed again, is set finely: one step of undo when the slider is let go.
  await of("太さ 3.5").click();
  const slider = page.getByRole("slider", { name: "太さを細かく変える" });
  await slider.fill("7.5");
  await slider.dispatchEvent("pointerup");
  await expect.poll(async () => (await strokes(page)).map(s => (s.props.ink as { width: number }).width)).toEqual([7.5]);
  await page.keyboard.press("Escape");
  await expect.poll(() => named(history(page))).toEqual(["線の変更を戻す", "戻した操作をやり直す"]);
  await button(page, "書く").click();
  expect(await colors(page)).toEqual(["色 1*", "色 2", "色 3", "色 4", "色 6"]);
});

test("the bar of a figure is pictures alone in every window, and the question to SIGMA AI is a circle there", async ({ page }) => {
  await open(page, note());
  await pick(page, "図形");
  await pick(page, "四角形");
  await stylus(page, line(120, 420, 280, 520));
  await stylus(page, [[120, 470]]);
  const bar = page.getByRole("toolbar", { name: "選んだものの操作" });
  await expect(bar).toBeVisible();
  for (const [width, height] of WINDOWS) {
    await page.setViewportSize({ width, height });
    await expect.poll(async () => { const at = await box(bar); return at.x >= 0 && at.x + at.width <= width; }, `${width}`).toBe(true);
    await expect.poll(() => named(bar), `${width}`).toEqual(["SIGMA AI に質問", "枠線", "内部塗りつぶし", "線種（現在: 実線）", "線幅（現在: 中）", "コメントを追加", "書式", "複製", "削除", "その他"]);
    expect(await bar.getByRole("button").evaluateAll(all => all.map(el => el.getBoundingClientRect()).filter(({ width, height }) => Math.round(width) !== 44 || Math.round(height) !== 44).length), `${width}`).toBe(0);
    // Its black face, within the room which can be pressed: as wide as high, and round.
    const [wide, high, round] = await bar.getByRole("button", { name: "SIGMA AI に質問" }).evaluate(el => {
      const { paddingLeft, paddingTop, borderTopLeftRadius } = getComputedStyle(el);
      return [el.clientWidth - 2 * parseFloat(paddingLeft), el.clientHeight - 2 * parseFloat(paddingTop), parseFloat(borderTopLeftRadius)];
    });
    expect([wide, round >= 22], `${width}`).toEqual([high, true]);
  }
});

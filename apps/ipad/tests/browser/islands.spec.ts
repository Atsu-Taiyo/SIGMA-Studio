import { expect, test, type Locator, type Page } from "@playwright/test";
import { ask, open as openToAsk } from "./ask-page";
import { pull, zoomed } from "./fingers";
import { filledNote } from "./fixtures";
import { action, apart, hold } from "./material";
import { button, eraserButton, KINDS, line, LONG, named, open, openEraser, pick, reopen, sample, saved, settled, shapesOf, strokes, stylus, text, writeAt, type At } from "./notebook";

/** Undo and redo, and the settings of the tool in hand, in islands over the paper. */
const history = (page: Page) => page.locator("[data-island=history]"), island = (page: Page) => page.locator("[data-island=tool]");
const box = async (at: Locator) => (await at.boundingBox())!;
const note = () => sample([text("p_a", "等差数列の和"), text("p_b", "初項 a、公差 d の数列")]);
/** Landscape and portrait of an 11 inch iPad, of the mini, of the owner's, and the narrow windows beside another app. */
const WINDOWS = [[1194, 834], [834, 1194], [820, 1180], [1133, 744], [744, 1133], [507, 834], [375, 834], [320, 834]] as const;
const TOOLS = ["書く", "消しゴム", "なげなわ", "図形", "テキスト・数式", "赤のポインタ"];
/** The edges of the screen where the settings can lie, as the menu of their grip calls them. */
const DOCKS = { top: "上に置く", bottom: "下に置く", left: "左に置く", right: "右に置く" } as const;
type Dock = keyof typeof DOCKS;
const docks = Object.keys(DOCKS) as Dock[];
const edge = (page: Page) => page.locator(".notebook-islands").getAttribute("data-dock");
/** They lie at this edge from before. */
const docked = (page: Page, dock: Dock) => page.addInitScript(dock => localStorage.setItem("sigma-notebook-inks", localStorage.getItem("sigma-notebook-inks") ?? JSON.stringify({ dock })), dock);

/** What is wrong with the islands as they are: too small, not at their edge, beyond the window or its island, on another one, without a name or a hint. */
const faults = (page: Page) => page.evaluate(() => {
  const found: string[] = [], seen = (el: Element) => el.getClientRects().length > 0;
  const islands = Array.from(document.querySelectorAll<HTMLElement>(".notebook-island")), { dock } = document.querySelector<HTMLElement>(".notebook-islands")!.dataset;
  const boxes = islands.map(el => el.getBoundingClientRect()), bar = document.querySelector(".notebook-file")!.getBoundingClientRect();
  if (boxes.length !== 2) found.push(`${boxes.length} islands`);
  const [undo, tool] = boxes;
  if (tool.left < undo.right + 4 && tool.top < undo.bottom + 4) found.push("one island on the other");
  const from = { top: tool.top - bar.bottom, bottom: innerHeight - tool.bottom, left: tool.left, right: innerWidth - tool.right }[dock!]!;
  if (!document.querySelector(".notebook-side[data-open], .tablet-ask") && (from < 7.5 || from > 32.5)) found.push(`${from} from its edge, ${dock}`);
  islands.forEach((el, i) => {
    const own = boxes[i], sign = innerWidth < 360 && el.matches("[data-island=history]") && el.children.length > 2;
    if (own.left < 4 || own.right > innerWidth - 4 || own.bottom > innerHeight - 4) found.push(`${el.dataset.island} beyond the window: ${own.left}–${own.right}, –${own.bottom}`);
    /** At the sides of the screen the buttons stand one below the other. */
    const upright = el.matches("[data-island=tool]") && (dock === "left" || dock === "right"), along = ({ left, right, top, bottom }: DOMRect) => upright ? [top, bottom] : [left, right];
    if (own.top < bar.bottom + 4 || (upright ? own.width : own.height) !== (sign ? 92 : 48)) found.push(`${el.dataset.island} at ${own.top}, ${own.width}×${own.height}`);
    const [start, end] = along(own);
    let last = start - 1, line = 0;
    for (const one of Array.from(el.querySelectorAll<HTMLElement>("button")).filter(seen)) {
      const at = one.getBoundingClientRect(), { top, bottom, width, height } = at, [first, then] = along(at), name = one.getAttribute("aria-label");
      // Only the sign that a finger writes begins a line of its own, in the narrowest windows.
      if (sign && line && top >= line) last = start - 1;
      line = bottom - 1;
      if (top < own.top || bottom > own.bottom || at.left < own.left || at.right > own.right) found.push(`${name}: ${at.left}–${at.right}, ${top}–${bottom} in ${own.left}–${own.right}, ${own.top}–${own.bottom}`);
      // The grip is reached from the edge of the island as well (`::before`).
      if ((upright ? width : height) < 44 || (upright ? height : width) < (one.matches(".notebook-grip") ? 28 : 44)) found.push(`${name}: ${width}×${height}`);
      if (first < last - .5 || then > end + .5) found.push(`${name}: ${first}–${then} after ${last}, in ${start}–${end}`);
      if (!name || one.textContent!.trim() && !one.matches(".notebook-text-size")) found.push(`${name || "?"}: shows “${one.textContent}”`);
      last = then;
    }
  });
  return found;
});
/** Sends the settings to an edge from the menu of their grip, and waits until they have glided there. */
async function put(page: Page, dock: Dock) {
  await page.locator(".notebook-grip").click();
  await page.getByRole("menuitemradio", { name: DOCKS[dock], exact: true }).click();
  await expect.poll(() => edge(page)).toBe(dock);
  await island(page).evaluate(async el => { await Promise.allSettled(el.getAnimations().map(glide => glide.finished)); });
  await expect.poll(() => faults(page), dock).toEqual([]);
}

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

// What is left out where there is less room is in `island-room.test.ts`. Here it is seen in the lowest window, in the highest and in the narrowest.
for (const dock of ["bottom", "left", "right"] as const) test(`${dock}: the settings of every tool fit there in every window, and begin at the same place for every kind of pen`, async ({ page }) => {
  await docked(page, dock);
  await open(page, note());
  for (const [width, height] of [[1133, 720], [834, 1194], [375, 834], [320, 834]]) {
    await page.setViewportSize({ width, height });
    await pick(page, "書く");
    await expect.poll(() => faults(page), `${width}×${height}`).toEqual([]);
    const first = () => box(island(page).locator(".notebook-row button").first()), { x, y } = await first();
    for (const kind of KINDS) {
      await pick(page, kind);
      expect(await faults(page), `${kind}, ${width}×${height}`).toEqual([]);
      const now = await first();
      expect([now.x, now.y].map(Math.round), `${kind}, ${width}×${height}`).toEqual([x, y].map(Math.round));
    }
    for (const name of TOOLS) { await pick(page, name); expect(await faults(page), `${name}, ${width}×${height}`).toEqual([]); }
  }
});

test("the settings are pulled to another edge by their grip or by any button, or thrown there, and are there the next time as well", async ({ page }) => {
  await open(page, note());
  const { width, height } = page.viewportSize()!, start = await colors(page);
  const middle = async (of: Locator): Promise<At> => { const at = await box(of); return [at.x + at.width / 2, at.y + at.height / 2]; };
  const there: Record<Dock, At> = { top: [width * .6, 130], bottom: [width / 2, height - 50], left: [40, height * .6], right: [width - 40, height * .4] };
  const landed = async (dock: Dock) => { await expect.poll(() => faults(page), dock).toEqual([]); expect(await edge(page)).toBe(dock); };
  await page.mouse.move(...await middle(page.locator(".notebook-grip")));
  await page.mouse.down();
  await page.mouse.move(...there.left, { steps: 8 });
  // Still in the hand it stands as it will there, and the place where it lands shows.
  const held = await box(island(page)), place = await box(page.locator(".notebook-berth[data-pulled]"));
  expect([held.width, place.width, Math.round(place.x)]).toEqual([48, 48, 8]);
  await page.mouse.up();
  await landed("left");
  // With a finger, by a color: that one is not chosen.
  const finger = async (by: Locator, [toX, toY]: At, how?: Parameters<typeof pull>[3]) => { const [x, y] = await middle(by); await pull(page, [x, y], [toX - x, toY - y], how); };
  await finger(island(page).getByRole("button", { name: "色 3", exact: true }), there.bottom);
  await landed("bottom");
  await finger(page.locator(".notebook-fold"), there.right);
  await landed("right");
  expect([await colors(page), await button(page, "設定を閉じる").count()]).toEqual([start, 1]);
  await page.reload();
  await expect(page.locator(".editor-canvas .page-canvas")).toBeVisible();
  await landed("right");
  // Thrown, it goes on to the edge it was thrown at.
  const [x, y] = await middle(page.locator(".notebook-grip"));
  await pull(page, [x, y], [-160, 0], { steps: 5, rest: 0 });
  await landed("left");
  await button(page, "設定を閉じる").click();
  await finger(button(page, "設定を開く"), there.top);
  await landed("top");
  // The color which a mouse has hold of goes when the pencil takes the eraser: they go back to their edge.
  await button(page, "設定を開く").click();
  await page.mouse.move(...await middle(island(page).getByRole("button", { name: "色 3", exact: true })));
  await page.mouse.down();
  await page.mouse.move(width / 2, height / 2, { steps: 8 });
  await expect(page.locator(".notebook-berth[data-pulled]")).toBeVisible();
  await page.evaluate(() => { window.dispatchEvent(new CustomEvent("sigma-pencil-action", { detail: { gesture: "tap", system: "eraser" } })); });
  await landed("top");
  await page.mouse.up();
});

test("a press which slips a little, a slider which has opened from them and a finger which rests on a button pull nothing", async ({ page }) => {
  await open(page, note());
  const drag = async (by: Locator, x: number, y: number) => {
    const at = await box(by), from: At = [at.x + at.width / 2, at.y + at.height / 2];
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(from[0] + x, from[1] + y, { steps: 6 });
    await page.mouse.up();
  };
  await drag(island(page).getByRole("button", { name: "色 2", exact: true }), 6, 8);
  expect(await colors(page)).toEqual(["色 1", "色 2*", "色 3", "色 4"]);
  await button(page, "太さ 3.5").click();
  const slider = page.getByRole("slider", { name: "太さを細かく変える" });
  await drag(slider, 60, 300);
  await expect(slider).toBeVisible();
  await page.keyboard.press("Escape");
  const rested = await box(button(page, "ボールペン"));
  await page.mouse.move(rested.x + 22, rested.y + 22);
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.move(rested.x - 40, rested.y + 500, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => faults(page)).toEqual([]);
  expect(await edge(page)).toBe("top");
});

for (const dock of docks) test(`${dock}: what opens from the settings lies over the paper beside them, inside the window`, async ({ page }) => {
  await docked(page, dock);
  await open(page, note());
  const lies = async (what: string) => {
    const opened = page.locator(".notebook-pop, [role=menu]").last(), { width, height } = page.viewportSize()!;
    await expect(opened).toBeVisible();
    await expect.poll(async () => {
      const at = await box(opened), own = await box(island(page)), bar = await box(page.locator(".notebook-file"));
      const beside = { top: at.y - own.y - own.height, bottom: own.y - at.y - at.height, left: at.x - own.x - own.width, right: own.x - at.x - at.width }[dock];
      return beside >= 0 && at.x >= 8 && at.y >= bar.y + bar.height && at.x + at.width <= width - 7.5 && at.y + at.height <= height - 7.5;
    }, `${what}, ${width}`).toBe(true);
  };
  const press = async (of: Locator, what: string) => { await of.click(); await lies(what); await of.click(); };
  const figures = island(page).locator("[aria-haspopup=menu]:not(.notebook-grip)");
  for (const [width, height] of [[1194, 834], [375, 834], [320, 834]]) {
    await page.setViewportSize({ width, height });
    await pick(page, "書く");
    await press(button(page, "色を追加"), "colors");
    for (const [one, what] of [[island(page).locator(".notebook-size[aria-pressed=true]"), "widths"], [island(page).locator(".notebook-folded"), "kinds"], [page.locator(".notebook-grip"), "edges"]] as const) if (await one.count()) await press(one, what);
    await openEraser(page);
    await lies("eraser");
    await eraserButton(page).click();
    await pick(page, "赤のポインタ");
    const ways = island(page).locator(".notebook-folded");
    if (await ways.count()) await press(ways, "ways of the pointer");
    await pick(page, "図形");
    await press(figures, "figures");
  }
  // While they are open the window gets wider and narrower again. With more room or less their button is drawn anew.
  await figures.click();
  for (const [width, height] of [[834, 1194], [320, 834]]) { await page.setViewportSize({ width, height }); await lies("open figures"); }
});

test("the menu of the edges closes when the window gets too narrow for the grip", async ({ page }) => {
  await page.setViewportSize({ width: 834, height: 1194 });
  await open(page, note());
  const grip = page.locator(".notebook-grip"), edges = page.getByRole("menuitemradio");
  await grip.click();
  await expect(edges).toHaveCount(4);
  await page.setViewportSize({ width: 375, height: 834 });
  await expect(grip).toHaveCount(0);
  await expect(edges).toHaveCount(0);
  await page.setViewportSize({ width: 834, height: 1194 });
  await expect(grip).toBeVisible();
  await expect(edges).toHaveCount(0);
});

test("at a side the page fits beside the settings, and a larger one is pulled out from under them; so is its end where they are at the bottom", async ({ page }) => {
  await page.setViewportSize({ width: 834, height: 1194 });
  await open(page, sample(Array.from({ length: 40 }, (_, i) => text("p_" + i, LONG))));
  const paper = () => box(page.locator(".page-canvas").first()), scroller = page.locator(".editor-canvas"), before = await paper();
  /** How far the page lies from the settings. */
  const beside = async (dock: Dock) => { const at = await paper(), own = await box(island(page)); return Math.round(dock === "left" ? at.x - own.x - own.width : own.x - at.x - at.width); };
  for (const dock of ["left", "right"] as const) {
    await put(page, dock);
    await expect.poll(() => beside(dock), dock).toBe(8);
    const { width } = await paper();
    expect(width).toBeGreaterThan(700);
    await zoomed(page, 1.6);
    await settled(page);
    expect((await paper()).width).toBeGreaterThan(1000);
    await scroller.evaluate((el, dock) => el.scrollTo(dock === "left" ? 0 : el.scrollWidth, 0), dock);
    await expect.poll(() => beside(dock), dock).toBeGreaterThanOrEqual(0);
    await button(page, "その他").click();
    await button(page, "画面の幅に合わせる").click();
    await button(page, "その他").click();
    await expect.poll(async () => Math.round((await paper()).width)).toBe(Math.round(width));
  }
  await put(page, "bottom");
  await expect.poll(async () => Math.round((await paper()).width)).toBe(Math.round(before.width));
  await scroller.evaluate(el => el.scrollTo(0, el.scrollHeight));
  await expect.poll(async () => { const at = await paper(); return (await box(island(page))).y - at.y - at.height; }).toBeGreaterThanOrEqual(0);
});

for (const dock of ["bottom", "left", "right"] as const) test(`${dock}: the bars beside what is chosen and beside the text being written, and a notice, keep clear of the settings in a narrow window`, async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 834 });
  await docked(page, dock);
  await open(page, sample(Array.from({ length: 12 }, (_, i) => text("p_" + i, LONG)), [], "2.1"));
  const bar = page.locator(".notebook-actions");
  const clear = (wide = 43.5) => expect.poll(async () => {
    const at = await box(bar), buttons = await bar.locator("button").evaluateAll(all => all.map(el => el.getBoundingClientRect()).filter(box => box.width));
    return apart(at, await box(island(page))) && apart(at, await box(history(page))) && at.x >= 0 && at.x + at.width <= 375
      && buttons.every(one => one.width > wide && one.height > 43.5 && one.left >= at.x && one.right <= at.x + at.width);
  }).toBe(true);
  const own = await box(island(page)), paper = await box(page.locator(".page-canvas").first());
  // As near to the settings as there is paper.
  const x = dock === "right" ? paper.x + paper.width - 70 : paper.x + 20, y = dock === "bottom" ? paper.y + paper.height - 30 : own.y + own.height / 2;
  await stylus(page, line(x, y, x + 40, y));
  await button(page, "なげなわ").click();
  await stylus(page, [[x - 8, y - 12], [x + 48, y - 12], [x + 48, y + 12], [x - 8, y + 12], [x - 8, y - 10]]);
  await expect(bar).toBeVisible();
  await clear();
  await action(page, "色").click();
  await clear();
  await button(page, "テキスト・数式").click();
  await writeAt(page, x + 10, paper.y + 90, "追加");
  await expect(bar.and(page.locator("[data-text]"))).toBeVisible();
  // The card for the letters has its rows here as well: beside the settings at a side its buttons are a little narrower.
  await clear(dock === "bottom" ? 43.5 : 39);
  await (await openEraser(page)).getByRole("button", { name: "このページの書き込みを消す" }).click();
  await expect(button(page, "消した書き込みを戻す")).toBeVisible();
  const notice = page.locator("[data-toast]:not([data-toast=empty])"), at = await box(notice);
  expect([apart(at, await box(island(page))), at.x >= 0, at.x + at.width <= 375]).toEqual([true, true, true]);
  expect(await notice.locator("[data-toast-message]").evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
});

for (const where of ["body", "box"] as const) test(`the line which is written in the ${where} stays in sight above the settings at the bottom`, async ({ page }) => {
  // As low as above the keyboard of an iPad in landscape.
  await page.setViewportSize({ width: 1194, height: 410 });
  await docked(page, "bottom");
  await open(page, sample([text("p_a", "等差数列の和")], [], "2.1"));
  await button(page, "テキスト・数式").click();
  /** The line with the caret is below the bar and above the settings. */
  const seen = () => page.evaluate(() => {
    const { anchorNode } = window.getSelection()!, line = (anchorNode instanceof Element ? anchorNode : anchorNode!.parentElement!).closest("p")!.getBoundingClientRect();
    return line.top >= document.querySelector(".editor-canvas")!.getBoundingClientRect().top && line.bottom <= document.querySelector(".notebook-berth")!.getBoundingClientRect().top;
  });
  const body = await box(page.locator('.page-flow [data-sigma-doc-id="p_a"]').first());
  await writeAt(page, ...where === "body" ? [body.x + 60, body.y + 10] as const : [850, 250] as const);
  await page.keyboard.press("End");
  for (let i = 0; i < 12; i++) await page.keyboard.press("Enter");
  await page.keyboard.type("書いた行");
  await expect.poll(seen).toBe(true);
  // And with the arrows, after a finger has pulled the paper back.
  await pull(page, [1050, 150], [0, 160]);
  await expect.poll(seen).toBe(false);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowDown");
  await expect.poll(seen).toBe(true);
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

for (const [name, width, height] of [["landscape", 1194, 834], ["portrait", 834, 1194]] as const) test(`${name}: the islands lie beside the list of pages and beside the questions to SIGMA AI, at every edge`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  const beside = async (panel: Locator) => {
    for (const dock of [...docks.slice(1), docks[0]]) {
      await put(page, dock);
      for (const one of [history(page), island(page)]) expect(apart(await box(one), await box(panel)), dock).toBe(true);
    }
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

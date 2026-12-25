import { expect, test, type Locator, type Page } from "@playwright/test";
import { landOnce, pull, touch } from "./fingers";
import { button, geo, glyph, LONG, open, pick, sample, saved, settled, shapesOf, stylus, text } from "./notebook";
import { everything, find, type At, type Place } from "./one-finger";

/**
 * Two fingers are for the paper, whatever lies under them. They never land at once, and what the first one has begun by then is
 * called off (`use-two-fingers.ts`). One finger alone moves what is chosen.
 */
const ROOM = ".tablet-editor:not([hidden]) .editor-canvas";
const place = (page: Page, name: Place) => page.evaluate(find, name);
const middle = async (of: Locator): Promise<At> => { const { x, y, width, height } = (await of.boundingBox())!; return [x + width / 2, y + height / 2]; };
/** What a finger lands on: a handle by its name, or the figure itself. */
const on = (page: Page, name: string) => name === "図形" ? place(page, "選んでいる物") : middle(page.locator(`[data-grip="${name}"]`));
/** Where the second one lands. */
const SECOND: Record<string, (page: Page) => Promise<At>> = {
  "空いた紙": page => place(page, "空いた紙"),
  "同じ図形": async page => { const [x, y] = await place(page, "選んでいる物"); return [x + 40, y - 20]; },
  "図形の操作の帯": async page => { const { x, y, height } = (await page.locator(".notebook-actions").boundingBox())!; return [x + 20, y + height / 2]; },
  "道具の島": page => middle(page.locator(".notebook-primary-tools").first()),
  "紙の外": page => place(page, "紙の外"),
};
/** A figure as the note keeps it. */
async function kept(page: Page, id: string) {
  const { x, y, rotation, props: { w, h } } = shapesOf(await saved(page)).find(shape => shape.id === id);
  return { x, y, rotation, w, h };
}
const paper = (page: Page) => page.evaluate(room => {
  const view = document.querySelector(room)!, canvas = view.querySelector<HTMLElement>(".whiteboard-canvas") ?? view.querySelector<HTMLElement>(".page-canvas")!;
  const { left, top, width } = canvas.getBoundingClientRect();
  return { left, top, scale: width / canvas.offsetWidth };
}, ROOM);
/** From here on: how far the figure is seen away from where it lies on the paper, or in another size, whenever something is drawn. */
const watch = (page: Page, id: string) => page.evaluate(([room, id]) => {
  const view = document.querySelector(room)!, canvas = view.querySelector<HTMLElement>(".whiteboard-canvas") ?? view.querySelector<HTMLElement>(".page-canvas")!;
  const figure = () => view.querySelector(`.overlay-shape[data-overlay-shape-id="${id}"]:not(.notebook-preview *, .notebook-reshaped *)`)!, place = () => {
    const at = figure().getBoundingClientRect(), of = canvas.getBoundingClientRect(), scale = of.width / canvas.offsetWidth;
    return [(at.x - of.x) / scale, (at.y - of.y) / scale, at.width / scale, at.height / scale];
  };
  const from = place(), seen = { far: 0 };
  new MutationObserver(() => {
    // While a handle is pulled a copy is drawn in its place.
    const copied = getComputedStyle(figure()).visibility === "hidden";
    seen.far = Math.max(seen.far, copied ? Infinity : 0, ...place().map((way, i) => Math.abs(way - from[i])));
  }).observe(view, { subtree: true, attributes: true, childList: true });
  Object.assign(window, { seen });
}, [ROOM, id] as const);
const strayed = (page: Page) => page.evaluate(() => (window as unknown as { seen: { far: number } }).seen.far);
/** On the pages iPadOS zooms, and the app tells of it. This browser does not. A board zooms itself, with the fingers alone. */
const tell = (page: Page, detail: object) => page.evaluate(detail => { window.dispatchEvent(new CustomEvent("sigma-pinch", { detail })); }, detail);

/**
 * The first finger lands and strays a little, as it does until the second one is there. They go apart and back again, and leave.
 * Tells how much larger the paper was in between.
 */
async function pinch(page: Page, first: At, second: At, { board, stray = [6, 5] }: { board: boolean; stray?: At }) {
  await touch(page, "touchStart", first);
  for (let part = .25; part <= 1; part += .25) { await touch(page, "touchMove", [first[0] + stray[0] * part, first[1] + stray[1] * part]); await page.waitForTimeout(12); }
  const from: At = [first[0] + stray[0], first[1] + stray[1]], far = Math.hypot(second[0] - from[0], second[1] - from[1]), way: At = [(second[0] - from[0]) / far, (second[1] - from[1]) / far];
  const apart = (by: number): At[] => [[from[0] - way[0] * by, from[1] - way[1] * by], [second[0] + way[0] * by, second[1] + way[1] * by]];
  const between = { x: (from[0] + second[0]) / 2, y: (from[1] + second[1]) / 2 }, { scale } = await paper(page);
  await touch(page, "touchStart", ...apart(0));
  if (!board) await tell(page, { phase: "began", scale: 1, ...between });
  let largest = 0;
  for (const by of [8, 16, 24, 32, 40, 30, 20, 10, 0]) {
    await touch(page, "touchMove", ...apart(by));
    if (!board) await tell(page, { phase: "changed", scale: (far + 2 * by) / far, ...between });
    largest = Math.max(largest, (await paper(page)).scale / scale);
  }
  await touch(page, "touchEnd", ...apart(0));
  if (!board) await tell(page, { phase: "ended" });
  await settled(page);
  // A page takes the width of the screen again when it is left close to it.
  return { largest, expected: (far + 80) / far };
}
/** A finger has tapped the figure, which is chosen now. */
async function choose(page: Page, name: Place, tool = "ボールペン") {
  await pick(page, tool);
  await page.waitForTimeout(550);
  await page.touchscreen.tap(...await place(page, name) as [number, number]);
  await expect(page.locator(".notebook-selection")).toHaveCount(1);
  await settled(page);
}
/** The editor of the boxes hands over what it has changed a moment later. */
const BOXES_MS = 400;
/** With the text tool that editor has chosen the box, and nobody writes in it. */
async function chooseBox(page: Page) {
  await pick(page, "テキスト・数式");
  await page.waitForTimeout(550);
  await page.touchscreen.tap(...await place(page, "文字の箱") as [number, number]);
  // Only a box which has the focus takes the key.
  await expect(page.locator('[data-overlay-shape-id="words"] [contenteditable=true]')).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator('.overlay-shape.selected[data-overlay-shape-id="words"]:not(:has([contenteditable=true]))')).toHaveCount(1);
  await settled(page);
}

test.beforeEach(({ page }) => landOnce(page));

for (const board of [false, true]) test.describe(board ? "ホワイトボード" : "ページ", () => {
  for (const first of ["図形", "se", "e", "turn"]) test(`選んだ図形の${first === "図形" ? "上" : `つまみ (${first})`} に先に触れた指にもう1本が加わると、図形は1pxも動かず、紙だけが拡大される`, async ({ page }) => {
    await open(page, everything({ board }));
    const lay = await kept(page, "filled");
    await choose(page, "塗った図形");
    // One finger alone moves it. That is the one step which can be undone at the end.
    await pull(page, await place(page, "選んでいる物"), [22, 16]);
    await settled(page);
    const moved = await kept(page, "filled");
    expect(Math.hypot(moved.x - lay.x, moved.y - lay.y)).toBeGreaterThan(15);
    for (const [name, where] of Object.entries(SECOND)) {
      await watch(page, "filled");
      const { largest, expected } = await pinch(page, await on(page, first), await where(page), { board });
      expect(await strayed(page), `${name}: as far as it was seen away`).toBeLessThan(.5);
      expect(largest, `${name}: as large as the paper was`).toBeCloseTo(expected, 1);
      expect(await kept(page, "filled"), name).toEqual(moved);
      await expect(page.locator(".notebook-selection"), name).toHaveCount(1);
    }
    await button(page, "取り消す").click();
    await expect.poll(() => kept(page, "filled")).toEqual(lay);
  });

  test("もう動き始めていた図形も、2本目の指がどこに付いても元の所へ戻り、選んだままになる", async ({ page }) => {
    await open(page, everything({ board }));
    // The tool which draws figures gives up what it was drawing as well. Here that is nothing.
    await choose(page, "塗った図形", "図形");
    const lay = await kept(page, "filled");
    for (const [name, where] of Object.entries(SECOND)) {
      await watch(page, "filled");
      await pinch(page, await place(page, "選んでいる物"), await where(page), { board, stray: [36, 30] });
      expect(await strayed(page), `${name}: it had gone`).toBeGreaterThan(20);
      expect(await kept(page, "filled"), name).toEqual(lay);
      await expect(page.locator("[data-notebook-moving]"), name).toHaveCount(0);
      await expect(page.locator(".notebook-selection"), name).toHaveCount(1);
    }
  });

  test("文字の道具で選んだ箱も、1本指では動き、2本指では動かずに紙だけが拡大される", async ({ page }) => {
    await open(page, everything({ board }));
    await chooseBox(page);
    const lay = await kept(page, "words");
    await pull(page, await place(page, "文字の箱"), [26, 34]);
    await page.waitForTimeout(BOXES_MS);
    const moved = await kept(page, "words");
    expect(Math.hypot(moved.x - lay.x, moved.y - lay.y)).toBeGreaterThan(25);
    for (const name of ["空いた紙", "道具の島"]) {
      await watch(page, "words");
      const { largest, expected } = await pinch(page, await place(page, "文字の箱"), await SECOND[name](page), { board });
      expect(await strayed(page), `${name}: as far as it was seen away`).toBeLessThan(.5);
      expect(largest, `${name}: as large as the paper was`).toBeCloseTo(expected, 1);
      await page.waitForTimeout(BOXES_MS);
      expect(await kept(page, "words"), name).toEqual(moved);
    }
    await button(page, "取り消す").click();
    await expect.poll(() => kept(page, "words")).toEqual(lay);
  });

  test("図形の上から2本の指を揃えて動かすと、紙が指に付いて動き、図形は紙の同じ所にある", async ({ page }) => {
    await open(page, everything({ board }));
    await choose(page, "塗った図形");
    const lay = await kept(page, "filled"), before = await paper(page);
    await watch(page, "filled");
    for (const first of ["図形", "se"]) {
      const [x, y] = await on(page, first), from: At = [x + 3, y + 2], beside: At = [x + 90, y + 220], { top } = await paper(page);
      const both = (by: number): At[] => [[from[0], from[1] + by], [beside[0], beside[1] + by]];
      await touch(page, "touchStart", [x, y]);
      await touch(page, "touchMove", from);
      await touch(page, "touchStart", ...both(0));
      for (let by = -10; by >= -90; by -= 10) await touch(page, "touchMove", ...both(by));
      await page.waitForTimeout(100);
      await touch(page, "touchEnd", ...both(-90));
      await settled(page);
      expect((await paper(page)).top - top, first).toBeCloseTo(-90, -1);
    }
    expect((await paper(page)).scale).toBeCloseTo(before.scale, 2);
    expect(await strayed(page)).toBeLessThan(.5);
    expect(await kept(page, "filled")).toEqual(lay);
  });

  test("道具の設定の島に先に触れた指にもう1本がすぐ加わると、島は動かず、紙だけが拡大される。しばらく引いた島は引き続けられ、紙は動かない", async ({ page }) => {
    await open(page, everything({ board }));
    await pick(page, "ボールペン");
    const island = page.locator("[data-island=tool]"), [x, y] = await middle(island.getByRole("button", { name: "色 2", exact: true })), other = await place(page, "空いた紙"), lay = await island.boundingBox();
    await page.evaluate(() => {
      const seen = { far: 0 };
      new MutationObserver(() => { if (document.querySelector(".notebook-berth[data-pulled]")) seen.far++; }).observe(document.body, { subtree: true, attributes: true });
      Object.assign(window, { seen });
    });
    const { largest, expected } = await pinch(page, [x, y], other, { board });
    expect(largest).toBeCloseTo(expected, 1);
    expect(await strayed(page), "the island was pulled").toBe(0);
    expect(await island.boundingBox()).toEqual(lay);

    // The other finger lands while the first one is still above its button: this browser would give it to another one there.
    const { scale } = await paper(page), held: At = [x, y + 60], end: At = [40, 560];
    await touch(page, "touchStart", [x, y]);
    for (let by = 15; by <= 60; by += 15) { await touch(page, "touchMove", [x, y + by]); await page.waitForTimeout(100); }
    await touch(page, "touchStart", held, other);
    if (!board) await tell(page, { phase: "began", scale: 1, x: 400, y: 500 });
    for (let part = .2; part <= 1.01; part += .2) {
      await touch(page, "touchMove", [x + (end[0] - x) * part, held[1] + (end[1] - held[1]) * part], other);
      if (!board) await tell(page, { phase: "changed", scale: 1 + part / 2, x: 400, y: 500 });
    }
    expect((await paper(page)).scale, "the paper was zoomed").toBe(scale);
    await touch(page, "touchEnd", end, other);
    if (!board) await tell(page, { phase: "ended" });
    await expect(page.locator(".notebook-islands")).toHaveAttribute("data-dock", "left");
  });

  test("文字の道具で2本の指が紙をたたいても、箱はできず、入力も始まらない", async ({ page }) => {
    await open(page, everything({ board }));
    await pick(page, "テキスト・数式");
    await page.waitForTimeout(550);
    const count = shapesOf(await saved(page)).length, [x, y] = await place(page, "空いた紙"), other: At = [x + 120, y + 30];
    await touch(page, "touchStart", [x, y]);
    await page.waitForTimeout(30);
    await touch(page, "touchStart", [x, y], other);
    await page.waitForTimeout(50);
    await touch(page, "touchEnd", [x, y], other);
    await page.waitForTimeout(400);
    await settled(page);
    expect(shapesOf(await saved(page))).toHaveLength(count);
    expect(await page.evaluate(() => !!document.activeElement?.closest("[contenteditable=true]"))).toBe(false);
  });
});

test("紙を送り始めた指の後に、もう1本が選んだ図形に触れても、図形は動かない", async ({ page }) => {
  await open(page, everything());
  await choose(page, "塗った図形");
  const lay = await kept(page, "filled"), at = await place(page, "選んでいる物"), [x, y] = await place(page, "空いた紙");
  await watch(page, "filled");
  await touch(page, "touchStart", [x, y]);
  await touch(page, "touchMove", [x, y - 14]);
  // iPadOS scrolls with this one, and tells the page nothing more of it.
  await page.evaluate(([clientX, clientY]) => {
    document.elementFromPoint(clientX, clientY)!.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: 2, pointerType: "touch", isPrimary: true, clientX, clientY }));
  }, [x, y - 14] as const);
  const both = (by: number): At[] => [[x, y - 14 - by], [at[0], at[1] - by]];
  await touch(page, "touchStart", ...both(0));
  for (let by = 8; by <= 64; by += 8) await touch(page, "touchMove", ...both(by));
  await touch(page, "touchEnd", ...both(64));
  await settled(page);
  expect(await strayed(page)).toBeLessThan(.5);
  expect(await kept(page, "filled")).toEqual(lay);
});

test("1本の指は、触れたまま少しずれても図形を動かさない。動かし始めると跳ねずに付いて来て、指の下に戻る", async ({ page }) => {
  await open(page, everything());
  await choose(page, "塗った図形");
  const lay = await kept(page, "filled");
  for (const first of ["図形", "se", "turn"]) {
    const [x, y] = await on(page, first);
    await watch(page, "filled");
    await pull(page, [x, y], [5, 5]);
    await settled(page);
    expect(await strayed(page), first).toBeLessThan(.5);
    expect(await kept(page, "filled"), first).toEqual(lay);
    await expect(page.locator(".notebook-selection"), first).toHaveCount(1);
  }
  const [x, y] = await place(page, "選んでいる物"), { scale } = await paper(page), seen: number[] = [];
  await touch(page, "touchStart", [x, y]);
  // Once it has been there for a while the other finger does not come any more.
  await page.waitForTimeout(250);
  for (let by = 2; by <= 60; by += 2) {
    await touch(page, "touchMove", [x, y + by]);
    seen.push(await page.evaluate(() => parseFloat(document.querySelector<HTMLElement>('.overlay-shape[data-overlay-shape-id="filled"]')!.style.translate.split(" ")[1] ?? "0")) * scale);
  }
  await touch(page, "touchEnd", [x, y + 60]);
  await settled(page);
  expect(seen.slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
  // It comes to lie on another figure within a few pixels. Apart from that it goes no further at once than twice as far as the finger.
  for (const [i, at] of seen.entries()) expect(at - (seen[i - 1] ?? 0), `at ${2 * i + 2}`).toBeLessThan(4 + 8);
  expect((await kept(page, "filled")).y - lay.y).toBeCloseTo(60 / scale, -1);
});

test("Apple Pencil は、指ならまだ動かさない距離でも、図形とつまみを付いて来させる", async ({ page }) => {
  // Nothing else is near which it could come to lie on.
  await open(page, sample([text("p", LONG)], [geo("filled", "rectangle", [200, 700], [140, 100], { fill: "solid" })], "2.1"));
  // With this tool the pencil works on what is chosen. With a pen it writes on it.
  await choose(page, "塗った図形", "なげなわ");
  const { scale } = await paper(page);
  for (const first of ["図形", "se"]) {
    const lay = await kept(page, "filled"), [x, y] = await on(page, first);
    await stylus(page, [[x, y], [x + 3, y + 3], [x + 6, y + 6]]);
    await settled(page);
    const { x: left, w } = await kept(page, "filled");
    expect(first === "se" ? w - lay.w : left - lay.x, first).toBeCloseTo(6 / scale, 0);
  }
});

test("本文を書いている間も、2本の指は紙だけを拡大し、選んだ文字と入力の場所はそのまま残る", async ({ page }) => {
  await open(page, everything());
  await pick(page, "テキスト・数式");
  await page.waitForTimeout(550);
  const { x, y, width, height } = await glyph(page, "有界性");
  await page.touchscreen.tap(x + width / 2, y + height / 2);
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest(".page-flow [contenteditable=true]"))).toBe(true);
  await page.evaluate(() => { const selection = getSelection()!; for (let i = 0; i < 3; i++) selection.modify("extend", "forward", "character"); });
  const words = () => page.evaluate(() => getSelection()!.toString()), chosen = await words(), before = shapesOf(await saved(page));
  expect(chosen).toHaveLength(3);
  const { largest, expected } = await pinch(page, [x + width / 2, y + height / 2], await place(page, "空いた紙"), { board: false });
  expect(largest).toBeCloseTo(expected, 1);
  expect(await words()).toBe(chosen);
  expect(await page.evaluate(() => !!document.activeElement?.closest(".page-flow [contenteditable=true]"))).toBe(true);
  expect(shapesOf(await saved(page))).toEqual(before);
});

test("ホワイトボードの箱に書いている間も、箱の中から始めた2本の指でボードを拡大でき、書いている所はそのまま", async ({ page }) => {
  await open(page, everything({ board: true }));
  await pick(page, "テキスト・数式");
  await page.waitForTimeout(550);
  const at = await place(page, "文字の箱"), box = page.locator('[data-overlay-shape-id="words"] [contenteditable=true]');
  await page.touchscreen.tap(...at as [number, number]);
  await expect(box).toBeFocused();
  const lay = await kept(page, "words");
  const { largest, expected } = await pinch(page, at, await place(page, "空いた紙"), { board: true });
  expect(largest).toBeCloseTo(expected, 1);
  await expect(box).toBeFocused();
  await page.keyboard.type("x");
  await expect(box).toContainText("x");
  expect(await kept(page, "words")).toEqual(lay);
});

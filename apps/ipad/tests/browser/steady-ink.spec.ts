import { expect, test, type Page } from "@playwright/test";
import { button, glyph, line, LONG, pencil, sample, shape, slowPage, stylus, stylusTap, text } from "./notebook";
import { inkInApp, openInApp } from "./fixtures";

/**
 * The document says where a stroke was written, and its pin says where it is now. Until the pages are laid out again the
 * page must not go back to the first: that showed for a frame, and every stroke of the note was drawn twice.
 */
const note = () => sample([text("p_a", LONG), text("p_b", LONG)], [], "2.1");

/** Where the stroke is in every frame the page shows from now on. The size of a mark changes once a frame, after all other work and before it is painted. */
const watch = (page: Page, id: string) => page.evaluate(id => {
  const seen: number[] = [], mark = document.body.appendChild(document.createElement("i"));
  mark.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none";
  const look = new ResizeObserver(() => seen.push(Math.round(document.querySelector(`.editor-canvas [data-overlay-shape-id="${id}"]`)?.getBoundingClientRect().left ?? NaN)));
  look.observe(mark);
  let on = true;
  const frame = () => { mark.style.width = mark.style.width === "1px" ? "2px" : "1px"; if (on) requestAnimationFrame(frame); };
  frame();
  Object.assign(window, { shown: () => seen.length, seen: () => { on = false; look.disconnect(); mark.remove(); return seen; } });
}, id);
const places = async (page: Page) => {
  await page.waitForTimeout(700);
  await expect.poll(() => page.evaluate(() => (window as unknown as { shown(): number }).shown())).toBeGreaterThan(10);
  const seen = await page.evaluate(() => (window as unknown as { seen(): number[] }).seen());
  return [...new Set(seen)];
};

test("動かした手書きは、離した時も、色を変えた時も、次の線を書いた時も、書いた場所へ一瞬も戻らず、枠と複製もそこにある", async ({ page }) => {
  test.skip(slowPage, "It looks at every frame.");
  await openInApp(page, note());
  await pencil(page, line(260, 470, 380, 490));
  await expect.poll(async () => (await inkInApp(page)).length).toBe(1);
  const [{ id }] = await inkInApp(page);
  const left = () => page.locator(`.editor-canvas [data-overlay-shape-id="${id}"]`).first().evaluate(el => Math.round(el.getBoundingClientRect().left));
  const from = await left();

  await button(page, "なげなわ").click();
  await stylus(page, [[220, 430], [440, 430], [440, 540], [220, 540], [220, 432]]);
  await stylus(page, line(320, 480, 380, 560), { lift: false });
  await expect.poll(async () => await left() - from).toBeCloseTo(60, -1);
  await watch(page, id);
  await stylus(page, [[380, 560]], { down: false });
  const moved = await places(page), to = await left();
  expect(to - from).toBeCloseTo(60, -1);
  expect(moved).toEqual([to]);
  // The frame goes with it.
  const frame = page.locator(".notebook-selection"), around = async () => {
    const outer = (await frame.boundingBox())!, inner = await shape(page, id);
    return [inner.x - outer.x, inner.y - outer.y, outer.x + outer.width - inner.x - inner.width, outer.y + outer.height - inner.y - inner.height];
  };
  for (const margin of await around()) expect(Math.abs(margin)).toBeLessThan(24);

  const actions = page.locator(".notebook-actions");
  await stylusTap(page, actions.getByRole("button", { name: "色", exact: true }));
  await watch(page, id);
  await actions.getByRole("button", { name: "色 3" }).click();
  expect(await places(page)).toEqual([to]);

  // A copy lies beside it where it is now.
  await actions.getByRole("button", { name: "複製", exact: true }).click();
  await expect.poll(async () => (await inkInApp(page)).length).toBe(2);
  const copy = await shape(page, (await inkInApp(page))[1].id), own = await shape(page, id);
  expect(copy.x - own.x).toBeGreaterThan(5);
  expect(copy.x - own.x).toBeLessThan(40);
  expect(copy.y - own.y).toBeCloseTo(copy.x - own.x, 0);

  await button(page, "書く").click();
  await watch(page, id);
  await pencil(page, line(260, 700, 380, 720));
  await expect.poll(async () => (await inkInApp(page)).length).toBe(3);
  expect(await places(page)).toEqual([to]);
});

test("上に行を足した後で文字の箱を書いても、線は書いた文の所にとどまる", async ({ page }) => {
  await openInApp(page, sample([text("p_a", "はじめに"), text("p_b", LONG), text("p_c", "ここに線を引く")], [], "2.1"));
  const at = await glyph(page, "ここに線");
  await pencil(page, line(at.x, at.y + at.height + 2, at.x + 60, at.y + at.height + 2));
  await expect.poll(async () => (await inkInApp(page)).length).toBe(1);
  const [stroke] = await inkInApp(page);
  const below = async () => Math.round((await shape(page, stroke.id)).y - (await glyph(page, "ここに線")).y), distance = await below();

  await button(page, "テキスト・数式").click();
  const top = await glyph(page, "はじめに");
  await page.touchscreen.tap(top.x + top.width - 2, top.y + top.height / 2);
  await page.waitForTimeout(400);
  await page.keyboard.press("Enter");
  await page.keyboard.type("one");
  await expect.poll(async () => (await glyph(page, "ここに線")).y - at.y).toBeGreaterThan(15);
  await expect.poll(below).toBe(distance);
  // The layer of the figures is open while a box is written in, and draws the strokes too.
  await page.touchscreen.tap(300, 1000);
  await page.waitForTimeout(400);
  await page.keyboard.type("memo");
  await expect(page.locator(".editor-canvas .overlay-canvas-editor")).toBeAttached();
  expect(await below()).toBe(distance);
  await expect.poll(async () => (await inkInApp(page)).length).toBe(2);
  // What is kept of the stroke is as it was written.
  expect((await inkInApp(page)).find((s: { id: string }) => s.id === stroke.id)).toEqual(stroke);
  expect(await below()).toBe(distance);
  // From then on the layer stays open. The strokes go on following the text.
  const now = await glyph(page, "ここに線"), first = await glyph(page, "one", 2);
  await page.touchscreen.tap(300, 700);
  await page.waitForTimeout(400);
  await page.touchscreen.tap(first.x + first.width - 1, first.y + first.height / 2);
  await page.waitForTimeout(400);
  await page.keyboard.press("Enter");
  await page.keyboard.type("two");
  await expect.poll(async () => (await glyph(page, "ここに線")).y - now.y).toBeGreaterThan(15);
  await expect.poll(below).toBe(distance);
});

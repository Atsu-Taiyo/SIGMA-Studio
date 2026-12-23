import { expect, test, type Page } from "@playwright/test";
import { button, glyph, line, LONG, open, pencil, reopen, sample, saved, settled, shape, strokes, stylus, stylusTap, text } from "./notebook";
import { openInApp } from "./fixtures";

/**
 * The figures of the bar, and what is done with a selection. A figure is drawn with one line of the pencil, taken by
 * a tap on its lines or by the lasso, and kept in the same form as one from the editor of the material.
 */
const note = (shapes: object[] = []) => sample([text("p_a", LONG), text("p_b", LONG)], shapes, "2.1");
const board = () => ({ ...sample([], [], "2.1"), pageLayout: { preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 },
  marginsMm: { top: 18, right: 17, bottom: 18, left: 17 }, canvas: { type: "whiteboard" } } });
type Kept = { id: string; type: string; x: number; y: number; anchor?: { type: string }; props: Record<string, unknown> };
const kept = async (page: Page): Promise<Kept[]> => strokes(page);
const figures = async (page: Page) => (await kept(page)).filter(s => !s.props.ink);
const actions = (page: Page) => page.locator(".notebook-actions");
const action = (page: Page, name: string) => actions(page).getByRole("button", { name, exact: true });
const more = async (page: Page, name: string) => { await action(page, "その他の操作").click(); await page.getByRole("menuitem", { name }).click(); };
const tool = async (page: Page, figure?: string) => {
  if (await button(page, "図形").getAttribute("aria-pressed") !== "true") await button(page, "図形").click();
  if (figure) await button(page, figure).click();
};
const lasso = async (page: Page, [l, t, r, b]: [number, number, number, number]) => {
  if (await button(page, "なげなわ").getAttribute("aria-pressed") !== "true") await button(page, "なげなわ").click();
  await stylus(page, [[l, t], [r, t], [r, b], [l, b], [l, t + 2]]);
};
/** The pencil on a grip. A grip is part of the page of the browser, and is not told by the gestures of the paper. */
const drag = async (page: Page, grip: string, by: [number, number]) => {
  const { x, y, width, height } = (await page.locator(`[data-grip="${grip}"]`).boundingBox())!, from = [x + width / 2, y + height / 2] as const;
  await page.mouse.move(...from); await page.mouse.down();
  await page.mouse.move(from[0] + by[0], from[1] + by[1], { steps: 6 }); await page.mouse.up();
  await settled(page);
};

const watch = (page: Page) => page.evaluate(() => {
  const log: unknown[][] = [];
  Object.assign(window, { log });
  const name = (el: unknown) => el instanceof Element ? el.tagName.toLowerCase() + (el.getAttribute("data-grip") ? "#" + el.getAttribute("data-grip") : "") + "." + String(el.getAttribute("class")).slice(0, 22) + (el.textContent?.length && el.textContent.length < 6 ? ":" + el.textContent : "") : el === window ? "window" : "document";
  for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "gotpointercapture", "lostpointercapture", "mousedown", "mousemove", "mouseup", "dragstart", "selectstart", "blur", "contextmenu"])
    window.addEventListener(type, e => log.push([Math.round(performance.now()), type, name(e.target), Math.round((e as PointerEvent).clientX), Math.round((e as PointerEvent).clientY), (e as PointerEvent).buttons]), true);
});
/** One line for each run, and all of it when something is missing. */
const told = async (page: Page, kind: string, moves: number, right: boolean, more: unknown) => {
  const log = await page.evaluate(() => (window as unknown as { log: unknown[][] }).log);
  const from = log.findIndex(row => row[1] === "pointerdown"), after = log.slice(from), count = (type: string) => after.filter(row => row[1] === type).length;
  const odd = !right || count("pointermove") !== moves || count("pointerup") !== 1;
  console.log(odd ? "ODD" : "GOOD", kind, JSON.stringify({ right, moves: count("pointermove"), of: moves, up: count("pointerup"), upOn: after.find(row => row[1] === "pointerup")?.[2], more }), odd ? JSON.stringify(after.filter(row => !String(row[1]).startsWith("mouse") || row[1] === "mouseup")) : "");
};

test("linux diag: grip", async ({ page }) => {
  await open(page, note());
  await tool(page);
  await stylus(page, line(250, 450, 450, 550));
  await stylus(page, [[350, 500]]);
  const [{ id }] = await kept(page), before = await shape(page, id);
  await page.locator('[data-grip="point-1"]').waitFor();
  await watch(page);
  await drag(page, "point-1", [40, 60]);
  const after = await shape(page, id), by = [after.width - before.width, after.height - before.height].map(v => Math.round(v * 10) / 10);
  await page.waitForTimeout(1500);
  const late = await shape(page, id);
  await told(page, "grip", 6, Math.abs(by[0] - 40) < 1 && Math.abs(by[1] - 60) < 1, { by, late: [late.width - before.width, late.height - before.height].map(v => Math.round(v * 10) / 10) });
});

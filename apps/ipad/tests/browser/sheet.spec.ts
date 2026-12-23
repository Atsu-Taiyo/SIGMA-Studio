import { writeFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { colorSheetNote, filledNote, inkInApp, openInApp, savedInApp } from "./fixtures";
import { compare, drawn, handwriting, play, quantiles } from "./handwriting";
import { button, stylus } from "./notebook";

/** SHEET_SHOTS=<folder> keeps the pictures, for the report. */
const SHOTS = process.env.SHEET_SHOTS;
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: SHOTS + "/" + name + ".png" }); };
/** The hint goes by itself after a while. */
const quiet = async (page: Page) => { const close = page.getByRole("button", { name: "閉じる", exact: true }); if (await close.isVisible()) await close.click(); };
const layers = (page: Page) => page.locator("[data-color-sheet]");
/** Six layers lie one over the other in the same place. */
const layer = (page: Page) => layers(page).first();
const grip = (page: Page) => page.getByRole("button", { name: "ドラッグで移動、押し続けると下が見える、タップで設定" });
async function hold(page: Page, at: { x: number; y: number }, ms: number, to = at) {
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.move(to.x, to.y, { steps: 8 });
  return { up: () => page.mouse.up() };
}
const center = async (page: Page) => {
  const box = (await grip(page).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

test("赤シートは1回で出て1回で消え、ペンはシート越しに書け、ノートには何も残らない", async ({ page }) => {
  const note = colorSheetNote();
  await openInApp(page, note);
  await shot(page, "1-none");
  const strokes = note.pageLayout.overlay.overlaySnapshot.shapes.length;
  await button(page, "赤シート").click();
  await expect(layer(page)).toHaveAttribute("data-color-sheet", "full");
  await expect(page.getByText("赤ペンで書いた答えは、シートを通すと見えなくなります。")).toBeVisible();
  // The sentence leaves the grip free.
  const hint = (await page.getByRole("status").filter({ hasText: "赤ペンで書いた答えは" }).boundingBox())!, below = (await grip(page).boundingBox())!;
  expect(hint.y + hint.height).toBeLessThan(below.y);
  await shot(page, "2-full");
  // The pencil writes through the sheet, and the stroke is in the note as always.
  await stylus(page, [[300, 900], [340, 920], [380, 900], [420, 930]]);
  await expect.poll(async () => (await inkInApp(page)).length).toBe(strokes + 1);
  await button(page, "赤シート").click();
  await expect(layers(page)).toHaveCount(0);
  // Nothing of the sheet is in the note, and showing it saves nothing. The writing is saved first.
  let settled = -1;
  await expect.poll(async () => { const now = await page.evaluate(() => window.tablet.saves), same = now === settled; settled = now; return same; },
    { intervals: [1500] }).toBe(true);
  const saved = JSON.stringify(await savedInApp(page)), saves = await page.evaluate(() => window.tablet.saves);
  expect(saved).not.toMatch(/density|told|colorSheet/);
  await button(page, "赤シート").click();
  await button(page, "赤シート").click();
  await page.waitForTimeout(1200);
  expect(await page.evaluate(() => window.tablet.saves)).toBe(saves);
  expect(JSON.stringify(await savedInApp(page))).toBe(saved);

  // Shown again, it says nothing more.
  await button(page, "赤シート").click();
  await expect(layers(page)).toHaveCount(6);
  await expect(page.getByText("赤ペンで書いた答えは、シートを通すと見えなくなります。")).toHaveCount(0);
});

test("一部のシートは取っ手で動き、角で大きさが変わり、画面から出ず、押している間は消え、次も同じ所に出る", async ({ page }) => {
  await openInApp(page, colorSheetNote());
  await button(page, "赤シート").click();
  await grip(page).click();
  await page.getByRole("button", { name: "一部", exact: true }).click();
  await expect(layer(page)).toHaveAttribute("data-color-sheet", "part");
  await page.keyboard.press("Escape");
  await page.mouse.click(5, 600);
  const first = (await layer(page).boundingBox())!;

  // Drag by the grip.
  const from = await center(page);
  await (await hold(page, from, 0, { x: from.x - 60, y: from.y + 80 })).up();
  const moved = (await layer(page).boundingBox())!;
  expect(Math.round(moved.x - first.x)).toBe(-60);
  expect(Math.round(moved.y - first.y)).toBe(80);
  // A corner resizes; dragged far off, the sheet stays whole on the screen.
  const corner = page.locator("[data-corner=se]");
  const c = (await corner.boundingBox())!;
  await (await hold(page, { x: c.x + 14, y: c.y + 14 }, 0, { x: c.x + 2000, y: c.y + 2000 })).up();
  const big = (await layer(page).boundingBox())!;
  const view = page.viewportSize()!;
  expect(big.x + big.width).toBeLessThanOrEqual(view.width);
  expect(big.y + big.height).toBeLessThanOrEqual(view.height);
  const from2 = await center(page);
  await (await hold(page, from2, 0, { x: from2.x - 3000, y: from2.y - 3000 })).up();
  const corner2 = (await layer(page).boundingBox())!;
  expect(corner2.x).toBeGreaterThanOrEqual(0);
  expect(corner2.y).toBeGreaterThan(40);

  // Held still, the grip lifts the sheet until it is let go.
  const held = await hold(page, await center(page), 500);
  await expect(layers(page)).toHaveCount(0);
  await held.up();
  await expect(layers(page)).toHaveCount(6);

  await (await hold(page, await center(page), 0, { x: 417, y: 196 })).up();
  const placed = (await layer(page).boundingBox())!;
  await quiet(page);
  await shot(page, "3-part");
  await page.reload();
  await expect(page.locator(".editor-canvas .page-canvas")).toBeVisible();
  await button(page, "赤シート").click();
  await expect.poll(() => layer(page).boundingBox()).toEqual(placed);

  // Zooming moves the page, not the sheet. Turned to landscape, the sheet stays whole on the screen.
  await button(page, "その他").click();
  await button(page, "拡大").click();
  await button(page, "拡大").click();
  await page.keyboard.press("Escape");
  expect(await layer(page).boundingBox()).toEqual(placed);
  await page.setViewportSize({ width: 1194, height: 600 });
  await expect.poll(async () => { const r = (await layer(page).boundingBox())!; return r.y + r.height <= 600 && r.x + r.width <= 1194 && r.y > 40; }).toBe(true);
  await expect(page.locator("[data-corner=se]")).toBeInViewport();
});

test("動かしてすぐ指を離しても、次に見えていた所に出る", async ({ page }) => {
  await openInApp(page, colorSheetNote());
  await button(page, "赤シート").click();
  await grip(page).click();
  await page.getByRole("button", { name: "一部", exact: true }).click();
  await expect(layer(page)).toHaveAttribute("data-color-sheet", "part");
  await page.keyboard.press("Escape");
  const first = (await layer(page).boundingBox())!;
  // The last move and the lift come in one go, as on a busy screen: nothing is drawn between them.
  await grip(page).evaluate((el, { x, y }) => {
    const send = (type: string, dx: number, dy: number, buttons: number) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 7, buttons, clientX: x + dx, clientY: y + dy }));
    send("pointerdown", 0, 0, 1); send("pointermove", -20, 20, 1); send("pointermove", -60, 80, 1); send("pointerup", -60, 80, 0);
  }, await center(page));
  const placed = { ...first, x: first.x - 60, y: first.y + 80 };
  await expect.poll(() => layer(page).boundingBox()).toEqual(placed);
  await page.reload();
  await expect(page.locator(".editor-canvas .page-canvas")).toBeVisible();
  await button(page, "赤シート").click();
  await expect.poll(() => layer(page).boundingBox()).toEqual(placed);
});

test("画面の下で触るものは、ホームへ戻るバーの所から 24 以上離れている", async ({ page }) => {
  await openInApp(page, colorSheetNote());
  // As on an iPad without a home button, where the bar takes 20 at the bottom.
  await page.evaluate(() => document.documentElement.style.setProperty("--safe-bottom", "20px"));
  const { height, width } = page.viewportSize()!, limit = height - 20 - 24;
  const end = async (what: Locator) => { const box = (await what.boundingBox())!; return box.y + box.height; };
  await button(page, "赤シート").click();
  expect(await end(grip(page))).toBeLessThanOrEqual(limit);
  await quiet(page);
  // A part of the page: pulled down as far as it goes, its corners stay off the bottom as well.
  await grip(page).click();
  await button(page, "一部").click();
  await page.keyboard.press("Escape");
  const from = await center(page);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, height - 2, { steps: 8 });
  await page.mouse.up();
  expect(await end(page.locator("[data-corner=se]"))).toBeLessThanOrEqual(limit);
  await button(page, "赤シート").click();
  // The settings of the tool, dragged down.
  const palette = page.locator("[data-island=tool]"), handle = (await palette.getByRole("button").first().boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(width / 2, height - 2, { steps: 8 });
  await page.mouse.up();
  expect(await end(palette)).toBeLessThanOrEqual(limit);
});

test("緑のシートは緑を消し、選んだ色と濃さを覚えている", async ({ page }) => {
  await openInApp(page, colorSheetNote());
  await button(page, "赤シート").click();
  await grip(page).click();
  await page.getByRole("dialog", { name: "赤シート" }).getByRole("button", { name: "色 4" }).click();
  await page.getByRole("slider", { name: "濃さ" }).fill("70");
  await page.keyboard.press("Escape");
  await page.mouse.click(5, 600);
  await expect(page.locator(".notebook-pop")).toHaveCount(0);
  await quiet(page);
  await shot(page, "4-green");
  await page.reload();
  await expect(page.locator(".editor-canvas .page-canvas")).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("sigma-notebook-sheet")!))).toMatchObject({ ink: "#22836c", density: 0.7 });
});

/**
 * SHEET_SPEED=<file>: writing on a page of 5,000 strokes without the sheet, with it, and with the other way of
 * making it (an SVG filter on the page, which the app does not use), measured the same way as speed.spec.ts.
 */
test.describe(() => {
  test.skip(!process.env.SHEET_SPEED, "a measurement");
  test("線が5千本あるページで、シートがあってもなくても書く速さが変わらない", async ({ page }) => {
    test.setTimeout(180_000);
    const results: Record<string, unknown> = {};
    for (const way of (process.env.SHEET_ORDER ?? "none,layers,filter").split(",") as ("none" | "layers" | "filter")[]) {
      const doc = filledNote(1, 5000);
      await openInApp(page, doc);
      if (way === "layers") await button(page, "赤シート").click();
      if (way === "filter") await page.evaluate(() => {
        // The same color math as one matrix and one curve: the red channel, stretched, painted with the tint.
        document.body.insertAdjacentHTML("beforeend", `<svg width="0" height="0" style="position:absolute"><filter id="probe-sheet" color-interpolation-filters="sRGB">
          <feColorMatrix type="matrix" values="1 0 0 0 0  1 0 0 0 0  1 0 0 0 0  0 0 0 1 0"/>
          <feComponentTransfer><feFuncR type="linear" slope="3.33" intercept="-1.53"/><feFuncG type="linear" slope="3.33" intercept="-1.53"/><feFuncB type="linear" slope="3.33" intercept="-1.53"/></feComponentTransfer>
          <feColorMatrix type="matrix" values="1 0 0 0 0  0 .32 0 0 0  0 0 .36 0 0  0 0 0 1 0"/></filter></svg>`);
        (document.querySelector(".workspace") as HTMLElement).style.filter = "url(#probe-sheet)";
      });
      await page.waitForTimeout(800);
      const before = new Set(doc.pageLayout.overlay.overlaySnapshot.shapes.map(s => s.id));
      const { strokes: planned, steps } = handwriting(120);
      const played = await play(page, steps);
      await page.waitForTimeout(1500);
      const kept = compare(planned, await drawn(page, before));
      const moves = played.events.filter(e => e.type === "move");
      results[way] = { missing: kept.missing, shown: quantiles(moves.map(e => e.shown ?? NaN)),
        moveHandler: quantiles(moves.map(e => e.took)), frameGap: quantiles(played.frames.slice(1).map((f, i) => f - played.frames[i])) };
      if (SHOTS) await page.screenshot({ path: SHOTS + "/speed-" + way + ".png" });
    }
    await writeFile(process.env.SHEET_SPEED!, JSON.stringify(results, null, 1));
  });
});

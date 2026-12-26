import { writeFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { pull, touch, zoomed } from "./fingers";
import { colorSheetNote, filledNote, inkInApp, openInApp, savedInApp } from "./fixtures";
import { compare, drawn, handwriting, play, quantiles } from "./handwriting";
import { button, onScreen, settled, stylus, type At } from "./notebook";

/** SHEET_SHOTS=<folder> keeps the pictures, for the report. */
const SHOTS = process.env.SHEET_SHOTS;
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: SHOTS + "/" + name + ".png" }); };
/** Six layers lie one over the other in the same place. */
const layers = (page: Page) => page.locator("[data-color-sheet]");
/** Where the part sheet is on the screen. */
const sheetAt = async (page: Page) => (await layers(page).first().boundingBox())!;
const middle = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }): At => [x + width / 2, y + height / 2];
/** Where it lies on the paper, in its units: left, top, width and height. */
const onPaper = (page: Page) => page.evaluate(() => {
  const layer = document.querySelector("[data-color-sheet]")!, paper = layer.closest<HTMLElement>(".whiteboard-canvas, .page-canvas")!;
  const at = layer.getBoundingClientRect(), of = paper.getBoundingClientRect(), scale = of.width / paper.offsetWidth;
  return [at.x - of.x, at.y - of.y, at.width, at.height].map(length => Math.round(length / scale));
});
const top = (page: Page) => page.locator(".editor-canvas").evaluate(el => el.scrollTop);
/** The part of the page is chosen, and the sentence of the first time was read. It stays so when the page is loaded again. */
async function openWithPart(page: Page, doc: object = colorSheetNote()) {
  await page.addInitScript(() => { if (!localStorage.getItem("sigma-notebook-sheet")) localStorage.setItem("sigma-notebook-sheet", JSON.stringify({ mode: "part", told: true })); });
  await openInApp(page, doc);
  await button(page, "赤シート").click();
  await expect(layers(page)).toHaveCount(6);
}
/** The same words on a board, which has no pages. */
function board() {
  const { pageLayout, ...doc } = colorSheetNote(), { sections: _, overlay, ...paper } = pageLayout;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const shapes = overlay.overlaySnapshot.shapes.map(({ props: { ink: { pin: _pin, ...ink }, ...props }, ...shape }: any) => ({ ...shape, props: { ...props, ink } }));
  return { ...doc, content: [], pageLayout: { ...paper, preset: "whiteboard", canvas: { type: "whiteboard" }, background: "dots", overlay: { overlaySnapshot: { ...overlay.overlaySnapshot, shapes } } } };
}
/** The darkest pixel around a place of the screen, and how far the pixels there are from one another: next to nothing, where only the sheet is seen. */
async function look(page: Page, [x, y]: At, reach = 14) {
  const png = (await page.screenshot({ clip: { x: x - reach, y: y - reach, width: 2 * reach, height: 2 * reach } })).toString("base64");
  return page.evaluate(async png => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }), context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height), least = [255, 255, 255], most = [0, 0, 0];
    for (let i = 0; i < data.length; i += 4) for (const c of [0, 1, 2]) { least[c] = Math.min(least[c], data[i + c]); most[c] = Math.max(most[c], data[i + c]); }
    return { darkest: Math.max(...least), apart: Math.max(...most.map((value, c) => value - least[c])) };
  }, png);
}

test("赤シートは1回で出て1回で消え、指は紙を送り、ペンはシート越しに書け、ノートには何も残らない", async ({ page }) => {
  const note = colorSheetNote();
  await openInApp(page, note);
  await shot(page, "1-none");
  const strokes = note.pageLayout.overlay.overlaySnapshot.shapes.length;
  await button(page, "赤シート").click();
  await expect(layers(page).first()).toHaveAttribute("data-color-sheet", "full");
  await expect(page.getByText("赤い字は、シートを通すと見えなくなります。")).toBeVisible();
  await shot(page, "2-full");
  // A finger scrolls below the whole sheet as ever.
  const opened = await top(page);
  await pull(page, [400, 900], [0, -90]);
  expect(await top(page)).toBeGreaterThan(opened + 60);
  // The pencil writes through the sheet, and the stroke is in the note as always.
  await stylus(page, [[300, 900], [340, 920], [380, 900], [420, 930]]);
  await expect.poll(async () => (await inkInApp(page)).length).toBe(strokes + 1);
  await button(page, "赤シート").click();
  await expect(layers(page)).toHaveCount(0);
  // Nothing of the sheet is in the note, and neither showing nor moving it saves anything. The writing is saved first.
  let settledAt = -1;
  await expect.poll(async () => { const now = await page.evaluate(() => window.tablet.saves), same = now === settledAt; settledAt = now; return same; },
    { intervals: [1500] }).toBe(true);
  const saved = JSON.stringify(await savedInApp(page)), saves = await page.evaluate(() => window.tablet.saves);
  expect(saved).not.toMatch(/density|told|colorSheet/);
  await button(page, "赤シートの設定").click();
  await button(page, "一部").click();
  await page.keyboard.press("Escape");
  // Shown again, it says nothing more.
  await expect(page.getByText("赤い字は、シートを通すと見えなくなります。")).toHaveCount(0);
  await pull(page, middle(await sheetAt(page)), [0, 60]);
  await button(page, "赤シート").click();
  await expect(layers(page)).toHaveCount(0);
  await page.waitForTimeout(1200);
  expect(await page.evaluate(() => window.tablet.saves)).toBe(saves);
  expect(JSON.stringify(await savedInApp(page))).toBe(saved);
});

test("一部のシートは指1本で動き、角と辺で大きさが変わり、紙も線も動かさない。外の指はこれまでどおり", async ({ page }) => {
  await openWithPart(page);
  const strokes = await page.locator(".page-canvas [data-ink-brush]").count(), opened = await top(page), first = await sheetAt(page);
  await pull(page, middle(first), [-60, 80]);
  const moved = await sheetAt(page);
  expect([moved.x - first.x, moved.y - first.y, moved.width - first.width, moved.height - first.height].map(Math.round)).toEqual([-60, 80, 0, 0]);
  // A corner and a side are taken hold of from beside the sheet as well.
  await pull(page, [moved.x + moved.width + 18, moved.y + moved.height + 18], [-100, 40]);
  const corner = await sheetAt(page);
  expect([corner.x - moved.x, corner.y - moved.y, corner.width - moved.width, corner.height - moved.height].map(Math.round)).toEqual([0, 0, -100, 40]);
  await pull(page, [corner.x - 18, corner.y + corner.height / 2], [30, 50]);
  const side = await sheetAt(page);
  expect([side.x - corner.x, side.y - corner.y, side.width - corner.width, side.height - corner.height].map(Math.round)).toEqual([30, 0, -30, 0]);
  expect(await top(page)).toBe(opened);
  // Far beyond the paper, it stays whole on it.
  await pull(page, middle(side), [-900, 0]);
  expect((await onPaper(page))[0]).toBe(0);
  await pull(page, middle(await sheetAt(page)), [300, 0]);
  // Beside its reach, one finger scrolls.
  const place = await onPaper(page), at = await sheetAt(page);
  await pull(page, [at.x + at.width / 2, at.y - 30], [0, -80]);
  expect(await top(page)).toBeGreaterThan(opened + 50);
  expect(await onPaper(page)).toEqual(place);
  // Where a finger writes, it does so beside the sheet. On the sheet it moves the sheet.
  await button(page, "その他").click();
  await button(page, "設定").click();
  const settings = page.getByRole("dialog", { name: "設定", exact: true });
  await settings.getByRole("button", { name: "書く", exact: true }).click();
  await settings.getByRole("switch", { name: "指で書く" }).click();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await pull(page, middle(await sheetAt(page)), [40, 30]);
  expect((await onPaper(page))[1]).toBeGreaterThan(place[1] + 20);
  await expect(page.locator(".page-canvas [data-ink-brush]")).toHaveCount(strokes);
  const now = await onPaper(page), below = await sheetAt(page);
  await pull(page, [below.x + 40, below.y - 60], [120, 10]);
  await expect(page.locator(".page-canvas [data-ink-brush]")).toHaveCount(strokes + 1);
  expect(await onPaper(page)).toEqual(now);
});

test("一部のシートは、投げたスクロールの途中でも拡大しても紙の同じ所にあり、見えなくなったら出し直した所に出る", async ({ page }) => {
  await openWithPart(page, filledNote(5, 60));
  const place = await onPaper(page);
  // In every frame of a thrown page it is where it was on the paper. A busy machine draws few of them, and is watched for longer.
  const frames = page.evaluate(async () => {
    const layer = document.querySelector("[data-color-sheet]")!, paper = document.querySelector(".page-canvas")!, off = new Set<number>(), tops = new Set<number>();
    for (const from = performance.now(); performance.now() - from < (tops.size > 5 ? 1500 : 8000);) {
      const at = paper.getBoundingClientRect().top;
      off.add(Math.round((layer.getBoundingClientRect().top - at) * 10) / 10);
      tops.add(at);
      await new Promise(requestAnimationFrame);
    }
    return { off: off.size, tops: tops.size };
  });
  await pull(page, [60, 900], [0, -300], { rest: 0 });
  const seen = await frames;
  expect(seen.tops).toBeGreaterThan(5);
  expect(seen.off).toBe(1);
  await page.locator(".editor-canvas").evaluate(el => el.scrollTo({ top: 0, behavior: "instant" }));
  for (const scale of [1.8, .4]) { await zoomed(page, scale); await settled(page); expect(await onPaper(page)).toEqual(place); }
  await zoomed(page, 1 / (1.8 * .4));
  // It is seen: put away and taken out again, or on a screen which was turned, it is where it was.
  const again = async () => { for (const left of [0, 6]) { await button(page, "赤シート").click(); await expect(layers(page)).toHaveCount(left); } };
  await page.locator(".editor-canvas").evaluate(el => el.scrollTo({ top: 200, behavior: "instant" }));
  await again();
  expect(await onPaper(page)).toEqual(place);
  await page.setViewportSize({ width: 1194, height: 834 });
  await settled(page);
  expect(await onPaper(page)).toEqual(place);
  // Elsewhere it is out of sight. Taken out again, it is there, as large as it was.
  await page.locator(".editor-canvas").evaluate(el => {
    const { pageStride, pageHeight } = document.querySelector<HTMLElement>(".page-canvas")!.dataset, scale = document.querySelector(".page-canvas")!.getBoundingClientRect().width / document.querySelector<HTMLElement>(".page-canvas")!.offsetWidth;
    // The gap after the third page is in the middle.
    el.scrollTo({ top: (Number(pageStride) * 2 + Number(pageHeight)) * scale - 370, behavior: "instant" });
  });
  await settled(page);
  expect(await onPaper(page)).toEqual(place);
  await again();
  const there = await sheetAt(page), [, gap] = await onScreen(page, [[0, 3 * 1147 - 12]]).then(([at]) => at);
  expect(there.y).toBeGreaterThan(90);
  expect(there.y + there.height).toBeLessThan(834);
  expect((await onPaper(page)).slice(2)).toEqual(place.slice(2));
  // Where the paper ends there, only the sheet is seen.
  expect(gap).toBeGreaterThan(there.y + 20);
  expect(gap).toBeLessThan(there.y + there.height - 20);
  expect((await look(page, [there.x + there.width / 2, gap], 9)).apart).toBeLessThan(12);
  // The note opens again with it where it was left.
  const left = await onPaper(page);
  await page.reload();
  await expect(page.locator(".editor-canvas .page-canvas")).toBeVisible();
  await settled(page);
  await button(page, "赤シート").click();
  await expect.poll(() => onPaper(page)).toEqual(left);
});

for (const [name, doc] of [["ページ", colorSheetNote], ["ホワイトボード", board]] as const)
  test(`${name}では、シートの下の赤い字が消えて黒い字が残り、Pencil はシートを動かさずに書け、書いている途中の線も同じに見える`, async ({ page }) => {
    await openWithPart(page, doc());
    const paper = page.locator(".editor-canvas :is(.whiteboard-canvas, .page-canvas)").last();
    /** A place of the paper on the screen. */
    const at = async ([x, y]: At) => paper.evaluate((el: HTMLElement, [x, y]): [number, number] => { const { left, top, width } = el.getBoundingClientRect(), scale = width / el.offsetWidth; return [left + x * scale, top + y * scale]; }, [x, y] as const);
    // Over the words in the middle: black and gray above, red and pink below.
    const now = await sheetAt(page), [x, y] = await at([60, 268]);
    await pull(page, middle(now), [x - now.x, y - now.y]);
    await settled(page);
    const place = await onPaper(page);
    const black = await at([99, 290]), red = await at([429, 410]);
    expect((await look(page, black)).darkest).toBeLessThan(30);
    expect((await look(page, red)).apart).toBeLessThan(12);
    await shot(page, "3-part-" + name);
    // The pencil is still on the glass.
    const from = await at([260, 350]), to = await at([330, 350]), between: At = [(from[0] + to[0]) / 2, from[1]];
    for (const [ink, hidden] of [["色 1", false], ["色 3", true]] as const) {
      await button(page, ink).click();
      await stylus(page, [from, between as [number, number], to], { lift: false });
      const live = await look(page, between, 6);
      if (hidden) expect(live.apart).toBeLessThan(12); else expect(live.darkest).toBeLessThan(60);
      await stylus(page, [to], { down: false });
      await button(page, "取り消す").click();
      await settled(page);
    }
    expect(await onPaper(page)).toEqual(place);
    // Under the sheet the pencil has written as anywhere else.
    await stylus(page, [from, to]);
    await expect.poll(async () => (await inkInApp(page)).length).toBe(doc().pageLayout.overlay.overlaySnapshot.shapes.length + 1);
  });

test("押し続けると、離すまでシートがめくれる。一部のシートはその上で、全体のシートは帯のアイコンで", async ({ page }) => {
  await openWithPart(page);
  const at = middle(await sheetAt(page)), place = await onPaper(page);
  await touch(page, "touchStart", at);
  await expect(layers(page)).toHaveCount(0);
  await expect(page.locator("[data-part-sheet=lifted]")).toHaveCount(1);
  await touch(page, "touchMove", [at[0] + 12, at[1] + 9]);
  await touch(page, "touchEnd", [at[0] + 12, at[1] + 9]);
  await expect(layers(page)).toHaveCount(6);
  expect(await onPaper(page)).toEqual(place);

  const icon = middle((await button(page, "赤シート").boundingBox())!);
  for (const mode of ["part", "full"] as const) {
    if (mode === "full") { await button(page, "赤シートの設定").click(); await button(page, "全体").click(); await page.keyboard.press("Escape"); }
    await expect(layers(page).first()).toHaveAttribute("data-color-sheet", mode);
    await touch(page, "touchStart", icon);
    await expect(layers(page)).toHaveCount(0);
    await touch(page, "touchEnd", icon);
    // Let go, it lies there again: the long press was no press.
    await expect(layers(page)).toHaveCount(6);
    await page.waitForTimeout(400);
    await expect(layers(page)).toHaveCount(6);
  }
  await page.touchscreen.tap(...icon);
  await expect(layers(page)).toHaveCount(0);
});

test("2本指は、シートの上に付いても紙を動かし、シートは紙に付いたまま", async ({ page }) => {
  await openWithPart(page);
  const at = await sheetAt(page), place = await onPaper(page), [x, y] = middle(at), opened = await top(page);
  // One after the other: the first is on the sheet, the second beside it.
  await touch(page, "touchStart", [x, y]);
  await touch(page, "touchMove", [x + 9, y + 9]);
  const both = (by: number): At[] => [[x + 9, y + 9 + by], [x + 40, at.y - 60 + by]];
  await touch(page, "touchStart", ...both(0));
  for (let by = -10; by >= -120; by -= 10) await touch(page, "touchMove", ...both(by));
  await page.waitForTimeout(100);
  await touch(page, "touchEnd", ...both(-120));
  await settled(page);
  expect(await top(page)).toBeGreaterThan(opened + 90);
  expect(await onPaper(page)).toEqual(place);

  // On a board they move it as well, and one finger beside the sheet does.
  await openWithPart(page, board());
  const there = await onPaper(page), [left, high] = middle(await sheetAt(page));
  const two = (by: number): At[] => [[left, high + by], [left + 80, high + by]];
  await touch(page, "touchStart", ...two(0));
  for (let by = 10; by <= 100; by += 10) await touch(page, "touchMove", ...two(by));
  await page.waitForTimeout(100);
  await touch(page, "touchEnd", ...two(100));
  await settled(page);
  const after = middle(await sheetAt(page));
  expect(after[1] - high).toBeGreaterThan(80);
  expect(await onPaper(page)).toEqual(there);
  await pull(page, after, [50, -40]);
  const pulled = await onPaper(page);
  expect(pulled).not.toEqual(there);
  await pull(page, [60, 1000], [0, -70]);
  await zoomed(page, 1.5);
  await settled(page);
  expect(await onPaper(page)).toEqual(pulled);
});

test("設定は帯の矢印から開き、範囲・色・濃さがすぐ紙の上で変わり、次も覚えている。緑のシートは緑を消す", async ({ page }) => {
  await openInApp(page, colorSheetNote());
  await button(page, "赤シートの設定").click();
  // What is chosen there is seen at once: the sheet has come out.
  await expect(layers(page)).toHaveCount(6);
  const settings = page.getByRole("dialog", { name: "赤シートの設定" });
  await shot(page, "4-settings");
  await settings.getByRole("button", { name: "一部", exact: true }).click();
  await expect(layers(page).first()).toHaveAttribute("data-color-sheet", "part");
  await settings.getByRole("button", { name: "色 4" }).click();
  await settings.getByRole("slider", { name: "濃さ" }).fill("70");
  await expect(settings).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  const [green] = await onScreen(page, [[429, 350]]), now = await sheetAt(page);
  await pull(page, middle(now), [0, green[1] - 60 - now.y]);
  await settled(page);
  expect((await look(page, green)).apart).toBeLessThan(12);
  await shot(page, "5-green");
  await page.reload();
  await expect(page.locator(".editor-canvas .page-canvas")).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("sigma-notebook-sheet")!))).toMatchObject({ mode: "part", ink: "#22836c", density: 0.7 });
  // A narrow window has both in "…".
  await page.setViewportSize({ width: 375, height: 812 });
  await button(page, "その他").click();
  await button(page, "赤シート").click();
  await expect(layers(page)).toHaveCount(6);
  await button(page, "その他").click();
  // Held there, it is lifted, and the list which lies over the page steps aside, until the finger leaves.
  const line = middle((await button(page, "赤シート").boundingBox())!);
  await touch(page, "touchStart", line);
  await expect(layers(page)).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "その他" })).toBeHidden();
  await touch(page, "touchEnd", line);
  await expect(layers(page)).toHaveCount(6);
  await button(page, "赤シートの設定").click();
  await expect(settings).toBeVisible();
});

test("画面の下で触る道具の設定は、ホームへ戻るバーの所から 24 以上離れている", async ({ page }) => {
  await openInApp(page, colorSheetNote());
  // As on an iPad without a home button, where the bar takes 20 at the bottom.
  await page.evaluate(() => document.documentElement.style.setProperty("--safe-bottom", "20px"));
  const { height, width } = page.viewportSize()!, limit = height - 20 - 24;
  const end = async (what: Locator) => { const box = (await what.boundingBox())!; return box.y + box.height; };
  // The settings of the tool, dragged down.
  const palette = page.locator("[data-island=tool]"), handle = (await palette.getByRole("button").first().boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(width / 2, height - 2, { steps: 8 });
  await page.mouse.up();
  expect(await end(palette)).toBeLessThanOrEqual(limit);
});

/**
 * SHEET_SPEED=<file>: writing on a page of 5,000 strokes without the sheet, with it, with a part of it, and with the other
 * way of making it (an SVG filter on the page, which the app does not use), measured the same way as speed.spec.ts.
 */
test.describe(() => {
  test.skip(!process.env.SHEET_SPEED, "a measurement");
  test("線が5千本あるページで、シートがあってもなくても書く速さが変わらない", async ({ page }) => {
    test.setTimeout(180_000);
    const results: Record<string, unknown> = {};
    for (const way of (process.env.SHEET_ORDER ?? "none,layers,part,filter").split(",") as ("none" | "layers" | "part" | "filter")[]) {
      const doc = filledNote(1, 5000);
      await openInApp(page, doc);
      if (way === "layers" || way === "part") {
        await page.evaluate(mode => localStorage.setItem("sigma-notebook-sheet", JSON.stringify({ mode, told: true })), way === "part" ? way : "full");
        await openInApp(page, doc);
        await button(page, "赤シート").click();
        await expect(layers(page).first()).toHaveAttribute("data-color-sheet", way === "part" ? way : "full");
      }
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

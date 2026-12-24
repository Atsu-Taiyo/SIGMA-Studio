import { expect, test, type Locator, type Page } from "@playwright/test";
import { openAgain, openInApp } from "./fixtures";
import { button, eraserSettings, fineEraser, geo, lined, LONG, onScreen, open, openEraser, openFineEraser, pick, reopen, sample, saved, setEraser, slideEraser, strokes, stylus, stylusTap, text, writingSettings, type At } from "./notebook";

/**
 * The size of the eraser. Three are within reach, and each is set finely with a slider. Its circle is as large on the paper
 * as what goes, while it is set as well as while it erases, and has the one pattern which stands for what is transparent.
 */
const RANGE = { min: 1, max: 48 };
/** Lines of a ruler and of a pen in turn, 2 wide and this far apart. There is no text: what lies on the paper goes with it when its letters come in. */
const STEP = 6, LEFT = 50, WIDE = 690;
const rows = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + STEP * i);
const penned = (id: string, [x, y]: At, points: At[], width = 2) => ({ type: "line", id, x, y, stackLayer: "foreground", props: { kind: "freehand", closed: false, color: "#1e263b", dash: "solid",
  size: "xl", strokeScale: width / 5, strokeOpacity: 1, points: points.map(([x, y]) => ({ x, y })), ink: { brush: "pen", width } } });
const ruled = (rows: readonly number[]) => sample([text("p_a", "")], rows.map((y, i) => i % 2 ? penned("row" + i, [LEFT, y], Array.from({ length: 24 }, (_, k): At => [k * WIDE / 23, 0]))
  : lined("row" + i, "polyline", [LEFT, y], [[0, 0], [WIDE, 0]])), "2.1");
/** Wherever the eraser is, it is on some of them. */
const FULL = rows(150, 155);
const empty = () => sample([text("p_a", LONG), text("p_b", LONG)], [], "2.1");

const island = (page: Page) => page.locator("[data-island=tool]");
const slider = (at: Locator) => at.getByRole("slider", { name: "消しゴムの大きさを細かく変える" });
/** The three sizes as their buttons say them, the one in hand with a star. */
const sizes = (at: Locator) => at.locator(".notebook-eraser-size").evaluateAll(all => all.map(el => el.getAttribute("aria-label")!.replace("消しゴムの大きさ ", "") + (el.getAttribute("aria-pressed") === "true" ? "*" : "")));
const faces = (at: Locator) => at.locator(".notebook-eraser-face").evaluateAll(all => all.map(el => Math.round(el.getBoundingClientRect().width * 10) / 10));
/** The circle on the paper, wherever it comes from. */
const ring = (page: Page) => page.locator(".editor-canvas .notebook-ring:visible");
const box = async (at: Locator) => (await at.boundingBox())!;
const circle = async (page: Page) => { const { x, y, width, height } = await box(ring(page)); expect(Math.abs(width - height)).toBeLessThan(.1); return { x: x + width / 2, y: y + height / 2, r: width / 2 }; };
const scaleOf = (page: Page) => page.locator(".editor-canvas .page-canvas").first().evaluate(el => el.getBoundingClientRect().width / (el as HTMLElement).offsetWidth);
/** As the app does it for two fingers on the glass. A note opens a little larger than its paper, as wide as the window. */
const zoom = async (page: Page, to: number) => {
  const scale = to / await scaleOf(page);
  await page.evaluate(async scale => {
    for (const detail of [{ phase: "began", scale: 1 }, { phase: "changed", scale }, { phase: "ended", scale }]) {
      window.dispatchEvent(new CustomEvent("sigma-pinch", { detail: { ...detail, x: 400, y: 640 } }));
      await new Promise(done => requestAnimationFrame(done));
    }
  }, scale);
  await expect.poll(() => scaleOf(page)).toBeCloseTo(to, 2);
  await page.waitForFunction(() => !document.querySelector(".editor-canvas .page-stack")!.getAnimations().length);
};
const hover = (page: Page, [x, y]: At) => page.evaluate(([clientX, clientY]) => {
  document.elementFromPoint(clientX, clientY)!.dispatchEvent(new PointerEvent("pointermove", { pointerType: "pen", pointerId: 21, clientX, clientY, button: -1, buttons: 0, bubbles: true, composed: true }));
}, [x, y] as const);
/** The mouse takes the slider at its thumb, moves it to about this size, and holds it there. Tells what it is set to. */
const slide = async (page: Page, at: Locator, to: number) => {
  const own = slider(at), { x, y, width, height } = await box(own), thumb = 14;
  const place = (size: number) => x + thumb / 2 + (size - RANGE.min) / (RANGE.max - RANGE.min) * (width - thumb);
  await page.mouse.move(place(Number(await own.inputValue())), y + height / 2);
  await page.mouse.down();
  await page.mouse.move(place(to), y + height / 2, { steps: 5 });
  return Number(await own.inputValue());
};

/** Where the slider is: below the size in hand in the island, in the settings which open there, and in those of the app. */
const PLACES: [string, (page: Page) => Promise<Locator>][] = [["島", openFineEraser], ["設定の吹き出し", openEraser],
  // Found by its place: while it gives way to the paper it is no dialog for a reader of the screen.
  ["「設定 › 書く」", async page => { await writingSettings(page); return page.locator("[data-modal-backdrop]"); }]];

test.describe("大きさを変える", () => {
  for (const [by, press] of [["ペン", stylusTap], ["指", async (_page: Page, control: Locator) => control.tap()]] as const) {
    test(`${by}で選んでいる丸をもう一度押すとスライダーが出て、その丸だけが変わり、丸の見た目も変わる`, async ({ page }) => {
      await open(page, empty());
      await pick(page, "消しゴム");
      const three = island(page).locator(".notebook-eraser-size"), before = await faces(island(page));
      expect(await sizes(island(page))).toEqual(["4", "8*", "16"]);
      expect(before).toEqual([...before].sort((a, b) => a - b));
      // Another one is only taken, as with the widths of a pen.
      await press(page, three.nth(2));
      await expect.poll(() => sizes(island(page))).toEqual(["4", "8", "16*"]);
      await expect(fineEraser(page)).toHaveCount(0);
      await press(page, three.nth(2));
      await expect(fineEraser(page)).toBeVisible();
      await expect(three.nth(2)).toHaveAttribute("aria-expanded", "true");
      const own = slider(fineEraser(page));
      await expect(own).toHaveValue("16");
      for (const size of [RANGE.min, 30, RANGE.max]) {
        await own.fill(String(size));
        await expect.poll(() => sizes(island(page))).toEqual(["4", "8", size + "*"]);
        await expect(fineEraser(page)).toContainText(String(size));
        const [small, middle, now] = await faces(island(page));
        expect([small, middle]).toEqual(before.slice(0, 2));
        // It grows with the size, and stays inside its button.
        expect(now).toBeGreaterThan(size > 16 ? before[2] : 5);
        expect(now).toBeLessThan(size < 4 ? before[0] : 32);
      }
      // The same press closes it, and the others are as they were.
      await press(page, three.nth(2));
      await expect(fineEraser(page)).toHaveCount(0);
      await press(page, three.nth(0));
      await expect.poll(() => sizes(island(page))).toEqual(["4*", "8", "48"]);
    });
  }

  test("3つの大きさは別々に残る。道具を替えても、ほかのノートでも、開き直しても、設定でもそばの道具でも同じ", async ({ page }) => {
    await openInApp(page, empty());
    await pick(page, "消しゴム");
    for (const [at, size] of [[0, 2], [2, 40], [1, 11]] as const) {
      const one = island(page).locator(".notebook-eraser-size").nth(at);
      if (await one.getAttribute("aria-pressed") !== "true") await one.click();
      await slideEraser(page, size);
    }
    const mine = ["2", "11*", "40"], drawn = await faces(island(page));
    expect(await sizes(island(page))).toEqual(mine);
    for (const tool of ["ボールペン", "なげなわ", "テキスト・数式"]) { await pick(page, tool); await pick(page, "消しゴム"); expect(await sizes(island(page)), tool).toEqual(mine); }
    for (const again of [() => openAgain(page, empty(), "other"), () => reopen(page)]) {
      await again();
      await pick(page, "消しゴム");
      expect([await sizes(island(page)), await faces(island(page))]).toEqual([mine, drawn]);
    }
    // The arc beside the tip has them as well.
    for (const phase of ["began", "ended"]) await page.evaluate(detail => { window.dispatchEvent(new CustomEvent("sigma-pencil-action", { detail })); },
      { gesture: "squeeze", system: "palette", phase, x: 300, y: 640, azimuth: Math.PI / 4, at: Date.now() });
    const arc = page.getByRole("toolbar", { name: "ペンのそばの道具" }), { x, y, width, height } = await box(arc.getByRole("button", { name: "消しゴム", exact: true }));
    await hover(page, [x + width / 2, y + height / 2]);
    await stylusTap(page, arc.getByRole("button", { name: "消しゴムの大きさ 40", exact: true }));
    await expect.poll(() => sizes(island(page))).toEqual(["2", "11", "40*"]);
    expect(await arc.locator(".notebook-eraser-face").evaluateAll(all => all.map(el => (el as HTMLElement).offsetWidth))).toEqual(drawn.map(Math.round));
    await page.keyboard.press("Escape");
    // What is set in the settings is the one in the island.
    const settings = await openEraser(page);
    expect(await sizes(settings)).toEqual(["2", "11", "40*"]);
    await settings.getByRole("button", { name: "消しゴムの大きさ 2", exact: true }).click();
    await slider(settings).fill("5");
    expect([await sizes(settings), await sizes(island(page))]).toEqual([["5*", "11", "40"], ["5*", "11", "40"]]);
    const app = await writingSettings(page);
    await app.getByRole("button", { name: "消しゴムの大きさ 11", exact: true }).click();
    await slider(app).fill("12");
    expect([await sizes(app), await sizes(island(page))]).toEqual([["5", "12*", "40"], ["5", "12*", "40"]]);
  });

  test("前の版で選んだ大きさは、そのまま選ばれている", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("sigma-notebook-inks", JSON.stringify({ eraser: "partial", eraserSize: 16 })));
    await open(page, empty());
    await pick(page, "消しゴム");
    expect(await sizes(island(page))).toEqual(["4", "8", "16*"]);
  });

  test("スライダーは指で押せる高さがあり、ペンの太さと同じ形", async ({ page }) => {
    await open(page, empty());
    const look = (at: Locator) => at.locator(".notebook-width-fine").evaluate(row => ({ rows: row.className, input: row.querySelector("input")!.className, high: row.querySelector("input")!.offsetHeight, wide: (row as HTMLElement).offsetWidth }));
    const eraser = await look(await openFineEraser(page));
    expect(eraser.high).toBeGreaterThanOrEqual(44);
    await pick(page, "ボールペン");
    await button(page, "太さ 3.5").click();
    expect(await look(page.getByRole("dialog", { name: "太さを細かく変える" }))).toEqual(eraser);
  });
});

test.describe("スライダーを動かしている間", () => {
  for (const [where, openIt] of PLACES) test(`${where}: 実際に消える大きさの丸が紙の上に出て、離すと消える。動かしただけでは何も消えない`, async ({ page }) => {
    await open(page, ruled(FULL));
    // One step back is there already.
    await pick(page, "消しゴム");
    await stylus(page, await onScreen(page, [[400, FULL[80]], [400, FULL[80]]]));
    await expect.poll(async () => (await strokes(page)).length).toBeLessThan(FULL.length);
    const before = await saved(page), at = await openIt(page), scale = await scaleOf(page), heading = at.getByText("何を消すか", { exact: true });
    await expect(ring(page)).toHaveCount(0);
    for (const to of [RANGE.max, 21, RANGE.min]) {
      const size = await slide(page, at, to);
      expect(Math.abs(size - to)).toBeLessThanOrEqual(1);
      await expect(ring(page)).toHaveCount(1);
      await expect.poll(async () => (await circle(page)).r).toBeCloseTo(size * scale, 1);
      // It lies on the paper with nothing over it, and the slider stays in sight.
      const { x, y, r } = await circle(page), row = await box(at.locator(".notebook-width-fine"));
      if (where !== "島") await expect(heading).toBeHidden();
      await expect(slider(at)).toBeVisible();
      for (const [dx, dy] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const place: At = [x + dx * r * .9, y + dy * r * .9];
        // Behind the settings of the app the paper takes no press, but nothing hides it.
        expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("[data-modal-backdrop], [data-toolbar-popover], [data-island], .notebook-tools")?.className, place), place.join()).toBeUndefined();
      }
      expect(y + r < row.y || y - r > row.y + row.height).toBe(true);
      await page.mouse.up();
      if (where !== "島") await expect(heading).toBeVisible();
      await expect(ring(page)).toHaveCount(0);
      expect(await slider(at).inputValue()).toBe(String(size));
    }
    // Nothing has gone, and what is undone next is what was done before.
    expect(await saved(page)).toEqual(before);
    await page.keyboard.press("Escape");
    await button(page, "取り消す").click();
    await expect.poll(async () => (await strokes(page)).length).toBe(FULL.length);
  });

  test("拡大していても縮小していても、紙の上の丸は消える大きさ", async ({ page }) => {
    await open(page, ruled(FULL));
    for (const scale of [.6, 1.5, 2.4]) {
      await zoom(page, scale);
      const size = await slide(page, await openFineEraser(page), 24);
      await expect.poll(async () => (await circle(page)).r, String(scale)).toBeCloseTo(size * scale, 0);
      const shown = await circle(page);
      await page.mouse.up();
      await page.keyboard.press("Escape");
      // The eraser on the paper is just as large.
      await stylus(page, [[400, 700], [400, 701]], { lift: false });
      await expect.poll(async () => (await circle(page)).r, String(scale)).toBeCloseTo(shown.r, 1);
      await stylus(page, [[400, 701]], { down: false });
    }
  });

  test("短く押しただけでも、変わった大きさが少しの間見える", async ({ page }) => {
    await open(page, empty());
    const { x, y, width, height } = await box(slider(await openFineEraser(page)));
    await page.mouse.click(x + width * .7, y + height / 2);
    await expect(ring(page)).toHaveCount(1);
    expect((await circle(page)).r).toBeCloseTo(Number(await slider(fineEraser(page)).inputValue()) * await scaleOf(page), 1);
    await expect(ring(page)).toHaveCount(0);
  });

  test("矢印のキーでも変えられ、押している間は丸が出る", async ({ page }) => {
    await open(page, empty());
    const own = slider(await openFineEraser(page));
    await own.focus();
    await page.keyboard.press("Shift");
    await expect(ring(page)).toHaveCount(0);
    await page.keyboard.down("ArrowRight");
    await expect(own).toHaveValue("9");
    await expect(ring(page)).toHaveCount(1);
    await page.keyboard.up("ArrowRight");
    await expect(ring(page)).toHaveCount(0);
    await expect.poll(() => sizes(island(page))).toEqual(["4", "9*", "16"]);
  });

  /** A pointer of the pencil goes down on the slider. The browser of the tests moves the thumb for a mouse only. */
  const send = (at: Locator, type: string, pointerId: number, pointerType = "pen") => at.evaluate((el, [type, pointerId, pointerType]) => {
    el.dispatchEvent(new PointerEvent(type, { pointerId, pointerType, bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1 }));
  }, [type, pointerId, pointerType] as const);
  test("終わりの知らせがどれで来ても丸は残らず、設定も戻る。そばに置いた手では終わらない", async ({ page }) => {
    await open(page, empty());
    const settings = await openEraser(page), own = slider(settings), heading = settings.getByText("何を消すか", { exact: true });
    const ends: Record<string, () => Promise<unknown>> = {
      pointerup: () => send(own, "pointerup", 21), pointercancel: () => send(own, "pointercancel", 21),
      touchend: () => own.evaluate(el => el.dispatchEvent(new Event("touchend", { bubbles: true }))),
      "the app is left": () => page.evaluate(() => window.dispatchEvent(new Event("blur"))),
    };
    for (const [end, act] of Object.entries(ends)) {
      await send(own, "pointerdown", 21);
      await own.fill(String(20 + end.length));
      await expect(ring(page), end).toHaveCount(1);
      await expect(heading, end).toBeHidden();
      // The hand which rested on the paper leaves it.
      await send(page.locator(".editor-canvas"), "pointerup", 77, "touch");
      await expect(heading, end).toBeHidden();
      await act();
      await expect(heading, end).toBeVisible();
      await expect(ring(page), end).toHaveCount(0);
    }
    // Closed while it is held.
    await send(own, "pointerdown", 21);
    await expect(ring(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(ring(page)).toHaveCount(0);
    await openEraser(page);
    await expect(heading).toBeVisible();
  });

  test("丸は書く手の反対側に出る", async ({ page }) => {
    await open(page, empty());
    const middle = async () => { const { x, width } = await box(page.locator(".editor-canvas .page-canvas").first()); return x + width / 2; };
    for (const [hand, side] of [["right", -1], ["left", 1]] as const) {
      await page.evaluate(hand => localStorage.setItem("sigma-notebook-hand", hand), hand);
      await slide(page, await openFineEraser(page), 20);
      await expect(ring(page)).toHaveCount(1);
      expect(Math.sign((await circle(page)).x - await middle()), hand).toBe(side);
      await page.mouse.up();
      await page.keyboard.press("Escape");
      await expect(ring(page)).toHaveCount(0);
    }
  });
});

/** Portrait and landscape of an 11 inch iPad and of the mini, and the narrow windows beside another app. */
for (const [width, height] of [[834, 1194], [1194, 834], [744, 1133], [507, 834], [375, 834], [320, 834]] as const) test(`${width}×${height}: いちばん小さい丸といちばん大きい丸でも、島とスライダーが窓に収まり、紙の丸も見える`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await page.addInitScript(({ min, max }) => localStorage.setItem("sigma-notebook-inks", JSON.stringify({ eraserSize: { widths: [min, max, max], at: 1 } })), RANGE);
  await open(page, empty());
  const fine = await openFineEraser(page), inside = ({ x, y, width: w, height: h }: { x: number; y: number; width: number; height: number }) => x >= 0 && y >= 0 && x + w <= width && y + h <= height;
  for (const at of [island(page), fine]) expect(inside(await box(at))).toBe(true);
  for (const at of [island(page), fine]) for (const one of await at.locator(".notebook-eraser-size").all()) {
    const own = await box(one), face = await box(one.locator(".notebook-eraser-face"));
    expect([own.width, own.height]).toEqual([44, 44]);
    expect(face.width).toBeLessThanOrEqual(32);
    expect(Math.abs(face.x + face.width / 2 - own.x - own.width / 2)).toBeLessThan(1);
  }
  await slide(page, fine, RANGE.max);
  await expect(ring(page)).toHaveCount(1);
  const { x, y, r } = await circle(page);
  expect(inside({ x: x - r, y: y - r, width: 2 * r, height: 2 * r })).toBe(true);
  await page.mouse.up();
});

/** What is seen in a square around a place of the screen: how bright each of its points is, from 0 to 255. */
type Dot = { x: number; y: number; bright: number };
async function seen(page: Page, [x, y]: At, reach: number): Promise<Dot[]> {
  const clip = { x: Math.floor(x - reach), y: Math.floor(y - reach), width: 2 * Math.ceil(reach) + 1, height: 2 * Math.ceil(reach) + 1 };
  const { across, bright } = await page.evaluate(async data => {
    const image = new Image(), canvas = document.createElement("canvas"), context = canvas.getContext("2d")!;
    image.src = "data:image/png;base64," + data;
    await image.decode();
    canvas.width = image.width; canvas.height = image.height;
    context.drawImage(image, 0, 0);
    const { data: colors } = context.getImageData(0, 0, image.width, image.height);
    return { across: image.width, bright: Array.from({ length: colors.length / 4 }, (_, i) => Math.round((colors[4 * i] + colors[4 * i + 1] + colors[4 * i + 2]) / 3)) };
  }, (await page.screenshot({ clip })).toString("base64"));
  const dot = clip.width / across;
  return bright.map((bright, i) => ({ x: clip.x + (i % across + .5) * dot, y: clip.y + (Math.floor(i / across) + .5) * dot, bright }));
}
const far = (a: Dot, { x, y }: { x: number; y: number }) => Math.hypot(a.x - x, a.y - y);

test.describe("丸の内側は消え、外側は残る", () => {
  type Points = { points: { x: number; y: number }[] };
  /** What a figure is, without the text it hangs on: that is added with the first change of a note. */
  const loose = ({ id, type, x, y, props }: { id: string; type: string; x: number; y: number; props: object }) => ({ id, type, x, y, props });
  for (const mode of ["部分", "線ごと"] as const) for (const [name, to] of [["縮小", .8], ["開いたとき", 0], ["拡大", 2]] as const) test(`${mode}、${name}`, async ({ page }) => {
    test.setTimeout(90_000);
    const lines = rows(580, 25), row = 12, middle: At = [400, lines[row]];
    await open(page, ruled(lines));
    if (to) await zoom(page, to);
    await setEraser(page, { mode });
    const before = (await strokes(page)).map(loose), scale = await scaleOf(page);
    for (const size of [RANGE.min, 4, 13, RANGE.max]) {
      const what = `大きさ ${size}`;
      await slideEraser(page, size);
      const [at] = await onScreen(page, [middle]), reach = size * scale + 16, was = await seen(page, at, reach);
      await stylus(page, [at, at], { lift: false });
      const { x, y, r } = await circle(page);
      expect(Math.abs(x - at[0]) + Math.abs(y - at[1]), what).toBeLessThan(.6);
      // Its edge alone is two points across.
      expect(r, what).toBeCloseTo(Math.max(1, size * scale), 1);
      await stylus(page, [at], { down: false });
      await expect(ring(page)).toHaveCount(0);
      // One goes as soon as its edge is touched: in two pieces, or as a whole.
      const touched = lines.flatMap((y, i) => Math.abs(y - lines[row]) - 1 < size ? ["row" + i] : []);
      await expect.poll(async () => (await strokes(page)).length, what).toBe(lines.length + (mode === "部分" ? touched.length : -touched.length));
      const now = (await strokes(page)).map(loose);
      for (const one of before) if (!touched.includes(one.id)) expect(now.find(s => s.id === one.id), what).toEqual(one);
      if (mode === "線ごと") expect(now.some(s => touched.includes(s.id)), what).toBe(false);
      else {
        const pieces = now.filter(s => Math.abs(s.y + (s.props as Points).points[0].y - lines[row]) < 1).map(s => (s.props as Points).points.map(p => s.x + p.x)).sort(([a], [b]) => a - b);
        const from = Math.max(...pieces[0]), to = Math.min(...pieces[1]);
        expect(to - from, what).toBeCloseTo(2 * size, 1);
        expect(Math.abs((from + to) / 2 - middle[0]), what).toBeLessThan(.5);
        // As it is seen: no ink within the circle, and beyond the width of a line around it nothing has changed.
        const is = await seen(page, at, reach), within = (dots: Dot[]) => dots.filter(dot => far(dot, { x, y }) < r - 1.5 && dot.bright < 200).length;
        if (r > 2) { expect(within(was), what).toBeGreaterThan(0); expect(within(is), what).toBe(0); }
        expect(is.filter((dot, i) => far(dot, { x, y }) > r + 2 * scale + 1.5 && Math.abs(dot.bright - was[i].bright) > 60), what).toEqual([]);
      }
      await button(page, "取り消す").click();
      await expect.poll(async () => (await strokes(page)).map(loose), what).toEqual(before);
    }
  });

  test("いちばん小さくても、速くなぞった所に消し残しが出ない", async ({ page }) => {
    await open(page, sample([text("p_a", "")], [lined("ruler", "polyline", [60, 400], [[0, 0], [600, 0]]), penned("pen", [60, 460], Array.from({ length: 21 }, (_, i): At => [i * 30, 0]), 1.2)], "2.1"));
    await setEraser(page, { mode: "部分", size: RANGE.min });
    // Five places, far apart.
    for (const y of [400, 460]) await stylus(page, await onScreen(page, [160, 280, 400, 520, 560].map((x): At => [x, y])));
    const ends = (await strokes(page)).map(s => { const xs = s.props.points.map((p: { x: number }) => s.x + p.x); return [s.y + s.props.points[0].y, Math.min(...xs), Math.max(...xs)].map(Math.round); });
    expect(ends.sort(([a, x], [b, y]) => a - b || x - y)).toEqual([[400, 60, 159], [400, 561, 660], [460, 60, expect.any(Number)], [460, expect.any(Number), 660]]);
  });
});

test.describe("格子模様", () => {
  const OTHER = "linear-gradient(rgb(1, 2, 3), rgb(1, 2, 3))";
  test("紙の丸と、島・設定・そばの道具の丸、PC の透明の見本は、同じ1つの定義から出ている", async ({ page }) => {
    await open(page, sample([text("p_a", LONG)], [geo("box", "rectangle", [90, 420], [180, 120], { fill: "solid", fillColor: "#a5cf3a" })], "2.1"));
    const pattern = (at: Locator) => at.evaluateAll(all => all.map(el => getComputedStyle(el).backgroundImage));
    /** Each of them with the pattern as it is, and with another one in its place. */
    const both = async (name: string, at: Locator, count: number) => {
      await expect(at, name).toHaveCount(count);
      const own = await pattern(at);
      await page.evaluate(other => document.documentElement.style.setProperty("--checkerboard", other), OTHER);
      for (const [i, image] of (await pattern(at)).entries()) { expect(own[i], name).toContain("repeating-conic-gradient"); expect(image, name).toContain("rgb(1, 2, 3)"); expect(image, name).not.toContain("conic"); }
      await page.evaluate(() => document.documentElement.style.removeProperty("--checkerboard"));
      // The gray squares have the color which the place gives them.
      return own.map(image => image.match(/repeating-conic-gradient\(.*?50%\)/)![0].replace(/(\()rgba?\(.*?\)|(\()color\(.*?\)/g, "$1$2gray").replaceAll(/, (rgba?|color)\([^)]*\) 25%/g, ", gray 25%"));
    };
    const all: string[] = [];
    await pick(page, "消しゴム");
    all.push(...await both("島", island(page).locator(".notebook-eraser-face"), 3));
    await hover(page, [500, 800]);
    all.push(...await both("紙の丸", ring(page), 1));
    const fine = await openFineEraser(page);
    await slide(page, fine, 30);
    all.push(...await both("変えている間の丸", ring(page), 1));
    await page.mouse.up();
    all.push(...await both("設定", (await openEraser(page)).locator(".notebook-eraser-face"), 3));
    const app = await writingSettings(page);
    all.push(...await both("「設定 › 書く」", app.locator(".notebook-eraser-face"), 3));
    await app.getByRole("button", { name: "閉じる" }).click();
    for (const phase of ["began", "ended"]) await page.evaluate(detail => { window.dispatchEvent(new CustomEvent("sigma-pencil-action", { detail })); },
      { gesture: "squeeze", system: "palette", phase, x: 300, y: 640, azimuth: Math.PI / 4, at: Date.now() });
    const arc = page.getByRole("toolbar", { name: "ペンのそばの道具" }), { x, y, width, height } = await box(arc.getByRole("button", { name: "消しゴム", exact: true }));
    await hover(page, [x + width / 2, y + height / 2]);
    all.push(...await both("そばの道具", arc.locator(".notebook-eraser-face"), 3));
    await page.keyboard.press("Escape");
    await pick(page, "なげなわ");
    const [middle] = await onScreen(page, [[180, 480]]);
    await page.touchscreen.tap(...middle);
    await page.locator(".notebook-actions").getByRole("button", { name: "内部塗りつぶし", exact: true }).tap();
    all.push(...await both("PC の見本", page.locator(".color-popover .color-palette-fill-chip"), 1));
    expect(new Set(all).size).toBe(1);
  });

  /** The bright and the dark parts of the pattern along a row through the circle, and how long each of them is. */
  const runs = (dots: Dot[], { x, y, r }: { x: number; y: number; r: number }) => {
    const row = dots.filter(dot => Math.abs(dot.y - y - 1.75) < .3 && Math.abs(dot.x - x) < r - 3), found: { gray: boolean; long: number }[] = [];
    for (const [i, { bright }] of row.entries()) {
      const gray = bright < 235, last = found[found.length - 1];
      if (last?.gray === gray) last.long += row[i].x - row[i - 1].x; else found.push({ gray, long: row.length > 1 ? row[1].x - row[0].x : 0 });
    }
    return found;
  };
  test("拡大しても模様の細かさと縁の太さは画面の上で変わらず、いちばん小さい初めの丸でも模様が分かる", async ({ page }) => {
    await open(page, empty());
    for (const [to, size] of [[0, 4], [0, 16], [2, 4], [2, 16], [3, 16]] as const) {
      const what = `${to || "開いたとき"}、大きさ ${size}`;
      if (to) await zoom(page, to);
      const scale = await scaleOf(page);
      await setEraser(page, { size });
      await hover(page, [420, 700]);
      const at = await circle(page), dots = await seen(page, [at.x, at.y], at.r + 6), parts = runs(dots, at);
      expect(at.r, what).toBeCloseTo(size * scale, 1);
      if (at.r < 5) { const inner = dots.filter(dot => far(dot, at) < at.r - 1.5).map(dot => dot.bright); expect(Math.max(...inner) - Math.min(...inner), what).toBeGreaterThan(30); }
      else {
        expect(parts.length, what).toBeGreaterThanOrEqual(3);
        // The first and the last one are cut by the edge.
        for (const { long } of parts.slice(1, -1)) expect(Math.abs(long - 4), what).toBeLessThanOrEqual(1);
      }
      // A thin gray line around it: dark at the edge, white again within two points outside.
      const edge = dots.filter(dot => Math.abs(far(dot, at) - at.r + .5) < .3), outside = dots.filter(dot => far(dot, at) > at.r + 1.5);
      expect(edge.reduce((sum, dot) => sum + dot.bright, 0) / edge.length, what).toBeLessThan(190);
      expect(Math.min(...outside.map(dot => dot.bright)), what).toBeGreaterThan(245);
    }
  });

  test("下の線は模様を透けて見え、濃い図形や写真の上でも丸だと分かる", async ({ page }) => {
    const photo = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160" width="160" height="160"><defs><linearGradient id="g"><stop stop-color="#20331c"/><stop offset="1" stop-color="#9db7d6"/></linearGradient></defs><rect width="160" height="160" fill="url(#g)"/></svg>');
    const note = sample([text("p_a", "")], [lined("line", "polyline", [60, 400], [[0, 0], [300, 0]], { size: "xl" }), geo("dark", "rectangle", [60, 460], [160, 160], { fill: "solid", fillColor: "#111827" }),
      geo("gray", "rectangle", [260, 460], [160, 160], { fill: "solid", fillColor: "#8a8a8a" }), { id: "photo", type: "image", x: 460, y: 460, rotation: 0, stackLayer: "background", props: { assetId: "asset_a", w: 160, h: 160 } }], "2.1");
    note.pageLayout!.overlay.overlaySnapshot.assets = { asset_a: { id: "asset_a", type: "image", props: { w: 160, h: 160, name: "photo", isAnimated: false, fileSize: 400, mimeType: "image/svg+xml", src: photo } } };
    await open(page, note);
    await setEraser(page, { size: 16 });
    const [onLine, ...grounds] = await onScreen(page, [[200, 400], [140, 540], [340, 540], [500, 540], [580, 540]]);
    await hover(page, onLine);
    const { y, r } = await circle(page), dots = await seen(page, onLine, r + 4), mean = (some: Dot[]) => some.reduce((sum, dot) => sum + dot.bright, 0) / some.length;
    const through = dots.filter(dot => far(dot, { x: onLine[0], y }) < r - 3 && Math.abs(dot.y - y) < 1.5), beside = dots.filter(dot => far(dot, { x: onLine[0], y }) < r - 3 && Math.abs(dot.y - y) > 5);
    // The line is seen, and so is that it lies under the circle.
    expect(mean(beside) - mean(through)).toBeGreaterThan(60);
    expect(mean(through) - mean(dots.filter(dot => Math.abs(dot.y - y) < 1.5 && Math.abs(dot.x - onLine[0]) > r + 2))).toBeGreaterThan(30);
    for (const ground of grounds) {
      await hover(page, ground);
      await expect.poll(async () => { const { x, y } = await circle(page); return Math.hypot(x - ground[0], y - ground[1]); }).toBeLessThan(1);
      const at = await circle(page), dots = await seen(page, ground, at.r + 6), inside = dots.filter(dot => far(dot, at) < at.r - 2).map(dot => dot.bright).sort((a, b) => a - b), outside = mean(dots.filter(dot => far(dot, at) > at.r + 2));
      const dark = inside[Math.floor(inside.length * .2)], bright = inside[Math.floor(inside.length * .8)];
      expect(bright - dark, ground.join()).toBeGreaterThan(30);
      expect(Math.max(Math.abs(bright - outside), Math.abs(dark - outside)), ground.join()).toBeGreaterThan(45);
    }
  });

  test("すべて切っていると、丸には模様の上に斜線が付く", async ({ page }) => {
    await open(page, empty());
    await setEraser(page, { takes: [] });
    await expect(island(page).locator(".notebook-eraser-face[data-off]")).toHaveCount(3);
    await openEraser(page);
    await expect(eraserSettings(page).locator(".notebook-eraser-face[data-off]")).toHaveCount(3);
  });
});

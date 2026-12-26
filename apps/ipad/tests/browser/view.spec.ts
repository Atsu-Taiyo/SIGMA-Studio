import { expect, test, type Page } from "@playwright/test";
import { button, open, pencil, pick, ready, reopen, sample, saved, strokes, text, writeAt } from "./notebook";

/** Fingers on the glass, each given by its path. The browser has no pinch of its own to offer. */
async function fingers(page: Page, paths: [number, number][][], { steps = 12, rest = true } = {}) {
  // The hand beside a pencil which has just written does nothing for half a second.
  await page.waitForTimeout(520);
  await page.evaluate(async ([paths, steps, rest]) => {
    const at = (path: number[][], part: number) => {
      const place = part * (path.length - 1), i = Math.min(path.length - 2, Math.floor(place)), share = place - i;
      return [path[i][0] + (path[i + 1][0] - path[i][0]) * share, path[i][1] + (path[i + 1][1] - path[i][1]) * share];
    };
    const targets = paths.map(path => document.elementFromPoint(path[0][0], path[0][1])!);
    // A quick push has the time of the hand. Where the page draws slowly it would be a slow one, which throws nothing.
    let now = performance.now();
    if (!rest) performance.now = () => now;
    const send = (type: string, i: number, [x, y]: number[]) => {
      const event = new PointerEvent(type, { pointerId: 60 + i, pointerType: "touch", isPrimary: !i, bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1 });
      if (!rest) Object.defineProperty(event, "timeStamp", { value: now });
      targets[i].dispatchEvent(event);
    };
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    paths.forEach((path, i) => send("pointerdown", i, path[0]));
    for (let step = 1; step <= steps; step++) { now += 16; paths.forEach((path, i) => send("pointermove", i, at(path, step / steps))); await frame(); }
    if (rest) await new Promise(resolve => setTimeout(resolve, 120));
    paths.forEach((path, i) => send("pointerup", i, path[path.length - 1]));
    delete (performance as { now?: unknown }).now;
  }, [paths, steps, rest] as const);
  await page.waitForTimeout(80);
}
/** What the iPad app sends while two fingers zoom. */
async function pinch(page: Page, events: object[]) {
  await page.evaluate(async list => {
    for (const detail of list) {
      window.dispatchEvent(new CustomEvent("sigma-pinch", { detail }));
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  }, events);
  await page.waitForTimeout(260);
}
/** Which point of the paper lies at a place on the screen, in page units. */
const paperAt = (page: Page, x: number, y: number) => page.evaluate(([x, y]) => {
  const canvas = document.querySelector<HTMLElement>(".editor-canvas .whiteboard-canvas") ?? document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!;
  const r = canvas.getBoundingClientRect(), scale = r.width / parseFloat(getComputedStyle(canvas).width);
  return { x: (x - r.left) / scale, y: (y - r.top) / scale, scale };
}, [x, y] as const);
/** The page has come to rest, also on a busy machine. */
const settled = async (page: Page) => {
  await page.waitForTimeout(400);
  await page.waitForFunction(() => !document.querySelector(".editor-canvas .page-stack")!.getAnimations().length);
};
const near = (a: { x: number; y: number }, b: { x: number; y: number }, within = 3) => {
  expect(Math.abs(a.x - b.x)).toBeLessThan(within);
  expect(Math.abs(a.y - b.y)).toBeLessThan(within);
};

const long = sample(Array.from({ length: 60 }, (_, i) => text("p_" + i, `${i + 1}行目の文章です。拡大しても、指の下の文字は同じ場所にあります。`)));
const board = { ...sample([]), pageLayout: { preset: "whiteboard", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 },
  marginsMm: { top: 0, right: 0, bottom: 0, left: 0 }, flow: { type: "columns", columnCount: 1, columnGapMm: 0 }, background: "dots" } };

test.describe("a page grows where the fingers are", () => {
  for (const [name, x, y] of [["left", 160, 420], ["right", 690, 900], ["middle", 417, 640]] as const) {
    test(`pinching at the ${name}`, async ({ page }) => {
      await open(page, long);
      await page.evaluate(() => { document.querySelector(".editor-canvas")!.scrollTop = 600; });
      const before = await paperAt(page, x, y);
      await pinch(page, [{ phase: "began", scale: 1, x, y }, { phase: "changed", scale: 1.4, x, y }, { phase: "changed", scale: 2, x, y }]);
      near(await paperAt(page, x, y), before);
      await pinch(page, [{ phase: "ended" }]);
      const after = await paperAt(page, x, y);
      near(after, before);
      expect(after.scale / before.scale).toBeCloseTo(2, 1);
    });
  }
  test("a finger which leaves and comes back does not make it jump", async ({ page }) => {
    await open(page, long);
    await page.evaluate(() => { document.querySelector(".editor-canvas")!.scrollTop = 600; });
    await pinch(page, [{ phase: "began", scale: 1, x: 300, y: 500 }, { phase: "changed", scale: 1.8, x: 300, y: 500 }]);
    const held = await paperAt(page, 500, 700);
    await pinch(page, [{ phase: "began", scale: 1.8, x: 500, y: 700 }]);
    near(await paperAt(page, 500, 700), held, 1);
    await pinch(page, [{ phase: "changed", scale: 2, x: 500, y: 700 }, { phase: "ended" }]);
    near(await paperAt(page, 500, 700), held);
  });
  test("two taps bring that place closer, and two more show the width again", async ({ page }) => {
    await open(page, long);
    // In the margin: a tap on the text edits it.
    const at = { x: 30, y: 700 }, before = await paperAt(page, at.x, at.y);
    await page.touchscreen.tap(at.x, at.y);
    await page.touchscreen.tap(at.x, at.y);
    await settled(page);
    const closer = await paperAt(page, at.x, at.y);
    near(closer, before);
    expect(closer.scale / before.scale).toBeCloseTo(2, 1);
    await page.waitForTimeout(400);
    await page.touchscreen.tap(at.x, at.y);
    await page.touchscreen.tap(at.x, at.y);
    await settled(page);
    expect((await paperAt(page, at.x, at.y)).scale).toBeCloseTo(before.scale, 2);
    expect(await strokes(page)).toHaveLength(0);
  });
  for (const [name, apart] of [["", 260], [", also when they are pressed again before the page has come to rest", 40]] as const) test("the buttons keep the middle of the screen" + name, async ({ page }) => {
    await open(page, long);
    // The app alone keeps the place. A browser which does so as well moves it a second time now and then.
    await expect(page.locator(".editor-canvas")).toHaveCSS("overflow-anchor", "none");
    await page.evaluate(() => { document.querySelector(".editor-canvas")!.scrollTop = 900; });
    const middle = await page.evaluate(() => { const r = document.querySelector(".editor-canvas")!.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    const before = await paperAt(page, middle.x, middle.y);
    await button(page, "その他").click();
    await button(page, "拡大").evaluate(async (plus: HTMLElement, apart) => {
      for (let i = 0; i < 3; i++) { plus.click(); await new Promise(resolve => setTimeout(resolve, apart)); }
    }, apart);
    await settled(page);
    const after = await paperAt(page, middle.x, middle.y);
    expect(after.scale - before.scale).toBeCloseTo(.3, 2);
    near(after, before);
  });
  test("a new note begins at the top of its first page, with only its blank edge under the islands", async ({ page }) => {
    await open(page, sample([text("p", "")]));
    const bar = (await page.locator(".notebook-tools").boundingBox())!, paper = (await page.locator(".page-canvas").boundingBox())!;
    expect(paper.y).toBeGreaterThanOrEqual(bar.y + bar.height); expect(paper.y).toBeLessThan(bar.y + bar.height + 24);
  });
});

test.describe("a whiteboard", () => {
  test("takes the same tools, and keeps strokes where they are drawn", async ({ page }) => {
    await open(page, board);
    await expect(button(page, "書く")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "ページを追加" })).toHaveCount(0);
    await pencil(page, [[300, 400], [420, 460]]);
    await expect.poll(async () => (await strokes(page)).length).toBe(1);
    const [stroke] = await strokes(page);
    expect(stroke.props.ink.pin).toBeUndefined();
    const line = () => page.locator(`.editor-canvas [data-overlay-shape-id="${stroke.id}"] path`).first().evaluate(el => { const { x, y } = el.getBoundingClientRect(); return { x, y }; });
    const seen = await line();
    near(seen, { x: 300, y: 400 }, 5);
    near(await paperAt(page, 300, 400), stroke, 1);
    await pick(page, "蛍光ペン");
    await pencil(page, [[300, 500], [350, 540], [420, 500]]);
    await expect.poll(async () => (await strokes(page)).length).toBe(2);
    await reopen(page);
    await expect(page.locator(".editor-canvas [data-ink-brush]")).toHaveCount(2);
    near(await line(), seen, 2);
  });
  test("moves with one finger and grows between two", async ({ page }) => {
    await open(page, board);
    await pencil(page, [[300, 400], [420, 460]]);
    await expect(page.locator(".editor-canvas [data-ink-brush]")).toHaveCount(1);
    const first = await paperAt(page, 300, 400);
    await fingers(page, [[[500, 700], [560, 610]]]);
    const moved = await paperAt(page, 360, 310);
    // The first few pixels only tell a drag from a tap.
    near(moved, first, 9);
    const before = await paperAt(page, 400, 500);
    await fingers(page, [[[350, 500], [250, 500]], [[450, 500], [550, 500]]]);
    const after = await paperAt(page, 400, 500);
    expect(after.scale / before.scale).toBeCloseTo(3, 1);
    near(after, before);
    // Nothing was drawn by the fingers, and the place is kept.
    expect(await strokes(page)).toHaveLength(1);
    await page.waitForTimeout(400);
    await reopen(page);
    const again = await paperAt(page, 400, 500);
    near(again, after);
    expect(again.scale).toBeCloseTo(after.scale, 2);
  });
  test("glides on after a quick push and stops at the next touch", async ({ page }) => {
    await open(page, board);
    const start = await paperAt(page, 400, 500);
    await fingers(page, [[[400, 800], [400, 500]]], { steps: 6, rest: false });
    // The finger went 300, and the board goes on without it.
    await expect.poll(async () => ((await paperAt(page, 400, 500)).y - start.y) * start.scale).toBeGreaterThan(330);
    await fingers(page, [[[400, 800], [400, 800]]], { steps: 1 });
    const stopped = await paperAt(page, 400, 500);
    await page.waitForTimeout(300);
    near(await paperAt(page, 400, 500), stopped, .5);
  });
  test("shows everything on it from the menu", async ({ page }) => {
    await open(page, board);
    await pencil(page, [[200, 300], [260, 360]]);
    await expect(page.locator(".editor-canvas [data-ink-brush]")).toHaveCount(1);
    await fingers(page, [[[700, 1000], [100, 250]]]);
    await button(page, "その他").click();
    await button(page, "全体を表示").click();
    await page.waitForTimeout(300);
    const { x, y, width, height } = await page.locator(".editor-canvas [data-ink-brush]").first().evaluate(el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
    expect(x).toBeGreaterThan(0);
    expect(y).toBeGreaterThan(50);
    expect(x + width).toBeLessThan(834);
    expect(y + height).toBeLessThan(1194);
    await button(page, "方眼").count();
    await page.getByRole("radio", { name: "方眼" }).click();
    await expect.poll(async () => (await saved(page)).pageLayout.background).toBe("grid");
    await expect(page.getByRole("radio", { name: "コーネル" })).toHaveCount(0);
  });
  test("takes text where it is tapped with the text tool", async ({ page }) => {
    await open(page, board);
    await button(page, "テキスト・数式").click();
    await writeAt(page, 300, 420, "memo");
    const text = page.locator(".editor-canvas .whiteboard-canvas").getByText("memo").first();
    await expect(text).toBeVisible();
    const box = (await text.boundingBox())!;
    expect(Math.abs(box.x - 300)).toBeLessThan(40);
    expect(Math.abs(box.y - 420)).toBeLessThan(40);
    // The next tap beside it ends the writing, and makes no second box.
    await page.touchscreen.tap(600, 900);
    await page.waitForTimeout(300);
    expect(await strokes(page)).toHaveLength(1);
  });
  test("erases, selects and undoes as on paper", async ({ page }) => {
    await open(page, board);
    await pencil(page, [[300, 400], [420, 400]]);
    await pencil(page, [[300, 600], [420, 600]]);
    await expect(page.locator(".editor-canvas [data-ink-brush]")).toHaveCount(2);
    await button(page, "なげなわ").click();
    await page.mouse.move(280, 370);
    await page.mouse.down();
    for (const [x, y] of [[450, 370], [450, 430], [280, 430], [280, 372]]) await page.mouse.move(x, y, { steps: 6 });
    await page.mouse.up();
    await expect(button(page, "複製")).toBeVisible();
    const bar = (await page.locator(".notebook-actions").boundingBox())!;
    expect(bar.height).toBeLessThan(64);
    await expect(button(page, "本文に挿入")).toHaveCount(0);
    await button(page, "削除").click();
    await expect(page.locator(".editor-canvas [data-ink-brush]")).toHaveCount(1);
    await button(page, "取り消す").click();
    await expect(page.locator(".editor-canvas [data-ink-brush]")).toHaveCount(2);
    await button(page, "消しゴム").click();
    await page.mouse.move(360, 570);
    await page.mouse.down();
    await page.mouse.move(360, 630, { steps: 8 });
    await page.mouse.up();
    await expect(page.locator(".editor-canvas [data-ink-brush]")).toHaveCount(1);
    await ready(page);
  });
});

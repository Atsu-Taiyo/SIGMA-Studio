import { expect, test, type Locator, type Page } from "@playwright/test";
import { button, glyph, line, LONG, open, pick, sample, shape, strokes, stylus, stylusTap, text } from "./notebook";

/**
 * The pencil above the glass, on an iPad which feels it there: hints on the bar, the mark of the tool on the paper, and
 * the contents of the arc beside the tip. Hovering never chooses. Everything the hints say comes up with a long press
 * as well.
 */
const box = (id: string, x: number, y: number, fill: "none" | "solid" = "none") => ({ id, type: "geo", x, y,
  props: { geo: "rectangle", w: 160, h: 110, fill, color: "#2563eb", labelColor: "#2563eb", dash: "solid", size: "m" } });
const note = (shapes: object[] = []) => sample([text("p_a", LONG), text("p_b", LONG)], shapes, "2.1");

/** What WebKit makes of a pencil near the glass: a movement without a button. It says nothing about the tilt. */
const hover = (page: Page, x: number, y: number, pointerType = "pen") => page.evaluate(([clientX, clientY, type]) => {
  (document.elementFromPoint(clientX, clientY) ?? document.body).dispatchEvent(new PointerEvent("pointermove",
    { pointerType: type, pointerId: 21, clientX, clientY, button: -1, buttons: 0, bubbles: true, composed: true }));
}, [x, y, pointerType] as const);
const middle = async (control: Locator) => { const { x, y, width, height } = (await control.boundingBox())!; return [x + width / 2, y + height / 2] as const; };
const over = async (page: Page, control: Locator, pointerType?: string) => hover(page, ...await middle(control), pointerType);
/** A finger or a tip which stays on a control for `ms`. The browser of the tests makes no click of it, so it is sent. */
const hold = async (page: Page, control: Locator, ms: number, pointerType = "touch") => {
  const [x, y] = await middle(control);
  const send = (type: string) => page.evaluate(([name, clientX, clientY, kind]) => {
    const init = { pointerType: kind, pointerId: 31, clientX, clientY, button: 0, buttons: name === "pointerdown" ? 1 : 0, bubbles: true, cancelable: true, composed: true };
    const target = document.elementFromPoint(clientX, clientY)!;
    target.dispatchEvent(new PointerEvent(name, init));
    if (name === "pointerup") target.dispatchEvent(new MouseEvent("click", { clientX, clientY, bubbles: true, cancelable: true, composed: true }));
  }, [type, x, y, pointerType] as const);
  await send("pointerdown");
  await page.waitForTimeout(ms);
  return () => send("pointerup");
};
const writing = (page: Page, down: boolean) => page.evaluate(d => { window.dispatchEvent(new CustomEvent("sigma-writing", { detail: d })); }, down);
const hint = (page: Page) => page.getByRole("tooltip");
const tool = (page: Page) => page.locator(".notebook-primary-tools [aria-pressed=true]").getAttribute("aria-label");
const mark = (page: Page) => page.locator(".editor-canvas .notebook-live");
const ring = (page: Page) => page.locator(".editor-canvas .notebook-ring");
const scaleOf = (page: Page) => page.locator(".editor-canvas .page-canvas").evaluate(el => el.getBoundingClientRect().width / (el as HTMLElement).offsetWidth);

test.describe("道具のヒント", () => {
  test("ペンを近づけてとどまると名前と短い説明が出る。隣へ移るとすぐ替わり、離れると消える", async ({ page }) => {
    await open(page, note());
    await over(page, button(page, "消しゴム"));
    await page.waitForTimeout(200);
    await expect(hint(page)).toHaveCount(0);
    await expect(hint(page)).toHaveText("消しゴムこすった線や図形を消す");
    // It lies under the button, on the screen.
    const tip = (await hint(page).boundingBox())!, control = (await button(page, "消しゴム").boundingBox())!;
    expect(tip.y).toBeGreaterThanOrEqual(control.y + control.height);
    expect(tip.x).toBeGreaterThanOrEqual(0);
    await over(page, button(page, "なげなわ"));
    await expect(hint(page)).toHaveText("なげなわ囲んだものを選んで動かす", { timeout: 200 });
    expect(await button(page, "なげなわ").getAttribute("aria-describedby")).toBe(await hint(page).getAttribute("id"));
    await hover(page, 400, 700);
    await expect(hint(page)).toHaveCount(0);
    await expect(button(page, "なげなわ")).not.toHaveAttribute("aria-describedby");
    // Hovering has chosen nothing.
    expect(await tool(page)).toBe("書く");
  });

  test("一覧のまわりのボタンにも出る。狭い幅で名前が隠れた「編集画面に戻る」には名前を出す", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 834 });
    await open(page, note());
    await page.evaluate(() => { window.dispatchEvent(new CustomEvent("sigma-workspace", { detail: { local: true, chosen: "", cloud: false, root: "root", path: [], items: [] } })); });
    await over(page, button(page, "編集画面に戻る"));
    await expect(hint(page)).toHaveText("編集画面に戻る");
    // Where the name is written there is nothing to add.
    await page.setViewportSize({ width: 1194, height: 834 });
    await hover(page, 700, 600);
    await over(page, button(page, "編集画面に戻る"));
    await page.waitForTimeout(700);
    await expect(hint(page)).toHaveCount(0);
  });

  test("名前の見えるボタンには説明だけを出し、名前だけで分かるものは名前だけを出す", async ({ page }) => {
    await open(page, note());
    await over(page, button(page, "鉛筆"));
    await expect(hint(page)).toContainText("寝かせると太く薄くなる");
    await over(page, button(page, "その他"));
    await expect(hint(page)).toHaveText("その他");
  });

  test("ページの一覧では、絵だけのボタンに名前が出て、ページには出ない", async ({ page }) => {
    await open(page, note());
    await button(page, "ページ一覧").click();
    const list = page.getByRole("complementary", { name: "ページ一覧" });
    await expect.poll(() => list.evaluate(el => el.getAnimations().length)).toBe(0);
    for (const name of ["ページ一覧を閉じる", "1 ページにしおりを付ける"]) {
      await over(page, list.getByRole("button", { name, exact: true }));
      await expect(hint(page)).toHaveText(name);
    }
    await over(page, button(page, "1 ページ"));
    await expect(hint(page)).toHaveCount(0);
    await page.waitForTimeout(600);
    await expect(hint(page)).toHaveCount(0);
  });

  test("ペンを離して何も送られてこなくなっても、ヒントは残らない", async ({ page }) => {
    await open(page, note());
    await over(page, button(page, "消しゴム"));
    await expect(hint(page)).toBeVisible();
    await expect(hint(page)).toHaveCount(0, { timeout: 3000 });
  });

  for (const pointerType of ["touch", "pen"]) test(`長押しでも同じヒントが出て、離しても道具は変わらない (${pointerType})`, async ({ page }) => {
    await open(page, note());
    const lift = await hold(page, button(page, "消しゴム"), 700, pointerType);
    await expect(hint(page)).toHaveText("消しゴムこすった線や図形を消す");
    await lift();
    // The finger has covered it: there is time to read it.
    await page.waitForTimeout(400);
    await expect(hint(page)).toBeVisible();
    expect(await tool(page)).toBe("書く");
    await expect(hint(page)).toHaveCount(0, { timeout: 4000 });
    // A tap works as always, and so does the next one after a long press.
    await (await hold(page, button(page, "消しゴム"), 60, pointerType))();
    expect(await tool(page)).toBe("消しゴム");
    await page.waitForTimeout(700);
    await expect(hint(page)).toHaveCount(0);
  });

  test("書いている間と書いた直後は、そばに置いた手がボタンに触れていても出ない", async ({ page }) => {
    await open(page, note());
    await writing(page, true);
    const lift = await hold(page, button(page, "消しゴム"), 800);
    await expect(hint(page)).toHaveCount(0);
    await lift();
    await writing(page, false);
    const again = await hold(page, button(page, "なげなわ"), 700);
    await expect(hint(page)).toHaveCount(0);
    await again();
  });
});

test.describe("紙の上の印", () => {
  const FREE = [300, 700] as const;

  test("いまのペンの太さと色が出て、書き始めると消え、書いた物には残らない", async ({ page }) => {
    await open(page, note());
    await page.getByRole("button", { name: "色 3", exact: true }).first().click();
    await page.getByRole("button", { name: "太さ 6", exact: true }).first().click();
    await hover(page, ...FREE);
    await expect(mark(page)).toHaveCount(1);
    const dot = await mark(page).evaluate(el => {
      const inner = el.querySelector("path, circle, line")!, { x, y, width, height } = inner.getBoundingClientRect(), style = getComputedStyle(inner);
      return { x: x + width / 2, y: y + height / 2, stroke: style.stroke, width: parseFloat(style.strokeWidth) };
    });
    expect(Math.abs(dot.x - FREE[0])).toBeLessThan(1);
    expect(Math.abs(dot.y - FREE[1])).toBeLessThan(1);
    expect(dot).toMatchObject({ stroke: "rgb(206, 71, 81)", width: 6 });
    // A picture of the page for SIGMA AI is taken without it.
    expect(await mark(page).evaluate(el => {
      const root = document.documentElement;
      root.setAttribute("data-notebook-picture", "");
      const { visibility } = getComputedStyle(el);
      root.removeAttribute("data-notebook-picture");
      return visibility;
    })).toBe("hidden");
    // It follows the tip.
    await hover(page, FREE[0] + 80, FREE[1] + 40);
    await expect.poll(async () => { const { x, width } = (await mark(page).locator("path, circle, line").first().boundingBox())!; return Math.round(x + width / 2); }).toBe(FREE[0] + 80);
    await stylus(page, line(300, 700, 420, 720), { lift: false });
    // Only the stroke itself is under the tip.
    await expect(mark(page)).toHaveCount(1);
    await stylus(page, [[420, 720]], { down: false });
    // Between two strokes of a word nothing comes up.
    await hover(page, 430, 700);
    await page.waitForTimeout(60);
    await expect(mark(page)).toHaveCount(0);
    await page.waitForTimeout(500);
    await hover(page, 440, 700);
    await expect(mark(page)).toHaveCount(1);
    expect(await strokes(page)).toHaveLength(1);
    // Nothing tells that the pencil has gone away.
    await expect(mark(page)).toHaveCount(0, { timeout: 2000 });
  });

  test("蛍光ペンは帯の太さ、消しゴムは消える大きさ、図形は線の太さと色で出る。なげなわは紙には何も出さない", async ({ page }) => {
    await open(page, note());
    const scale = await scaleOf(page);
    await pick(page, "蛍光ペン");
    await hover(page, ...FREE);
    await expect(mark(page)).toHaveAttribute("data-brush", "highlighter");
    await pick(page, "消しゴム");
    await expect(mark(page)).toHaveCount(0);
    await expect(ring(page)).toBeHidden();
    await hover(page, ...FREE);
    await expect(ring(page)).toBeVisible();
    const circle = (await ring(page).boundingBox())!;
    expect(circle.width).toBeCloseTo(16 * scale, 0);
    expect(Math.abs(circle.x + circle.width / 2 - FREE[0])).toBeLessThan(1);
    await pick(page, "図形");
    await hover(page, ...FREE);
    await expect(mark(page)).toHaveCount(1);
    await expect(ring(page)).toBeHidden();
    await pick(page, "なげなわ");
    await hover(page, ...FREE);
    await page.waitForTimeout(100);
    await expect(mark(page)).toHaveCount(0);
    await expect(ring(page)).toBeHidden();
  });

  test("指とマウス、上の帯の上、iPad の設定で切った人には出さない", async ({ page }) => {
    await open(page, note());
    for (const type of ["touch", "mouse"]) await hover(page, ...FREE, type);
    await page.waitForTimeout(100);
    await expect(mark(page)).toHaveCount(0);
    await hover(page, ...FREE);
    await expect(mark(page)).toHaveCount(1);
    await over(page, button(page, "消しゴム"));
    await expect(mark(page)).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-hover-preview", { detail: false })));
    await hover(page, ...FREE);
    await page.waitForTimeout(100);
    await expect(mark(page)).toHaveCount(0);
  });

  test("なげなわと図形の道具では、押すと選ばれる図形に印が付き、押すとそれが選ばれる", async ({ page }) => {
    await open(page, note([box("under", 200, 420), box("front", 300, 480, "solid")]));
    const marked = () => page.locator(".editor-canvas [data-notebook-takes]").evaluateAll(els => els.map(el => el.getAttribute("data-overlay-shape-id")));
    // A pen over the glass goes on telling where it is, also while the tool is changed.
    const marksAt = (x: number, y: number) => expect.poll(async () => { await hover(page, x, y); return marked(); });
    const under = await shape(page, "under"), front = await shape(page, "front");
    const at = [front.x + 20, front.y + 20] as const;
    // A pen writes over a figure and takes none, so that nothing marks it.
    await hover(page, ...at);
    await page.waitForTimeout(100);
    expect(await marked()).toEqual([]);
    await expect(page.locator('.editor-canvas [data-overlay-shape-id="front"]')).toHaveCSS("outline-style", "none");
    for (const name of ["なげなわ", "図形"]) {
      await pick(page, name);
      await marksAt(...at).toEqual(["front"]);
      await marksAt(under.x + 1, under.y + 30).toEqual(["under"]);
      await expect(page.locator('.editor-canvas [data-overlay-shape-id="under"]')).toHaveCSS("outline-style", "solid");
      await marksAt(100, 900).toEqual([]);
    }
    await hover(page, under.x + 1, under.y + 30);
    await stylus(page, [[under.x + 1, under.y + 30]]);
    expect(await marked()).toEqual([]);
    const chosen = (await page.locator(".notebook-selection").boundingBox())!;
    expect(Math.abs(chosen.x + chosen.width / 2 - under.x - under.width / 2)).toBeLessThan(3);
    // What is chosen already needs no mark.
    await page.waitForTimeout(500);
    await hover(page, under.x + 1, under.y + 30);
    await page.waitForTimeout(100);
    expect(await marked()).toEqual([]);
  });
});

test.describe("握って出る弧", () => {
  const squeeze = (page: Page) => page.evaluate(() => {
    for (const phase of ["began", "ended"]) window.dispatchEvent(new CustomEvent("sigma-pencil-action",
      { detail: { gesture: "squeeze", system: "palette", phase, x: 420, y: 640, azimuth: Math.PI / 4, at: Date.now() } }));
  });
  const arc = (page: Page) => page.getByRole("toolbar", { name: "ペンのそばの道具" });
  const item = (page: Page, name: string) => arc(page).getByRole("button", { name, exact: true });
  const choices = (page: Page) => arc(page).locator(".notebook-arc-choice");
  const names = (page: Page) => choices(page).evaluateAll(els => els.map(el => el.getAttribute("aria-label")));
  /** What is open in the next frames after the tip went over a button, long before it has rested there. */
  const opened = async (page: Page, name: string) => {
    await over(page, item(page, name));
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    return names(page);
  };
  /** The tip goes there at the speed of a hand, or slowly, with a report every few points. */
  const slide = (page: Page, from: readonly [number, number], to: readonly [number, number], slow = false) => page.evaluate(async ([a, b, wait]) => {
    // The page is told the time of the hand. On a busy machine each step takes longer, which would be a rest.
    let now = performance.now();
    performance.now = () => now;
    const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4);
    for (let i = 1; i <= steps; i++) {
      const clientX = a[0] + (b[0] - a[0]) * i / steps, clientY = a[1] + (b[1] - a[1]) * i / steps;
      (document.elementFromPoint(clientX, clientY) ?? document.body).dispatchEvent(new PointerEvent("pointermove",
        { pointerType: "pen", pointerId: 21, clientX, clientY, button: -1, buttons: 0, bubbles: true, composed: true }));
      now += wait;
      await new Promise(r => setTimeout(r, 8));
    }
    delete (performance as { now?: unknown }).now;
  }, [from, to, slow ? 60 : 8] as const);

  test("道具・太さ・色の上に少しとどまると中身が開き、隣へ滑らせるとすぐ切り替わる。近づけただけでは選ばれない", async ({ page }) => {
    await open(page, note());
    // The arc has the colors and the widths of the island, the added ones as well.
    await button(page, "色を追加").click();
    await button(page, "色 8").click();
    await squeeze(page);
    await over(page, item(page, "色"));
    expect(await names(page)).toEqual([]);
    await expect.poll(() => names(page)).toEqual(["色 1", "色 2", "色 3", "色 4", "色 8"]);
    await expect(hint(page)).toHaveText("色");
    expect(await opened(page, "太さ")).toEqual(["太さ 2", "太さ 3.5", "太さ 6"]);
    expect(await opened(page, "なげなわ")).toEqual(["自由に囲む", "四角で囲む"]);
    expect(await opened(page, "消しゴム")).toEqual(["消しゴムの大きさ 4", "消しゴムの大きさ 8", "消しゴムの大きさ 16", "消しゴムの設定"]);
    expect(await opened(page, "書く")).toEqual(["ボールペン", "万年筆", "鉛筆", "蛍光ペン", "マスキングテープ"]);
    expect(await opened(page, "直前の操作を戻す")).toEqual([]);
    await expect(hint(page)).toHaveText("直前の操作を戻す");
    expect(await tool(page)).toBe("書く");
    await expect(arc(page)).toBeVisible();
  });

  test("開いた中身の端へ、隣のボタンをまたいで動かしても閉じず、そこを押すと選ばれる", async ({ page }) => {
    await open(page, note());
    await squeeze(page);
    for (const [name, last, slow] of [["色", "色 4"], ["太さ", "太さ 2", true], ["太さ", "太さ 6"]] as const) {
      const from = await middle(item(page, name));
      await hover(page, ...from);
      await expect(item(page, last)).toBeVisible();
      await slide(page, from, await middle(item(page, last)), slow);
      await expect(item(page, last)).toHaveAttribute("data-near", "true");
      await expect(hint(page)).toHaveText(last);
      await stylusTap(page, item(page, last));
      await expect(item(page, last)).toHaveAttribute("aria-pressed", "true");
      await expect(arc(page)).toBeVisible();
    }
    await expect(button(page, "書く").locator("[data-tool-ink]")).toHaveAttribute("data-tool-ink", "#22836c 6");
  });

  test("開いた中身から、書く種類・消しゴムの大きさ・囲み方・図形をそのまま選べる", async ({ page }) => {
    await open(page, note());
    const choose = async (name: string, choice: string) => {
      if (!await arc(page).isVisible()) await squeeze(page);
      await over(page, item(page, name));
      await expect(item(page, choice)).toBeVisible();
      await stylusTap(page, item(page, choice));
    };
    await choose("書く", "鉛筆");
    await expect(arc(page)).toBeHidden();
    await expect(button(page, "鉛筆")).toHaveAttribute("aria-pressed", "true");
    // After a size the arc stays: another one, or the settings, can follow.
    await choose("消しゴム", "消しゴムの大きさ 4");
    await expect(arc(page)).toBeVisible();
    expect(await tool(page)).toBe("消しゴム");
    await stylusTap(page, item(page, "消しゴムの大きさ 16"));
    await expect(item(page, "消しゴムの大きさ 16")).toHaveAttribute("aria-pressed", "true");
    // Without an ink in hand there is no color, and the arc stays where it is.
    await expect(item(page, "色")).toHaveCount(0);
    await choose("なげなわ", "四角で囲む");
    await expect(arc(page)).toBeHidden();
    expect(await tool(page)).toBe("なげなわ");
    // The pointer is there while it is in hand. What clears its trails is there while some lie on the paper.
    await pick(page, "赤のポインタ");
    await squeeze(page);
    await over(page, item(page, "赤のポインタ"));
    await expect.poll(() => names(page)).toEqual(["点", "消える軌跡", "残る軌跡"]);
    await choose("赤のポインタ", "残る軌跡");
    await expect(arc(page)).toBeHidden();
    await expect(button(page, "残る軌跡")).toHaveAttribute("aria-pressed", "true");
    await stylus(page, line(200, 760, 400, 780));
    const trails = page.locator(".notebook-trails");
    await expect(trails).toHaveCount(1);
    await choose("赤のポインタ", "軌跡を消す");
    await expect(arc(page)).toBeHidden();
    await expect(trails).toHaveCount(0);
  });

  for (const pointerType of ["touch", "pen"]) test(`ホバーしなくても、長押しで同じ中身と名前が出る (${pointerType})`, async ({ page }) => {
    await open(page, note());
    await squeeze(page);
    const lift = await hold(page, item(page, "書く"), 600, pointerType);
    await expect(hint(page)).toHaveText("書く");
    await lift();
    // Letting go has not taken the tool, and what is open waits for a choice.
    await expect(choices(page)).toHaveCount(5);
    await (await hold(page, item(page, "万年筆"), 40, pointerType))();
    await expect(arc(page)).toBeHidden();
    await expect(button(page, "万年筆")).toHaveAttribute("aria-pressed", "true");
  });
});

test("ホバーのないペンと指でも、印やヒントのために書くのと直すのは変わらない", async ({ page }) => {
  await open(page, note());
  await stylus(page, line(300, 700, 420, 720));
  await expect.poll(async () => (await strokes(page)).length).toBe(1);
  await expect(mark(page)).toHaveCount(0);
  const { x, y, width, height } = await glyph(page, "極限");
  await page.touchscreen.tap(x + width / 2, y + height / 2);
  await expect(hint(page)).toHaveCount(0);
});

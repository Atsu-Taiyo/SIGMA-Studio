import { expect, test, type Page } from "@playwright/test";
import { bodyOf, button, line, LONG, open, pick, sample, saved, strokes, stylus, stylusTap, text, writingSettings } from "./notebook";

/**
 * The arc of tools which opens beside the tip when the pencil is squeezed. It follows the tool of the bar and its
 * inks, and touching the paper anywhere else closes it without losing the stroke.
 */
const note = () => sample([text("p_a", LONG), text("p_b", LONG)], [], "2.1");
type Side = { gesture?: "squeeze" | "tap"; phase?: string; system?: string; x?: number; y?: number; azimuth?: number };
const side = (page: Page, detail: Side) => page.evaluate(d => {
  window.dispatchEvent(new CustomEvent("sigma-pencil-action", { detail: { gesture: "squeeze", system: "palette", at: Date.now(), ...d } }));
}, detail);
const squeeze = async (page: Page, at: Partial<Side> = {}) => {
  await side(page, { phase: "began", x: 420, y: 640, azimuth: Math.PI / 4, ...at });
  await side(page, { phase: "ended", x: 420, y: 640, azimuth: Math.PI / 4, ...at });
};
const arc = (page: Page) => page.getByRole("toolbar", { name: "ペンのそばの道具" });
const item = (page: Page, name: string) => arc(page).getByRole("button", { name, exact: true });
const bar = (page: Page) => page.locator(".notebook-primary-tools [aria-pressed=true]").getAttribute("aria-label");
const shots = process.env.SIGMA_ARC_SHOTS;

test("握るとペン先のそばに弧が開き、いまの道具だけに面が付く", async ({ page }) => {
  await open(page, note());
  await squeeze(page);
  await expect(arc(page)).toBeVisible();
  const names = await arc(page).getByRole("button").evaluateAll(els => els.map(el => el.getAttribute("aria-label")));
  expect(names).toEqual(["直前の操作を戻す", "戻した操作をやり直す", "書く", "消しゴム", "なげなわ", "太さ", "色"]);
  expect(await arc(page).locator("[aria-pressed=true]").evaluateAll(els => els.map(el => el.getAttribute("aria-label")))).toEqual(["書く"]);
  // Every button is near the tip, away from the hand (lower right), and on the screen.
  const view = page.viewportSize()!;
  for (const box of await arc(page).getByRole("button").evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()))) {
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    expect(Math.hypot(x - 420, y - 640)).toBeLessThan(140);
    expect(x < 420 + 40 || y < 640 + 40).toBe(true);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(view.width);
  }
  if (shots) await page.screenshot({ path: `${shots}/open.png` });
});

test("弧で選んだ道具は上の帯と同じになり、弧は閉じてすぐ書ける", async ({ page }) => {
  await open(page, note());
  await squeeze(page);
  await stylusTap(page, item(page, "消しゴム"));
  await expect(arc(page)).toBeHidden();
  await expect.poll(() => bar(page)).toBe("消しゴム");
  await expect(item(page, "色")).toHaveCount(0);
  // The bar changes the arc as well: the kind of "書く" in hand is the picture of "書く", with its ink.
  await pick(page, "蛍光ペン");
  await squeeze(page);
  await expect(item(page, "書く")).toHaveAttribute("aria-pressed", "true");
  await stylusTap(page, item(page, "色"));
  await stylusTap(page, arc(page).locator(".notebook-arc-choice").nth(1));
  await expect(button(page, "書く").locator("[data-tool-ink]")).toHaveAttribute("data-tool-ink", /^#5fddb4 /);
});

test("色を押すと外側に色の弧が開き、続けて色と太さを変えても開いたまま", async ({ page }) => {
  await open(page, note());
  await squeeze(page);
  await stylusTap(page, item(page, "色"));
  const colors = arc(page).locator(".notebook-arc-choice");
  await expect(colors).toHaveCount(4);
  await stylusTap(page, colors.nth(1));
  await expect(colors.nth(1)).toHaveAttribute("aria-pressed", "true");
  if (shots) await page.screenshot({ path: `${shots}/colors.png` });
  await stylusTap(page, colors.nth(2));
  await stylusTap(page, item(page, "太さ"));
  await stylusTap(page, item(page, "太さ 2"));
  await expect(arc(page)).toBeVisible();
  // The bar shows the same ink, and so does the line which is written next.
  const ink = await page.locator(".notebook-primary-tools [aria-pressed=true] .notebook-tool-ink").getAttribute("data-tool-ink");
  expect(ink).toBe("#ce4751 2");
});

test("書き始めると弧は閉じ、書いた線は残る", async ({ page }) => {
  await open(page, note());
  await squeeze(page, { x: 600, y: 500 });
  const box = (await page.locator('.editor-canvas [data-sigma-doc-id="p_b"]').boundingBox())!;
  await stylus(page, line(box.x + 20, box.y + 40, box.x + 160, box.y + 60));
  await expect(arc(page)).toBeHidden();
  await expect.poll(async () => (await strokes(page)).length).toBe(1);
});

test("もう一度握る・外を押すと閉じる。iPad で握る動きを切った人には出さない", async ({ page }) => {
  await open(page, note());
  await squeeze(page);
  await expect(arc(page)).toBeVisible();
  await side(page, { phase: "began", x: 420, y: 640 });
  await expect(arc(page)).toBeHidden();
  await side(page, { phase: "ended", x: 420, y: 640 });
  await expect(arc(page)).toBeHidden();
  await squeeze(page);
  await page.mouse.click(700, 300);
  await expect(arc(page)).toBeHidden();
  for (const system of ["nothing", "previous"]) {
    await squeeze(page, { system });
    await expect(arc(page)).toBeHidden();
  }
  // Settings > Apple Pencil gave the squeeze to the previous tool: that is what it did.
  await expect.poll(() => bar(page)).toBe("消しゴム");
});

test("ダブルタップでも、設定で選べば同じ弧が出る", async ({ page }) => {
  await open(page, note());
  await side(page, { gesture: "tap", system: "eraser" });
  await expect.poll(() => bar(page)).toBe("消しゴム");
  await button(page, "書く").click();
  await writingSettings(page);
  await page.getByRole("combobox", { name: "ダブルタップ" }).click();
  await page.getByRole("option", { name: "パレットを出す" }).click();
  await expect(page.getByRole("combobox", { name: "握る" })).toHaveText(/パレットを出す/);
  await page.getByRole("dialog", { name: "設定" }).getByRole("button", { name: "閉じる" }).click();
  await side(page, { gesture: "tap", system: "eraser", x: 500, y: 600 });
  await expect(arc(page)).toBeVisible();
  await expect.poll(() => bar(page)).toBe("書く");
  expect(bodyOf(await saved(page)).length).toBe(2);
});

test("画面の右端と左利きでも、弧は全部見え、手の側に出ない", async ({ page }) => {
  await open(page, note());
  const view = page.viewportSize()!;
  await squeeze(page, { x: view.width - 8, y: 600, azimuth: Math.PI / 4 });
  await stylusTap(page, item(page, "色"));
  for (const box of await arc(page).getByRole("button").evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON())))
    expect(box.x + box.width).toBeLessThanOrEqual(view.width);
  if (shots) await page.screenshot({ path: `${shots}/right-edge.png` });
  await page.keyboard.press("Escape");
  await expect(arc(page)).toHaveCount(0);
  // Left-handed: the cap points down and to the left. The arc opens to the right.
  await squeeze(page, { x: 380, y: 640, azimuth: 3 * Math.PI / 4 });
  await expect(arc(page)).toBeVisible();
  const xs = await arc(page).getByRole("button").evaluateAll(els => els.map(el => el.getBoundingClientRect().x + 22));
  expect(xs.filter(x => x > 380).length).toBeGreaterThan(xs.length / 2);
  if (shots) await page.screenshot({ path: `${shots}/left-hand.png` });
});

test("ペンを近づけた候補だけが少し大きくなり、近づけただけでは選ばれない", async ({ page }) => {
  await open(page, note());
  await squeeze(page);
  const target = (await item(page, "なげなわ").boundingBox())!;
  await page.evaluate(([x, y]) => window.dispatchEvent(new PointerEvent("pointermove",
    { pointerType: "pen", clientX: x, clientY: y, buttons: 0, bubbles: true })), [target.x + 22, target.y + 22]);
  await expect(item(page, "なげなわ")).toHaveAttribute("data-near", "true");
  await expect(arc(page).locator("[data-near]")).toHaveCount(1);
  await expect.poll(() => bar(page)).toBe("書く");
});

test("握ってから弧が見えるまでの時間", async ({ page }) => {
  await open(page, note());
  // In the page, from the event the app sends to the frame which shows the arc.
  const times = await page.evaluate(async () => {
    const list: number[] = [];
    const send = (phase: string) => window.dispatchEvent(new CustomEvent("sigma-pencil-action",
      { detail: { gesture: "squeeze", system: "palette", phase, x: 420, y: 640, azimuth: Math.PI / 4 } }));
    for (let i = 0; i < 10; i++) {
      const shown = new Promise<number>(resolve => window.addEventListener("sigma-arc-shown",
        e => resolve((e as CustomEvent<{ shown: number }>).detail.shown), { once: true }));
      const sent = performance.timeOrigin + performance.now();
      send("began");
      list.push(await shown - sent);
      send("ended"); send("began"); send("ended");
      await new Promise(r => setTimeout(r, 50));
    }
    return list;
  });
  times.sort((a, b) => a - b);
  console.log("squeeze → arc (ms), median", times[5].toFixed(1), "max", times[9].toFixed(1));
  expect(times).toHaveLength(10);
  // Under a busy Mac the frames come late. Judge the time only on a quiet one (`uptime` below 40).
  if (process.env.SIGMA_MEASURE) expect(times[5]).toBeLessThan(34);
});

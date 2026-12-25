import { expect, test, type Page } from "@playwright/test";
import { button, line, LONG, pencil, sample, shape, stylus, stylusTap, text } from "./notebook";
import { pull } from "./fingers";
import { inkInApp, openInApp } from "./fixtures";

/**
 * The lasso goes around freely or as a rectangle, and what it went around is made a picture by the app. Whichever way it
 * went around, the same is done with what it took.
 */
type Shape = { id: string; props: { color?: string } };
const note = () => sample([text("p_a", LONG), text("p_b", LONG)], [], "2.1");
const actions = (page: Page) => page.locator(".notebook-actions");
const action = (page: Page, name: string) => actions(page).getByRole("button", { name, exact: true });
const sent = (page: Page, name: string) => page.evaluate(name => window.tablet.sent.filter(m => m.action === name), name);
const loop = (page: Page) => page.locator(".notebook-loop");
const around = ([l, t, r, b]: number[]): [number, number][] => [[l, t], [r, t], [r, b], [l, b], [l, t + 2]];

async function lassoKind(page: Page, kind: "自由に囲む" | "四角で囲む") {
  if (await button(page, "なげなわ").getAttribute("aria-pressed") !== "true") await button(page, "なげなわ").click();
  await button(page, kind).click();
  await expect(button(page, kind)).toHaveAttribute("aria-pressed", "true");
}

test("四角で囲むと、引いている間はパソコン版の範囲選択の箱が出て、自由に囲むと破線のまま", async ({ page }) => {
  await openInApp(page, note());
  await lassoKind(page, "四角で囲む");
  const box = loop(page).locator(".overlay-marquee-box"), drawn = loop(page).locator("path");
  await stylus(page, line(460, 560, 220, 400), { lift: false });
  // Between where the pencil landed and where it is now, whichever way it goes.
  expect(await box.boundingBox()).toEqual({ x: expect.closeTo(220, 0), y: expect.closeTo(400, 0), width: expect.closeTo(240, 0), height: expect.closeTo(160, 0) });
  await expect(drawn).not.toHaveAttribute("d", /.+/);
  await page.screenshot({ path: "../../tmp/ipad/lasso/1-rectangle.png" });
  await stylus(page, [[220, 400]], { down: false });
  await expect(box).toHaveCount(0);

  await lassoKind(page, "自由に囲む");
  await stylus(page, line(220, 400, 460, 560), { lift: false });
  await expect(box).toHaveCount(0);
  await expect(drawn).toHaveAttribute("d", /^M.+ L/);
  expect(await drawn.evaluate(p => getComputedStyle(p).strokeDasharray)).toBe("6px, 4px");
  await stylus(page, [[460, 560]], { down: false });
  await expect(drawn).not.toHaveAttribute("d", /.+/);
});

for (const kind of ["自由に囲む", "四角で囲む"] as const) {
  test(`${kind}と、動かす・色・SIGMA AI・画像にするが同じに働く`, async ({ page }) => {
    await openInApp(page, note());
    await pencil(page, line(260, 470, 380, 490));
    await expect.poll(async () => (await inkInApp(page)).length).toBe(1);
    const [{ id }] = await inkInApp(page) as Shape[], from = await shape(page, id);
    await lassoKind(page, kind);
    // A rectangle goes from where the pencil lands to where it is lifted.
    await stylus(page, kind === "四角で囲む" ? line(220, 430, 440, 540) : around([220, 430, 440, 540]));
    await expect(action(page, "色")).toBeVisible();

    const scale = await page.locator(".page-canvas").first().evaluate(c => c.getBoundingClientRect().width / (c as HTMLElement).offsetWidth);
    const picture = async (count: number) => {
      await action(page, "その他").click();
      await page.getByRole("menuitem", { name: "画像にする" }).click();
      await expect.poll(async () => (await sent(page, "picture")).length).toBe(count);
      return (await sent(page, "picture")).at(-1) as { rect: { width: number; height: number }; polygon?: unknown[]; width: number; pages: string };
    };

    const taken = await picture(1);
    // 300 dpi of paper: 96 px of the page are an inch, whatever the zoom.
    expect(taken.width).toBeCloseTo(taken.rect.width / scale * 300 / 96, -1);
    expect(taken.pages).toBe("1");
    // Outside a freehand line the picture is white; a rectangle is taken as it is.
    expect(!!taken.polygon).toBe(kind === "自由に囲む");
    // While the app takes it, the marks, the bars and the menus are out of sight; the selection is kept.
    for (const part of [".notebook-selection", ".notebook-actions", ".notebook-tools"]) await expect(page.locator(part).first()).toBeHidden();
    await page.screenshot({ path: `../../tmp/ipad/lasso/2-taking-${kind === "四角で囲む" ? "rectangle" : "free"}.png` });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-picture-taken", { detail: {} })));
    await expect(page.locator(".notebook-selection")).toBeVisible();
    await expect(page.locator(".notebook-tools")).toBeVisible();

    await stylus(page, line(320, 480, 380, 560));
    // 60 px on the screen. The points stay as they were drawn, and what they are fixed to says where they are now.
    await expect.poll(async () => (await shape(page, id)).x - from.x).toBeCloseTo(60, 0);
    await stylusTap(page, action(page, "色"));
    await actions(page).getByRole("button", { name: "色 3" }).click();
    await expect.poll(async () => ((await inkInApp(page)) as Shape[])[0].props.color).toBe("#ce4751");
    // Moved, it is taken where it is now.
    expect((await picture(2)).polygon).toBeUndefined();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-picture-taken", { detail: {} })));

    await action(page, "SIGMA AI に質問").click();
    await expect.poll(async () => (await sent(page, "question")).length).toBe(1);
  });
}

test("何も選ばれない余白を囲んでも画像にでき、赤シートは画像にもSIGMA AIへの切り取りにも写らない", async ({ page }) => {
  await openInApp(page, note());
  const layers = page.locator("[data-color-sheet]"), from = { x: 120, y: 900, width: 200, height: 90 };
  /** How far from gray the most colored point of that part of the paper is, on the screen the app takes the picture of. */
  const color = async () => page.evaluate(async png => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }), context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let most = 0;
    for (let i = 0; i < data.length; i += 4) most = Math.max(most, Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]));
    return most;
  }, (await page.screenshot({ clip: from })).toString("base64"));
  const taken = () => page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-picture-taken", { detail: {} })));
  await button(page, "赤シート").click();
  await expect(layers).toHaveCount(6);
  await expect.poll(color).toBeGreaterThan(50);
  await lassoKind(page, "自由に囲む");
  await stylus(page, around([100, 880, 360, 1010]));
  await expect(action(page, "SIGMA AI に質問")).toBeVisible();
  await expect(action(page, "色")).toHaveCount(0);
  await action(page, "その他").click();
  await page.getByRole("menuitem", { name: "画像にする" }).click();
  await expect.poll(async () => (await sent(page, "picture")).length).toBe(1);
  expect(await color()).toBeLessThan(3);
  await taken();
  await expect.poll(color).toBeGreaterThan(50);

  await action(page, "SIGMA AI に質問").click();
  await expect.poll(async () => (await sent(page, "question")).length).toBe(1);
  expect(await color()).toBeLessThan(3);
  await expect(page.locator(".notebook-tools")).toBeHidden();
  await taken();
  await expect.poll(color).toBeGreaterThan(50);
  await expect(page.locator(".notebook-tools")).toBeVisible();

  // A part of the sheet lies on the paper itself. Neither its color nor its lines are in the picture.
  await button(page, "赤シートの設定").click();
  await button(page, "一部").click();
  await stylus(page, around([100, 880, 360, 1010]));
  // The hand beside the pencil does nothing for half a second. The sheet moves, and what the lasso went around stays chosen.
  await page.waitForTimeout(600);
  const { x, y, width, height } = (await layers.first().boundingBox())!, lines = page.locator("[data-part-sheet] > svg");
  await pull(page, [x + width / 2, y + height / 2], [0, 850 - y]);
  await expect.poll(color).toBeGreaterThan(50);
  await action(page, "その他").click();
  await page.getByRole("menuitem", { name: "画像にする" }).click();
  await expect.poll(async () => (await sent(page, "picture")).length).toBe(2);
  // At once: after a while the page comes back by itself.
  expect(await lines.evaluateAll(all => all.map(line => getComputedStyle(line).visibility))).toEqual(["hidden", "hidden"]);
  expect(await color()).toBeLessThan(3);
  await taken();
  await expect.poll(color).toBeGreaterThan(50);
  await expect(lines.first()).toBeVisible();
});

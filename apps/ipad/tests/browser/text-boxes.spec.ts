import { expect, test, type Page } from "@playwright/test";
import { button, LONG, open, reopen, sample, saved, text } from "./notebook";

const note = () => sample([text("p_a", LONG), text("p_b", "")], [], "2.1");
const boxes = async (page: Page) => ((await saved(page)).pageLayout?.overlay?.overlaySnapshot?.shapes ?? [])
  .filter((s: { type: string }) => s.type === "text");
const words = (shape: { props: { blocks: { children?: { text?: string }[] }[] } }) =>
  shape.props.blocks.map(b => (b.children ?? []).map(c => c.text ?? "").join("")).join("\n");
const body = async (page: Page) => (await saved(page)).content.map((b: { children?: { text?: string }[] }) => (b.children ?? []).map(c => c.text ?? "").join(""));

test("テキストの道具で紙の空いた所を押すと、そこに箱ができてすぐ打てる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await page.touchscreen.tap(200, 700);
  await page.waitForTimeout(500);
  await page.keyboard.type("memo");
  await page.waitForTimeout(500);
  const [box] = await boxes(page);
  expect(words(box)).toBe("memo");
  expect(await body(page)).toEqual([LONG, ""]);
});

const shown = (page: Page, value: string) => page.locator(".editor-canvas .page-canvas [data-overlay-shape-id]").filter({ hasText: value }).first();

test("何も打たずに離れると箱は残らず、箱を押すとその文字を直せる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await page.touchscreen.tap(200, 700);
  await page.waitForTimeout(400);
  await page.keyboard.type("abc");
  await page.waitForTimeout(300);
  // A tap on free paper ends the writing and makes no second box.
  await page.touchscreen.tap(500, 950);
  await page.waitForTimeout(400);
  expect(await boxes(page)).toHaveLength(1);
  // The next tap there begins one, and leaving it empty takes it away.
  await page.touchscreen.tap(500, 950);
  await page.waitForTimeout(400);
  await expect.poll(async () => (await boxes(page)).length).toBe(2);
  await page.touchscreen.tap(300, 1050);
  await page.waitForTimeout(500);
  await expect.poll(async () => (await boxes(page)).length).toBe(1);
  // A tap in the box writes in it.
  const at = (await shown(page, "abc").boundingBox())!;
  await page.touchscreen.tap(at.x + at.width - 2, at.y + at.height / 2);
  await page.waitForTimeout(400);
  await page.keyboard.press("End");
  await page.keyboard.type("d");
  await page.waitForTimeout(300);
  await expect.poll(async () => words((await boxes(page))[0])).toBe("abcd");
  expect(await body(page)).toEqual([LONG, ""]);
});

test("本文の文字を押すと、今までどおり本文を直せる", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  const line = (await page.locator(".editor-canvas .page-canvas .ProseMirror p").first().boundingBox())!;
  await page.touchscreen.tap(line.x + 40, line.y + 8);
  await page.waitForTimeout(400);
  await page.keyboard.type("X");
  await page.waitForTimeout(400);
  expect((await body(page))[0]).toContain("X");
  expect(await boxes(page)).toHaveLength(0);
});

test("打つと右へ伸び、紙の端の手前で折り返し、開き直しても同じ形で残る", async ({ page }) => {
  await open(page, note());
  await button(page, "テキスト・数式").click();
  await page.touchscreen.tap(420, 700);
  await page.waitForTimeout(400);
  await page.keyboard.type("ab");
  await page.waitForTimeout(300);
  const narrow = (await boxes(page))[0].props;
  await page.keyboard.type("cdefghijklmnopqrstuvwxyz abcdefghijklmnopqrstuvwxyz abcdefghijklmnopqrstuvwxyz");
  await page.waitForTimeout(500);
  const [wide] = await boxes(page);
  const { width: paper } = await page.evaluate(() => {
    const c = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!; return { width: parseFloat(getComputedStyle(c).width) };
  });
  expect(wide.props.w).toBeGreaterThan(narrow.w * 3);
  expect(wide.x + wide.props.w).toBeLessThanOrEqual(paper);
  expect(wide.x + wide.props.w).toBeGreaterThan(paper - 120);
  expect(wide.props.h).toBeGreaterThan(narrow.h * 1.8);
  const onPaper = () => shown(page, "abcdef").evaluate(el => {
    const r = el.getBoundingClientRect(), c = el.closest(".page-canvas")!.getBoundingClientRect();
    return { x: r.x - c.x, y: r.y - c.y, height: r.height };
  });
  const before = await onPaper();
  await page.touchscreen.tap(300, 1050);
  await page.waitForTimeout(400);
  await reopen(page);
  const [kept] = await boxes(page);
  expect(kept.props.w).toBeCloseTo(wide.props.w, 0);
  const after = await onPaper();
  expect(Math.abs(after.x - before.x) + Math.abs(after.y - before.y) + Math.abs(after.height - before.height)).toBeLessThan(3);
});

test("ペンの道具では、紙を押しても箱はできない", async ({ page }) => {
  await open(page, note());
  await page.touchscreen.tap(200, 700);
  await page.waitForTimeout(400);
  await page.keyboard.type("x");
  expect(await boxes(page)).toHaveLength(0);
  expect(await body(page)).toEqual([LONG, ""]);
});

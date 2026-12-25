import { expect, test, type Page } from "@playwright/test";
import { recordFalls } from "./fall-record";
import { bodyOf, button, formula, line, open, pick, reopen, sample, saved, shapesOf, strokes, stylus, text } from "./notebook";

const note = () => ({ ...sample([text("p1", "三角形の面積")], [], "2.1"), metadata: { title: "図形と計量" } });
recordFalls();
const band = (page: Page, kind: string) => page.locator(".page-running-direct-editor." + kind + " .ProseMirror");
async function picture(page: Page, name: string) {
  if (process.env.NOTE_SETTINGS_IMAGES) {
    await page.waitForTimeout(300);
    await page.screenshot({ path: process.env.NOTE_SETTINGS_IMAGES + "/" + name + ".png", scale: "css" });
  }
}
test("手書きで帯を通っても編集せず、テキストなら1回でヘッダーに書ける", async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  await open(page, note());
  const canvas = page.locator(".editor-canvas .page-canvas");
  const box = (await canvas.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.width * .04;
  await stylus(page, line(x + 100, y, x + 230, y + 8));
  await expect(band(page, "header")).toHaveCount(0);
  expect((await strokes(page)).length).toBe(1);
  await pick(page, "テキスト・数式");
  await page.touchscreen.tap(x, y);
  const editor = band(page, "header");
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText("");
  await page.keyboard.insertText("数学演習　");
  await picture(page, "header");
  await button(page, "ヘッダーの設定").tap();
  const card = page.locator(".page-running-options-card");
  await picture(page, "insert");
  await card.getByText("題名", { exact: true }).tap();
  await page.keyboard.insertText("　");
  await card.getByText("ページ番号", { exact: true }).tap();
  await page.touchscreen.tap(x, y + 340);
  await expect(editor).toHaveCount(0);
  expect((await saved(page)).pageLayout.header.blocks[0].children[0].text).toContain("数学演習　{title}　{page}");
  await reopen(page);
  await pick(page, "テキスト・数式");
  await page.locator(".page-running-editor-band.header").tap();
  await expect(editor).toBeFocused();
  await button(page, "数式").tap();
  await expect(editor.locator("math-field")).toBeFocused();
  await formula(page, "x+1");
  await page.touchscreen.tap(x, y + 340);
  await expect(editor).toHaveCount(0);
  await reopen(page);
  expect((await saved(page)).pageLayout.header.blocks[0].children[0]).toMatchObject({ type: "mathInline", tex: "x+1" });
  expect(bodyOf(await saved(page))[0].children[0].text).toBe("三角形の面積");
  await picture(page, "math");
});

test("設定からフッターに移動して書き、ペンで抜ける", async ({ page }) => {
  await page.setViewportSize({ width: 834, height: 1194 });
  await open(page, note());
  await button(page, "その他").click();
  await button(page, "設定").click();
  await button(page, "ヘッダーと番号").click();
  await picture(page, "region-settings");
  await button(page, "フッターを編集").tap();
  const editor = band(page, "footer");
  await expect(editor).toBeFocused();
  await expect(editor).toBeInViewport();
  await page.keyboard.insertText("演習　");
  await picture(page, "footer");
  await pick(page, "書く");
  await expect(editor).toHaveCount(0);
  await reopen(page);
  expect((await saved(page)).pageLayout.footer.blocks[0].children[0].text).toContain("演習　{page}");
});

test("狭い画面でフッターを直接編集", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, note());
  await pick(page, "テキスト・数式");
  const box = (await page.locator(".editor-canvas .page-canvas").boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height - box.width * .04);
  await expect(band(page, "footer")).toBeFocused();
  await picture(page, "narrow-footer");
  const toggle = button(page, "フッターの設定");
  expect((await toggle.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  await toggle.tap();
  await expect(page.locator(".page-running-options-card")).toBeVisible();
  await picture(page, "narrow-options");
});

for (const kind of ["header", "footer"]) {
  test(`空の ${kind} を閉じても内容と取り消し・やり直しは変わらない`, async ({ page }) => {
    await page.setViewportSize({ width: 680, height: 1194 });
    await open(page, note());
    const canvas = page.locator(".editor-canvas .page-canvas");
    const box = (await canvas.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = kind === "header" ? box.y + box.width * .04 : box.y + box.height - box.width * .04;
    await stylus(page, line(x, box.y + 320, x + 120, box.y + 320));
    await button(page, "取り消す").click();
    await expect.poll(async () => (await strokes(page)).length).toBe(0);
    await pick(page, "テキスト・数式");
    const before = await saved(page);
    await page.touchscreen.tap(x, y);
    const editor = band(page, kind);
    await expect(editor).toBeFocused();
    await expect(editor).toHaveText("");
    expect(await saved(page)).toEqual(before);
    await page.touchscreen.tap(x, box.y + 400);
    await expect(editor).toHaveCount(0);
    expect(await saved(page)).toEqual(before);
    await button(page, "やり直す").click();
    await expect.poll(async () => (await strokes(page)).length).toBe(1);
    await button(page, "取り消す").click();
    await expect.poll(async () => (await strokes(page)).length).toBe(0);
  });
}

test("最初の入力を1回取り消すとフッターごと消え、やり直すと入力した文字だけが戻る", async ({ page }) => {
  await page.setViewportSize({ width: 680, height: 1194 });
  await open(page, note());
  await pick(page, "テキスト・数式");
  const box = (await page.locator(".editor-canvas .page-canvas").boundingBox())!;
  const x = box.x + box.width / 2;
  await page.touchscreen.tap(x, box.y + box.height - box.width * .04);
  const editor = band(page, "footer");
  await expect(editor).toBeFocused();
  await page.keyboard.insertText("演習");
  await page.touchscreen.tap(x, box.y + 400);
  await expect(editor).toHaveCount(0);
  expect((await saved(page)).pageLayout.footer.blocks[0].children[0].text).toBe("演習");
  await button(page, "取り消す").click();
  expect((await saved(page)).pageLayout?.footer?.enabled).toBeFalsy();
  await button(page, "やり直す").click();
  await reopen(page);
  expect((await saved(page)).pageLayout.footer.blocks[0].children[0].text).toBe("演習");
});

test("箱に打っている途中で下の余白を指で押すと、箱を閉じるだけで、もう1回押すとフッターに書ける", async ({ page }) => {
  await page.setViewportSize({ width: 680, height: 1194 });
  await open(page, note());
  await pick(page, "テキスト・数式");
  const box = (await page.locator(".editor-canvas .page-canvas").boundingBox())!, x = box.x + box.width / 2;
  await page.touchscreen.tap(x, box.y + 420);
  const written = page.locator(".page-canvas [data-overlay-shape-id] [contenteditable=true]");
  await expect(written).toBeFocused();
  await page.keyboard.insertText("箱の中");
  // As everywhere beside what is written in.
  await page.touchscreen.tap(x, box.y + box.height - box.width * .04);
  await expect(written).toHaveCount(0);
  await page.waitForTimeout(600);
  await expect(band(page, "footer")).toHaveCount(0);
  await page.touchscreen.tap(x, box.y + box.height - box.width * .04);
  await expect(band(page, "footer")).toBeFocused();
  await page.keyboard.insertText("下の余白");
  await page.touchscreen.tap(x, box.y + 700);
  await expect(band(page, "footer")).toHaveCount(0);
  const { pageLayout } = await saved(page);
  expect(JSON.stringify(pageLayout.footer.blocks)).toContain("下の余白");
  const texts = shapesOf(await saved(page)).filter(shape => shape.type === "text");
  expect(texts).toHaveLength(1);
  expect(JSON.stringify(texts)).toContain("箱の中");
});

test("箱を閉じた後は、下の余白を1回押しても、設定から選んでも、すぐフッターに書ける", async ({ page }) => {
  await page.setViewportSize({ width: 680, height: 1194 });
  await open(page, note());
  await pick(page, "テキスト・数式");
  const box = (await page.locator(".editor-canvas .page-canvas").boundingBox())!, x = box.x + box.width / 2;
  const written = page.locator(".page-canvas [data-overlay-shape-id] [contenteditable=true]");
  for (const [y, by] of [[420, "tap"], [520, "settings"]] as const) {
    await page.touchscreen.tap(x, box.y + y);
    await expect(written).toBeFocused();
    await page.keyboard.insertText("箱");
    await page.touchscreen.tap(x, box.y + 800);
    await expect(written).toHaveCount(0);
    if (by === "tap") await page.touchscreen.tap(x, box.y + box.height - box.width * .04);
    else {
      await button(page, "その他").click();
      await button(page, "設定").click();
      await button(page, "ヘッダーと番号").click();
      await button(page, "フッターを編集").tap();
    }
    await expect(band(page, "footer"), by).toBeFocused();
    await page.keyboard.insertText("下" + by);
    await page.touchscreen.tap(x, box.y + 700);
    await expect(band(page, "footer")).toHaveCount(0);
    // The island for its letters goes with it. It would lie where the next box is let go.
    await expect(page.locator(".notebook-actions[data-text]")).toHaveCount(0);
    await expect.poll(async () => JSON.stringify((await saved(page)).pageLayout.footer.blocks)).toContain("下" + by);
  }
  expect(shapesOf(await saved(page)).filter(shape => shape.type === "text")).toHaveLength(2);
});

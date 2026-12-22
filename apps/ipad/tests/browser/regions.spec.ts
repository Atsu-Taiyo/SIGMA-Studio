import { expect, test, type Page } from "@playwright/test";
import { button, line, open, pick, reopen, sample, saved, strokes, stylus, text } from "./notebook";

const note = () => ({ ...sample([text("p1", "三角形の面積")], [], "2.1"), metadata: { title: "図形と計量" } });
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
  await page.keyboard.press("Meta+a");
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
  await button(page, "ほかの書式").tap();
  await button(page, "数式").tap();
  await expect(editor.locator("math-field")).toBeFocused();
  await page.keyboard.type("x+1");
  await expect.poll(() => editor.locator("math-field").evaluate(el => (el as HTMLInputElement).value)).toBe("x+1");
  await page.touchscreen.tap(x, y + 340);
  await expect(editor).toHaveCount(0);
  await reopen(page);
  expect((await saved(page)).pageLayout.header.blocks[0].children[0]).toMatchObject({ type: "mathInline", tex: "x+1" });
  expect((await saved(page)).content[0].children[0].text).toBe("三角形の面積");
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

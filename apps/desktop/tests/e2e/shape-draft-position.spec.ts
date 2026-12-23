import { expect, test, type Locator, type Page } from "@playwright/test";
import { createBlankDocument } from "@/lib/blank-document";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";

// A hand-drawn edge can bow the other way without moving either end or the bounding box.
async function screenPoints(path: Locator) {
  return path.evaluate(async (node) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const element = node as SVGPathElement;
    const matrix = element.getScreenCTM()!;
    const length = element.getTotalLength();
    return Array.from({ length: 81 }, (_, i) => {
      const { x, y } = element.getPointAtLength(length * i / 80).matrixTransform(matrix);
      return { x, y };
    });
  });
}

async function expectSameStroke(path: Locator, draft: Awaited<ReturnType<typeof screenPoints>>) {
  const points = await screenPoints(path);
  expect(Math.max(...points.map(({ x, y }, i) => Math.hypot(x - draft[i].x, y - draft[i].y)))).toBeLessThanOrEqual(0.5);
}

async function start(page: Page, menu: string, label: string) {
  await page.getByRole("button", { name: menu, exact: true }).click();
  await page.getByRole("menuitem", { name: label, exact: true }).click();
  const canvas = page.locator(".overlay-canvas-editor.inserting").first();
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  return { x: box.x + 150, y: box.y + 220 };
}

test.beforeEach(async ({ page }) => {
  const key = "sigma-studio:overlay-shape-style-defaults";
  await page.addInitScript(name => localStorage.setItem(name, JSON.stringify({ roughness: 1 })), key);
  await installDesktopRuntimeMock(page, { ...createBlankDocument(), version: "2.1" }, { preserveStorageKeys: [key] });
  await page.goto("/");
  await expect(page.locator(".startup-splash")).toBeHidden();
});

for (const label of ["四角形", "折れ線"]) {
  test(`手描き風の${label}は確定時に線が動かない`, async ({ page }) => {
    const polyline = label === "折れ線";
    const { x, y } = await start(page, polyline ? "線" : "図形", label);
    if (polyline) {
      await page.mouse.click(x, y);
      await page.mouse.click(x + 130, y - 50);
    } else {
      await page.mouse.move(x, y);
      await page.mouse.down();
    }
    await page.mouse.move(x + 260, y + 100, { steps: 6 });
    const draft = await screenPoints(page.locator(".overlay-insert-preview-shape .overlay-vector-svg > path"));
    if (polyline) await page.mouse.dblclick(x + 260, y + 100);
    else await page.mouse.up();
    await expectSameStroke(page.locator(".overlay-shape.selected .overlay-vector-svg > path"), draft);
  });
}

test("ノートのペンは角の丸みも離す前と同じ", async ({ page }) => {
  await page.getByRole("button", { name: "手書きツール" }).click();
  const canvas = page.locator('[data-notebook-tool="pen"] .page-canvas').first();
  await expect(canvas).toBeVisible();
  const { x, y } = (await canvas.boundingBox())!;
  await page.mouse.move(x + 180, y + 220);
  await page.mouse.down();
  await page.mouse.move(x + 260, y + 320, { steps: 6 });
  await page.mouse.move(x + 340, y + 280, { steps: 6 });
  const draft = await screenPoints(canvas.locator(".notebook-preview path[d]"));
  await page.mouse.up();
  await expectSameStroke(canvas.locator('.overlay-shape[data-ink-brush="pen"] path'), draft);
});

test("小さい吹き出しは空の一行を含めて同じ高さで描く", async ({ page }) => {
  const { x, y } = await start(page, "図形", "吹き出し");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 160, y + 25, { steps: 6 });
  const draft = await screenPoints(page.locator(".overlay-insert-preview-shape .callout-shape-svg path"));
  await page.mouse.up();
  const callout = page.locator(".overlay-shape-callout.selected");
  await expect(callout).toBeVisible();
  await page.keyboard.press("Escape");
  await expectSameStroke(page.locator(".overlay-shape-callout .callout-shape-svg path"), draft);
});

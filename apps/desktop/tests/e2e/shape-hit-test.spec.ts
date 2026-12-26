import { expect, test, type Page } from "@playwright/test";
import type { OverlayGeoShape, OverlayShape } from "@/features/document";
import { sampleDocument } from "@/lib/sample-document";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import { selectUiOptionInPage } from "./ui-select";

function geo(id: string, x: number, y: number, w: number, h: number,
  kind: OverlayGeoShape["props"]["geo"] = "rectangle", fill: "solid" | "none" = "none"): OverlayGeoShape {
  return { id, type: "geo", x, y, props: {
    geo: kind, w, h, fill, ...(kind === "prism" ? { baseSides: 4 as const } : {}), color: "#111111", labelColor: "#111111", dash: "solid", size: "m",
  } };
}

async function open(page: Page, shapes: OverlayShape[]) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await installDesktopRuntimeMock(page, {
    ...sampleDocument,
    content: [{ type: "paragraph", id: "p_target", children: [{ type: "text", text: "文字を直す" }] }],
    pageLayout: { ...sampleDocument.pageLayout!, overlay: { overlaySnapshot: { version: 1, shapes, assets: {} } } },
  });
  await page.goto("/");
  await page.locator(".startup-splash").waitFor({ state: "hidden" });
  await expect(page.locator("[data-overlay-shape-id]").first()).toBeVisible();
}

const shape = (page: Page, id: string) => page.locator(`[data-overlay-shape-id="${id}"]`).first();
async function point(page: Page, id: string, fx = 0.5, fy = 0.5) {
  const element = shape(page, id);
  await expect(element).toBeVisible();
  await element.scrollIntoViewIfNeeded();
  const box = (await element.boundingBox())!;
  return { x: box.x + fx * box.width, y: box.y + fy * box.height };
}

async function pick(page: Page, id: string, fx = 0.5, fy = 0.5) {
  const p = await point(page, id, fx, fy);
  await page.mouse.move(p.x, p.y);
  await expect(shape(page, id)).toHaveAttribute("data-shape-hover", "");
  await page.mouse.click(p.x, p.y);
  await expect(shape(page, id)).toHaveClass(/selected/);
}

for (const zoom of ["75", "150"]) {
  test(`unfilled interiors and rotated shape at ${zoom}%`, async ({ page }) => {
    await open(page, [
      geo("box", 130, 200, 100, 90), geo("circle", 300, 200, 100, 100, "ellipse"),
      geo("solid", 130, 390, 110, 100, "prism"),
      { ...geo("rotated", 300, 400, 140, 46), rotation: Math.PI / 2 },
    ]);
    await selectUiOptionInPage(page, "ズーム", zoom);
    await expect.poll(async () => Math.round((await shape(page, "box").boundingBox())!.width)).toBe(Number(zoom));
    await pick(page, "box");
    await pick(page, "circle");
    await pick(page, "solid");
    await pick(page, "rotated", 0.5, 0.2);
  });
}

test("smallest of three frames, partial overlap, and paint behind a frame", async ({ page }) => {
  await open(page, [
    geo("small", 210, 240, 60, 60), geo("middle", 165, 205, 150, 130), geo("big", 120, 170, 240, 200),
    geo("back", 430, 240, 100, 110), geo("front", 470, 180, 170, 130),
    geo("paint", 190, 460, 180, 120, "rectangle", "solid"), geo("empty", 220, 485, 110, 70),
  ]);
  await pick(page, "small");
  await pick(page, "middle", 0.15);
  await pick(page, "big", 0.08);
  await pick(page, "back", 0.7, 0.3);
  await pick(page, "front", 0.75);
  await pick(page, "paint");
  const p = await point(page, "small");
  await page.mouse.click(p.x, p.y, { button: "right" });
  await expect(page.locator(".overlay-shape-context-menu")).toBeVisible();
  await expect(shape(page, "small")).toHaveClass(/selected/);
});

test("a frame leaves letters editable but grabs whitespace on the same line", async ({ page }) => {
  await open(page, [{ ...geo("frame", 55, 100, 420, 90), anchor: { type: "block", blockId: "p_target", dy: -15 } }]);
  const text = page.locator('[data-sigma-doc-id="p_target"]').first();
  const pos = await text.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getClientRects()[0];
    return { x: rect.left + 12, y: rect.top + rect.height / 2 };
  });
  const frame = (await shape(page, "frame").boundingBox())!;
  expect(pos.y).toBeGreaterThan(frame.y);
  expect(pos.y).toBeLessThan(frame.y + frame.height);
  await page.mouse.click(pos.x, pos.y);
  await page.keyboard.type("X");
  await expect(text).toContainText("X");
  const x = frame.x + frame.width * 0.82;
  await page.mouse.move(x, pos.y);
  await page.mouse.down();
  await expect(shape(page, "frame")).toHaveClass(/selected/);
  await page.mouse.move(x + 45, pos.y + 35, { steps: 5 });
  await page.mouse.up();
  await expect(shape(page, "frame")).toHaveClass(/selected/);
  await expect.poll(async () => Math.round((await shape(page, "frame").boundingBox())!.x - frame.x)).toBe(45);
});

test.describe("touch", () => {
  test.use({ hasTouch: true });
  test("taps inside a sphere and near a stroke", async ({ page }) => {
    await open(page, [geo("sphere", 120, 200, 140, 140, "sphere"), geo("rect", 410, 520, 140, 140)]);
    const p = await point(page, "sphere", 0.5, 0.23);
    await page.touchscreen.tap(p.x, p.y);
    await expect(shape(page, "sphere")).toHaveClass(/selected/);
    const q = await point(page, "rect", 0);
    await page.touchscreen.tap(q.x - 9, q.y);
    await expect(shape(page, "rect")).toHaveClass(/selected/);
  });
});

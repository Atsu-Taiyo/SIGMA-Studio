import { expect, test } from "@playwright/test";

import type { SigmaDocument } from "@/types/sigma-doc";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";

const WHITEBOARD_DOCUMENT: SigmaDocument = {
  version: "2.0",
  docId: "doc_e2e_whiteboard_selection",
  metadata: { title: "ホワイトボード選択" },
  content: [],
  pageLayout: {
    preset: "whiteboard",
    orientation: "portrait",
    pageSize: { widthMm: 210, heightMm: 297 },
    marginsMm: { top: 0, right: 0, bottom: 0, left: 0 },
    flow: { type: "columns", columnCount: 1, columnGapMm: 0 },
    overlay: {
      overlaySnapshot: {
        version: 1,
        shapes: [{
          id: "whiteboard_rect",
          type: "geo",
          x: 120,
          y: 120,
          rotation: 0,
          props: {
            w: 160,
            h: 100,
            geo: "rectangle",
            fill: "solid",
            color: "#111111",
            fillColor: "#ffffff",
            labelColor: "#111111",
            dash: "solid",
            size: "m",
          },
        }],
        assets: {},
      },
    },
  },
  outputProfiles: {
    student: {},
    teacher: {},
    answerBook: {},
  },
};

test.beforeEach(async ({ page }) => {
  await installDesktopRuntimeMock(page, WHITEBOARD_DOCUMENT);
});

test("selects a shape after panning, hides anchor handles, and clears on empty whiteboard taps", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("準備完了")).toBeVisible();
  await expect(page.locator(".startup-splash")).toBeHidden();

  const viewport = page.locator(".whiteboard-page-canvas");
  const viewportBox = await viewport.boundingBox();
  expect(viewportBox).not.toBeNull();

  const zoomControls = page.locator(".whiteboard-zoom-controls");
  const controlsBeforeZoom = await zoomControls.boundingBox();
  expect(controlsBeforeZoom).not.toBeNull();
  await page.locator(".whiteboard-zoom-controls").getByRole("button", { name: "拡大" }).click();
  await expect(page.locator(".whiteboard-zoom-controls output")).toHaveText("110%");
  const viewportAfterZoom = await viewport.boundingBox();
  const controlsAfterZoom = await zoomControls.boundingBox();
  expect(viewportAfterZoom).not.toBeNull();
  expect(controlsAfterZoom).not.toBeNull();
  expect(Math.abs(
    viewportAfterZoom!.x + viewportAfterZoom!.width
      - controlsAfterZoom!.x - controlsAfterZoom!.width,
  )).toBeLessThanOrEqual(32);
  expect(Math.abs(
    viewportAfterZoom!.y + viewportAfterZoom!.height
      - controlsAfterZoom!.y - controlsAfterZoom!.height,
  )).toBeLessThanOrEqual(32);
  expect(controlsAfterZoom!.width).toBeCloseTo(controlsBeforeZoom!.width, 0);

  await page.mouse.move(viewportAfterZoom!.x + 400, viewportAfterZoom!.y + 260);
  await page.mouse.wheel(-120, -80);
  await expect.poll(async () => viewport.evaluate((element) => {
    const style = window.getComputedStyle(element);
    const panX = Number.parseFloat(style.getPropertyValue("--whiteboard-pan-x")) || 0;
    const panY = Number.parseFloat(style.getPropertyValue("--whiteboard-pan-y")) || 0;
    return Math.abs(panX) + Math.abs(panY);
  })).toBeGreaterThan(0);

  await expect(page.locator(".overlay-canvas-editor")).toHaveCount(1);
  await expect(page.locator(".page-overlay-preview")).toHaveCSS("pointer-events", "none");
  const editorShape = page.locator('.overlay-canvas-editor [data-overlay-shape-id="whiteboard_rect"]');
  await expect(editorShape).toBeVisible();
  const editorShapeBox = await editorShape.boundingBox();
  expect(editorShapeBox).not.toBeNull();
  await page.mouse.click(
    editorShapeBox!.x + editorShapeBox!.width / 2,
    editorShapeBox!.y + editorShapeBox!.height / 2,
  );

  await expect(page.locator(".overlay-shape.selected")).toHaveCount(1);
  await expect(page.locator(".overlay-selection-box")).toHaveCount(1);
  await expect(page.locator(".overlay-anchor-handle")).toHaveCount(0);

  await page.mouse.click(viewportBox!.x + 600, viewportBox!.y + 400);

  await expect(page.locator(".overlay-shape.selected")).toHaveCount(0);
  await expect(page.locator(".overlay-selection-box")).toHaveCount(0);
});

test("creates an empty whiteboard from the new-document menu", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("準備完了")).toBeVisible();
  await expect(page.locator(".startup-splash")).toBeHidden();

  await page.getByRole("button", { name: "新規教材" }).hover();
  await page.getByRole("menuitem", { name: "ホワイトボード" }).click();
  await page.getByRole("dialog", { name: /を作成しました$/ }).getByRole("button", { name: "閉じる" }).click();

  await expect(page.locator(".whiteboard-page-canvas")).toBeVisible();
  await expect(page.locator(".text-flow-editor")).toHaveCount(0);
  await expect.poll(async () => page.evaluate(() => {
    const value = window.localStorage.getItem("sigma-studio:e2e-document");
    if (!value) return null;
    const document = JSON.parse(value) as SigmaDocument;
    return {
      preset: document.pageLayout?.preset,
      contentLength: document.content.length,
      title: document.metadata.title,
    };
  })).toEqual({
    preset: "whiteboard",
    contentLength: 0,
    title: "無題のホワイトボード",
  });
});

test("ホワイトボードで拡大とパンの後もクリック位置に2行2列の表を挿入する", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".startup-splash")).toBeHidden();

  const viewport = page.locator(".whiteboard-page-canvas");
  await page.locator(".whiteboard-zoom-controls").getByRole("button", { name: "拡大" }).click();
  const viewportBeforePan = await viewport.boundingBox();
  expect(viewportBeforePan).not.toBeNull();
  await page.mouse.move(viewportBeforePan!.x + 480, viewportBeforePan!.y + 320);
  await page.mouse.wheel(-180, -120);

  // Placement feedback starts two frames before React switches tools. A fast
  // pointer move in that interval must reach the canvas under the style card.
  const cardIntercepts = await page.getByRole("button", { name: "表", exact: true }).first().evaluate(button => {
    const card = document.querySelector(".whiteboard-style-card")!;
    const { x, y } = card.getBoundingClientRect();
    (button as HTMLElement).click();
    return card.contains(document.elementFromPoint(x + 30, y + 30));
  });
  expect(cardIntercepts).toBe(false);
  await expect(page.getByRole("dialog", { name: "表を挿入" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "図形", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "表", exact: true }).click();
  const placementViewport = await viewport.boundingBox();
  const placement = { x: placementViewport!.x + 100, y: placementViewport!.y + 420 };
  await page.mouse.move(placement.x, placement.y);
  await expect(page.locator("[data-table-placement-preview] .overlay-insert-preview-shape")).toBeVisible({ timeout: 5000 });
  await page.mouse.click(placement.x, placement.y);

  const insertedTable = page.locator(".overlay-shape-tableShape").last();
  await expect(insertedTable).toBeVisible();
  await expect(insertedTable.locator("tr")).toHaveCount(2);
  await expect(insertedTable.locator("tr").first().locator("td")).toHaveCount(2);
  const tableBox = await insertedTable.boundingBox();
  expect(tableBox).not.toBeNull();
  expect(tableBox!.x).toBeCloseTo(placement.x, 0);
  expect(tableBox!.y).toBeCloseTo(placement.y, 0);
});

test("書式カードで直接設定し、重なる図を避けてもキャンバスの原点は動かない", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const viewport = page.locator(".whiteboard-page-canvas");
  const defaults = page.getByRole("region", { name: "次の図形" });
  const selected = page.getByRole("region", { name: "選択した図形" });
  await defaults.getByRole("button", { name: "点線", exact: true }).click({ timeout: 8000 });
  await expect(defaults.getByRole("button", { name: "点線", exact: true })).toHaveAttribute("aria-pressed", "true");
  const rect = page.locator('.overlay-canvas-editor [data-overlay-shape-id="whiteboard_rect"]');
  const before = (await rect.boundingBox())!;
  await defaults.getByRole("button", { name: "書式を閉じる" }).click();
  await expect.poll(() => rect.boundingBox()).toEqual(before);
  await page.mouse.click(before.x + before.width / 2, before.y + before.height / 2);
  await selected.getByRole("button", { name: "書式を開く" }).click();
  await expect(selected.getByRole("button", { name: "実線", exact: true })).toHaveAttribute("aria-pressed", "true");
  await selected.getByRole("button", { name: "破線", exact: true }).click();
  await expect(selected.getByRole("button", { name: "破線", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(selected.getByRole("button", { name: "最前面へ" })).toBeEnabled();
  await expect(page.locator(".selection-action-popover").getByRole("button", { name: /線種|線幅|枠線|内部塗り/ })).toHaveCount(0);
  await expect.poll(() => rect.boundingBox()).toEqual(before);
  await selected.getByRole("button", { name: "少し", exact: true }).click();
  await selected.getByRole("button", { name: "丸い", exact: true }).click();
  await expect(rect.locator(".overlay-vector-svg > path")).toHaveCount(1);
  const fill = selected.getByRole("slider", { name: "塗りの不透明度" });
  const slider = (await fill.boundingBox())!;
  await page.mouse.move(slider.x + slider.width - 6, slider.y + slider.height / 2);
  await page.mouse.down();
  await page.mouse.move(slider.x + slider.width / 2, slider.y + slider.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Math.abs(Number(await fill.inputValue()) - 50)).toBeLessThanOrEqual(2);
  for (const opener of ["more", "right"]) {
    if (opener === "more") await page.locator(".selection-action-popover").getByRole("button", { name: "その他" }).click();
    else await page.mouse.click(before.x + before.width / 2, before.y + before.height / 2, { button: "right" });
    const menu = page.locator(".overlay-shape-context-menu");
    await expect(menu.getByRole("button", { name: "少し", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(menu.getByRole("button", { name: "丸い", exact: true })).toHaveAttribute("aria-pressed", "true");
    for (const name of [/線種.*破線/, /線幅/, /枠線/, /内部塗り/]) await expect(menu.getByRole("button", { name })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  }
  for (const width of [1280, 520]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(async () => {
      const shape = (await rect.boundingBox())!;
      const tools = await Promise.all([selected.boundingBox(), page.locator(".selection-action-popover").boundingBox()]);
      return tools.every(tool => tool && (tool.x + tool.width <= shape.x || tool.x >= shape.x + shape.width ||
        tool.y + tool.height <= shape.y || tool.y >= shape.y + shape.height + 24));
    }).toBe(true);
    await expect(viewport).toBeVisible();
    if (width === 520) expect(await selected.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
  }
});

test("選択した図を右クリックでPNGに、その他からSVGに出力できる", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "書式を閉じる" }).click();
  const rect = page.locator('.overlay-canvas-editor [data-overlay-shape-id="whiteboard_rect"]');
  await rect.click({ button: "right" });
  const menu = page.locator(".overlay-shape-context-menu");
  await menu.getByText("PNGを出力する", { exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("sigma-studio:e2e-saved-download"))).toContain("SIGMA.png");
  await page.locator(".selection-action-popover").getByRole("button", { name: "その他" }).click();
  await expect(menu.getByText("画像としてコピー", { exact: true })).toBeAttached();
  const download = page.waitForEvent("download");
  await menu.getByText("SVGを出力する", { exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("SIGMA.svg");
  const svg = await (await import("node:fs/promises")).readFile(await file.path(), "utf8");
  expect(svg).toContain('width="160" height="100"');
  expect(svg).not.toContain("selection-action-popover");
});

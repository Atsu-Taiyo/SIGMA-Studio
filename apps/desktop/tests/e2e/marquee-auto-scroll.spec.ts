import { expect, test, type Page } from "@playwright/test";

import { sampleDocument } from "../../src/lib/sample-document";
import type { SigmaDocument } from "../../src/types/sigma-doc";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";

/**
 * Ctrl/Cmd+ドラッグの範囲選択は、紙面の端まで引くとページが流れ、選択範囲も伸び続ける。
 *
 * 本文モードから始めた範囲選択は、押下の後に図形の編集面が載る。編集面は押下そのものを受け取って
 * いないので、押下を引き継がないと端スクロールが動かず、「さっきはできたのに今回はできない」になる。
 */

const NEAR_SHAPE_ID = "shape_marquee_near";
const FAR_SHAPE_ID = "shape_marquee_far";

function createDocument(): SigmaDocument {
  const document = structuredClone(sampleDocument) as SigmaDocument;
  document.docId = "doc_e2e_marquee_auto_scroll";
  document.metadata = { ...document.metadata, title: "範囲選択の端スクロール E2E" };
  document.content = Array.from({ length: 90 }, (_, index) => ({
    type: "paragraph" as const,
    id: `p_marquee_${index}`,
    children: [{ type: "text" as const, text: `本文 ${index + 1} 行目` }],
  }));
  const rectangle = (id: string, blockId: string) => ({
    id,
    type: "geo" as const,
    x: 300,
    y: 100,
    anchor: { type: "block" as const, blockId, dy: 0 },
    props: {
      w: 60, h: 20, geo: "rectangle" as const, fill: "solid" as const,
      color: "#2864dc", labelColor: "black", dash: "solid" as const, size: "m" as const,
    },
  });
  document.pageLayout = {
    ...document.pageLayout!,
    overlay: {
      overlaySnapshot: {
        version: 1,
        shapes: [rectangle(NEAR_SHAPE_ID, "p_marquee_6"), rectangle(FAR_SHAPE_ID, "p_marquee_55")],
        assets: {},
      },
    },
  };
  return document;
}

async function openEditor(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.addInitScript(() => window.localStorage.clear());
  await installDesktopRuntimeMock(page, createDocument());
  await page.goto("/");
  await page.locator(".startup-splash").waitFor({ state: "hidden", timeout: 10_000 });
  await expect(page.locator(`[data-overlay-shape-id="${NEAR_SHAPE_ID}"]`).first()).toBeVisible();
}

const scrollTop = (page: Page) => page.locator(".editor-canvas").first().evaluate((element) => element.scrollTop);

/** 本文 2 行目の左端。図形には当たらない。 */
async function marqueeStart(page: Page): Promise<{ x: number; y: number }> {
  const box = (await page.locator('[data-sigma-doc-id="p_marquee_1"]').first().boundingBox())!;
  return { x: box.x + 4, y: box.y + box.height / 2 };
}

async function dragMarqueeToFarShape(page: Page): Promise<void> {
  const start = await marqueeStart(page);
  const canvas = (await page.locator(".editor-canvas").first().boundingBox())!;
  const before = await scrollTop(page);
  await page.keyboard.down("ControlOrMeta");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await expect(page.locator(".overlay-canvas-editor")).toBeVisible();
  await page.mouse.move(start.x + 420, start.y + 100, { steps: 5 });
  await expect(page.locator(".overlay-marquee-box")).toBeVisible();
  // 端で止めたまま待つ。ポインタを動かさなくてもページが流れ、範囲が伸びる。
  await page.mouse.move(start.x + 420, canvas.y + canvas.height - 6, { steps: 5 });
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(before + 1400);
  await page.mouse.up();
  await page.keyboard.up("ControlOrMeta");
  await expect(page.locator(`.overlay-shape.selected[data-overlay-shape-id="${NEAR_SHAPE_ID}"]`)).toHaveCount(1);
  await expect(page.locator(`.overlay-shape.selected[data-overlay-shape-id="${FAR_SHAPE_ID}"]`)).toHaveCount(1);
}

test("本文から始めた Cmd+ドラッグの範囲選択でも端でページが流れる", async ({ page }) => {
  await openEditor(page);
  await dragMarqueeToFarShape(page);
});

test("図形モードのまま始めた Cmd+ドラッグの範囲選択でも端でページが流れる", async ({ page }) => {
  await openEditor(page);
  const shape = (await page.locator(`[data-overlay-shape-id="${NEAR_SHAPE_ID}"]`).first().boundingBox())!;
  await page.keyboard.down("ControlOrMeta");
  await page.mouse.click(shape.x + shape.width / 2, shape.y + shape.height / 2);
  await page.keyboard.up("ControlOrMeta");
  await expect(page.locator(".overlay-shape.selected")).toHaveCount(1);
  await dragMarqueeToFarShape(page);
});

test("編集面が載る前にボタンを離した範囲選択は開いたままにならない", async ({ page }) => {
  await openEditor(page);
  const start = await marqueeStart(page);
  await page.keyboard.down("ControlOrMeta");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("ControlOrMeta");
  await expect(page.locator(".overlay-canvas-editor")).toBeVisible();
  await page.mouse.move(start.x + 200, start.y + 100, { steps: 5 });
  await page.waitForTimeout(300);
  await expect(page.locator(".overlay-marquee-box")).toHaveCount(0);
});

test("紙面の外でボタンを離しても範囲選択が終わる", async ({ page }) => {
  await openEditor(page);
  const start = await marqueeStart(page);
  await page.keyboard.down("ControlOrMeta");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await expect(page.locator(".overlay-canvas-editor")).toBeVisible();
  await page.mouse.move(start.x + 420, start.y + 300, { steps: 5 });
  await expect(page.locator(".overlay-marquee-box")).toBeVisible();
  // リボンの上で離す。
  await page.mouse.move(start.x + 420, 20, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("ControlOrMeta");
  await expect(page.locator(".overlay-marquee-box")).toHaveCount(0);
});

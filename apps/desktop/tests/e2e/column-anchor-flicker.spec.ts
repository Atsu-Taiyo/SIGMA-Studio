import { expect, test, type Page } from "@playwright/test";

import { createPlainTableSpec } from "@/components/editor/overlay-canvas/shapes/table";
import type { SigmaDocument } from "@/types/sigma-doc";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";

const dy = 33;

function worksheet(manualBreak: boolean): SigmaDocument {
  return {
    version: "2.0",
    docId: "b5-columns",
    metadata: { title: "２段組み・増減表" },
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
    content: [
      ...Array.from({ length: manualBreak ? 24 : 4 }, (_, i) => ({
        id: `intro${i}`, type: "paragraph" as const,
        children: [{ type: "text" as const, text: `左段・問題 ${i + 1}　増減を調べよ。` }],
      })),
      { id: "heading", type: "heading", level: 2, children: [{ type: "text", text: "解法" }] },
      {
        id: "next", type: "paragraph", spaceAfterPx: 110,
        ...(manualBreak && { pagination: { break: true } }),
        children: [{ type: "text", text: "最初に微分する。" }],
      },
    ],
    pageLayout: {
      preset: "B5", orientation: "portrait", pageSize: { widthMm: 182, heightMm: 257 },
      marginsMm: { top: 15, right: 15, bottom: 15, left: 15 },
      flow: { type: "columns", columnCount: 2, columnGapMm: 8 },
      overlay: { overlaySnapshot: {
        version: 1, assets: {},
        shapes: [{
          id: "table_b5", type: "tableShape", x: manualBreak ? 361 : 59, y: manualBreak ? 90 : 264,
          rotation: 0, anchor: { type: "block", blockId: "next", dx: 0, dy },
          props: { w: 212, h: 68, table: createPlainTableSpec(2, 3) },
        }],
      } },
    },
  };
}

async function observeEdits(page: Page, manualBreak: boolean) {
  const doc = worksheet(manualBreak);
  await page.setViewportSize({ width: 1380, height: 1190 });
  await installDesktopRuntimeMock(page, doc);
  await page.goto("/");
  await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 20_000 });
  const table = '.page-canvas .overlay-shape[data-overlay-shape-id="table_b5"]:not(.overlay-shape-hit-target)';
  await expect(page.locator(table)).toBeVisible();
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.locator(`.page-flow [data-sigma-doc-id="intro${manualBreak ? 22 : 2}"]`).click();
  await page.keyboard.press("End");

  // A screenshot after settling misses the single bad frame in #857. Start
  // before the key press and sample both DOM rectangles in the same frame.
  const observer = await page.evaluateHandle(({ table, dy }) => {
    const frames: { top: number; dx: number; dy: number }[] = [];
    const measure = () => {
      const anchor = document.querySelector('.page-flow [data-sigma-doc-id="next"]')!.getBoundingClientRect();
      const shape = document.querySelector(table)?.getBoundingClientRect();
      const sheet = document.querySelector(".a4-page-sheet")!.getBoundingClientRect();
      const zoom = sheet.width / (182 * 96 / 25.4);
      return {
        top: (anchor.top - sheet.top) / zoom,
        dx: shape ? (shape.left - anchor.left) / zoom : Infinity,
        dy: shape ? (shape.top - anchor.top) / zoom : Infinity,
      };
    };
    const sample = () => {
      frames.push(measure());
      id = requestAnimationFrame(sample);
    };
    let id = requestAnimationFrame(sample);
    return async (stop = false) => {
      for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame);
      if (stop) cancelAnimationFrame(id);
      const samples = frames.splice(0);
      return {
        count: samples.length,
        top: samples.at(-1)!.top,
        drift: samples.filter((frame) => Math.abs(frame.dx) > 1 || Math.abs(frame.dy - dy) > 1),
      };
    };
  }, { table, dy });

  const results = [await observer.evaluate((read) => read())];
  for (const [key, added] of [
    ["Enter", 1], ["ControlOrMeta+Z", 0], ["ControlOrMeta+Shift+Z", 1], ["ControlOrMeta+Z", 0],
  ] as const) {
    await page.keyboard.press(key);
    await expect(page.locator(".page-flow [data-sigma-doc-id]")).toHaveCount(doc.content.length + added);
    results.push(await observer.evaluate((read, stop) => read(stop), results.length === 4));
  }
  for (const result of results) expect(result.count).toBeGreaterThan(0);
  expect(results.map((r) => r.drift)).toEqual([[], [], [], [], []]);
  return results.map((r) => r.top);
}

test("editing the left column never jolts a table anchored after a manual break", async ({ page }) => {
  const tops = await observeEdits(page, true);
  for (const top of tops) expect(Math.abs(top - 15 * 96 / 25.4)).toBeLessThan(1);
});

test("the table still follows its paragraph when Enter moves both", async ({ page }) => {
  const [initial, enter, undo, redo, undoAgain] = await observeEdits(page, false);
  expect(enter - initial).toBeGreaterThan(20);
  expect(undo).toBeCloseTo(initial, 0);
  expect(redo).toBeCloseTo(enter, 0);
  expect(undoAgain).toBeCloseTo(initial, 0);
});

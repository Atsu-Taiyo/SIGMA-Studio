import { expect, test } from "@playwright/test";
import { readScreenRules } from "./design-rules";
import { MATERIAL_SELECTOR } from "./material";
import { measureScreen } from "./screen-measure";

/**
 * The detector's own control: a page that keeps every rule shows nothing, and a page with one seeded
 * break per rule shows exactly that break, measured. Runs in Chromium in a few seconds, before the tour.
 */
const RULES = readScreenRules();
const ROOT = ":root { --space-xs: 4px; --space-sm: 8px; --space-md: 12px; --space-lg: 16px; --space-xl: 24px; --radius-control: 10px; --radius-round: 999px; --radius-tool: 7px; }";
const GOOD = `
  <style>${ROOT} body { margin: 0; font: 13px sans-serif; }
    .row { display: flex; align-items: center; gap: var(--space-sm); padding: var(--space-md); }
    .button { height: 34px; padding: 0 var(--space-md); border-radius: var(--radius-control); font-size: 12px; border: 1px solid #ccc; background: #fff; }
    .label { font-size: 13px; }
  </style>
  <div class="row"><span class="label">名前</span><button class="button" data-tone="secondary" data-size="md">保存</button><button class="button" data-tone="secondary" data-size="md">閉じる</button></div>
  <div class="page-canvas"><p style="font-size: 15.5px; padding: 7px">教材の本文は対象外</p></div>`;

const BAD = `
  <style>${ROOT} body { margin: 0; font: 13px sans-serif; }
    .row { display: flex; align-items: center; gap: 20px; padding: var(--space-md); }
    .button { height: 34px; padding: 0 var(--space-md); border-radius: var(--radius-control); font-size: 12px; border: 1px solid #ccc; background: #fff; }
    .short { height: 31px; }
    .odd { font-size: 15px; }
    .low { margin-top: 9px; }
    .clip { width: 60px; overflow: hidden; white-space: nowrap; }
    .pill { width: 40px; white-space: nowrap; border: 1px solid #ccc; }
    .cover { position: relative; left: -30px; }
    .off { position: fixed; left: 780px; top: 10px; width: 80px; height: 34px; }
  </style>
  <div class="row"><span class="odd">名前</span><button class="button short" data-tone="secondary" data-size="md">保存</button><button class="button low" data-tone="secondary" data-size="sm">閉じる</button><button class="button cover" data-tone="secondary" data-size="md">戻る</button></div>
  <div class="clip">とても長い説明文がここで切れてしまう</div>
  <button class="pill">はみ出すラベルです</button>
  <button class="off">外</button>`;

test("the screen detector stays quiet on a page that keeps the rules", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 400 });
  await page.setContent(GOOD);
  const { issues } = await page.evaluate(measureScreen, { rules: RULES, exclude: MATERIAL_SELECTOR });
  expect(issues).toEqual([]);
});

test("the screen detector names each seeded break with how far it is off", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 400 });
  await page.setContent(BAD);
  const { issues } = await page.evaluate(measureScreen, { rules: RULES, exclude: MATERIAL_SELECTOR });
  const found = (rule: string, property?: string) => issues.filter((issue) => issue.rule === rule && (!property || issue.property.startsWith(property)));
  expect(found("font-size-scale")[0]).toMatchObject({ value: 15, deviation: 1 });
  expect(found("spacing-scale", "column-gap")[0]).toMatchObject({ value: 20, deviation: 2 });
  expect(found("button-height").map((issue) => [issue.value, issue.expected])).toEqual(expect.arrayContaining([[31, 34], [34, 30]]));
  expect(found("row-align", "center")[0]!.deviation).toBeGreaterThan(0);
  expect(found("text-clipped")[0]!.deviation).toBeGreaterThan(20);
  expect(found("text-spill")[0]!.deviation).toBeGreaterThan(5);
  expect(found("overlap").length).toBeGreaterThan(0);
  expect(found("outside-window")[0]).toMatchObject({ value: 60 });
  // Each finding carries a signature without positions, so the same rule on the same CSS keeps its id.
  for (const issue of issues) expect(issue.signature).not.toMatch(/\d+px|\d+,\d+/);
});

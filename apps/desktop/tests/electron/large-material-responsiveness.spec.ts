import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type CDPSession } from "@playwright/test";
import { createLargeFigureDocument } from "../fixtures/large-figure-document";
import { exportFile } from "./export-file";
import { openMaterial } from "./open-material";

const APP_ROOT = path.resolve(__dirname, "../..");
const devUrl = process.env.SIGMA_STUDIO_E2E_BASE_URL;
const PREPARED = Boolean(devUrl) || (existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html")));
/**
 * Elements one style recalculation may visit while a menu opens. Opening the File menu after typing in
 * this 20-page material restyled about 161,000 elements per pass (every element under the body, with
 * the formulas' insides) before `X:has(…) *` and similar rules were rewritten; it restyles about 3,800
 * now (the window's chrome and the menu), a number that does not grow with the material.
 */
const MAX_RESTYLED_ELEMENTS = 12_000;

interface TraceEvent { name: string; ph: string; ts: number; tid: number; args?: { elementCount?: number } }

/** Element counts of the style recalculations ("UpdateLayoutTree") while `run` runs. */
async function restyledElements(cdp: CDPSession, run: () => Promise<void>): Promise<number[]> {
  const events: TraceEvent[] = [];
  const collect = (data: { value: object[] }) => { events.push(...(data.value as TraceEvent[])); };
  cdp.on("Tracing.dataCollected", collect);
  await cdp.send("Tracing.start", { traceConfig: { includedCategories: ["devtools.timeline"] }, transferMode: "ReportEvents" });
  try {
    await run();
  } finally {
    const done = new Promise<void>(resolve => cdp.once("Tracing.tracingComplete", () => resolve()));
    await cdp.send("Tracing.end");
    await done;
    cdp.off("Tracing.dataCollected", collect);
  }
  // The count is on the end of the pass ("E"), or on the event itself when it is complete ("X").
  return events.filter(event => event.name === "UpdateLayoutTree" && (event.ph === "E" || event.ph === "X"))
    .map(event => event.args?.elementCount ?? 0);
}

/**
 * A long material with thousands of figures and formulas stays usable: after typing, the File menu
 * opens without restyling the whole document, and the material can be written out as a PDF.
 *
 * Before, every insertion under the body (a menu, its anchor, a tooltip) made Chromium restyle every
 * element of the document, because a few `:has()` rules ended in `*`, a bare tag, or a class on every
 * formula. Each restyle took 0.8 s on 40 pages, and opening one menu took 4 to 6 s; on larger materials
 * the window stopped answering for tens of seconds. `src/app/has-selector-invalidation.test.ts` keeps
 * such rules out of the stylesheets; this checks the result in the running app, by the number of
 * elements restyled rather than by time, so a slow machine does not make it fail.
 */
test("a long material with many figures opens its menu without restyling the document, and exports a PDF", async ({}, testInfo) => {
  test.skip(!PREPARED, "Build Electron and the static renderer first, or point SIGMA_STUDIO_E2E_BASE_URL at a dev server.");
  test.setTimeout(480_000);
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-large-material-"));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  Object.assign(env, { SIGMA_STUDIO_USER_DATA_DIR: profile, SIGMA_COLLABORATION_URL: "", SIGMA_SUPABASE_URL: "", SIGMA_SUPABASE_ANON_KEY: "" });
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    const material = createLargeFigureDocument({ pages: 20, figures: 1_100 });
    const fileId = await page.evaluate(async (open) => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true, ribbonCollapsed: false }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const { file } = await window.desktopAPI!.storage.createFileFromDocument({ document: open });
      return file.fileId;
    }, material);
    await openMaterial(page, fileId);
    const firstLine = page.locator('.page-flow [data-sigma-doc-id="lf_p_0"]').first();
    await expect(firstLine).toBeVisible({ timeout: 180_000 });
    await expect(page.locator("[data-page-count]").first()).toHaveAttribute("data-page-count", "20", { timeout: 180_000 });
    // Let the opening layout passes finish; the check below counts elements, not time.
    await page.waitForTimeout(2_000);
    // The material must be large enough that restyling all of it stands out from the chrome.
    const documentElements = await page.evaluate(() => document.getElementsByTagName("*").length);
    expect(documentElements).toBeGreaterThan(30_000);

    // Write in the body first: the menu then takes the focus from the editor, as it does for a user.
    await firstLine.click();
    await page.keyboard.press("End");
    await page.keyboard.type("Z");
    await expect(firstLine).toContainText("Z");
    await page.waitForTimeout(500);

    const cdp = await page.context().newCDPSession(page);
    let menuMs = 0;
    const counts = await restyledElements(cdp, async () => {
      const started = Date.now();
      await page.getByRole("button", { name: "ファイル", exact: true }).click();
      await expect(page.getByRole("menuitem", { name: "出力する…", exact: true })).toBeVisible({ timeout: 60_000 });
      menuMs = Date.now() - started;
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menuitem", { name: "出力する…", exact: true })).toBeHidden({ timeout: 60_000 });
    });
    const measured = JSON.stringify({ documentElements, menuMs, restyles: counts.length, maxRestyled: Math.max(0, ...counts) });
    testInfo.annotations.push({ type: "large material menu", description: measured });
    console.log(`large material menu: ${measured}`);
    expect(counts.length, "the trace saw the style recalculations").toBeGreaterThan(0);
    expect(Math.max(...counts), "opening a menu does not restyle the whole document").toBeLessThan(MAX_RESTYLED_ELEMENTS);
    // A loose bound only: the restyle count above is the check that does not depend on the machine.
    expect(menuMs).toBeLessThan(20_000);

    const output = testInfo.outputPath("large-material.pdf");
    await exportFile(app, page, "PDF", output);
    expect(statSync(output).size).toBeGreaterThan(10_000);
  } finally {
    await app.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true });
  }
});

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type CDPSession, type Page } from "@playwright/test";
import type { SigmaDocument } from "@/features/document";
import { createLargeFigureDocument } from "../fixtures/large-figure-document";
import { openMaterials } from "./open-material";

const APP_ROOT = path.resolve(__dirname, "../..");
const devUrl = process.env.SIGMA_STUDIO_E2E_BASE_URL;
const PREPARED = Boolean(devUrl) || (existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html")));
const PAGES = 20;
const FIGURES = 1_100;

interface TraceEvent { name: string; ph: string; args?: { elementCount?: number } }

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
  return events.filter(event => event.name === "UpdateLayoutTree" && (event.ph === "E" || event.ph === "X"))
    .map(event => event.args?.elementCount ?? 0);
}

/**
 * Starts counting, in the page, the paragraphs of the large material taken out of the document again (drawn, then
 * thrown away and drawn anew) and the lookups of one block by a selector list over the whole flow (`findBlockElement`).
 */
async function startCounting(page: Page): Promise<void> {
  await page.evaluate(() => {
    const counts = { discarded: 0, blockLookups: 0 };
    const w = window as unknown as { __openCounts: typeof counts; __openObserver?: MutationObserver };
    w.__openObserver?.disconnect();
    w.__openCounts = counts;
    const paragraph = 'p[data-sigma-doc-id^="lf_p_"]';
    const observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.removedNodes) {
          if (!(node instanceof Element) || node.isConnected) continue;
          counts.discarded += (node.matches(paragraph) ? 1 : 0) + node.querySelectorAll(paragraph).length;
        }
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    w.__openObserver = observer;
    const proto = Element.prototype as Element & { __countedQuery?: boolean };
    if (!proto.__countedQuery) {
      proto.__countedQuery = true;
      const querySelector = proto.querySelector;
      proto.querySelector = function (this: Element, selectors: string) {
        if (/^#\S+, \[data-sigma-doc-id="/.test(selectors)) (window as unknown as { __openCounts: typeof counts }).__openCounts.blockLookups += 1;
        return querySelector.call(this, selectors);
      } as typeof proto.querySelector;
    }
  });
}

async function readCounts(page: Page) {
  return page.evaluate(() => {
    const { discarded, blockLookups } = (window as unknown as { __openCounts: { discarded: number; blockLookups: number } }).__openCounts;
    return { discarded, blockLookups, paragraphs: document.querySelectorAll('.page-flow p[data-sigma-doc-id^="lf_p_"]').length };
  });
}

/**
 * Coming back to a long material with many figures does not do the opening work twice over. A material of 40 pages and
 * 2,200 figures took about 7 s to show its first line after a tab switch, and most of it was:
 *
 * - every figure looked its paragraph up with a selector list over the whole flow (`findBlockElement`), which has no
 *   fast path in Chromium: 2,200 walks of the flow per pass (`blockElementFinder` walks it once);
 * - tiptap set every editor's node views again when it came on the screen, and ProseMirror then drew all of its text a
 *   second time, after the first drawing had been styled and laid out (`keepCreatedNodeViews`);
 * - the natural height of the paper stack was an inherited custom property on the editor, so each change restyled the
 *   whole document (`@property --page-stack-natural-height`).
 *
 * This counts that work (paragraphs made, lookups, elements restyled) rather than time, so a slow machine does not fail
 * it, and a change that brings one of them back does.
 */
test("returning to a long material with many figures draws its text once and restyles it a bounded number of times", async ({}, testInfo) => {
  test.skip(!PREPARED, "Build Electron and the static renderer first, or point SIGMA_STUDIO_E2E_BASE_URL at a dev server.");
  test.setTimeout(480_000);
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-large-material-open-"));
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
    const large = createLargeFigureDocument({ pages: PAGES, figures: FIGURES });
    const small: SigmaDocument = {
      ...large,
      docId: "small_doc",
      metadata: { ...large.metadata, title: "小さい教材" },
      pageLayout: { ...large.pageLayout!, header: undefined, footer: undefined, overlay: undefined },
      content: [{ type: "paragraph", id: "small_p", children: [{ type: "text", text: "小さい教材の本文" }] }],
    };
    const [smallId, largeId] = await page.evaluate(async ([first, second]) => {
      localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true, ribbonCollapsed: false }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const ids: string[] = [];
      for (const document of [first, second]) ids.push((await window.desktopAPI!.storage.createFileFromDocument({ document })).file.fileId);
      return ids;
    }, [small, large] as const);
    await openMaterials(page, [smallId!, largeId!]);
    const firstLine = page.locator('.page-flow [data-sigma-doc-id="lf_p_0"]').first();
    const pageCount = page.locator("[data-page-count]").first();
    const largeTab = page.locator(`[data-tab-id="document:${largeId}"] > button.document-tab-main`);
    const smallTab = page.locator(`[data-tab-id="document:${smallId}"] > button.document-tab-main`);
    const cdp = await page.context().newCDPSession(page);
    /** Shows the large material from the small one's tab, and reads what it took. */
    const show = async (name: string) => {
      await startCounting(page);
      let ms = 0;
      const restyles = await restyledElements(cdp, async () => {
        const started = Date.now();
        await largeTab.click();
        await expect(firstLine).toBeVisible({ timeout: 180_000 });
        ms = Date.now() - started;
        await expect(pageCount).toHaveAttribute("data-page-count", String(PAGES), { timeout: 180_000 });
        // The figures are tied to their lines after the fonts are in; the lookups of that pass are counted too.
        await page.waitForTimeout(2_000);
      });
      const counts = await readCounts(page);
      const documentElements = await page.evaluate(() => document.getElementsByTagName("*").length);
      const restyled = restyles.reduce((sum, count) => sum + count, 0);
      const measured = { ...counts, documentElements, restyled, passes: Math.round(restyled / documentElements * 10) / 10, ms };
      testInfo.annotations.push({ type: name, description: JSON.stringify(measured) });
      console.log(`${name}: ${JSON.stringify(measured)}`);

      expect(counts.paragraphs, "the material is all there").toBeGreaterThan(500);
      // Before, every paragraph was drawn, styled and thrown away once, when its editor came on the screen.
      expect(counts.discarded, `${name}: the editors draw their text once`).toBeLessThan(counts.paragraphs / 10);
      // Before: one lookup per figure and pass, about a thousand here. Other callers (comments, the caret) make a few.
      expect(counts.blockLookups, `${name}: the figures do not look their paragraphs up one by one`).toBeLessThan(FIGURES / 5);
      expect(measured.passes, `${name}: the document is restyled a bounded number of times`).toBeLessThan(MAX_RESTYLE_PASSES);
      // A loose bound only: the counts above are the checks that do not depend on the machine.
      expect(ms).toBeLessThan(60_000);
    };

    await show("opening a large material");
    await smallTab.click();
    await expect(page.locator('.page-flow [data-sigma-doc-id="small_p"]').first()).toBeVisible({ timeout: 120_000 });
    await page.waitForTimeout(1_000);
    await show("returning to a large material");
  } finally {
    await app.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true });
  }
});

/** How many times over its elements the document may be restyled. 20 before, 12.5 after (20 pages, 1,100 figures). */
const MAX_RESTYLE_PASSES = 15;

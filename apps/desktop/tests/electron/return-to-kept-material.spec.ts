import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type Page } from "@playwright/test";
import type { SigmaDocument } from "@/features/document";
import { createLargeFigureDocument } from "../fixtures/large-figure-document";
import { openMaterials } from "./open-material";

const APP_ROOT = path.resolve(__dirname, "../..");
const devUrl = process.env.SIGMA_STUDIO_E2E_BASE_URL;
const PREPARED = Boolean(devUrl) || (existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html")));
const PAGES = 20;
const FIGURES = 1_100;

const FIRST_LINE = '[data-sigma-doc-id="lf_p_0"]';
const kept = `.workspace-parked-panes ${FIRST_LINE}`;
const shown = `.workspace-persistent-grid ${FIRST_LINE}`;

/** Marks the large material's first line, so that coming back can tell whether it is the same element. */
const markFirstLine = (page: Page) => page.evaluate(selector => {
  const line = document.querySelector(selector) as (Element & { __kept?: boolean }) | null;
  if (!line) throw new Error("the large material is not kept behind");
  line.__kept = true;
}, kept);
const shownLineIsMarked = (page: Page) => page.evaluate(selector => Boolean((document.querySelector(selector) as (Element & { __kept?: boolean }) | null)?.__kept), shown);
const discards = (page: Page) => page.evaluate(() => {
  const hold = document.querySelector(".workspace-parked-panes");
  return { write: Number(hold?.getAttribute("data-discarded-document-write") ?? 0), save: Number(hold?.getAttribute("data-discarded-save") ?? 0) };
});
const savedText = (page: Page, fileId: string) => page.evaluate(async id => JSON.stringify(await window.desktopAPI!.storage.loadDocument(id)), fileId);

/**
 * The material left by a tab switch stays mounted behind the visible one (one at most), so coming back to it shows the
 * same editors instead of building them again: a material of 40 pages and 2,200 figures took about 3 s to come back.
 * It is saved on leaving as before; while it waits, nothing in it writes or saves, and a change of its file from
 * elsewhere throws it away so that its tab opens the file again.
 */
test("coming back to a material shows the same editors, keeps what was typed and follows a change of its file", async ({}, testInfo) => {
  test.skip(!PREPARED, "Build Electron and the static renderer first, or point SIGMA_STUDIO_E2E_BASE_URL at a dev server.");
  test.setTimeout(480_000);
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-return-kept-material-"));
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
    const largeLine = page.locator(shown).first();
    const smallLine = page.locator('.workspace-persistent-grid [data-sigma-doc-id="small_p"]').first();
    const largeTab = page.locator(`[data-tab-id="document:${largeId}"] > button.document-tab-main`);
    const smallTab = page.locator(`[data-tab-id="document:${smallId}"] > button.document-tab-main`);
    const scroller = page.locator(".workspace-persistent-grid .editor-canvas").first();

    await largeTab.click();
    await expect(largeLine).toBeVisible({ timeout: 180_000 });
    await expect(page.locator("[data-page-count]").first()).toHaveAttribute("data-page-count", String(PAGES), { timeout: 180_000 });
    await largeLine.click({ position: { x: 12, y: 6 } });
    await page.keyboard.press("Home");
    await page.keyboard.type("離れる前の入力");
    await scroller.evaluate(element => { element.scrollTop = 1_500; });
    const scrollTop = await scroller.evaluate(element => element.scrollTop);

    // Leaving saves the material as before, and keeps it behind.
    await smallTab.click();
    await expect(smallLine).toBeVisible({ timeout: 120_000 });
    await expect.poll(() => savedText(page, largeId!), { timeout: 60_000 }).toContain("離れる前の入力");
    await expect(page.locator(kept)).toHaveCount(1);
    await markFirstLine(page);
    // Typing and saving here does not reach the material behind.
    await smallLine.click({ position: { x: 12, y: 6 } });
    await page.keyboard.type("小さい教材への入力");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => savedText(page, smallId!), { timeout: 60_000 }).toContain("小さい教材への入力");
    expect(await savedText(page, largeId!)).not.toContain("小さい教材への入力");

    const started = Date.now();
    await largeTab.click();
    await expect(largeLine).toBeVisible({ timeout: 120_000 });
    const ms = Date.now() - started;
    testInfo.annotations.push({ type: "returning to a large material (ms)", description: String(ms) });
    console.log(`returning to a large material: ${ms} ms`);
    expect(await shownLineIsMarked(page), "the same editors are shown again").toBe(true);
    expect(await discards(page), "nothing in the kept material tried to write").toEqual({ write: 0, save: 0 });
    await expect(largeLine).toContainText("離れる前の入力");
    await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBe(scrollTop);
    await largeLine.click({ position: { x: 12, y: 6 } });
    await page.keyboard.press("Home");
    await page.keyboard.type("戻った後の入力");
    await scroller.evaluate(element => { element.scrollTop = 1_200; });
    const scrollBack = await scroller.evaluate(element => element.scrollTop);

    // Leaving again saves what was typed after coming back.
    await smallTab.click();
    await expect(smallLine).toBeVisible({ timeout: 120_000 });
    await expect.poll(() => savedText(page, largeId!), { timeout: 60_000 }).toContain("戻った後の入力");
    expect(await savedText(page, largeId!)).toContain("離れる前の入力");
    await expect(page.locator(kept)).toHaveCount(1);

    // A change of the kept material's file from elsewhere throws it away; its tab opens the file again.
    // (Another program writes the file: the app's own saves are not changes from elsewhere.)
    const documents = path.join(profile, "data", "documents");
    const file = path.join(documents, readdirSync(documents).find(name => name.includes(largeId!))!);
    const raw = JSON.parse(readFileSync(file, "utf8")) as { content?: unknown[]; document?: { content: unknown[] } };
    const content = (raw.document ?? raw).content as { children: unknown[] }[];
    content[0]!.children = [{ type: "text", text: "外からの変更" }];
    writeFileSync(file, JSON.stringify(raw));
    await expect(page.locator(kept)).toHaveCount(0, { timeout: 60_000 });
    expect((await discards(page)).write).toBeGreaterThan(0);
    await largeTab.click();
    await expect(largeLine).toContainText("外からの変更", { timeout: 180_000 });
    // Opened again in a pane of its own, it comes back to where it was left, as a reopened tab did before.
    await expect.poll(() => scroller.evaluate(element => element.scrollTop), { timeout: 30_000 }).toBe(scrollBack);
  } finally {
    await app.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true });
  }
});

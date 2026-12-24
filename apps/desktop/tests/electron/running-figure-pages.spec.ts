import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { closeRunningFigureFixture } from "./close-running-figure-fixture";
import { handleSessionPrompts } from "./session-prompts";
import { inspectPdf } from "./pdf-parity-metrics";
import { openPreviewAndExportTwice } from "./pdf-parity-session";

const root = path.resolve(__dirname, "../..");
type Kind = "header" | "footer";
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).first();
const menu = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
const band = (page: Page, kind: Kind, index: number) => page.locator(`.page-running-editor-band.${kind}`).nth(index);
const shapes = (area: Locator) => area.locator(".overlay-shape[data-overlay-shape-id]");
const box = async (locator: Locator) => (await locator.boundingBox())!;
const undo = process.platform === "darwin" ? "Meta+z" : "Control+z";

async function enter(page: Page, kind: Kind, index: number) {
  const area = band(page, kind, index);
  await area.dblclick({ position: { x: 95, y: 14 } });
  await expect(area).toHaveClass(/editing/);
  return area;
}

async function draw(page: Page, area: Locator, x: number, y: number, text = false) {
  await button(page, text ? "テキスト" : "図形").click();
  if (!text) await menu(page, "四角形").click();
  await expect(area.locator(".overlay-canvas-editor.inserting")).toBeVisible();
  const origin = await box(area);
  await page.mouse.move(origin.x + x, origin.y + y);
  await page.mouse.down();
  await page.mouse.move(origin.x + x + (text ? 166 : 100), origin.y + y + (text ? 34 : 18), { steps: 8 });
  await page.mouse.up();
}

async function position(page: Page, shape: Locator, index: number) {
  const sheet = await box(page.locator(".a4-page-sheet").nth(index));
  const rect = await box(shape);
  return { x: Math.round(rect.x - sheet.x), y: Math.round(rect.y - sheet.y) };
}

test("repeated figures keep their page coordinates through edits on page two, restart and PDF", async ({}, info) => {
  test.setTimeout(180_000);
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-running-pages-"));
  mkdirSync(path.join(profile, "data"));
  writeFileSync(path.join(profile, "data/settings.json"), JSON.stringify({ uiLocale: "ja" }));
  let app: ElectronApplication | undefined;
  async function launch() {
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.SIGMA_STUDIO_DEV_SERVER_URL;
    if (env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = env.SIGMA_STUDIO_E2E_BASE_URL;
    app = await electron.launch({ args: [root, "--force-device-scale-factor=1"], cwd: root,
      env: { ...env, SIGMA_STUDIO_USER_DATA_DIR: profile, SIGMA_COLLABORATION_URL: "", SIGMA_SUPABASE_URL: "" } });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await handleSessionPrompts(page);
    await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1000));
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible({ timeout: 60_000 });
    return page;
  }
  try {
    let page = await launch();
    const title = page.getByRole("textbox", { name: "教材タイトル" });
    await title.fill("数学演習");
    await title.press("Enter");
    await page.locator(".page-flow .ProseMirror").first().click();
    await page.keyboard.insertText("問１　次の式を計算せよ。");
    // The page break is refused until the document itself has the line just typed: page one would stay empty.
    await expect.poll(() => page.evaluate(async () => {
      const { storage } = window.desktopAPI!;
      const [file] = await storage.listFiles();
      return file ? JSON.stringify((await storage.loadDocument(file.fileId))?.content) : "";
    })).toContain("問１");
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
    await expect(page.getByText("改ページ", { exact: true }).first()).toBeVisible();
    await page.keyboard.insertText("問２　次の方程式を解け。");
    await expect(page.locator(".a4-page-sheet")).toHaveCount(2);
    const settings = async () => {
      await button(page, "設定").click();
      await menu(page, "ページ設定").click();
    };
    await settings();
    for (const name of ["ヘッダーを表示", "フッターを表示"]) {
      const toggle = page.getByRole("switch", { name, exact: true });
      if (await toggle.getAttribute("aria-checked") !== "true") await toggle.click();
    }
    await button(page, "適用").click();

    const originals = new Map<Kind, { x: number; y: number }>();
    for (const kind of ["footer", "header"] as const) {
      const first = await enter(page, kind, 0);
      const height = (await box(first)).height;
      // The full-width resize target used to steal the first four pixels.
      await draw(page, first, 430, 4, kind === "header");
      if (kind === "header") {
        const text = first.locator(".overlay-shape-text .ProseMirror");
        await expect(text).toBeFocused();
        await page.keyboard.insertText("公式 ");
        await expect(text).toContainText("公式");
        await button(page, "数式").click();
        await expect(page.locator("math-field:visible").first()).toBeVisible();
        await page.keyboard.type("x^2+1");
        await page.keyboard.press("Escape");
      }
      await expect(shapes(first)).toHaveCount(1);
      expect((await box(first)).height).toBeCloseTo(height, 1);
      await page.keyboard.press("Escape");
      // On page one itself: its band takes a moment to close, and until then only page two paints the figure.
      const original = page.locator(".a4-page-sheet").first().locator(`.page-running-region.${kind} .overlay-shape`);
      await expect(original).toBeAttached();
      const initial = await position(page, original, 0);
      originals.set(kind, initial);

      const second = await enter(page, kind, 1);
      await draw(page, second, 168, 6);
      const active = second.locator(".overlay-shape.selected");
      await expect(active).toHaveCount(1);
      expect(await position(page, shapes(second).first(), 1)).toEqual(initial);
      const added = await position(page, active, 1);
      // The other page paints only the committed snapshot, not the drag preview.
      const mirror = page.locator(`.page-running-region.${kind} .overlay-shape`);
      await expect(mirror).toHaveCount(2);
      await page.keyboard.press("ArrowRight");
      await expect.poll(async () => (await position(page, active, 1)).x).toBe(added.x + 1);
      await expect.poll(async () => (await position(page, mirror.last(), 0)).x).toBe(added.x + 1);
      await page.keyboard.press(undo);
      await expect(shapes(second)).toHaveCount(2);
      await expect.poll(() => position(page, shapes(second).last(), 1)).toEqual(added);
      expect(await position(page, shapes(second).first(), 1)).toEqual(initial);
      if (kind === "footer") {
        const figure = shapes(second).last();
        await expect(figure).toHaveClass(/selected/);
        const grip = await box(figure);
        const x = grip.x + 25;
        const y = grip.y + 10;
        await page.mouse.move(x, y);
        await page.keyboard.down("Space");
        await page.mouse.down();
        await page.mouse.move(x, y - 40, { steps: 10 });
        await page.mouse.up();
        await page.keyboard.up("Space");
        await expect.poll(() => position(page, figure, 1)).toEqual({ ...added, y: added.y - 40 });
        const picker = page.waitForEvent("filechooser");
        await button(page, "挿入").click();
        await menu(page, "画像").click();
        await (await picker).setFiles(path.join(root, "build/appx/Square150x150Logo.png"));
        await button(page, "最背面へ").click();
        await expect(second.locator(".overlay-shape-image img")).toBeVisible();
        await page.keyboard.press("Shift+ArrowLeft");
        await page.screenshot({ path: info.outputPath("footer-edit.png") });
      }
      await page.keyboard.press("Escape");
      await expect(first).not.toHaveClass(/editing/);
      await expect(second).not.toHaveClass(/editing/);
    }
    const footerPosition = () => position(page, page.locator(".page-running-region.footer .overlay-shape-geo").first(), 0);
    await settings();
    const height = page.getByRole("spinbutton", { name: "高さ", exact: true }).nth(1);
    await height.fill("12");
    await height.press("Tab");
    await button(page, "適用").click();
    await expect.poll(footerPosition).toEqual(originals.get("footer"));
    const footer = await enter(page, "footer", 0);
    const handle = footer.locator(".page-running-edge.start");
    const before = await box(footer);
    await handle.hover();
    const grip = await box(handle);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 + 15, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await box(footer)).height).toBeLessThan(before.height - 10);
    await page.keyboard.press("Escape");
    await expect.poll(footerPosition).toEqual(originals.get("footer"));

    await closeRunningFigureFixture(app!);
    page = await launch();
    await expect(page.locator(".a4-page-sheet")).toHaveCount(2);
    for (const [kind, initial] of originals) {
      for (const index of [0, 1]) {
        const area = page.locator(`.page-running-region.${kind}`).nth(index);
        await expect(shapes(area)).toHaveCount(kind === "header" ? 2 : 3);
        const first = area.locator(kind === "footer" ? ".overlay-shape-geo" : ".overlay-shape-text").first();
        expect(await position(page, first, index)).toEqual(initial);
      }
    }
    const entry = band(page, "footer", 1);
    await entry.hover();
    await entry.getByRole("button", { name: "フッターの設定" }).click();
    await button(page, "フッターの図を編集").click();
    await expect(entry.locator(".overlay-canvas-editor")).toBeVisible();
    await page.keyboard.press("Escape");
    const pdfPath = info.outputPath("figures.pdf");
    await openPreviewAndExportTwice(app!, page, pdfPath, info.outputPath("warm.pdf"));
    const pdf = await inspectPdf(readFileSync(pdfPath));
    expect(pdf.pageCount).toBe(2);
    const printed = new Map<Kind, number[]>();
    for (const item of pdf.pages) {
      const image = item.image!;
      writeFileSync(info.outputPath(`page-${item.pageIndex + 1}.png`), image.png);
      for (const [kind, { x, y }] of originals) {
        // Look for the original, on the right, away from the centered page number and the new figures.
        let ink = 0;
        let left = Infinity, top = Infinity, right = 0, bottom = 0;
        for (let j = y - 2; j < y + (kind === "header" ? 28 : 21); j++) {
          for (let i = x - 2; i < x + 103; i++) {
            if (image.rgba[4 * (j * image.width + i)] >= 160) continue;
            ink++;
            left = Math.min(left, i);
            right = Math.max(right, i);
            top = Math.min(top, j);
            bottom = Math.max(bottom, j);
          }
        }
        expect(ink, kind).toBeGreaterThan(40);
        expect(right - left, kind).toBeGreaterThan(kind === "header" ? 55 : 95);
        const bounds = [left, top, right, bottom];
        const previous = printed.get(kind);
        if (previous) bounds.forEach((v, i) => expect(Math.abs(previous[i] - v)).toBeLessThanOrEqual(1));
        printed.set(kind, bounds);
      }
    }
  } catch (error) {
    await app?.windows()[0]?.screenshot({ path: info.outputPath("failure.png") });
    throw error;
  } finally {
    if (app) await closeRunningFigureFixture(app);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});

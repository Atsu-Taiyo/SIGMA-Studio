import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type Locator, type Page } from "@playwright/test";
import { closeRunningFigureFixture } from "./close-running-figure-fixture";
import { MM_TO_PX } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";

const APP_ROOT = path.resolve(__dirname, "../..");
const devUrl = process.env.SIGMA_STUDIO_E2E_BASE_URL;

async function openMaterial(title = "とても長い教材名".repeat(20)) {
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Build Electron first");
  test.skip(!devUrl && !existsSync(path.join(APP_ROOT, "out/index.html")), "Start a private dev server or build the renderer");
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-running-insertion-layout-"));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const app = await electron.launch({ args: [APP_ROOT, `--user-data-dir=${profile}`], cwd: APP_ROOT, env });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.desktopAPI));
  await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible();
  await page.evaluate(async () => {
    await window.desktopAPI!.settings!.setUiLocale!("ja");
    localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true, ribbonCollapsed: false }));
  });
  const document = createBlankDocument(title);
  for (const kind of ["header", "footer"] as const) {
    document.pageLayout![kind] = { ...document.pageLayout![kind]!, enabled: true, heightMm: 10 };
  }
  const created = await page.evaluate((document) => window.desktopAPI!.storage.createFileFromDocument({ document }), document);
  await page.reload();
  await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible();
  await page.locator(".startup-splash").waitFor({ state: "hidden" });
  const saved = () => page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), created.file.fileId);
  return { app, page, saved, cleanup: async () => {
    await closeRunningFigureFixture(app);
    rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  } };
}

test("running-region settings fit the viewport and long titles stay inside the card", async ({}, testInfo) => {
  const { app, page, cleanup } = await openMaterial();
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1024, 800));
    const band = page.locator(".page-running-editor-band.header");
    await band.scrollIntoViewIfNeeded();
    await band.dblclick({ position: { x: 120, y: 14 } });
    await expect(band).toHaveClass(/editing/);
    await band.getByRole("button", { name: "ヘッダーの設定", exact: true }).click();
    const card = page.getByRole("group", { name: "ヘッダーの設定", exact: true });
    await expect(card).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("header-settings.png") });
    await expect.poll(() => card.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= window.innerWidth && rect.top >= 0 && rect.bottom <= window.innerHeight
        && element.scrollWidth <= element.clientWidth;
    })).toBe(true);
    // Keep the open card positioned when the window narrows or the canvas scrolls.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(900, 700));
    await expect.poll(() => card.evaluate((element) => element.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
    await card.getByRole("radio", { name: "先頭ページのみ", exact: true }).click();
    await expect(card.getByRole("radio", { name: "先頭ページのみ", exact: true })).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(band).toHaveClass(/editing/);
    const footer = page.locator(".page-running-editor-band.footer");
    await footer.scrollIntoViewIfNeeded();
    await footer.dblclick({ position: { x: 120, y: 14 } });
    await footer.getByRole("button", { name: "フッターの設定", exact: true }).click();
    const footerCard = page.getByRole("group", { name: "フッターの設定", exact: true });
    await expect(footerCard).toBeVisible();
    await expect.poll(() => footerCard.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= window.innerWidth && rect.top >= 0 && rect.bottom <= window.innerHeight;
    })).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("footer-settings.png") });
    await page.mouse.click(30, 150);
    await expect(footerCard).toHaveCount(0);
  } finally {
    await cleanup();
  }
});

test("running drawings start outside the band and retain their coordinates after reload", async ({}, testInfo) => {
  const { page, saved, cleanup } = await openMaterial();
  try {
    for (const kind of ["header", "footer"] as const) {
      const band = page.locator(`.page-running-editor-band.${kind}`);
      await band.scrollIntoViewIfNeeded();
      await band.dblclick({ position: { x: 120, y: 14 } });
      await expect(band).toHaveClass(/editing/);
      await chooseShape(page, "四角形", "rectangle");
      const rect = await box(band);
      const scale = rect.width / await band.evaluate((element) => parseFloat((element as HTMLElement).style.width));
      const x = rect.x - 24 * scale;
      const y = kind === "header" ? rect.y + rect.height + 40 * scale : rect.y - 70 * scale;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 80 * scale, y + 24 * scale, { steps: 6 });
      await page.mouse.up();
      const shape = band.locator(".overlay-shape.selected");
      await expect(shape).toHaveCount(1);
      await expect(page.locator(".overlay-insertion-surface")).toHaveCount(0);
      await expect.poll(async () => (await saved())?.pageLayout?.[kind]?.overlay?.overlaySnapshot?.shapes.length).toBe(1);
      const inserted = (await saved())!.pageLayout![kind]!.overlay!.overlaySnapshot!.shapes[0];
      expect(inserted.x).toBeCloseTo(-24, 0);
      expect(inserted.y).toBeCloseTo(kind === "header" ? rect.height / scale + 40 : -70, 0);
      await page.screenshot({ path: testInfo.outputPath(`${kind}-outside-insertion.png`) });
      // Canceling the next insertion removes its extended input area as well.
      await chooseShape(page, "四角形", "rectangle");
      await page.keyboard.press("Escape");
      await expect(page.locator(".overlay-insertion-surface")).toHaveCount(0);
      await page.reload();
      await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible();
      await page.locator(".startup-splash").waitFor({ state: "hidden" });
      const reloaded = page.locator(`.page-running-region.${kind} [data-overlay-shape-id="${inserted.id}"]`).first();
      await expect(reloaded).toBeAttached();
      expect((await saved())!.pageLayout![kind]!.overlay!.overlaySnapshot!.shapes[0]).toEqual(inserted);
      if (kind === "header") {
        // A click-based tool also accepts its very first point outside the band.
        await band.scrollIntoViewIfNeeded();
        await band.dblclick({ position: { x: 120, y: 14 } });
        await chooseShape(page, "折れ線", "polyline");
        const current = await box(band);
        const startX = current.x + current.width + 20 * scale;
        const startY = current.y + current.height + 50 * scale;
        await page.mouse.click(startX, startY);
        await expect(band.locator(".overlay-drawing-vertex-marker").first()).toBeVisible();
        await page.mouse.click(startX - 50 * scale, startY + 30 * scale);
        await page.keyboard.press("Enter");
        await expect.poll(async () => (await saved())?.pageLayout?.header?.overlay?.overlaySnapshot?.shapes.length).toBe(2);
        const line = (await saved())!.pageLayout!.header!.overlay!.overlaySnapshot!.shapes[1];
        expect(line.type).toBe("line");
        await expect(page.locator(".overlay-insertion-surface")).toHaveCount(0);
        await page.reload();
        await expect(page.locator(`.page-running-region.header [data-overlay-shape-id="${line.id}"]`)).toBeAttached();
        expect((await saved())!.pageLayout!.header!.overlay!.overlaySnapshot!.shapes[1]).toEqual(line);
      }
    }
  } finally {
    await cleanup();
  }
});

test("keyboard users enter the portaled settings and return to the toggle on Escape", async () => {
  const { page, cleanup } = await openMaterial();
  try {
    for (const [kind, label, key] of [["header", "ヘッダー", "Enter"], ["footer", "フッター", "Space"]] as const) {
      const band = page.locator(`.page-running-editor-band.${kind}`);
      await band.scrollIntoViewIfNeeded();
      await band.dblclick({ position: { x: 120, y: 14 } });
      const toggle = band.getByRole("button", { name: `${label}の設定`, exact: true });
      await toggle.focus();
      await page.keyboard.press(key);
      const card = page.getByRole("group", { name: `${label}の設定`, exact: true });
      await expect(card).toBeVisible();
      await expect(card.getByRole("button").first()).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(card.getByRole("button").nth(1)).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(card.getByRole("button").first()).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
      await expect(toggle).toBeFocused();
      await expect(band).toHaveClass(/editing/);
    }
  } finally {
    await cleanup();
  }
});

test("the position dialog measures from page edges, aligns and cancels without changing the figure", async ({}, info) => {
  const { page, cleanup, saved } = await openMaterial("数と式の演習");
  try {
    const footer = page.locator(".page-running-editor-band.footer");
    await footer.dblclick({ position: { x: 120, y: 14 } });
    await chooseShape(page, "四角形", "rectangle");
    const band = await box(footer);
    await page.mouse.move(band.x + 180, band.y + 4);
    await page.mouse.down();
    await page.mouse.move(band.x + 285, band.y + 25, { steps: 6 });
    await page.mouse.up();
    const toolbar = page.locator(".running-placement-toolbar");
    await expect(toolbar).toContainText("フッターの図を編集中");
    const open = toolbar.getByRole("button", { name: "位置とサイズ" });
    await toolbar.getByRole("switch", { name: "吸着" }).click();
    await expect(toolbar.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    await open.click();
    const dialog = page.getByRole("dialog", { name: "位置とサイズ" });
    const number = (name: string) => dialog.getByRole("spinbutton", { name, exact: true });
    await dialog.getByRole("combobox", { name: "位置の基準 X" }).click();
    await page.getByRole("option", { name: "右端から" }).click();
    await number("X").fill("10.1");
    await number("Y").fill("5.1");
    await number("幅").fill("24");
    await number("高さ").fill("8");
    await number("高さ").press("Tab");
    await page.screenshot({ path: info.outputPath("position.png") });
    const apply = dialog.getByRole("button", { name: "適用" });
    await apply.click();
    await expect(dialog).toHaveCount(0);
    const bounds = async () => {
      const layout = (await saved())!.pageLayout!;
      const region = layout.footer!;
      const shape = region.overlay?.overlaySnapshot?.shapes[0];
      if (!shape || shape.type !== "geo") return null;
      return {
        right: layout.pageSize.widthMm - layout.marginsMm.left - (shape.x + shape.props.w) / MM_TO_PX,
        bottom: region.offsetMm + region.heightMm - (shape.y + shape.props.h) / MM_TO_PX,
        width: shape.props.w / MM_TO_PX, height: shape.props.h / MM_TO_PX,
      };
    };
    await expect.poll(bounds).toEqual({ right: expect.closeTo(10.1, 3), bottom: expect.closeTo(5.1, 3),
      width: expect.closeTo(24, 3), height: expect.closeTo(8, 3) });
    await page.screenshot({ path: info.outputPath("position-applied.png") });
    await open.click();
    await number("X").fill("-3");
    await expect(dialog.getByRole("status")).toContainText("印刷されません");
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await open.click();
    await expect(number("X")).toHaveValue("175.9");
    await dialog.getByRole("button", { name: "左右中央" }).click();
    await expect(number("X")).toHaveValue("93");
    await dialog.getByRole("radio", { name: "余白の内側" }).click();
    await dialog.getByRole("button", { name: "右", exact: true }).click();
    await apply.click();
    const margin = (await saved())!.pageLayout!.marginsMm.right;
    await expect.poll(async () => (await bounds())?.right).toBeCloseTo(margin, 3);
    await toolbar.getByRole("button", { name: "本文に戻る" }).click();
    await expect(page.locator(".page-running-direct-editor")).toHaveCount(0);
    await page.reload();
    await page.locator(".startup-splash").waitFor({ state: "hidden" });
    await expect(page.locator(".page-running-region.footer .overlay-shape-geo")).toBeVisible();
    expect((await bounds())?.right).toBeCloseTo(margin, 3);

    // Place another frame, then select both using a marquee in the band.
    await footer.dblclick({ position: { x: 120, y: 14 } });
    await chooseShape(page, "四角形", "rectangle");
    const area = await box(footer);
    await page.mouse.move(area.x + 70, area.y + 8);
    await page.mouse.down();
    await page.mouse.move(area.x + 160, area.y + 29, { steps: 6 });
    await page.mouse.up();
    await page.mouse.click(area.x + 220, area.y + 15);
    await expect(footer.locator(".page-running-direct-overlay.preview")).toBeVisible();
    await page.keyboard.down("Control");
    await page.mouse.move(area.x + 30, area.y + 7);
    await page.mouse.down();
    await page.mouse.move(area.x + area.width + 4, area.y + area.height + 4, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.up("Control");
    await expect(footer.locator("[data-overlay-shape-id].selected")).toHaveCount(2);
    await open.click();
    await expect(dialog.getByRole("radio", { name: "選んだ図" })).toHaveAttribute("aria-checked", "true");
    await dialog.getByRole("button", { name: "左", exact: true }).click();
    await apply.click();
    await expect.poll(async () => {
      const shapes = (await saved())!.pageLayout!.footer!.overlay?.overlaySnapshot?.shapes;
      return shapes?.length === 2 ? shapes[0].x - shapes[1].x : null;
    }).toBeCloseTo(0, 3);
  } finally {
    await cleanup();
  }
});

test("a tall structure inserted in the footer stays on the sheet", async ({}, info) => {
  const { page, cleanup } = await openMaterial("構造式の配置");
  try {
    const footer = page.locator(".page-running-editor-band.footer");
    await footer.dblclick({ position: { x: 120, y: 14 } });
    await page.getByRole("button", { name: "挿入", exact: true }).click();
    await page.getByRole("menuitem", { name: "構造式", exact: true }).click();
    const search = page.getByRole("dialog", { name: "化学構造式を挿入" }).getByRole("searchbox");
    await search.fill("フェノール");
    await search.press("Enter");
    await expect(footer.locator(".overlay-shape-chemicalStructureShape")).toBeVisible();
    await page.keyboard.press("Escape");
    const figure = page.locator(".page-running-region.footer .overlay-shape-chemicalStructureShape");
    await expect(figure).toBeVisible();
    await footer.scrollIntoViewIfNeeded();
    await page.mouse.move(5, 5);
    await page.screenshot({ path: info.outputPath("footer-structure.png"), scale: "css" });
    const rect = await box(figure);
    const band = await box(footer);
    expect(rect.height).toBeGreaterThan(band.height);
    expect(rect.y + rect.height).toBeCloseTo(band.y + band.height, 0);
  } finally {
    await cleanup();
  }
});

test("a tall drawing pasted into the footer keeps its size above the bottom edge", async () => {
  const { page, saved, cleanup } = await openMaterial("図の貼り付け");
  try {
    const header = page.locator(".page-running-editor-band.header");
    const footer = page.locator(".page-running-editor-band.footer");
    await header.dblclick({ position: { x: 120, y: 14 } });
    await chooseShape(page, "四角形", "rectangle");
    const start = await box(header);
    await page.mouse.move(start.x + 160, start.y + 6);
    await page.mouse.down();
    await page.mouse.move(start.x + 280, start.y + 142, { steps: 6 });
    await page.mouse.up();
    const source = await box(header.locator(".overlay-shape.selected"));
    await page.keyboard.press("ControlOrMeta+c");
    await page.keyboard.press("Escape");
    await footer.dblclick({ position: { x: 120, y: 14 } });
    await page.keyboard.press("ControlOrMeta+v");
    await expect(footer.locator(".overlay-shape.selected")).toHaveCount(1);
    const pasted = await box(footer.locator(".overlay-shape.selected"));
    const band = await box(footer);
    expect(pasted.height).toBeCloseTo(source.height, 0);
    expect(pasted.y + pasted.height).toBeCloseTo(band.y + band.height, 0);
    await expect.poll(async () => (await saved())?.pageLayout?.footer?.overlay?.overlaySnapshot?.shapes[0]?.y).toBeLessThan(0);
  } finally {
    await cleanup();
  }
});

test("duplicate keeps the offset of drawings outside either band", async () => {
  const { page, saved, cleanup } = await openMaterial("図の複製");
  try {
    for (const kind of ["header", "footer"] as const) {
      const band = page.locator(`.page-running-editor-band.${kind}`);
      await band.dblclick({ position: { x: 120, y: 14 } });
      await chooseShape(page, "四角形", "rectangle");
      const rect = await box(band);
      const y = kind === "header" ? rect.y + rect.height + 40 : rect.y - 110;
      await page.mouse.move(rect.x - 26, y);
      await page.mouse.down();
      await page.mouse.move(rect.x + 84, y + 42, { steps: 6 });
      await page.mouse.up();
      await expect(band.locator(".overlay-shape.selected")).toHaveCount(1);
      await page.keyboard.press("ControlOrMeta+d");
      const drawings = async () => (await saved())?.pageLayout?.[kind]?.overlay?.overlaySnapshot?.shapes;
      await expect.poll(drawings).toHaveLength(2);
      const [original, copy] = (await drawings())!;
      expect.soft(copy.y - original.y, kind).toBeCloseTo(20, 1);
      expect.soft(copy.x - original.x, kind).toBeCloseTo(20, 1);
      await page.keyboard.press("Escape");
    }
  } finally {
    await cleanup();
  }
});

async function chooseShape(page: Page, name: string, command: string) {
  await page.getByRole("button", { name: command === "polyline" ? "線" : "図形", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name, exact: true }).click();
  await expect(page.locator(".page-running-direct-overlay .overlay-canvas-editor")).toHaveAttribute("data-overlay-insert-command", command);
}

async function box(locator: Locator) {
  const result = await locator.boundingBox();
  expect(result).not.toBeNull();
  return result!;
}

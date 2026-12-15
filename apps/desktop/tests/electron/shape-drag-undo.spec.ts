import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";

import type { OverlayGeoShape, SigmaDocument } from "@/features/document";

const APP_ROOT = path.resolve(__dirname, "../..");
const DEV_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
const PREPARED = existsSync(path.join(APP_ROOT, "dist-electron/main.cjs"))
  && (Boolean(DEV_URL) || existsSync(path.join(APP_ROOT, "out/index.html")));

type Box = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };

/**
 * The layer saves a drag on its way whenever the pointer rests for 250ms, so work is kept if the app stops mid-drag.
 * Each of those saves was a step of undo: a drag that rested once needed two undos (item 404). Now a drag is one step,
 * however long it rests, and the next edit is a step of its own.
 */
test("a drag that rests on its way is undone at once", async () => {
  test.skip(!PREPARED, "Build Electron and supply SIGMA_STUDIO_E2E_BASE_URL, or prepare the static renderer.");
  test.setTimeout(180_000);
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-shape-drag-undo-"));
  const dataDir = path.join(profile, "sigma", "data");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({ uiLocale: "ja" }));
  let app: ElectronApplication | undefined;
  const errors: string[] = [];

  try {
    const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
    delete env.ELECTRON_RUN_AS_NODE;
    env.SIGMA_STUDIO_USER_DATA_DIR = path.join(profile, "sigma");
    if (DEV_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = DEV_URL;
    app = await electron.launch({ args: [APP_ROOT, `--user-data-dir=${path.join(profile, "chromium")}`], cwd: APP_ROOT, env });
    const page = await app.firstWindow();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.waitForURL(/^(https?|file):/, { timeout: 60_000 });
    await page.waitForLoadState("domcontentloaded");
    await page.waitForFunction(() => Boolean(window.desktopAPI?.settings?.setUiLocale));
    await page.evaluate(() => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
    });
    await page.reload();
    await expect(page.locator("[data-startup-splash]")).toHaveCount(0, { timeout: 60_000 });
    await page.setViewportSize({ width: 1400, height: 900 });
    await expect(page.getByRole("button", { name: "図形", exact: true }).first()).toBeVisible();

    const savedRectangle = async (): Promise<OverlayGeoShape | undefined> => {
      const document = await page.evaluate(async () => {
        const [file] = await window.desktopAPI!.storage.listFiles();
        return file ? window.desktopAPI!.storage.loadDocument(file.fileId) : null;
      }) as SigmaDocument | null;
      return (document?.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [])
        .find((shape): shape is OverlayGeoShape => shape.type === "geo");
    };
    const frame = page.locator(".overlay-selection-box:not(.multi)").first();
    const frameBox = async (): Promise<Box> => {
      const box = await frame.boundingBox();
      if (!box) throw new Error("The selection frame is missing");
      return box;
    };
    const rounded = async () => {
      const box = await frameBox();
      return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
    };
    /** Drags from `from` through `rest`, holds still there for a second, and goes on to `to`. */
    const dragWithRest = async (from: Point, rest: Point, to: Point) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(rest.x, rest.y, { steps: 6 });
      await page.waitForTimeout(1_000);
      await page.mouse.move(to.x, to.y, { steps: 6 });
      await page.mouse.up();
    };
    const undo = () => page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");

    await page.getByRole("button", { name: "図形", exact: true }).first().click();
    await page.getByRole("menuitem", { name: "四角形", exact: true }).click();
    const canvas = await page.locator(".overlay-canvas-editor").first().boundingBox();
    if (!canvas) throw new Error("Canvas is missing");
    await page.mouse.move(canvas.x + 160, canvas.y + 200);
    await page.mouse.down();
    await page.mouse.move(canvas.x + 280, canvas.y + 320, { steps: 8 });
    await page.mouse.up();
    await expect(frame).toBeVisible();
    await expect.poll(async () => (await savedRectangle())?.props.w ?? 0, { timeout: 30_000 }).toBeGreaterThan(0);
    const drawn = await rounded();
    const drawnShape = (await savedRectangle())!;

    // Resize from the north-west corner (the selection card can cover the south-east one), resting halfway.
    const cornerOf = async () => {
      const handle = await frame.locator(".overlay-resize-handle.nw").boundingBox();
      if (!handle) throw new Error("The corner handle is missing");
      return { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
    };
    const corner = await cornerOf();
    await dragWithRest(corner, { x: corner.x - 40, y: corner.y - 30 }, { x: corner.x - 80, y: corner.y - 60 });
    // Shapes snap to guides, so only "much wider" is certain.
    await expect.poll(async () => (await rounded()).width).toBeGreaterThan(drawn.width + 60);
    // Saved as it ended: the layer's save and the material's save both came after the release.
    await expect.poll(async () => (await savedRectangle())?.props.w, { timeout: 30_000 }).toBeGreaterThan(drawnShape.props.w + 40);
    await undo();
    await expect.poll(rounded).toEqual(drawn);
    await expect.poll(async () => (await savedRectangle())?.props.w, { timeout: 30_000 }).toBe(drawnShape.props.w);

    // A move that rests on its way, and then the resize again: each is one step, in order.
    const box = await frameBox();
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await dragWithRest(center, { x: center.x + 30, y: center.y }, { x: center.x + 60, y: center.y + 20 });
    await expect.poll(async () => (await rounded()).x).toBeGreaterThan(drawn.x + 40);
    const moved = await rounded();
    const movedCorner = await cornerOf();
    await dragWithRest(movedCorner, { x: movedCorner.x - 30, y: movedCorner.y }, { x: movedCorner.x - 50, y: movedCorner.y - 10 });
    await expect.poll(async () => (await rounded()).width).toBeGreaterThan(drawn.width + 30);
    await undo();
    await expect.poll(rounded).toEqual(moved);
    await undo();
    await expect.poll(rounded).toEqual(drawn);
    await expect.poll(async () => {
      const shape = await savedRectangle();
      return shape && { x: shape.x, y: shape.y, w: shape.props.w, h: shape.props.h };
    }, { timeout: 30_000 }).toEqual({ x: drawnShape.x, y: drawnShape.y, w: drawnShape.props.w, h: drawnShape.props.h });
    expect(errors).toEqual([]);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

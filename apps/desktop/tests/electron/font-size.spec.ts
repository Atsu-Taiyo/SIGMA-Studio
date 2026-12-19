import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type Page } from "@playwright/test";
import { QUICK_TOOLBAR } from "../e2e/ui-layout-chrome";
import { grabShapeFromBody } from "../e2e/body-overlay-entry";
import { sampleDocument } from "@/lib/sample-document";
import { ensurePageLayout, type SigmaDocument } from "@/features/document";
import { openMaterial, openMaterials } from "./open-material";

const APP_ROOT = path.resolve(__dirname, "../..");
const devUrl = process.env.SIGMA_STUDIO_E2E_BASE_URL;

test("font sizes use the real Electron bridge and survive an app restart", async ({}, testInfo) => {
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Run pnpm run electron:build first");
  test.skip(!devUrl && !existsSync(path.join(APP_ROOT, "out/index.html")), "Start a private dev server or build the renderer");
  const userData = mkdtempSync(path.join(tmpdir(), "sigma-font-size-"));
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.SIGMA_STUDIO_USER_DATA_DIR = userData;
  delete env.ELECTRON_RUN_AS_NODE;
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const launch = () => electron.launch({ args: [APP_ROOT, `--user-data-dir=${userData}`], cwd: APP_ROOT, env });
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible();
    await expect(page.locator(".startup-splash")).toBeHidden();
    await page.evaluate(async () => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
    });
    await page.reload();
    await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible();
    await expect(page.locator(".startup-splash")).toBeHidden();
    const source = ensurePageLayout({
      ...sampleDocument,
      version: "2.0", docId: "electron_font_size", metadata: { title: "フォントサイズ 実機検証", styleUnits: { fontSize: "pt" } },
      content: [
        { type: "heading", id: "heading_size", level: 2, children: [{ type: "text", text: "継承見出し" }] },
        { type: "paragraph", id: "body_size", children: [{ type: "text", text: "前 注記 後" }] },
      ],
    });
    source.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [{
      id: "shape_size", type: "text", x: 100, y: 220, rotation: 0,
      props: { w: 200, h: 32, color: "#111111", size: "m", blocks: [{
        type: "paragraph", id: "shape_text", children: [{ type: "text", text: "図中文字" }],
      }] },
    }, {
      id: "shape_math_size", type: "text", x: 100, y: 340, rotation: 0,
      props: { w: 240, h: 64, color: "#111111", size: "m", blocks: [{
        type: "paragraph", id: "shape_math_text", children: [
          { type: "mathInline", id: "shape_fraction", tex: "\\frac{x_i}{y^2}", display: "inline", semanticRole: "expression" },
          { type: "text", text: " 図中数式" },
        ],
      }] },
    }] } };
    const created = await page.evaluate((document) => window.desktopAPI!.storage.createFileFromDocument({ document }), source);
    await openMaterial(page, created.file.fileId);
    await expect(page.locator('.text-flow-editor [data-sigma-doc-id="body_size"]')).toBeVisible();
    const sizeInput = () => page.getByRole("textbox", { name: "フォントサイズ", exact: true });
    const up = () => page.locator(QUICK_TOOLBAR).getByRole("button", { name: "フォントサイズを大きく", exact: true });
    const down = () => page.locator(QUICK_TOOLBAR).getByRole("button", { name: "フォントサイズを小さく", exact: true });
    await selectBody(page, "heading_size", 1, 1);
    await expect(sizeInput()).toHaveValue("17");
    await expect(page.locator(".toolbar-font-size-control")).toHaveAttribute("title", "17.04pt");
    await selectBody(page, "body_size", 2, 4);
    await expect(sizeInput()).toHaveValue("12");
    await up().click();
    await expect(sizeInput()).toHaveValue("13");
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("注記");
    await sizeInput().click();
    await sizeInput().press("ControlOrMeta+a");
    await sizeInput().pressSequentially("7.5");
    await expect(sizeInput()).toHaveValue("7.5");
    await sizeInput().press("Enter");
    await expect.poll(() => page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), created.file.fileId))
      .toMatchObject({ content: [source.content[0], { ...source.content[1], children: [
        { type: "text", text: "前 " }, { type: "text", text: "注記", fontSize: 7.5 }, { type: "text", text: " 後" },
      ] }] });

    await sizeInput().fill("2");
    await sizeInput().press("Escape");
    await expect(sizeInput()).toHaveValue("7.5");
    await expect.poll(() => page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), created.file.fileId))
      .toMatchObject({ content: [source.content[0], { ...source.content[1], children: [
        { type: "text", text: "前 " }, { type: "text", text: "注記", fontSize: 7.5 }, { type: "text", text: " 後" },
      ] }] });

    // Double-click the actual shape to enter its text session, then use the same toolbar.
    // Collapse the preceding text selection so its card does not cover the shape.
    await selectBody(page, "body_size", 0, 0);
    await expect(page.locator(".selection-action-popover--card")).toHaveCount(0);
    const shape = page.locator('.overlay-shape-text[data-overlay-shape-id="shape_size"]');
    await grabShapeFromBody(page, shape);
    await shape.click();
    const shapeEditor = shape.locator(".ProseMirror");
    await expect(shapeEditor).toBeVisible();
    await shapeEditor.focus();
    await page.keyboard.press("ControlOrMeta+a");
    await expect(sizeInput()).toHaveValue("12");
    await up().click();
    await expect(sizeInput()).toHaveValue("13");
    await expect(shapeEditor.locator("span[style*='font-size']")).toHaveCSS("font-size", "17.3333px");
    await page.keyboard.press("Escape");
    await expect(sizeInput()).toHaveValue("13");
    await up().click();
    await expect(sizeInput()).toHaveValue("14");
    const savedShape = async () => page.evaluate(async (id) => {
      const document = await window.desktopAPI!.storage.loadDocument(id);
      return document?.pageLayout?.overlay?.overlaySnapshot?.shapes.find((shape) => shape.id === "shape_size");
    }, created.file.fileId);
    await expect.poll(savedShape).toMatchObject({ props: { blocks: [{ children: [{ type: "text", text: "図中文字", fontSize: 14 }] }] } });

    // Observe rendered frames through the switch, including the frame before measurement.
    // A previous shape's 14pt must never become the stepping origin of this 12pt formula shape.
    await page.evaluate(() => {
      const observation = { samples: [] as string[], frame: 0 };
      const sample = () => {
        if (document.querySelector('.overlay-shape.selected[data-overlay-shape-id="shape_math_size"]')) {
          observation.samples.push(document.querySelector<HTMLInputElement>('input[aria-label="フォントサイズ"]')?.value ?? "");
        }
        observation.frame = requestAnimationFrame(sample);
      };
      observation.frame = requestAnimationFrame(sample);
      (window as FontSizeObservationWindow).__fontSizeObservation = observation;
    });
    const mathShape = page.locator('.overlay-shape-text[data-overlay-shape-id="shape_math_size"]');
    await mathShape.click();
    await expect(mathShape).toHaveClass(/selected/);
    await expect(mathShape.locator(".ProseMirror")).toHaveCount(0);
    await expect(mathShape.locator("[data-sigma-doc-math-inline] .ML__latex")).toBeVisible();
    await expect(sizeInput()).toHaveValue("12");
    await expect.poll(() => page.evaluate(() => (window as FontSizeObservationWindow).__fontSizeObservation!.samples.length)).toBeGreaterThan(0);
    const switchSamples = await page.evaluate(() => {
      const observation = (window as FontSizeObservationWindow).__fontSizeObservation!;
      cancelAnimationFrame(observation.frame);
      delete (window as FontSizeObservationWindow).__fontSizeObservation;
      return observation.samples;
    });
    expect(switchSamples.length).toBeGreaterThan(0);
    expect(switchSamples.every((size) => size === "" || size === "12"), `font-size frames after selection: ${switchSamples.join(", ")}`).toBe(true);
    await up().click();
    await expect(sizeInput()).toHaveValue("13");
    await down().click();
    await expect(sizeInput()).toHaveValue("12");
    await shape.click();
    await expect(sizeInput()).toHaveValue("14");
    const savedMathShape = async () => page.evaluate(async (id) => {
      const document = await window.desktopAPI!.storage.loadDocument(id);
      return document?.pageLayout?.overlay?.overlaySnapshot?.shapes.find((shape) => shape.id === "shape_math_size");
    }, created.file.fileId);
    // ＋ / − moves the shape's size and each run's own size by one step. These runs carry no size
    // of their own, so they keep following the shape's size instead of having it copied into them.
    const savedMathSizes = async () => {
      const shape = await savedMathShape();
      if (shape?.type !== "text") return null;
      const [block] = shape.props.blocks;
      return {
        shape: shape.props.fontSize,
        runs: block?.type === "paragraph" ? block.children.map((run) => [run.type, run.fontSize ?? null]) : null,
      };
    };
    await expect.poll(savedMathSizes).toEqual({ shape: 12, runs: [["mathInline", null], ["text", null]] });
    await page.screenshot({ path: testInfo.outputPath("font-size-electron.png") });
    await app.close();

    app = await launch();
    page = await app.firstWindow();
    const body = page.locator('.text-flow-editor [data-sigma-doc-id="body_size"]');
    await expect(body).toBeVisible();
    await expect(body.locator("[style*='font-size']")).toHaveText("注記");
    await expect(body.locator("[style*='font-size']")).toHaveCSS("font-size", "10px");
    await selectBody(page, "heading_size", 1, 1);
    await expect(sizeInput()).toHaveValue("17");
    await expect(page.locator(".toolbar-font-size-control")).toHaveAttribute("title", "17.04pt");
    await expect.poll(savedShape).toMatchObject({ props: { blocks: [{ children: [{ fontSize: 14 }] }] } });
    await expect.poll(savedMathSizes).toEqual({ shape: 12, runs: [["mathInline", null], ["text", null]] });
    const files = await page.evaluate(() => window.desktopAPI!.storage.listFiles());
    const file = files.find((file) => file.fileId === created.file.fileId)!;
    const documentPath = path.resolve(userData, "data", file.documentPath!);
    expect(documentPath.startsWith(`${userData}${path.sep}`)).toBe(true);
    const onDisk = JSON.parse(readFileSync(documentPath, "utf8")) as SigmaDocument;
    expect(onDisk.content[0]).toEqual(source.content[0]);
    expect(onDisk.content[1]).toMatchObject({ children: [{ text: "前 " }, { text: "注記", fontSize: 7.5 }, { text: " 後" }] });
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});

test("font size stays blank until resolved and does not leak across files", async ({}, testInfo) => {
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Run pnpm run electron:build first");
  test.skip(!devUrl && !existsSync(path.join(APP_ROOT, "out/index.html")), "Start a private dev server or build the renderer");
  const userData = mkdtempSync(path.join(tmpdir(), "sigma-font-size-tabs-"));
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.SIGMA_STUDIO_USER_DATA_DIR = userData;
  delete env.ELECTRON_RUN_AS_NODE;
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const launch = () => electron.launch({ args: [APP_ROOT, `--user-data-dir=${userData}`], cwd: APP_ROOT, env });
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    // Let startup finish reading/persisting preferences before the fixture changes locale.
    await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible();
    await expect(page.locator(".startup-splash")).toBeHidden();
    const ids = await page.evaluate(async (base) => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const storage = window.desktopAPI!.storage;
      const ids: string[] = [];
      for (const size of [11, 12]) {
        const created = await storage.createFileFromDocument({ document: {
          ...base,
          version: "2.0", docId: `font_tab_${size}`,
          metadata: { title: `サイズ検証${size}`, styleUnits: { fontSize: "pt" } },
          content: [{ type: "paragraph", id: `body_${size}`, children: [
            { type: "text", text: "同じ書体の文字", fontSize: size },
          ] }],
        } });
        ids.push(created.file.fileId);
      }
      return ids;
    }, sampleDocument);
    await openMaterials(page, ids);
    await expect(page.locator('[data-sigma-doc-id="body_11"]').first()).toBeVisible();
    const sizeInput = () => page.getByRole("textbox", { name: "フォントサイズ", exact: true });
    const up = () => page.locator(QUICK_TOOLBAR).getByRole("button", { name: "フォントサイズを大きく", exact: true });
    await expect(sizeInput()).toHaveValue("");
    await expect(up()).toBeDisabled();
    await selectBody(page, "body_11", 1, 1);
    await expect(sizeInput()).toHaveValue("11");
    await expect(up()).toBeEnabled();
    await expect(page.locator('[data-sigma-doc-id="body_11"] [style*="font-size"]').first()).toHaveCSS("font-size", "14.6667px");

    await page.locator(`[data-tab-id="document:${ids[1]}"]`).getByRole("tab").click();
    await expect(page.locator('[data-sigma-doc-id="body_12"]').first()).toBeVisible();
    await expect(sizeInput()).toHaveValue("");
    await expect(up()).toBeDisabled();
    await sizeInput().fill("bad");
    await sizeInput().press("Enter");
    await expect(sizeInput()).toHaveValue("");
    await selectBody(page, "body_12", 1, 1);
    await expect(sizeInput()).toHaveValue("12");
    await expect(page.locator('[data-sigma-doc-id="body_12"] [style*="font-size"]').first()).toHaveCSS("font-size", "16px");
    await page.locator(`[data-tab-id="document:${ids[0]}"]`).getByRole("tab").click();
    await expect(sizeInput()).toHaveValue("11");
    await sizeInput().fill("18");
    await sizeInput().press("Escape");
    await expect(sizeInput()).toHaveValue("11");
    await page.screenshot({ path: testInfo.outputPath("font-size-file-selection.png") });
    for (const [index, id] of ids.entries()) {
      const saved = await page.evaluate((fileId) => window.desktopAPI!.storage.loadDocument(fileId), id);
      expect(saved?.content[0]).toMatchObject({ children: [{ fontSize: index === 0 ? 11 : 12 }] });
    }
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await expect(page.locator('[data-sigma-doc-id="body_11"]').first()).toBeVisible();
    await expect(sizeInput()).toHaveValue("");
    await selectBody(page, "body_11", 1, 1);
    await expect(sizeInput()).toHaveValue("11");
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});

type FontSizeObservationWindow = Window & {
  __fontSizeObservation?: { samples: string[]; frame: number };
};

async function selectBody(page: Page, id: string, from: number, to: number) {
  await page.evaluate(({ id, from, to }) => {
    const block = document.querySelector(`[data-sigma-doc-id="${id}"]`)!;
    const editor = block.closest<HTMLElement>(".ProseMirror")!;
    editor.focus();
    const text = document.createTreeWalker(block, NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange();
    range.setStart(text, from);
    range.setEnd(text, to);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  }, { id, from, to });
}

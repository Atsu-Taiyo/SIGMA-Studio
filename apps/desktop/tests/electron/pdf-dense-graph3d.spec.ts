import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Graph3DSpec } from "@/features/document";
import { crowdedGraph3DMaterial, denseGraph3DSpec, graph3DMaterial, OLD_PICTURE_COLOR, speckGraph3DSpec } from "./pdf-dense-graph3d.fixture";
import { inspectPdf } from "./pdf-parity-metrics";
import { openForParity, openPreviewAndExportTwice } from "./pdf-parity-session";

/**
 * Paper is drawn without a GPU, so one picture of a 3D figure has a budget. A figure authored past it
 * used to be printed as an older picture or an empty place, and the export ended as a success.
 */

const APP_ROOT = path.resolve(__dirname, "../..");
const SHEET = '[role="dialog"] .paged-surface-page';
const NOTICE = '[role="dialog"] .print-status-toast[role="alert"]';

test.use({ trace: "off", screenshot: "off" });
test.beforeEach(() => {
  test.setTimeout(300_000);
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Build Electron first");
  test.skip(!process.env.SIGMA_STUDIO_E2E_BASE_URL && !existsSync(path.join(APP_ROOT, "out/index.html")), "Build the renderer first");
});

interface FigureInk {
  /** Pixels of the blue solids, whatever their shading, and the size of the box round them. */
  solid: number;
  width: number;
  height: number;
  /** Pixels of the older picture's flat colour. */
  old: number;
}

/**
 * Blue this wide in a row is a solid. Narrower blue is the z axis, its letter, or the edge of any other
 * letter, which Windows draws in colour on the screen.
 */
const SOLID_RUN_PX = 7;

async function readInk(page: Page, png: Buffer): Promise<FigureInk> {
  return page.evaluate(async ({ source, oldColor, solidRun }) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    const ink = { solid: 0, width: 0, height: 0, old: 0 };
    let [left, right, top, bottom] = [width, -1, height, -1];
    for (let y = 0; y < height; y += 1) {
      let run = 0;
      for (let x = 0; x < width; x += 1) {
        const at = (y * width + x) * 4;
        const [r, g, b] = [data[at]!, data[at + 1]!, data[at + 2]!];
        if (Math.abs(r - oldColor.r) + Math.abs(g - oldColor.g) + Math.abs(b - oldColor.b) < 40) ink.old += 1;
        run = b - r > 60 && b - g > 30 && g > r ? run + 1 : 0;
        if (run < solidRun) continue;
        ink.solid += run === solidRun ? solidRun : 1;
        left = Math.min(left, x - run + 1);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = y;
      }
    }
    return right < 0 ? ink : { ...ink, width: right - left + 1, height: bottom - top + 1 };
  }, { source: `data:image/png;base64,${png.toString("base64")}`, oldColor: OLD_PICTURE_COLOR, solidRun: SOLID_RUN_PX });
}

async function exportFigure(spec: Graph3DSpec, picture: "older" | "none", outputPath: (name: string) => string) {
  const title = `密な図 ${picture}`;
  const session = await openForParity(graph3DMaterial(title, spec, picture), "intro");
  try {
    const { app, page } = session;
    const output = outputPath("figure.pdf");
    const timings = await openPreviewAndExportTwice(app, page, output, outputPath("figure-again.pdf"));
    const preview = await page.locator(SHEET).first().screenshot({ path: outputPath("preview.png") });
    await page.screenshot({ path: outputPath("screen.png") });
    const sheet = (await inspectPdf(readFileSync(output))).pages[0]!;
    writeFileSync(outputPath("pdf.png"), sheet.image!.png);

    // Saved once more, to read the dialog that reports the file.
    await page.getByRole("button", { name: "PDF保存", exact: true }).click();
    const saved = page.getByRole("dialog", { name: "PDFを保存しました" });
    await expect(saved).toBeVisible({ timeout: 120_000 });
    await page.screenshot({ path: outputPath("saved.png") });

    const stored = await page.evaluate(async (name) => {
      const { storage } = window.desktopAPI!;
      const file = (await storage.listFiles()).find((candidate) => candidate.title === name);
      const document = file && await storage.loadDocument(file.fileId);
      const shape = document?.pageLayout?.overlay?.overlaySnapshot?.shapes.find(({ id }) => id === "figure");
      return shape?.type === "graph3dShape" ? shape.props.spec : null;
    }, title);
    return {
      preview: await readInk(page, preview),
      pdf: await readInk(page, sheet.image!.png),
      paperText: sheet.fullText,
      sheetText: await page.locator(SHEET).first().innerText(),
      notice: await page.locator(NOTICE).allInnerTexts(),
      savedText: await saved.innerText(),
      spec: stored,
      timings,
    };
  } finally {
    await session.close();
  }
}

/** The text lies over the figure, so it is picked as any figure under text is: with the modifier held. */
async function selectFigure(page: Page): Promise<{ x: number; y: number }> {
  const box = (await page.locator('.editor-canvas [data-overlay-shape-id="figure"]').first().boundingBox())!;
  const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  await page.keyboard.down(modifier);
  await page.mouse.click(centre.x, centre.y);
  await page.keyboard.up(modifier);
  // The figure's live view is drawn before it is selected, and selecting it moves the focus, which closes
  // a menu opened in between.
  await expect(page.locator(".overlay-selection-box .overlay-resize-handle").first()).toBeVisible({ timeout: 60_000 });
  return centre;
}

for (const picture of ["older", "none"] as const) {
  test(`a 3D figure past the drawing budget is printed as it is now (${picture} picture stored)`, async ({}, testInfo) => {
    const result = await exportFigure(denseGraph3DSpec(), picture, (name) => testInfo.outputPath(name));

    for (const ink of [result.preview, result.pdf]) {
      expect.soft(ink.old, "nothing of the older picture").toBe(0);
      expect.soft(ink.solid, "the solids are drawn").toBeGreaterThan(700);
    }
    // Not by area: how faint the edge of so small a ball is differs between the screen and the PDF.
    for (const side of ["width", "height"] as const) {
      expect.soft(Math.abs(result.pdf[side] - result.preview[side]), `the PDF shows what the preview does (${side})`).toBeLessThanOrEqual(2);
    }
    expect.soft(result.notice, "nothing to report").toEqual([]);
    expect.soft(result.spec?.objects.map((solid) => "resolution" in solid && solid.resolution), "the material keeps its settings")
      .toEqual(Array.from({ length: 8 }, () => 128));
  });
}

test("a solid too small for the grid of a still is printed as the author sees it", async ({}, testInfo) => {
  const result = await exportFigure(speckGraph3DSpec(), "none", (name) => testInfo.outputPath(name));

  for (const ink of [result.preview, result.pdf]) expect.soft(ink.solid, "the solid is drawn").toBeGreaterThan(200);
  expect.soft(result.notice, "nothing to report").toEqual([]);
});

test("every figure to check can be read off the list, and found on its page", async ({}, testInfo) => {
  const session = await openForParity(crowdedGraph3DMaterial("知らせの多い教材"), "intro");
  try {
    const { app, page } = session;
    await openPreviewAndExportTwice(app, page, testInfo.outputPath("figure.pdf"), testInfo.outputPath("figure-again.pdf"));
    const read = async (list: Locator, name: string) => {
      await expect(list.getByRole("listitem")).toHaveCount(3);
      await page.screenshot({ path: testInfo.outputPath(`${name}-folded.png`) });
      await list.getByRole("button", { name: "6件すべてを見る" }).click();
      const items = await list.getByRole("listitem").allInnerTexts();
      await page.screenshot({ path: testInfo.outputPath(`${name}-open.png`) });
      return items;
    };

    const items = await read(page.locator(NOTICE), "preview");
    expect(items.map((item) => item.split(": ")[0])).toEqual([
      "1ページの3D図1（左上）", "1ページの3D図3（左）", "1ページの3D図4（右）",
      "1ページの3D図5（左）", "1ページの3D図6（右）", "2ページの3D図",
    ]);
    expect.soft(items[0]).toContain("前に保存した絵");
    expect.soft(items[1]).toContain("空欄");
    expect.soft(items[2]).toContain("「書きかけの立体」は、計算できない");
    expect.soft(items[3]).toContain("「解のない立体」は、何も写っていません。式に合う点が範囲の中に無いか");

    // In a low window the list scrolls, and what closes it stays within reach.
    const window = await app.browserWindow(page);
    await window.evaluate((win) => win.setContentSize(1400, 600));
    const list = page.locator(NOTICE).getByRole("list");
    await expect.poll(() => list.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
    await expect(page.locator(NOTICE).getByRole("button", { name: "折りたたむ" })).toBeInViewport({ ratio: 1 });
    await expect(page.locator(NOTICE).getByRole("button", { name: "知らせを閉じる" })).toBeInViewport({ ratio: 1 });
    await window.evaluate((win) => win.setContentSize(1400, 1000));

    await page.getByRole("button", { name: "PDF保存", exact: true }).click();
    const saved = page.getByRole("dialog", { name: "PDFを保存しました" });
    await expect(saved).toBeVisible({ timeout: 120_000 });
    expect(await read(saved.getByTestId("saved-figure-problems"), "saved")).toEqual(items);
  } finally {
    await session.close();
  }
});

test("a 3D figure that cannot be drawn is reported outside the paper, before and after saving", async ({}, testInfo) => {
  for (const [picture, printed] of [["older", "前に保存した絵"], ["none", "空欄"]] as const) {
    const result = await exportFigure(denseGraph3DSpec(60), picture, (name) => testInfo.outputPath(`${picture}-${name}`));

    expect.soft(result.notice).toHaveLength(1);
    for (const text of [result.notice[0] ?? "", result.savedText]) {
      expect.soft(text).toContain("1ページ");
      expect.soft(text).toContain("細かすぎて描けない");
      expect.soft(text).toContain(printed);
    }
    for (const text of [result.paperText, result.sheetText]) {
      expect.soft(text).toContain("図のあと");
      expect.soft(text).not.toContain("細かすぎて");
      expect.soft(text).not.toContain("更新待ち");
    }
  }
});

test("selecting a figure on the canvas stores its picture at the figure's size", async ({}, testInfo) => {
  // What the report tells the author to do. The picture used to be taken again after the figure had
  // left the page, 3px wide, and was printed as the figure's current one.
  const title = "選び直す図";
  const session = await openForParity(graph3DMaterial(title, denseGraph3DSpec(1), "older"), "intro");
  try {
    const { app, page } = session;
    const readPicture = () => page.evaluate(async (name) => {
      const { storage } = window.desktopAPI!;
      const file = (await storage.listFiles()).find((candidate) => candidate.title === name);
      const snapshot = (await storage.loadDocument(file!.fileId))!.pageLayout!.overlay!.overlaySnapshot!;
      const shape = snapshot.shapes.find(({ id }) => id === "figure");
      const picture = shape?.type === "graph3dShape" ? snapshot.assets[shape.props.previewAssetId ?? ""] : undefined;
      return { w: picture?.props.w, h: picture?.props.h, isOld: shape?.type === "graph3dShape" && shape.props.previewSourceHash === "v2:fnv1a32:00000000" };
    }, title);
    expect((await readPicture()).isOld).toBe(true);

    await selectFigure(page);
    await expect.poll(async () => (await readPicture()).isOld, { timeout: 120_000 }).toBe(false);
    // Leave the figure, so that its live view is gone and the picture is the last one taken.
    const last = (await page.locator('.page-flow [data-sigma-doc-id="last"]').first().boundingBox())!;
    await page.mouse.click(last.x + 20, last.y + last.height / 2);
    await expect(page.locator(".editor-canvas canvas.graph3d-preview-canvas")).toHaveCount(0);
    await page.waitForTimeout(1_500);
    const picture = await readPicture();
    expect(picture.w).toBeGreaterThan(400);
    expect(picture.h).toBeGreaterThan(300);

    const output = testInfo.outputPath("figure.pdf");
    await openPreviewAndExportTwice(app, page, output, testInfo.outputPath("figure-again.pdf"));
    const preview = await readInk(page, await page.locator(SHEET).first().screenshot({ path: testInfo.outputPath("preview.png") }));
    const sheet = (await inspectPdf(readFileSync(output))).pages[0]!;
    writeFileSync(testInfo.outputPath("pdf.png"), sheet.image!.png);
    for (const ink of [preview, await readInk(page, sheet.image!.png)]) {
      expect.soft(ink.old).toBe(0);
      expect.soft(ink.solid).toBeGreaterThan(700);
    }
    await expect(page.locator(NOTICE)).toHaveCount(0);
  } finally {
    await session.close();
  }
});

test("a figure with a part that cannot be computed is reported by a shapes-only PDF and by the page image AI reads", async ({}, testInfo) => {
  const spec = denseGraph3DSpec(2);
  const unfinished = { ...spec, objects: spec.objects.map((solid, index) => index === 1 ? { ...solid, inequalities: ["x^2+sin( <= 1"] } : solid) } as typeof spec;
  const material = graph3DMaterial("書きかけの図", unfinished, "older");
  const session = await openForParity(material, "intro");
  try {
    const { app, page } = session;
    const userData = await app.evaluate(({ app: electronApp }) => electronApp.getPath("userData"));
    const bridge = JSON.parse(readFileSync(path.join(userData, "data/ai-run-context/render-bridge.json"), "utf8")) as { url: string; token: string };
    const response = await fetch(`${bridge.url}/render-page-context`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bridge.token}` },
      body: JSON.stringify({
        document: material, targetId: null, captureMode: "page", profile: "teacher",
        focus: { pageIndex: 0, overlayRect: { x: 0, y: 0, w: 794, h: 1123 } },
      }),
    });
    expect.soft(await response.json()).toMatchObject({ ok: true, warnings: [expect.stringContaining("立体2")] });

    const centre = await selectFigure(page);
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, testInfo.outputPath("shape.pdf"));
    await page.mouse.click(centre.x, centre.y, { button: "right" });
    await page.getByRole("menuitem", { name: "PDFを書き出し", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "PDFを保存しました" })).toContainText("立体2", { timeout: 60_000 });
  } finally {
    await session.close();
  }
});

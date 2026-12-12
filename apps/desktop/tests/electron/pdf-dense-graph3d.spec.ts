import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { denseGraph3DSpec, graph3DMaterial, OLD_PICTURE_COLOR } from "./pdf-dense-graph3d.fixture";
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
  /** Pixels of the blue solids, whatever their shading, and of the thin z axis. */
  solid: number;
  /** Pixels of the older picture's flat colour. */
  old: number;
}

async function readInk(page: Page, png: Buffer): Promise<FigureInk> {
  return page.evaluate(async ({ source, oldColor }) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const ink = { solid: 0, old: 0 };
    for (let at = 0; at < data.length; at += 4) {
      const [r, g, b] = [data[at]!, data[at + 1]!, data[at + 2]!];
      if (b - r > 60 && b - g > 30 && g > r) ink.solid += 1;
      if (Math.abs(r - oldColor.r) + Math.abs(g - oldColor.g) + Math.abs(b - oldColor.b) < 40) ink.old += 1;
    }
    return ink;
  }, { source: `data:image/png;base64,${png.toString("base64")}`, oldColor: OLD_PICTURE_COLOR });
}

async function exportFigure(solids: number, picture: "older" | "none", outputPath: (name: string) => string) {
  const title = `密な図 ${solids} ${picture}`;
  const session = await openForParity(graph3DMaterial(title, denseGraph3DSpec(solids), picture), "intro");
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

    const spec = await page.evaluate(async (name) => {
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
      spec,
      timings,
    };
  } finally {
    await session.close();
  }
}

for (const picture of ["older", "none"] as const) {
  test(`a 3D figure past the drawing budget is printed as it is now (${picture} picture stored)`, async ({}, testInfo) => {
    const result = await exportFigure(8, picture, (name) => testInfo.outputPath(name));

    for (const ink of [result.preview, result.pdf]) {
      expect.soft(ink.old, "nothing of the older picture").toBe(0);
      expect.soft(ink.solid, "the solids are drawn").toBeGreaterThan(700);
    }
    expect.soft(Math.abs(result.pdf.solid / result.preview.solid - 1), "the PDF shows what the preview does").toBeLessThan(0.15);
    expect.soft(result.notice, "nothing to report").toEqual([]);
    expect.soft(result.spec?.objects.map((solid) => "resolution" in solid && solid.resolution), "the material keeps its settings")
      .toEqual(Array.from({ length: 8 }, () => 128));
  });
}

test("a 3D figure that cannot be drawn is reported outside the paper, before and after saving", async ({}, testInfo) => {
  for (const [picture, printed] of [["older", "前に保存した絵"], ["none", "空欄"]] as const) {
    const result = await exportFigure(60, picture, (name) => testInfo.outputPath(`${picture}-${name}`));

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

    const figure = (await page.locator('.editor-canvas [data-overlay-shape-id="figure"]').first().boundingBox())!;
    // The text lies over the figure, so it is picked as any figure under text is: with the modifier held.
    const modifier = process.platform === "darwin" ? "Meta" : "Control";
    await page.keyboard.down(modifier);
    await page.mouse.click(figure.x + figure.width / 2, figure.y + figure.height / 2);
    await page.keyboard.up(modifier);
    await expect.poll(async () => (await readPicture()).isOld, { timeout: 120_000 }).toBe(false);
    // Leave the figure, so that its live view is gone and the picture is the last one taken.
    await page.locator('.page-flow [data-sigma-doc-id="last"]').first().click();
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

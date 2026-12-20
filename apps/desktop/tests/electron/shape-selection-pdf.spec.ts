import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { _electron as electron, expect, test } from "@playwright/test";
import { getDefaultPageLayout, type OverlayShape, type SigmaDocument } from "@/features/document";
import { SHAPE_SELECTION_PRINT_PADDING_PX } from "@/lib/print-renderer";
import { openMaterial } from "./open-material";

const APP_ROOT = path.resolve(__dirname, "../..");
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100" fill="#ff0000"/><circle cx="100" cy="50" r="30" fill="#0000ff"/></svg>`;
const PT_PER_PX = 0.75;

async function readPdf(file: string) {
  const { getDocument, OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loading = getDocument({ data: Uint8Array.from(await readFile(file)), verbosity: 0 });
  try {
    const pdf = await loading.promise;
    const page = await pdf.getPage(1);
    const text = (await page.getTextContent()).items.map(item => "str" in item ? item.str : "").join("");
    const { fnArray } = await page.getOperatorList();
    const viewport = page.getViewport({ scale: 2 });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const context = canvas.getContext("2d");
    await page.render({ canvas: null, canvasContext: context as unknown as CanvasRenderingContext2D, viewport }).promise;
    // 座標は図形の左上 (余白の内側) からの CSS px。
    const pixel = (x: number, y: number) => {
      const scale = PT_PER_PX * 2;
      const at = (value: number) => Math.round((value + SHAPE_SELECTION_PRINT_PADDING_PX) * scale);
      return [...context.getImageData(at(x), at(y), 1, 1).data].slice(0, 3);
    };
    return {
      pages: pdf.numPages, text, pixel, png: canvas.toBuffer("image/png"),
      widthPx: page.view[2] / PT_PER_PX, heightPx: page.view[3] / PT_PER_PX,
      raster: fnArray.some(op => op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject),
    };
  } finally {
    await loading.destroy();
  }
}

test("exports only the selected shapes as a PDF from the card's 「…」 and the context menu", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const shapes: OverlayShape[] = [
    { id: "svg", type: "image", x: 120, y: 200, props: { assetId: "asset", w: 200, h: 100 } },
    // 本文へのアンカーを持つ図形も、本文の無い図形だけの紙に残る。
    { id: "rect", type: "geo", x: 360, y: 200, anchor: { type: "block", blockId: "p", dx: 240, dy: 60 },
      props: { w: 120, h: 80, geo: "rectangle", fill: "solid", fillColor: "#00ff00", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" } },
    { id: "label", type: "text", x: 360, y: 320, props: { w: 160, h: 30, color: "#111111", size: "m", blocks: [
      { type: "paragraph", id: "label-p", children: [{ type: "text", text: "図の説明" }, { type: "mathInline", id: "m", display: "inline", tex: "x+1" }] },
    ] } } as unknown as OverlayShape,
    { id: "tiny", type: "geo", x: 120, y: 420,
      props: { w: 16, h: 16, geo: "ellipse", fill: "solid", fillColor: "#ff00ff", color: "#ff00ff", labelColor: "#111111", dash: "solid", size: "s" } },
  ] as OverlayShape[];
  const document: SigmaDocument = {
    version: "2.0", docId: "shape-selection-pdf", metadata: { title: "図形PDF" },
    content: [{ type: "paragraph", id: "p", children: [{ type: "text", text: "本文は含めない" }] }],
    pageLayout: { ...getDefaultPageLayout(), overlay: { overlaySnapshot: { version: 1, shapes, assets: {
      asset: { id: "asset", type: "image", props: { w: 200, h: 100, name: "図.svg", mimeType: "image/svg+xml", isAnimated: false,
        fileSize: SVG.length, src: `data:image/svg+xml;base64,${Buffer.from(SVG).toString("base64")}` } },
    } } } },
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  };
  const profile = await mkdtemp(path.join(tmpdir(), "sigma-shape-pdf-"));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  const app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env });
  try {
    const page = await app.firstWindow();
    await (await app.browserWindow(page)).evaluate(win => win.setContentSize(1400, 1000));
    await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
    const fileId = await page.evaluate(async doc => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const { file } = await window.desktopAPI!.storage.createFileFromDocument({ document: doc });
      await window.desktopAPI!.storage.saveWorkspace({ openFileIds: [file.fileId], activeFileId: file.fileId });
      return file.fileId;
    }, document);
    await openMaterial(page, fileId);
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    const shape = (id: string) => page.locator(`.page-stack .overlay-shape[data-overlay-shape-id="${id}"]`).first();
    await expect(shape("svg")).toBeVisible();
    const saved = () => page.evaluate(id => window.desktopAPI!.storage.loadDocument(id), fileId);
    const center = async (id: string) => {
      const box = (await shape(id).boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const exportTo = async (name: string, start: () => Promise<void>) => {
      const output = testInfo.outputPath(name);
      await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
      await start();
      const done = page.getByRole("dialog", { name: "PDFを保存しました" });
      await expect(done).toBeVisible({ timeout: 60_000 });
      await done.getByRole("button", { name: "閉じる" }).click();
      // 画面外の紙面は残さない。
      await expect(page.locator(".paged-surface")).toHaveCount(0);
      const pdf = await readPdf(output);
      await testInfo.attach(name, { body: pdf.png, contentType: "image/png" });
      return pdf;
    };

    const svgCenter = await center("svg");
    await page.mouse.click(svgCenter.x, svgCenter.y, { button: "right" });
    await expect(page.getByRole("menuitem", { name: "PDFを書き出す", exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("context-menu.png") });
    const svgPdf = await exportTo("svg.pdf", () => page.getByRole("menuitem", { name: "PDFを書き出す", exact: true }).click());
    expect(svgPdf.pages).toBe(1);
    expect(svgPdf.raster).toBe(false);
    expect(svgPdf.widthPx).toBeCloseTo(220, 0);
    expect(svgPdf.heightPx).toBeCloseTo(120, 0);
    expect(svgPdf.pixel(10, 10)).toEqual([255, 0, 0]);
    expect(svgPdf.pixel(100, 50)).toEqual([0, 0, 255]);
    expect(svgPdf.text).toBe("");

    const tinyCenter = await center("tiny");
    await page.mouse.click(tinyCenter.x, tinyCenter.y, { button: "right" });
    const tinyPdf = await exportTo("tiny.pdf", () => page.getByRole("menuitem", { name: "PDFを書き出す", exact: true }).click());
    expect(tinyPdf.pages).toBe(1);
    expect(tinyPdf.heightPx).toBeLessThan(50);
    expect(tinyPdf.pixel(8, 8)).toEqual([255, 0, 255]);

    const before = await saved();
    await page.mouse.click(svgCenter.x, svgCenter.y);
    await page.keyboard.down("Shift");
    for (const id of ["rect", "label"]) {
      const point = await center(id);
      await page.mouse.click(point.x, point.y);
    }
    await page.keyboard.up("Shift");
    const card = page.locator(".selection-action-popover--card");
    await expect(card).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("card.png") });
    // 紙の上の位置は、画面の図形どうしの位置関係と同じ。四角の上端と画像の左端が紙の原点になる。
    const svgBox = (await shape("svg").boundingBox())!;
    const rectBox = (await shape("rect").boundingBox())!;
    const zoom = svgBox.width / 200;
    const origin = { x: svgBox.x, y: Math.min(svgBox.y, rectBox.y) };
    const onPaper = (box: typeof svgBox, dx: number, dy: number): [number, number] => [(box.x - origin.x) / zoom + dx, (box.y - origin.y) / zoom + dy];
    const groupPdf = await exportTo("group.pdf", async () => {
      // カードの「…」は、右クリックと同じ図形のメニューを開く。
      await card.getByRole("button", { name: "その他", exact: true }).click();
      await page.getByRole("menuitem", { name: "PDFを書き出す", exact: true }).click();
    });
    expect(groupPdf.pages).toBe(1);
    expect(groupPdf.text).toContain("図の説明");
    expect(groupPdf.text).not.toContain("本文は含めない");
    expect(groupPdf.pixel(...onPaper(svgBox, 10, 50))).toEqual([255, 0, 0]);
    expect(groupPdf.pixel(...onPaper(rectBox, 60, 40))).toEqual([0, 255, 0]);
    expect((await saved())!.pageLayout!.overlay).toEqual(before!.pageLayout!.overlay);
  } finally {
    await app.close();
    await rm(profile, { recursive: true, force: true });
  }
});

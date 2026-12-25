import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";
import { getDefaultPageLayout, type OverlayShape, type SigmaDocument } from "@/features/document";
import { exportFile } from "./export-file";
import { openMaterial } from "./open-material";
import { inspectPdf, type PageImage } from "./pdf-parity-metrics";

const root = path.resolve(__dirname, "../..");

async function tool(page: Page, name: string) {
  await page.getByRole("button", { name: name === "四角形" ? "図形" : "線", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name, exact: true }).click();
  await expect(page.locator(".overlay-canvas-editor.inserting").first()).toBeVisible();
}

async function drag(page: Page, x: number, y: number, dx: number, dy: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 12 });
  await page.mouse.up();
}

async function drawPair(page: Page, whiteboard: boolean) {
  await tool(page, "四角形");
  const area = (await page.locator(whiteboard ? ".whiteboard-page-canvas" : ".overlay-canvas-editor.inserting").first().boundingBox())!;
  // On a whiteboard the panel for the next shape lies over the left 250 px while a tool is held.
  const x = area.x + (whiteboard ? 300 : Math.min(150, area.width / 6));
  const y = area.y + 180;
  await drag(page, x, y, 110, 80);
  const boxes = page.locator(".overlay-shape-geo");
  await expect(boxes).toHaveCount(1);
  await tool(page, "四角形");
  await drag(page, x + 330, y, 110, 80);
  await expect(boxes).toHaveCount(2);
  await tool(page, whiteboard ? "矢印" : "線");
  await page.mouse.move(x + 112, y + 43);
  await expect(page.locator(".overlay-connection-guide .active")).toHaveCount(1);
  await page.mouse.down();
  await page.mouse.move(x + 327, y + 38, { steps: 12 });
  await expect(page.locator(".overlay-connection-guide .active")).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath("01-connect.png"), scale: "css" });
  await page.mouse.up();
  await expect(page.locator(".overlay-connection-guide")).toHaveCount(0);
  await expect(page.locator(whiteboard ? ".overlay-shape-arrow" : ".overlay-shape-line")).toHaveCount(1);
  return { x, y };
}

/** The shaft is trimmed for the arrowhead. Project its actual painted line to the two facing edges. */
async function miss(page: Page): Promise<number> {
  return page.evaluate(() => {
    const [left, right] = [...document.querySelectorAll(".overlay-shape-geo")].map(el => el.getBoundingClientRect());
    const path = document.querySelector<SVGGeometryElement>(".overlay-shape-arrow svg > line, .overlay-shape-line svg > polyline");
    if (!path || !left || !right) return Infinity;
    const matrix = path.getScreenCTM()!;
    const a = path.getPointAtLength(0).matrixTransform(matrix);
    const b = path.getPointAtLength(path.getTotalLength()).matrixTransform(matrix);
    const atX = (x: number) => a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x);
    return Math.max(Math.abs(atX(left.right) - (left.top + left.height / 2)),
      Math.abs(atX(right.left) - (right.top + right.height / 2)),
      Math.abs(a.x - left.right), Math.max(0, Math.abs(b.x - right.left) - 15));
  });
}

function expectDiagonal({ width, height, rgba }: PageImage) {
  // The origin follows the dotted grid. Measure the two inked vertical edges facing the gap
  // instead of assuming symmetric crop margins or a particular print scale.
  const ink = (x: number, y: number) => rgba[4 * (y * width + x)] < 160;
  const edges = [];
  for (let x = 0; x < width; x++) {
    const ys = [];
    for (let y = 0; y < height; y++) if (ink(x, y)) ys.push(y);
    if (ys.length > height / 6) edges.push({ x, y: (ys[0] + ys[ys.length - 1]) / 2 });
  }
  const left = edges.filter(({ x }) => x < width / 2).at(-1)!;
  const right = edges.find(({ x }) => x > width / 2)!;
  expect(right.y - left.y).toBeGreaterThan(height / 3);
  const crosses = (x: number, y: number) =>
    [-2, -1, 0, 1, 2].some(dy => ink(Math.round(x), Math.round(y) + dy));
  for (const t of [0.25, 0.5, 0.75]) {
    const x = left.x + (right.x - left.x) * t;
    expect(crosses(x, left.y + (right.y - left.y) * t)).toBe(true);
    expect(crosses(x, left.y)).toBe(false);
  }
}

for (const whiteboard of [true, false]) {
  test(whiteboard ? "whiteboard connector follows during drag, undo, restart and PDF/TeX export" : "page line follows a box", async ({}, info) => {
    const profile = mkdtempSync(path.join(tmpdir(), "sigma-connectors-"));
    mkdirSync(path.join(profile, "data"));
    writeFileSync(path.join(profile, "data/settings.json"), JSON.stringify({ uiLocale: "ja" }));
    const launch = () => electron.launch({
      args: [root], cwd: root, env: { ...process.env, SIGMA_STUDIO_USER_DATA_DIR: profile } as Record<string, string>,
    });
    let app = await launch();
    try {
      let page = await app.firstWindow();
      await (await app.browserWindow(page)).evaluate(win => win.setContentSize(1400, 950));
      await expect(page.locator(".page-flow .ProseMirror").first()).toBeVisible({ timeout: 60_000 });
      const doc: SigmaDocument = {
        version: "2.0", docId: "connectors", metadata: { title: "図形と矢印" },
        content: whiteboard ? [] : [{ type: "paragraph", id: "p1", children: [] }],
        pageLayout: getDefaultPageLayout(whiteboard ? "whiteboard" : "A4"),
        outputProfiles: { student: {}, teacher: {}, answerBook: {} },
      };
      const id = await page.evaluate(async document => {
        localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
        return (await window.desktopAPI!.storage.createFileFromDocument({ document })).file.fileId;
      }, doc);
      await openMaterial(page, id);
      await expect(page.locator(".startup-splash")).toBeHidden();
      const disk = (): OverlayShape[] => JSON.parse(readFileSync(path.join(profile, "data/documents", id + ".sigmadoc.json"), "utf8"))
        .pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
      const { x, y } = await drawPair(page, whiteboard);
      await expect.poll(() => miss(page)).toBeLessThan(2);
      await expect.poll(() => disk().length).toBe(3);
      const [left, right, connector] = disk();
      expect(connector.props).toMatchObject({
        startConnection: { shapeId: left.id, rx: expect.closeTo(1, 6), ry: expect.closeTo(0.5, 6) },
        endConnection: { shapeId: right.id, rx: expect.closeTo(0, 6), ry: expect.closeTo(0.5, 6) },
      });
      await page.screenshot({ path: info.outputPath("02-before.png"), scale: "css" });
      await page.mouse.move(x + 403, y + 30);
      await page.mouse.down();
      await page.mouse.move(x + 403, y + 160, { steps: 14 });
      await expect.poll(() => miss(page)).toBeLessThan(2);
      await page.screenshot({ path: info.outputPath("03-moving.png"), scale: "css" });
      await page.mouse.up();
      await expect.poll(() => disk()[1]?.y).toBeGreaterThan(right.y + 60);
      const [, moved, updated] = disk();
      const end = updated.type === "arrow" ? updated.props.end : updated.type === "line" ? updated.props.points[1] : null;
      expect(updated.y + end!.y).toBeCloseTo(moved.y + (connector.y - right.y), 3);
      await expect.poll(() => miss(page)).toBeLessThan(2);
      await page.screenshot({ path: info.outputPath("04-after.png"), scale: "css" });
      if (!whiteboard) return;
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => disk()[1]?.y).toBe(right.y);
      await expect.poll(() => miss(page)).toBeLessThan(2);
      await page.keyboard.press("ControlOrMeta+Shift+z");
      await expect.poll(() => disk()[1]?.y).toBe(moved.y);

      // Pull the tip free and reattach it before restarting. The other end must stay attached.
      const shaft = (await page.locator(".overlay-shape-arrow svg > line").boundingBox())!;
      await page.mouse.click(shaft.x + shaft.width / 2, shaft.y + shaft.height / 2);
      const handle = page.locator(".overlay-arrow-point-handle.end");
      await expect(handle).toBeVisible();
      const tip = (await handle.boundingBox())!;
      const tx = tip.x + tip.width / 2;
      const ty = tip.y + tip.height / 2;
      const ready = () => handle.evaluate(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return document.elementFromPoint(x + width / 2, y + height / 2) === el;
      });
      await expect.poll(ready).toBe(true);
      await drag(page, tx, ty, -65, 70);
      const arrow = () => disk().find(shape => shape.type === "arrow")!;
      await expect.poll(() => arrow().props.endConnection).toBeUndefined();
      expect(arrow().props.startConnection?.shapeId).toBe(left.id);
      await expect.poll(ready).toBe(true);
      const free = (await handle.boundingBox())!;
      const fx = free.x + free.width / 2;
      const fy = free.y + free.height / 2;
      await drag(page, fx, fy, tx - fx, ty - fy);
      await expect.poll(() => arrow().props.endConnection?.shapeId).toBe(right.id);
      await expect.poll(() => miss(page)).toBeLessThan(2);
      await app.close();
      app = await launch();
      page = await app.firstWindow();
      await expect(page.locator(".whiteboard-page-canvas")).toBeVisible({ timeout: 60_000 });
      await expect.poll(() => miss(page)).toBeLessThan(2);
      await expect(page.locator(".startup-splash")).toBeHidden();
      await page.screenshot({ path: info.outputPath("05-reopened.png"), scale: "css" });
      const pdf = info.outputPath("drawing.pdf");
      await exportFile(app, page, "PDF", pdf);
      const printed = await inspectPdf(readFileSync(pdf));
      expect(printed.pageCount).toBe(1);
      writeFileSync(info.outputPath("06-pdf.png"), printed.pages[0].image!.png);
      expectDiagonal(printed.pages[0].image!);
      const tex = info.outputPath("drawing.zip");
      await exportFile(app, page, "TeX", tex);
      const zip = await JSZip.loadAsync(readFileSync(tex));
      for (const name of ["artwork.pdf", "reference.pdf"]) {
        const result = await inspectPdf(await zip.file(name)!.async("uint8array"));
        expectDiagonal(result.pages[0].image!);
      }

      const final = arrow();
      const target = (await page.locator(".overlay-shape-geo").last().boundingBox())!;
      await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
      await page.keyboard.press("Backspace");
      await expect.poll(() => disk().length).toBe(2);
      expect(arrow()).toEqual({ ...final, props: { ...final.props, endConnection: undefined } });
    } finally {
      await app.close();
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
}

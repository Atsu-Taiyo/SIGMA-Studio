import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page, type TestInfo } from "@playwright/test";
import type { Graph3DSpec, OverlayGraph3DShape, SigmaDocument } from "@/features/document";
import { denseGraph3DSpec, graph3DMaterial } from "./pdf-dense-graph3d.fixture";
import { readInk } from "./pdf-dense-graph3d.ink";
import { inspectPdf } from "./pdf-parity-metrics";
import { openForParity, openPreviewAndExportTwice } from "./pdf-parity-session";
import { handleSessionPrompts } from "./session-prompts";

/**
 * A 3D figure is kept with a picture of it, which may be the only good one: selecting any figure used to
 * take the pictures of all of them again, for good, and of a figure that cannot be drawn took an empty one.
 */

const APP_ROOT = path.resolve(__dirname, "../..");
const TITLE = "絵のある図";
const OLDER = "v2:fnv1a32:00000000";
/** Longer than a picture takes to be taken, encoded and saved once its figure is drawn. */
const SETTLED_MS = 3_000;

test.use({ trace: "off", screenshot: "off" });
test.beforeEach(() => {
  test.setTimeout(300_000);
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Build Electron first");
  test.skip(!process.env.SIGMA_STUDIO_E2E_BASE_URL && !existsSync(path.join(APP_ROOT, "out/index.html")), "Build the renderer first");
});

const solid = (inequality: string): Graph3DSpec => {
  const spec = denseGraph3DSpec(1);
  return { ...spec, objects: spec.objects.map((object) => ({ ...object, inequalities: [inequality], resolution: 44 }) as typeof object) };
};
const ORDINARY = solid("x^2+y^2+z^2 <= 1");
const UNCOMPUTABLE = solid("x^2+sin( <= 1");
const NO_SOLUTION = solid("x^2+y^2+z^2 <= -1");

/** On the page its `t` runs from -1 to 1 and back. */
const moving = (spec: Graph3DSpec, value: number): Graph3DSpec => ({
  ...spec,
  parameters: [{ id: "t", name: "t", value, min: -1, max: 1, animation: { durationMs: 1_000, loop: "pingPong", playOnPage: true } }],
});
/** Cannot be computed until half way. */
const GROWS = moving({
  ...ORDINARY,
  objects: ORDINARY.objects.map((object) => object.kind === "boundedSolid"
    ? { ...object, bounds: { ...object.bounds, x: { min: "-sqrt(t)", max: "sqrt(t)" } } } : object),
}, 0.75);
/** Holds nowhere but at the very value it was authored with. */
const FLASHES = moving(solid("x^2+y^2+z^2 <= 1-1000000*(t-0.4321)^2"), 0.4321);

/** The figures two abreast, each with a picture of one flat colour that no drawing of it uses. */
function pictured(figures: Record<string, { spec: Graph3DSpec; picture: "undated" | "older" }>): SigmaDocument {
  const material = graph3DMaterial(TITLE, ORDINARY, "older");
  const overlay = material.pageLayout!.overlay!.overlaySnapshot!;
  const { older_picture: picture } = overlay.assets;
  overlay.assets = {};
  overlay.shapes = Object.entries(figures).map(([id, { spec, picture: age }], index): OverlayGraph3DShape => {
    overlay.assets[`picture_${id}`] = { ...picture!, id: `picture_${id}` };
    return {
      id, type: "graph3dShape", x: 0, y: 0,
      anchor: { type: "block", blockId: "intro", dx: 40 + (index % 2) * 300, dy: 60 + Math.floor(index / 2) * 150 },
      props: { w: 160, h: 120, spec, previewAssetId: `picture_${id}`, ...(age === "older" ? { previewSourceHash: OLDER } : {}) },
    };
  });
  return material;
}

async function open(material: SigmaDocument) {
  const session = await openForParity(material, "intro");
  await handleSessionPrompts(session.page);
  return session;
}

/**
 * Before input sent to the page as it is. A minute after its start the app puts up an invitation once ten
 * seconds pass without input, and the invitation would take the click or the key instead.
 */
async function claimInput(page: Page): Promise<void> {
  await page.keyboard.press("Shift");
  await expect(page.locator("[data-modal-backdrop]")).toHaveCount(0);
}

/** Where to click: the window is as small as the screen it runs on, and a click outside it is lost. */
async function boxInView(page: Page, target: Locator) {
  await claimInput(page);
  await target.scrollIntoViewIfNeeded();
  return (await target.boundingBox())!;
}

async function press(page: Page, shortcut: string): Promise<void> {
  await claimInput(page);
  await page.keyboard.press(shortcut);
}

/** Each figure of the saved file, with its picture. */
const readSaved = (page: Page) => page.evaluate(async (title) => {
  const { storage } = window.desktopAPI!;
  const file = (await storage.listFiles()).find((candidate) => candidate.title === title)!;
  const { shapes, assets } = (await storage.loadDocument(file.fileId))!.pageLayout!.overlay!.overlaySnapshot!;
  return Object.fromEntries(shapes.flatMap((shape) => {
    if (shape.type !== "graph3dShape") return [];
    const { w, h, spec, previewAssetId, previewSourceHash } = shape.props;
    const picture = assets[previewAssetId ?? ""]?.props;
    return [[shape.id, {
      box: { w: Math.round(w), h: Math.round(h) }, grid: spec.view.showGrid, hash: previewSourceHash ?? null,
      w: picture?.w, h: picture?.h, src: picture?.src, moves: picture?.isAnimated,
    }]];
  }));
}, TITLE);

const figureOf = (page: Page, id: string) => page.locator(`.editor-canvas [data-overlay-shape-id="${id}"]`).first();
const selection = (page: Page) => page.locator(".overlay-selection-box .overlay-resize-handle").first();

/** The text lies over the figure, so it is picked as any figure under text is: with the modifier held. */
async function selectFigure(page: Page, id: string): Promise<void> {
  const box = await boxInView(page, figureOf(page, id));
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  await page.keyboard.down(modifier);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.up(modifier);
  await expect(selection(page)).toBeVisible({ timeout: 120_000 });
}

/** Drags the right edge of the selected figure, from 160 wide to 258. */
async function widen(page: Page, id: string, { rest = false } = {}): Promise<void> {
  const before = (await readSaved(page))[id]!.box.w;
  const handle = await boxInView(page, page.locator(".overlay-selection-box .overlay-resize-handle.e").first());
  const [x, y] = [handle.x + handle.width / 2, handle.y + handle.height / 2];
  const zoom = (await figureOf(page, id).boundingBox())!.width / before;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 50 * zoom, y, { steps: 5 });
  if (rest) await page.waitForTimeout(SETTLED_MS);
  await page.mouse.move(x + 98 * zoom, y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await readSaved(page))[id]!.box.w).toBeGreaterThan(before + 60);
}

/** All of the stored picture is shown, in the proportions it has, inside the figure's box. */
async function expectWholePicture(page: Page, id: string): Promise<void> {
  const { w, h } = (await readSaved(page))[id]!;
  const box = (await figureOf(page, id).boundingBox())!;
  const picture = (await figureOf(page, id).locator("img").boundingBox())!;
  expect(picture.width / picture.height).toBeCloseTo(w! / h!, 1);
  expect(picture.width).toBeLessThanOrEqual(box.width);
  expect(picture.height).toBeLessThanOrEqual(box.height);
}

/** The page as the PDF has it. */
async function exportPage(app: ElectronApplication, page: Page, testInfo: TestInfo) {
  const output = testInfo.outputPath("page.pdf");
  await openPreviewAndExportTwice(app, page, output, testInfo.outputPath("page-again.pdf"));
  const image = (await inspectPdf(readFileSync(output))).pages[0]!.image!;
  writeFileSync(testInfo.outputPath("page.png"), image.png);
  return image;
}

async function returnToText(page: Page): Promise<void> {
  const last = await boxInView(page, page.locator('.page-flow [data-sigma-doc-id="last"]').first());
  await page.mouse.click(last.x + 20, last.y + last.height / 2);
  await expect(selection(page)).toHaveCount(0);
  await expect(page.locator(".editor-canvas canvas.graph3d-preview-canvas")).toHaveCount(0);
  await page.waitForTimeout(SETTLED_MS);
}

async function reopen(page: Page): Promise<void> {
  await page.reload();
  await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  await expect(page.locator('.page-flow [data-sigma-doc-id="last"]').first()).toBeVisible({ timeout: 60_000 });
}

test("selecting a figure changes no picture that may be the right one, nor one that could not be drawn better", async ({}, testInfo) => {
  const kept = {
    undated_ordinary: { spec: ORDINARY, picture: "undated" },
    undated_uncomputable: { spec: UNCOMPUTABLE, picture: "undated" },
    undated_no_solution: { spec: NO_SOLUTION, picture: "undated" },
    older_uncomputable: { spec: UNCOMPUTABLE, picture: "older" },
    older_no_solution: { spec: NO_SOLUTION, picture: "older" },
  } as const;
  const session = await open(pictured({ ...kept, older_ordinary: { spec: ORDINARY, picture: "older" } }));
  try {
    const { page } = session;
    const original = await readSaved(page);
    const flatColour = original.undated_ordinary!.src!;
    const keptPictures = async () => {
      const { older_ordinary: replaced, ...rest } = await readSaved(page);
      return { rest, replaced: replaced! };
    };
    const { rest: originalKept } = await keptPictures();

    await selectFigure(page, "undated_ordinary");
    // The one that is known to be of an earlier figure, and can be drawn: pictures have been taken by then.
    await expect.poll(async () => (await keptPictures()).replaced.hash, { timeout: 120_000 }).not.toBe(OLDER);
    await page.waitForTimeout(SETTLED_MS);
    await page.screenshot({ path: testInfo.outputPath("selected.png") });
    expect((await keptPictures()).rest).toEqual(originalKept);
    expect((await keptPictures()).replaced.w).toBeGreaterThan(400);

    for (const id of ["undated_uncomputable", "undated_no_solution", "older_uncomputable"]) {
      await returnToText(page);
      await selectFigure(page, id);
      await page.waitForTimeout(SETTLED_MS);
    }
    await returnToText(page);
    const left = await keptPictures();
    expect(left.rest).toEqual(originalKept);

    // The replaced picture is one step to undo, and stays as it was: it is not taken again at once.
    await selectFigure(page, "older_ordinary");
    await press(page, "ControlOrMeta+z");
    await expect.poll(async () => (await keptPictures()).replaced.hash).toBe(OLDER);
    await page.waitForTimeout(SETTLED_MS);
    expect(await readSaved(page)).toEqual(original);
    await press(page, "ControlOrMeta+Shift+z");
    await expect.poll(async () => (await keptPictures()).replaced).toEqual(left.replaced);

    await returnToText(page);
    await reopen(page);
    await page.screenshot({ path: testInfo.outputPath("reopened.png") });
    expect(await readSaved(page)).toEqual({ ...original, older_ordinary: left.replaced });
    for (const id of Object.keys(kept)) await expect(figureOf(page, id).locator("img")).toHaveAttribute("src", flatColour);
    await expect(figureOf(page, "older_ordinary").locator("img")).toHaveAttribute("src", left.replaced.src!);
  } finally {
    await session.close();
  }
});

test("selecting or widening a figure too detailed to draw leaves its picture, and the app, as they are", async () => {
  const dense = denseGraph3DSpec(60);
  const session = await open(pictured({ undated: { spec: dense, picture: "undated" }, older: { spec: dense, picture: "older" } }));
  try {
    const { page } = session;
    const original = await readSaved(page);
    await selectFigure(page, "undated");
    await page.waitForTimeout(SETTLED_MS);
    await returnToText(page);
    await reopen(page);
    expect(await readSaved(page)).toEqual(original);

    await selectFigure(page, "undated");
    await widen(page, "undated");
    await returnToText(page);
    await reopen(page);
    const { undated, older } = await readSaved(page);
    expect(older).toEqual(original.older);
    expect(undated!.src).toBe(original.undated!.src);
    expect(undated!.box.w).toBeGreaterThan(220);
    await expectWholePicture(page, "undated");
  } finally {
    await session.close();
  }
});

test("changing a figure takes its picture again, and one undo brings back both", async ({}, testInfo) => {
  const session = await open(pictured({ figure: { spec: ORDINARY, picture: "undated" } }));
  try {
    const { page } = session;
    const original = await readSaved(page);
    await selectFigure(page, "figure");
    await figureOf(page, "figure").dblclick();
    const panel = page.getByRole("dialog", { name: "3D教材の設定" });
    await expect(panel).toBeVisible();
    await page.waitForTimeout(SETTLED_MS);
    expect(await readSaved(page), "opening the settings changes nothing").toEqual(original);

    await panel.getByRole("checkbox", { name: "グリッド", exact: true }).click();
    await expect.poll(async () => (await readSaved(page)).figure, { timeout: 120_000 }).toMatchObject({
      grid: !original.figure!.grid, hash: expect.stringMatching(/^v2:/), w: expect.any(Number),
    });
    await page.waitForTimeout(SETTLED_MS);
    await page.screenshot({ path: testInfo.outputPath("changed.png") });
    const changed = await readSaved(page);
    expect(changed.figure!.w).toBeGreaterThan(400);

    await panel.getByRole("button", { name: "閉じる" }).click();
    await returnToText(page);
    expect(await readSaved(page), "leaving the figure takes no other picture of it").toEqual(changed);

    await press(page, "ControlOrMeta+z");
    await expect.poll(async () => (await readSaved(page)).figure!.grid).toBe(original.figure!.grid);
    await page.waitForTimeout(SETTLED_MS);
    expect(await readSaved(page)).toEqual(original);
  } finally {
    await session.close();
  }
});

test("an older picture an undo brought back from the text stays, whichever figure is selected next", async () => {
  const session = await open(pictured({
    undated: { spec: ORDINARY, picture: "undated" },
    older: { spec: ORDINARY, picture: "older" },
  }));
  try {
    const { page } = session;
    const original = await readSaved(page);
    await selectFigure(page, "undated");
    await expect.poll(async () => (await readSaved(page)).older!.hash, { timeout: 120_000 }).not.toBe(OLDER);
    await returnToText(page);
    const replaced = await readSaved(page);

    // The canvas that replaced the picture is gone by now, and every selection opens another.
    await press(page, "ControlOrMeta+z");
    await expect.poll(() => readSaved(page)).toEqual(original);
    for (const id of ["undated", "older"]) {
      await selectFigure(page, id);
      await page.waitForTimeout(SETTLED_MS);
      await returnToText(page);
      expect(await readSaved(page), `after selecting ${id}`).toEqual(original);
    }
    await press(page, "ControlOrMeta+Shift+z");
    await expect.poll(() => readSaved(page)).toEqual(replaced);
  } finally {
    await session.close();
  }
});

test("a moving figure that starts with nothing to see is still there on paper", async ({}, testInfo) => {
  const session = await open(pictured({
    grows: { spec: GROWS, picture: "older" },
    flashes: { spec: FLASHES, picture: "older" },
  }));
  try {
    const { app, page } = session;
    await selectFigure(page, "grows");
    for (const id of ["grows", "flashes"]) {
      await expect.poll(async () => (await readSaved(page))[id]!.hash, { timeout: 120_000 }).not.toBe(OLDER);
    }
    await returnToText(page);

    const { png, width } = await exportPage(app, page, testInfo);
    // The two stand 300 of the page's 794 px apart.
    expect((await readInk(page, png)).width / width).toBeGreaterThan(0.38);
    const { grows, flashes } = await readSaved(page);
    expect({ grows: grows!.moves, flashes: flashes!.moves }).toEqual({ grows: true, flashes: false });
  } finally {
    await session.close();
  }
});

test("a figure given another shape of box gets a picture for it, or shows all of the one it has", async ({}, testInfo) => {
  const session = await open(pictured({
    undated: { spec: ORDINARY, picture: "undated" },
    uncomputable: { spec: UNCOMPUTABLE, picture: "undated" },
    current: { spec: ORDINARY, picture: "older" },
  }));
  try {
    const { app, page } = session;
    const original = await readSaved(page);
    const proportions = async (id: string) => {
      const { box, w, h } = (await readSaved(page))[id]!;
      return { box: box.w / box.h, picture: w! / h! };
    };

    await selectFigure(page, "undated");
    await expect.poll(async () => (await readSaved(page)).current!.hash, { timeout: 120_000 }).not.toBe(OLDER);
    const selected = await readSaved(page);
    await widen(page, "undated");
    await expect.poll(async () => (await readSaved(page)).undated!.src, { timeout: 60_000 }).not.toBe(original.undated!.src);
    await page.waitForTimeout(SETTLED_MS);
    await page.screenshot({ path: testInfo.outputPath("widened.png") });
    const widened = await readSaved(page);
    expect(widened.undated!.box.w).toBeGreaterThan(220);
    expect(Math.abs((await proportions("undated")).picture / (await proportions("undated")).box - 1)).toBeLessThan(0.03);

    // The box and its picture are one step, for as long as the author likes to go back and forth.
    await press(page, "ControlOrMeta+z");
    await expect.poll(() => readSaved(page)).toEqual(selected);
    await page.waitForTimeout(SETTLED_MS);
    expect(await readSaved(page)).toEqual(selected);
    await press(page, "ControlOrMeta+Shift+z");
    await expect.poll(() => readSaved(page)).toEqual(widened);

    // A drag that rests on its way has the picture taken, and then needs yet another.
    await returnToText(page);
    await selectFigure(page, "current");
    await widen(page, "current", { rest: true });
    await page.waitForTimeout(SETTLED_MS);
    expect((await readSaved(page)).current!.src).not.toBe(selected.current!.src);
    expect(Math.abs((await proportions("current")).picture / (await proportions("current")).box - 1)).toBeLessThan(0.03);

    await returnToText(page);
    await selectFigure(page, "uncomputable");
    await widen(page, "uncomputable");
    await page.waitForTimeout(SETTLED_MS);
    await returnToText(page);
    await page.screenshot({ path: testInfo.outputPath("returned.png") });
    const { uncomputable } = await readSaved(page);
    expect(uncomputable!.box.w).toBeGreaterThan(220);
    expect(uncomputable!.src).toBe(original.uncomputable!.src);
    await expectWholePicture(page, "uncomputable");

    const { png, width } = await exportPage(app, page, testInfo);
    // 160 x 120 of the page's 794 px, less what its labels cover. Filling the box it would be 258 wide.
    const share = (await readInk(page, png)).old / (160 * 120 * (width / 794) ** 2);
    expect(share, "the picture is on paper").toBeGreaterThan(0.6);
    expect(share, "and no wider than it was").toBeLessThan(1.1);
  } finally {
    await session.close();
  }
});

test("a right click that comes before its figure is selected opens a menu that stays", async () => {
  const session = await open(pictured({ figure: { spec: ORDINARY, picture: "older" } }));
  try {
    const { page } = session;
    // The click on the figure opens the drawing canvas, which selects the figure in a later task. A right
    // click made while the app was busy arrives in between, so it is sent as soon as the canvas is there.
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const canvas = document.querySelector(".overlay-canvas-bleed-surface:not(.background)");
        const figure = canvas?.querySelector('[data-overlay-shape-id="figure"]')?.getBoundingClientRect();
        if (!canvas || !figure) return;
        observer.disconnect();
        document.documentElement.dataset.selectedFirst = String(document.querySelector(".overlay-selection-box") !== null);
        canvas.dispatchEvent(new MouseEvent("contextmenu", {
          bubbles: true, cancelable: true, button: 2, clientX: figure.x + figure.width / 2, clientY: figure.y + figure.height / 2,
        }));
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    await selectFigure(page, "figure");
    await page.waitForTimeout(SETTLED_MS);
    expect(await page.evaluate(() => document.documentElement.dataset.selectedFirst)).toBe("false");
    await expect(page.getByRole("menuitem", { name: "PDFを書き出し", exact: true })).toBeVisible();
  } finally {
    await session.close();
  }
});

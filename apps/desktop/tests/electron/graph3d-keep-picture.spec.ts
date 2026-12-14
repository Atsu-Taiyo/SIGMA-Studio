import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page, type TestInfo } from "@playwright/test";
import type { Graph3DSpec, OverlayGraph3DShape, SigmaDocument } from "@/features/document";
import { holdGraph3DPictures } from "./graph3d-held-pictures";
import { openMaterials } from "./open-material";
import { denseGraph3DSpec, graph3DMaterial } from "./pdf-dense-graph3d.fixture";
import { readInk } from "./pdf-dense-graph3d.ink";
import { inspectPdf } from "./pdf-parity-metrics";
import { openForParity, openPreviewAndExportTwice } from "./pdf-parity-session";
import { handleSessionPrompts } from "./session-prompts";
import { expectTextTakesKeys } from "./text-focus";

/**
 * A 3D figure is kept with a picture of it, which may be the only good one: selecting any figure used to
 * take the pictures of all of them again, for good, and of a figure that cannot be drawn took an empty one.
 * A picture is taken only of a figure that has none, and of one its author changed.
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
const readSaved = (page: Page, title = TITLE) => page.evaluate(async (title) => {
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
}, title);

/** Adds a copy of the open material to the library. Returns the files of both, the open one first. */
async function addCopy(page: Page, material: SigmaDocument, title: string): Promise<[string, string]> {
  const copy: SigmaDocument = { ...material, docId: "copy", metadata: { ...material.metadata, title } };
  return page.evaluate(async ({ document, openTitle }) => {
    const { storage } = window.desktopAPI!;
    const open = (await storage.listFiles()).find((candidate) => candidate.title === openTitle)!;
    return [open.fileId, (await storage.createFileFromDocument({ document })).file.fileId];
  }, { document: copy, openTitle: TITLE });
}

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

/** When the pointer moved and the canvas saved from here on, for a drag that turns out to be more than one undo step. */
async function logDrags(page: Page): Promise<() => Promise<string>> {
  const log = await page.evaluateHandle(() => {
    const lines: string[] = [];
    const note = (what: string) => lines.push(`${Math.round(performance.now())}ms ${what}`);
    for (const type of ["pointerdown", "pointermove", "pointerup"]) window.addEventListener(type, () => note(type), true);
    const wait = window.setTimeout;
    window.setTimeout = ((run: () => void, delay?: number, ...rest: unknown[]) => (
      wait(delay === 250 ? () => { note("save"); run(); } : run, delay, ...rest)
    )) as typeof window.setTimeout;
    return lines;
  });
  return () => log.evaluate((lines) => `The drag: ${lines.join(", ")}`);
}

/**
 * Drags the right edge of the selected figure, from 160 wide to 258. In one movement unless it is to rest on its
 * way: the canvas saves once 250 ms go by without one, and each save is an undo step.
 */
async function widen(page: Page, id: string, { rest = false } = {}): Promise<void> {
  const { box: { w: before }, src } = (await readSaved(page))[id]!;
  const handle = await boxInView(page, page.locator(".overlay-selection-box .overlay-resize-handle.e").first());
  const [x, y] = [handle.x + handle.width / 2, handle.y + handle.height / 2];
  const zoom = (await figureOf(page, id).boundingBox())!.width / before;
  await page.mouse.move(x, y);
  await page.mouse.down();
  if (rest) {
    await page.mouse.move(x + 50 * zoom, y, { steps: 5 });
    await page.waitForTimeout(SETTLED_MS);
    // To draw it stalls the drag, which on a slow machine was then two undo steps.
    await expect(figureOf(page, id).locator("img"), "the figure is not drawn before the drag ends").toHaveAttribute("src", src!);
  }
  await page.mouse.move(x + 98 * zoom, y, { steps: rest ? 5 : 1 });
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

/** Opens the settings of the selected figure. */
async function openSettings(page: Page, id: string): Promise<Locator> {
  await figureOf(page, id).dblclick();
  const panel = page.getByRole("dialog", { name: "3D教材の設定" });
  await expect(panel).toBeVisible();
  return panel;
}

/** Shows or hides the grid, as any change of how a figure looks. */
async function changeFigure(page: Page, id: string): Promise<void> {
  await selectFigure(page, id);
  await switchGrid(page, id);
}

async function switchGrid(page: Page, id: string): Promise<void> {
  const panel = await openSettings(page, id);
  await panel.getByRole("checkbox", { name: "グリッド", exact: true }).click();
  await panel.getByRole("button", { name: "閉じる" }).click();
}

async function typeInequality(page: Page, panel: Locator, tex: string): Promise<void> {
  const details = page.getByRole("dialog", { name: "立体1 の詳細設定" });
  if (!(await details.isVisible())) {
    const trigger = panel.getByRole("button", { name: "立体1 の詳細設定" });
    // Pointing at the card may open them by itself, and then they lie over the button.
    await trigger.locator("xpath=ancestor::*[contains(@class, 'graph-curve-editor')][1]").hover();
    if (!(await details.isVisible())) await trigger.click();
    await expect(details).toBeVisible();
  }
  await details.getByTestId("graph3d-inequality-1").click();
  const field = page.getByTestId("graph3d-inequality-1-field").last();
  await expect(field).toBeVisible();
  await field.evaluate((element, value) => {
    (element as HTMLElement & { value: string }).value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, tex);
  await field.press("Enter");
  await expect(field).toHaveCount(0);
}

/** Straight to the text, whatever is still being drawn. */
async function leaveForText(page: Page): Promise<void> {
  const last = await boxInView(page, page.locator('.page-flow [data-sigma-doc-id="last"]').first());
  await page.mouse.click(last.x + 20, last.y + last.height / 2);
  await expect(selection(page)).toHaveCount(0);
}

async function returnToText(page: Page): Promise<void> {
  await leaveForText(page);
  await expect(page.locator(".editor-canvas canvas.graph3d-preview-canvas")).toHaveCount(0);
  await page.waitForTimeout(SETTLED_MS);
}

/** Waits until a figure has another picture than `before`, which then is of it as it is. */
async function expectNewPicture(page: Page, id: string, before: string | undefined, title = TITLE): Promise<void> {
  await expect.poll(async () => {
    const { src, hash } = (await readSaved(page, title))[id]!;
    return src !== undefined && src !== before && /^v2:/.test(hash ?? "") && hash !== OLDER;
  }, { timeout: 120_000 }).toBe(true);
  await page.waitForTimeout(SETTLED_MS);
}

async function reopen(page: Page): Promise<void> {
  await page.reload();
  await untilStarted(page);
}

async function untilStarted(page: Page): Promise<void> {
  await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  await expect(page.locator('.page-flow [data-sigma-doc-id="last"]').first()).toBeVisible({ timeout: 60_000 });
}

test("selecting a figure changes no picture, not even one of an earlier figure, and gives one that has none its first", async ({}, testInfo) => {
  const material = pictured({
    undated_ordinary: { spec: ORDINARY, picture: "undated" },
    undated_uncomputable: { spec: UNCOMPUTABLE, picture: "undated" },
    undated_no_solution: { spec: NO_SOLUTION, picture: "undated" },
    older_ordinary: { spec: ORDINARY, picture: "older" },
    older_uncomputable: { spec: UNCOMPUTABLE, picture: "older" },
    bare: { spec: ORDINARY, picture: "undated" },
  });
  const { assets, shapes } = material.pageLayout!.overlay!.overlaySnapshot!;
  delete assets.picture_bare;
  delete (shapes.at(-1) as OverlayGraph3DShape).props.previewAssetId;
  const session = await open(material);
  try {
    const { page } = session;
    const original = await readSaved(page);
    const flatColour = original.undated_ordinary!.src!;

    await selectFigure(page, "undated_ordinary");
    // The one without a picture: pictures have been taken by then.
    await expectNewPicture(page, "bare", undefined);
    await page.screenshot({ path: testInfo.outputPath("selected.png") });
    const { bare } = await readSaved(page);
    expect(bare!.w).toBeGreaterThan(400);
    for (const id of Object.keys(original)) {
      await returnToText(page);
      await selectFigure(page, id);
      await page.waitForTimeout(SETTLED_MS);
    }
    await returnToText(page);
    expect(await readSaved(page)).toEqual({ ...original, bare });

    await reopen(page);
    await page.screenshot({ path: testInfo.outputPath("reopened.png") });
    expect(await readSaved(page)).toEqual({ ...original, bare });
    for (const id of Object.keys(original)) {
      await expect(figureOf(page, id).locator("img")).toHaveAttribute("src", id === "bare" ? bare!.src! : flatColour);
    }
    await expect(page.locator(".editor-canvas").getByText("変更前の絵")).toHaveCount(2);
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
    const panel = await openSettings(page, "figure");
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

test("an older picture an undo brought back stays, whichever figure is selected next, until its figure is typed anew", async () => {
  const material = pictured({
    undated: { spec: ORDINARY, picture: "undated" },
    older: { spec: ORDINARY, picture: "older" },
  });
  const session = await open(material);
  try {
    const { page } = session;
    const original = await readSaved(page);
    await changeFigure(page, "older");
    await expectNewPicture(page, "older", original.older!.src);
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
    await press(page, "ControlOrMeta+z");
    await expect.poll(() => readSaved(page)).toEqual(original);

    // Through a formula that holds nowhere and back, here and in a copy of the material: both figures have the same id.
    const copyTitle = `${TITLE}のコピー`;
    const [, copy] = await addCopy(page, material, copyTitle);
    for (const title of [TITLE, copyTitle]) {
      if (title === copyTitle) {
        await openMaterials(page, [copy]);
        await untilStarted(page);
      }
      await selectFigure(page, "older");
      const panel = await openSettings(page, "older");
      await typeInequality(page, panel, "x^2+y^2+z^2 \\leqq -1");
      await page.waitForTimeout(SETTLED_MS);
      expect((await readSaved(page, title)).older!.src, "nothing of it can be seen").toBe(original.older!.src);
      await typeInequality(page, panel, "x^2+y^2+z^2 \\leqq 1");
      await expectNewPicture(page, "older", original.older!.src, title);
    }
  } finally {
    await session.close();
  }
});

test("a figure left for the text right after it was changed still gets its picture, within that change", async ({}, testInfo) => {
  const session = await open(pictured({
    still: { spec: ORDINARY, picture: "older" },
    moves: { spec: moving(ORDINARY, 0), picture: "older" },
    box: { spec: ORDINARY, picture: "undated" },
  }));
  try {
    const { page } = session;
    let before = await readSaved(page);
    for (const [id, change] of [
      ["still", () => changeFigure(page, "still")],
      ["moves", () => changeFigure(page, "moves")],
      ["box", async () => { await selectFigure(page, "box"); await widen(page, "box"); }],
    ] as const) {
      const release = await holdGraph3DPictures(page);
      await change();
      await leaveForText(page);
      await expectTextTakesKeys(page, "last");
      await page.keyboard.type("Z");
      const text = page.locator('.page-flow [data-sigma-doc-id="last"]').first();
      await expect(text).toContainText("Z");
      expect((await readSaved(page))[id]!.src, "the picture comes last").toBe(before[id]!.src);
      await release();
      await expectNewPicture(page, id, before[id]!.src);
      await expect(page.getByTestId("overlay-graph3d-unseen")).toHaveCount(0);
      const changed = await readSaved(page);
      expect(changed[id]!.w! / changed[id]!.h!).toBeCloseTo((changed[id]!.box.w - 2) / (changed[id]!.box.h - 2), 1);
      expect(changed[id]!.moves).toBe(id === "moves");
      await expect(figureOf(page, id).locator("img")).toHaveAttribute("src", changed[id]!.src!);

      await press(page, "ControlOrMeta+z");
      await expect(text).not.toContainText("Z");
      await page.waitForTimeout(SETTLED_MS);
      expect(await readSaved(page), "the picture is no part of what was typed").toEqual(changed);
      await press(page, "ControlOrMeta+z");
      await expect.poll(() => readSaved(page)).toEqual(before);
      await page.waitForTimeout(SETTLED_MS);
      expect(await readSaved(page)).toEqual(before);
      await press(page, "ControlOrMeta+Shift+z");
      await expect.poll(() => readSaved(page)).toEqual(changed);
      await expect(text).not.toContainText("Z");
      await press(page, "ControlOrMeta+Shift+z");
      await expect(text).toContainText("Z");
      expect(await readSaved(page)).toEqual(changed);
      await press(page, "ControlOrMeta+z");
      await expect(text).not.toContainText("Z");
      before = changed;
    }
    await page.screenshot({ path: testInfo.outputPath("left.png") });
  } finally {
    await session.close();
  }
});

test("a picture that comes after another figure was moved stays when the move is undone", async () => {
  const session = await open(pictured({ still: { spec: ORDINARY, picture: "older" }, other: { spec: ORDINARY, picture: "older" } }));
  try {
    const { page } = session;
    const original = await readSaved(page);
    const place = async () => Math.round((await figureOf(page, "other").boundingBox())!.x);
    const release = await holdGraph3DPictures(page);
    await changeFigure(page, "still");
    await expect.poll(async () => (await readSaved(page)).still!.grid).toBe(!original.still!.grid);
    await selectFigure(page, "other");
    const start = await place();
    await page.keyboard.press("Shift+ArrowRight");
    await release();
    await expectNewPicture(page, "still", original.still!.src);
    const moved = await place();
    expect(moved).toBeGreaterThan(start);
    const changed = await readSaved(page);

    for (const [shortcut, x, saved] of [
      ["ControlOrMeta+z", start, changed], ["ControlOrMeta+z", start, original],
      ["ControlOrMeta+Shift+z", start, changed], ["ControlOrMeta+Shift+z", moved, changed],
    ] as const) {
      await press(page, shortcut);
      await expect.poll(async () => [await place(), await readSaved(page)]).toEqual([x, saved]);
      await page.waitForTimeout(SETTLED_MS);
      expect([await place(), await readSaved(page)]).toEqual([x, saved]);
    }
  } finally {
    await session.close();
  }
});

test("two figures that had one picture each go back to it, whichever new picture comes first", async () => {
  const green = { ...ORDINARY, objects: ORDINARY.objects.map((object) => ({ ...object, style: { ...object.style, color: "#16a34a" } })) };
  const material = pictured({ a: { spec: ORDINARY, picture: "older" }, b: { spec: green, picture: "older" } });
  const overlay = material.pageLayout!.overlay!.overlaySnapshot!;
  (overlay.shapes[1] as OverlayGraph3DShape).props.previewAssetId = "picture_a";
  delete overlay.assets.picture_b;
  const session = await open(material);
  try {
    const { page } = session;
    const countImages = () => page.evaluate(async (title) => {
      const { storage } = window.desktopAPI!;
      const file = (await storage.listFiles()).find((candidate) => candidate.title === title)!;
      return Object.keys((await storage.loadDocument(file.fileId))!.pageLayout!.overlay!.overlaySnapshot!.assets).length;
    }, TITLE);
    const original = await readSaved(page);
    const release = await holdGraph3DPictures(page);
    await selectFigure(page, "b");
    for (const id of ["b", "a"]) {
      await switchGrid(page, id);
      await expect.poll(async () => (await readSaved(page))[id]!.grid).toBe(!original[id]!.grid);
      // The picture of each is taken while it can still be told from the other one's.
      await page.waitForTimeout(SETTLED_MS);
    }
    expect((await readSaved(page)).a!.src, "the pictures come last").toBe(original.a!.src);
    await release("lastFirst");
    for (const id of ["a", "b"]) await expectNewPicture(page, id, original[id]!.src);
    const changed = await readSaved(page);
    expect(changed.a!.src).not.toBe(changed.b!.src);
    await expect.poll(countImages, "nothing shows the old picture any more").toBe(2);

    for (const [shortcut, saved, images] of [
      ["ControlOrMeta+z", { a: original.a, b: changed.b }, 2], ["ControlOrMeta+z", original, 1],
      ["ControlOrMeta+Shift+z", { a: original.a, b: changed.b }, 2], ["ControlOrMeta+Shift+z", changed, 2],
    ] as const) {
      await press(page, shortcut);
      await expect.poll(() => readSaved(page)).toEqual(saved);
      await page.waitForTimeout(SETTLED_MS);
      expect(await readSaved(page)).toEqual(saved);
      expect(await countImages()).toBe(images);
    }
  } finally {
    await session.close();
  }
});

test("a change undone before there is a picture of it leaves none behind", async () => {
  const session = await open(pictured({ moves: { spec: moving(ORDINARY, 0), picture: "older" } }));
  try {
    const { page } = session;
    const original = await readSaved(page);
    const release = await holdGraph3DPictures(page);
    await changeFigure(page, "moves");
    await leaveForText(page);
    await expect(page.getByTestId("overlay-graph3d-unseen")).toHaveCount(1);
    await press(page, "ControlOrMeta+z");
    await expect(page.getByTestId("overlay-graph3d-unseen")).toHaveCount(0);
    await release();
    await page.waitForTimeout(2 * SETTLED_MS);
    expect(await readSaved(page)).toEqual(original);

    await press(page, "ControlOrMeta+Shift+z");
    await expectNewPicture(page, "moves", original.moves!.src);
  } finally {
    await session.close();
  }
});

test("a material closed right after a change does not keep the picture from before it", async () => {
  const material = pictured({ moves: { spec: moving(ORDINARY, 0), picture: "older" } });
  // The author also put an image on the page that shows the same data as the picture.
  material.pageLayout!.overlay!.overlaySnapshot!.shapes.push({ id: "photo", type: "image", x: 450, y: 500, props: { w: 160, h: 120, assetId: "picture_moves" } });
  const session = await open(material);
  try {
    const { page } = session;
    const original = await readSaved(page);
    const photo = page.locator('.editor-canvas [data-overlay-shape-id="photo"] img').first();
    const readPhoto = () => page.evaluate(async (title) => {
      const { storage } = window.desktopAPI!;
      const file = (await storage.listFiles()).find((candidate) => candidate.title === title)!;
      return (await storage.loadDocument(file.fileId))!.pageLayout!.overlay!.overlaySnapshot!.assets.picture_moves?.props.src;
    }, TITLE);
    expect(await readPhoto()).toBe(original.moves!.src);
    const fileIds = await addCopy(page, material, "別の教材");
    await openMaterials(page, fileIds);
    await untilStarted(page);
    const tab = (fileId: string) => page.locator(`.workspace-tab[data-tab-id="document:${fileId}"]`).filter({ visible: true });

    await changeFigure(page, "moves");
    await tab(fileIds[1]).click();
    await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${fileIds[1]}"]`)).toBeVisible();
    await page.waitForTimeout(SETTLED_MS);
    const left = (await readSaved(page)).moves!;
    expect(left.grid).toBe(!original.moves!.grid);
    expect(left.src).not.toBe(original.moves!.src);
    expect(await readPhoto(), "the image keeps its data").toBe(original.moves!.src);

    // The two are alike but for the mark on the picture of the copy, which is still the earlier one.
    const earlierPicture = page.locator(".editor-canvas .overlay-graph3d-stale");
    await expect(earlierPicture).toHaveCount(1);
    await tab(fileIds[0]).click();
    await expect(earlierPicture).toHaveCount(0);
    await expect(page.locator('.page-flow [data-sigma-doc-id="last"]').first()).toBeVisible();
    await selectFigure(page, "moves");
    await expectNewPicture(page, "moves", original.moves!.src);
    expect(await readPhoto()).toBe(original.moves!.src);

    // Nor does a picture taken while the material stays open go over it.
    await returnToText(page);
    const { src } = (await readSaved(page)).moves!;
    await changeFigure(page, "moves");
    await expectNewPicture(page, "moves", src);
    expect(await readPhoto()).toBe(original.moves!.src);
    await expect(photo).toHaveJSProperty("complete", true);
    expect(await photo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  } finally {
    await session.close();
  }
});

test("a past version shown right after a change does not keep the picture from before it", async () => {
  const session = await open(pictured({ moves: { spec: moving(ORDINARY, 0), picture: "older" } }));
  try {
    const { page } = session;
    await page.evaluate(async (title) => {
      const { storage } = window.desktopAPI!;
      const file = (await storage.listFiles()).find((candidate) => candidate.title === title)!;
      const document = (await storage.loadDocument(file.fileId))!;
      await storage.captureDocumentVersion!(file.fileId, document, { expectedRevision: file.revision, origin: "tab-switch" });
    }, TITLE);
    await page.getByRole("button", { name: "過去の版", exact: true }).click();
    const versions = page.getByRole("complementary", { name: "過去の版" });
    const earlierPicture = page.locator(".editor-canvas .overlay-graph3d-stale");
    await expect(earlierPicture).toHaveCount(1);

    // With the author back in the text, and with the figure still selected.
    for (const backInText of [true, false]) {
      const before = (await readSaved(page)).moves!;
      const release = await holdGraph3DPictures(page);
      await changeFigure(page, "moves");
      if (backInText) await leaveForText(page);
      await versions.locator(".version-history-row:not(.version-history-current-row)").first().click();
      await expect(page.locator("[data-version-history-preview]")).toBeVisible();
      await release();
      await page.waitForTimeout(SETTLED_MS);
      await page.getByRole("button", { name: "現在の版に戻る", exact: true }).click();
      await expect(figureOf(page, "moves")).toBeVisible();
      await expect(earlierPicture).toHaveCount(0);
      const returned = (await readSaved(page)).moves!;
      expect(returned.grid).toBe(!before.grid);
      expect(returned.src).not.toBe(before.src);

      await selectFigure(page, "moves");
      await expectNewPicture(page, "moves", before.src);
      await returnToText(page);
    }
  } finally {
    await session.close();
  }
});

const BESIDE = "となりの教材";
const SHOWN = ["ひとつ前の版", "その前の版"];

for (const [what, visit] of [
  ["looking at past versions", async (page: Page, unchanged: () => Promise<void>) => {
    const versions = page.getByRole("complementary", { name: "過去の版" }).filter({ visible: true });
    for (const [index, text] of SHOWN.entries()) {
      await versions.locator(".version-history-row:not(.version-history-current-row)").nth(index).click();
      await expect(page.locator("[data-version-history-preview]")).toContainText(text);
      await unchanged();
    }
    await page.getByRole("button", { name: "現在の版に戻る", exact: true }).filter({ visible: true }).click();
    await expect(page.locator("[data-version-history-preview]")).toHaveCount(0);
  }],
  ["closing a material", async (page: Page) => {
    await page.getByRole("button", { name: `${BESIDE} のタブを閉じる` }).filter({ visible: true }).click();
    await expect(page.locator(".workspace-tab-group")).toHaveCount(1);
  }],
] as const) {
  test(`${what} in the other pane of a split takes no picture off a figure that waits for its new one`, async ({}, testInfo) => {
    const session = await open(pictured({ moves: { spec: moving(ORDINARY, 0), picture: "older" } }));
    try {
      const { page } = session;
      const fileIds = await page.evaluate(async ({ title, beside, shown }) => {
        const { storage } = window.desktopAPI!;
        const open = (await storage.listFiles()).find((candidate) => candidate.title === title)!;
        const material = (await storage.loadDocument(open.fileId))!;
        const written = (text: string) => ({
          ...material, docId: "beside", metadata: { ...material.metadata, title: beside }, pageLayout: { ...material.pageLayout!, overlay: undefined },
          content: [{ type: "paragraph" as const, id: "beside", children: [{ type: "text" as const, text }] }],
        });
        const { file } = await storage.createFileFromDocument({ document: written("今の版") });
        for (const text of shown) {
          await storage.captureDocumentVersion!(file.fileId, written(text), { expectedRevision: file.revision, origin: "tab-switch" });
        }
        return [open.fileId, file.fileId];
      }, { title: TITLE, beside: BESIDE, shown: SHOWN.toReversed() });
      await openMaterials(page, fileIds);
      await untilStarted(page);
      await page.getByRole("tab", { name: BESIDE, exact: true }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "右に並べて開く" }).click();
      await expect(page.locator(".workspace-tab-group")).toHaveCount(2);
      const beside = page.locator('.page-flow [data-sigma-doc-id="beside"]').first();
      await beside.click();
      await page.getByRole("button", { name: "過去の版", exact: true }).filter({ visible: true }).click();

      // A picture is given up 15 s after its figure is first drawn, which the steps below could take.
      await page.evaluate(() => {
        const wait = window.setTimeout;
        window.setTimeout = ((run: () => void, delay?: number, ...rest: unknown[]) => (
          wait(run, delay === 15_000 ? 120_000 : delay, ...rest)
        )) as typeof window.setTimeout;
      });
      const before = (await readSaved(page)).moves!;
      const release = await holdGraph3DPictures(page);
      await selectFigure(page, "moves");
      await widen(page, "moves");
      await leaveForText(page);
      await expect(page.getByTestId("overlay-graph3d-unseen")).toHaveCount(1);
      const readMaterial = () => page.evaluate(async (fileId) => {
        const { storage } = window.desktopAPI!;
        return { document: await storage.loadDocument(fileId), revision: (await storage.listFiles()).find((file) => file.fileId === fileId)!.revision };
      }, fileIds[0]!);
      await page.waitForTimeout(SETTLED_MS);
      const waiting = await readMaterial();
      expect((await readSaved(page)).moves!.src, "the new picture is yet to come").toBe(before.src);
      const unchanged = async () => {
        await page.waitForTimeout(SETTLED_MS);
        expect(await readMaterial(), "nothing is written to the material beside").toEqual(waiting);
        await expect(figureOf(page, "moves").locator("img")).toHaveAttribute("src", before.src!);
      };

      await beside.click();
      await visit(page, unchanged);
      await unchanged();
      await page.screenshot({ path: testInfo.outputPath("waiting.png") });
      await release();
      await expectNewPicture(page, "moves", before.src);
      await expect(figureOf(page, "moves").locator("img")).toHaveAttribute("src", (await readSaved(page)).moves!.src!);
    } finally {
      await session.close();
    }
  });
}

test("a moving figure that starts with nothing to see is still there on paper", async ({}, testInfo) => {
  const session = await open(pictured({
    grows: { spec: GROWS, picture: "older" },
    flashes: { spec: FLASHES, picture: "older" },
  }));
  try {
    const { app, page } = session;
    const original = await readSaved(page);
    for (const id of ["grows", "flashes"]) {
      await changeFigure(page, id);
      await expectNewPicture(page, id, original[id]!.src);
      await returnToText(page);
    }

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
    rested: { spec: ORDINARY, picture: "undated" },
  }));
  try {
    const { app, page } = session;
    const original = await readSaved(page);
    const proportions = async (id: string) => {
      const { box, w, h } = (await readSaved(page))[id]!;
      return { box: box.w / box.h, picture: w! / h! };
    };

    await selectFigure(page, "undated");
    const readDrag = await logDrags(page);
    await widen(page, "undated");
    await expectNewPicture(page, "undated", original.undated!.src);
    await page.screenshot({ path: testInfo.outputPath("widened.png") });
    const widened = await readSaved(page);
    expect(widened.undated!.box.w).toBeGreaterThan(220);
    expect(Math.abs((await proportions("undated")).picture / (await proportions("undated")).box - 1)).toBeLessThan(0.03);

    // The box and its picture are one step, for as long as the author likes to go back and forth.
    const drag = await readDrag();
    await press(page, "ControlOrMeta+z");
    await expect.poll(() => readSaved(page), drag).toEqual(original);
    await page.waitForTimeout(SETTLED_MS);
    expect(await readSaved(page)).toEqual(original);
    await press(page, "ControlOrMeta+Shift+z");
    await expect.poll(() => readSaved(page)).toEqual(widened);

    // A drag that rests on its way gets the picture of where it ended.
    await returnToText(page);
    await selectFigure(page, "rested");
    await widen(page, "rested", { rest: true });
    await page.waitForTimeout(SETTLED_MS);
    expect((await readSaved(page)).rested!.src).not.toBe(original.rested!.src);
    expect(Math.abs((await proportions("rested")).picture / (await proportions("rested")).box - 1)).toBeLessThan(0.03);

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

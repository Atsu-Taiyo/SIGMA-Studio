import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  AUTHORED_BLANKS,
  editingGuidesMaterial,
  EMPTY_FORMULA_PARTS,
  EMPTY_TITLES_SPAN_PX,
  emptyBodyMaterial,
  emptyTitlesSpan,
  FIGURE_LABELS,
  GUIDE_WORDS,
  referencesMaterial,
} from "./pdf-editing-guides.fixture";
import {
  captureEditorPages,
  comparePageTextPositions,
  inspectPdf,
  PAGE_PARITY_THRESHOLDS,
  waitForEditorSettled,
} from "./pdf-parity-metrics";
import { openForParity, openPreviewAndExportTwice } from "./pdf-parity-session";

/**
 * The PDF and its preview are cut from the editor's own canvas, so whatever the editor draws to help
 * the author write — 「タイトルを入力」, the □ of an unfilled formula slot, a "…" button — reaches paper
 * unless the paged surface leaves it out. These materials leave every part empty.
 */

const APP_ROOT = path.resolve(__dirname, "../..");
const PREVIEW_PAGES = '[role="dialog"] .paged-surface-page';
const EDITOR_CANVAS = ".editor-canvas .page-canvas";

test.use({ trace: "off", screenshot: "off" });
test.beforeEach(() => {
  test.setTimeout(300_000);
  test.skip(!existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")), "Build Electron first");
  test.skip(!process.env.SIGMA_STUDIO_E2E_BASE_URL && !existsSync(path.join(APP_ROOT, "out/index.html")), "Build the renderer first");
});

/**
 * Everything visible under `root` that only helps the author write. It looks for the ways a guide can
 * be drawn, not for the guides known today: words in a pseudo-element that are not the material's own,
 * and controls.
 */
async function visibleEditingAids(page: Page, root: string): Promise<string[]> {
  return page.evaluate((selector) => {
    const OWN_WORDS = "[data-problem-number], [data-code-language]";
    const NOTES = ".sigma-math-empty-slot, .math-preview[data-empty='true'], .overlay-graph3d-placeholder, .overlay-graph3d-stale, .graph2d-visibility-warning";
    const CONTROLS = "button, input, textarea, select, [role='button'], [role='separator']";
    const aids = new Set<string>();
    const describe = (element: Element) => `${element.tagName.toLowerCase()}.${element.getAttribute("class") ?? ""}`;
    for (const host of document.querySelectorAll(selector)) {
      for (const element of host.querySelectorAll("*")) {
        const style = getComputedStyle(element);
        const shown = style.visibility === "visible" && style.opacity !== "0" && element.getClientRects().length > 0;
        for (const pseudo of ["::before", "::after"]) {
          const drawn = getComputedStyle(element, pseudo);
          if (!/^"[^"]*[^\s​"][^"]*"$/.test(drawn.content) || drawn.display === "none" || drawn.visibility !== "visible") continue;
          if (element.getClientRects().length > 0 && !element.matches(OWN_WORDS)) aids.add(`${describe(element)}${pseudo} ${drawn.content}`);
        }
        if (shown && element.matches(CONTROLS)) aids.add(`control ${describe(element)}`);
        if (shown && element.matches(NOTES)) aids.add(`note ${describe(element)}`);
        // The floating field an empty title becomes in the editor: a border and a ground of its own.
        if (shown && element.matches(".sigma-doc-box-title") && !element.textContent?.trim() && style.position === "absolute") {
          aids.add(`empty field ${describe(element)}`);
        }
      }
    }
    return [...aids].sort();
  }, root);
}

/** Where each block and figure sits on the canvas, in px at 100%, keyed by its id. */
async function canvasBoxes(page: Page, canvases: string): Promise<Record<string, number[]>> {
  return page.evaluate((selector) => {
    const boxes: Record<string, number[]> = {};
    for (const canvas of document.querySelectorAll<HTMLElement>(selector)) {
      const origin = canvas.getBoundingClientRect();
      const scale = origin.width / canvas.offsetWidth;
      for (const element of canvas.querySelectorAll<HTMLElement>("[data-sigma-doc-id], [data-overlay-shape-id]")) {
        const id = element.dataset.sigmaDocId ?? element.dataset.overlayShapeId!;
        const rect = element.getBoundingClientRect();
        if (rect.width > 0 && !(id in boxes)) {
          boxes[id] = [rect.left - origin.left, rect.top - origin.top, rect.width, rect.height].map((value) => Math.round(value / scale));
        }
      }
    }
    return boxes;
  }, canvases);
}

async function editorBoxes(page: Page, pageCount: number): Promise<Record<string, number[]>> {
  const boxes: Record<string, number[]> = {};
  for (let index = 0; index < pageCount; index += 1) {
    // Figures mount only near the screen.
    await page.evaluate(({ selector, at }) => {
      const canvas = document.querySelector<HTMLElement>(selector)!;
      const scroller = canvas.closest<HTMLElement>(".editor-canvas")!;
      scroller.scrollTop = at * Number(canvas.dataset.pageStride);
    }, { selector: EDITOR_CANVAS, at: index });
    await waitForEditorSettled(page);
    Object.assign(boxes, await canvasBoxes(page, EDITOR_CANVAS));
  }
  return boxes;
}

async function isShown(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => {
    const shown = (target: Element) => getComputedStyle(target).visibility === "visible" && target.getClientRects().length > 0;
    return shown(element) && [...element.querySelectorAll("*")].some((child) => !child.children.length && shown(child));
  });
}

test("guides for empty parts stay in the editor and off the preview and the PDF", async ({}, testInfo) => {
  const output = testInfo.outputPath("guides.pdf");
  const session = await openForParity(editingGuidesMaterial(), "intro");
  try {
    const { app, page } = session;
    const editorPageCount = await waitForEditorSettled(page);
    const editorText = (await captureEditorPages(page, Array.from({ length: editorPageCount }, (_, index) => index), { captureImages: false })).textRuns;
    const inEditor = await editorBoxes(page, editorPageCount);

    // The editor keeps its guides.
    await page.evaluate(() => document.querySelector(".editor-canvas")!.scrollTo(0, 0));
    const editorAids = (await visibleEditingAids(page, EDITOR_CANVAS)).join("\n");
    for (const guide of ['"タイトルを入力"', '"サブタイトル"', '"入力"', "sigma-math-empty-slot", '"↵"']) {
      expect.soft(editorAids, `the editor shows ${guide}`).toContain(guide);
    }

    const { previewPages } = await openPreviewAndExportTwice(app, page, output, testInfo.outputPath("guides-again.pdf"));
    const pages = page.locator(PREVIEW_PAGES);
    for (let index = 0; index < previewPages; index += 1) {
      await pages.nth(index).screenshot({ path: testInfo.outputPath(`preview-${index + 1}.png`) });
    }

    expect.soft(await visibleEditingAids(page, PREVIEW_PAGES)).toEqual([]);
    // The canvas shows a box's button while the pointer is on the box.
    const box = pages.first().locator(".sigma-doc-box-block").first();
    await box.scrollIntoViewIfNeeded();
    await box.hover();
    await page.waitForTimeout(300);
    expect.soft(await visibleEditingAids(page, PREVIEW_PAGES), "with the pointer on a box").toEqual([]);

    // A blank the author wrote is part of the material.
    for (const id of Object.values(AUTHORED_BLANKS)) {
      expect.soft(await isShown(pages.locator(`[data-id="${id}"] .math-preview`).first()), `${id} is printed`).toBe(true);
    }
    for (const id of Object.values(EMPTY_FORMULA_PARTS)) {
      await expect.soft(pages.locator(`[data-id="${id}"]`).first()).toBeAttached();
    }
    // No stored picture: paper gets the figure itself, not its stand-in.
    await expect.soft(pages.locator('[data-testid="overlay-graph3d"] img[src^="data:image/svg+xml"]').first()).toBeAttached();

    // Nothing moved: the empty title cells keep their height, so every block and figure is where it was.
    const inPreview = await canvasBoxes(page, `${PREVIEW_PAGES} .page-canvas`);
    const compared = ["box_splitbox", "after_boxes", "label_after_boxes", "label_empty_problem", "empty_table", "last"];
    expect.soft(compared.filter((id) => !inPreview[id] || !inEditor[id]), "measured on both sides").toEqual([]);
    const moved = Object.entries(inPreview).filter(([id, rect]) => (
      inEditor[id] && rect.some((value, index) => Math.abs(value - inEditor[id]![index]!) > 1)
    ));
    expect.soft(moved.map(([id, rect]) => ({ id, editor: inEditor[id], preview: rect }))).toEqual([]);

    const pdf = await inspectPdf(readFileSync(output));
    pdf.pages.forEach((sheet, index) => writeFileSync(testInfo.outputPath(`pdf-${index + 1}.png`), sheet.image!.png));
    expect.soft({ preview: previewPages, pdf: pdf.pageCount }).toEqual({ preview: editorPageCount, pdf: editorPageCount });
    const printed = pdf.pages.map((sheet) => sheet.fullText).join("\n");
    for (const guide of GUIDE_WORDS) {
      expect.soft(printed, `the PDF has no ${guide}`).not.toContain(guide);
    }
    expect.soft(printed.split("□").length - 1, "only the □ the author wrote").toBe(1);
    for (const label of Object.values(FIGURE_LABELS)) expect.soft(printed).toContain(label);
    expect.soft(Math.abs(emptyTitlesSpan(pdf.pages[0]!.textItems) - EMPTY_TITLES_SPAN_PX), "height of the empty titles").toBeLessThan(2);

    pdf.pages.forEach((sheet, index) => {
      // Formulas lose their empty slots, and the 3D figure loses its stand-in.
      const words = (editorText.get(index) ?? []).filter((run) => run.source !== "math" && run.str !== "3D");
      const drift = comparePageTextPositions(index, words, sheet.textItems);
      expect.soft(drift.unmatchedSamples, `page ${index + 1} prints every word`).toEqual([]);
      expect.soft(drift.maxDxPx, `page ${index + 1} across`).toBeLessThanOrEqual(PAGE_PARITY_THRESHOLDS.maxTextDxPx);
      expect.soft(drift.maxDyPx, `page ${index + 1} down`).toBeLessThanOrEqual(PAGE_PARITY_THRESHOLDS.maxTextDyPx);
    });
  } finally {
    await session.close();
  }
});

test("a material nobody has typed in prints as an empty page", async ({}, testInfo) => {
  const output = testInfo.outputPath("empty.pdf");
  const session = await openForParity(emptyBodyMaterial(), "only");
  try {
    const { app, page } = session;
    await waitForEditorSettled(page);
    expect.soft((await visibleEditingAids(page, EDITOR_CANVAS)).join("\n")).toContain("入力");
    await openPreviewAndExportTwice(app, page, output, testInfo.outputPath("empty-again.pdf"));
    expect.soft(await visibleEditingAids(page, PREVIEW_PAGES)).toEqual([]);
    expect.soft((await inspectPdf(readFileSync(output))).pages.map((sheet) => sheet.fullText.trim())).toEqual([""]);
  } finally {
    await session.close();
  }
});

test("a reference looks like a link in the editor and like its words on paper", async ({}, testInfo) => {
  const printed: { image: Buffer; text: string }[] = [];
  for (const withReferences of [true, false]) {
    const name = withReferences ? "references" : "plain";
    const session = await openForParity(referencesMaterial(withReferences), "intro");
    try {
      const { app, page } = session;
      await waitForEditorSettled(page);
      const looks = (root: string) => page.locator(`${root} .document-reference`).evaluateAll((elements) => elements.map((element) => {
        const { color, textDecorationLine } = getComputedStyle(element);
        return { words: element.textContent, line: textDecorationLine, ownColor: color !== getComputedStyle(element.parentElement!).color };
      }));
      const inEditor = await looks(EDITOR_CANVAS);
      expect([...new Set(inEditor.map(({ words }) => words))].sort()).toEqual(withReferences ? ["鉄則1", "太字の参照", "枠の参照", "赤", "下線", "波線", "蛍光ペン", "解説2", "解説3"].sort() : []);
      expect(inEditor.filter(({ line, ownColor }) => line !== "underline" || !ownColor)).toEqual([]);

      const output = testInfo.outputPath(`${name}.pdf`);
      await openPreviewAndExportTwice(app, page, output, testInfo.outputPath(`${name}-again.pdf`));
      await page.locator(PREVIEW_PAGES).first().screenshot({ path: testInfo.outputPath(`${name}-preview.png`) });
      const onPaper = await looks(PREVIEW_PAGES);
      expect(onPaper).toHaveLength(inEditor.length);
      expect(onPaper.filter(({ line, ownColor }) => line !== "none" || ownColor)).toEqual([]);

      const pdf = await inspectPdf(readFileSync(output));
      expect(pdf.pageCount).toBe(1);
      writeFileSync(testInfo.outputPath(`${name}-pdf.png`), pdf.pages[0]!.image!.png);
      printed.push({ image: Buffer.from(pdf.pages[0]!.image!.rgba), text: pdf.pages[0]!.fullText });
    } finally {
      await session.close();
    }
  }
  const [references, plain] = printed;
  expect(references!.text).toContain("これは鉄則1を使う。");
  expect(references!.text).toBe(plain!.text);
  // A reference's edge splits a run of words, which may shade the rim of a letter differently; a colour or a line
  // differs by far more.
  expect(references!.image).toHaveLength(plain!.image.length);
  expect(references!.image.reduce((most, value, index) => Math.max(most, Math.abs(value - plain!.image[index]!)), 0)).toBeLessThan(24);
});

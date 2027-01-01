import { createCanvas, loadImage } from "@napi-rs/canvas";
import { expect, test, type Page } from "@playwright/test";
import { auditPagination, EXCLUDED_SELECTOR, FRAGMENT_ROOT_SELECTOR } from "../e2e/pagination-audit";
import { captureEditorPages, comparePageTextPositions, inspectPdf, type EditorTextRun, type PdfTextItem } from "../electron/pdf-parity-metrics";
import { checkFrameEdges, checkOverflow, checkOverlap, type Picture } from "./box-checks";
import { measureBoxes } from "./box-measure";
import { readScreenRules } from "./design-rules";
import { MATERIAL_SELECTOR } from "./material";
import { measureScreen } from "./screen-measure";

/**
 * The detector's own control: a page that keeps every rule shows nothing, and a page with one seeded
 * break per rule shows exactly that break, measured. Runs in Chromium in a few seconds, before the tour.
 */
const RULES = readScreenRules();
const ROOT = ":root { --space-xs: 4px; --space-sm: 8px; --space-md: 12px; --space-lg: 16px; --space-xl: 24px; --radius-control: 10px; --radius-round: 999px; --radius-tool: 7px; }";
const GOOD = `
  <style>${ROOT} body { margin: 0; font: 13px sans-serif; }
    .row { display: flex; align-items: center; gap: var(--space-sm); padding: var(--space-md); }
    .button { height: 34px; padding: 0 var(--space-md); border-radius: var(--radius-control); font-size: 12px; border: 1px solid #ccc; background: #fff; }
    .label { font-size: 13px; }
  </style>
  <div class="row"><span class="label">名前</span><button class="button" data-tone="secondary" data-size="md">保存</button><button class="button" data-tone="secondary" data-size="md">閉じる</button></div>
  <div class="page-canvas"><p style="font-size: 15.5px; padding: 7px">教材の本文は対象外</p></div>`;

const BAD = `
  <style>${ROOT} body { margin: 0; font: 13px sans-serif; }
    .row { display: flex; align-items: center; gap: 20px; padding: var(--space-md); }
    .button { height: 34px; padding: 0 var(--space-md); border-radius: var(--radius-control); font-size: 12px; border: 1px solid #ccc; background: #fff; }
    .short { height: 31px; }
    .odd { font-size: 15px; }
    .low { margin-top: 9px; }
    .clip { width: 60px; overflow: hidden; white-space: nowrap; }
    .pill { width: 40px; white-space: nowrap; border: 1px solid #ccc; }
    .cover { position: relative; left: -30px; }
    .off { position: fixed; left: 780px; top: 10px; width: 80px; height: 34px; }
  </style>
  <div class="row"><span class="odd">名前</span><button class="button short" data-tone="secondary" data-size="md">保存</button><button class="button low" data-tone="secondary" data-size="sm">閉じる</button><button class="button cover" data-tone="secondary" data-size="md">戻る</button></div>
  <div class="clip">とても長い説明文がここで切れてしまう</div>
  <button class="pill">はみ出すラベルです</button>
  <button class="off">外</button>`;

test("the screen detector stays quiet on a page that keeps the rules", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 400 });
  await page.setContent(GOOD);
  const { issues } = await page.evaluate(measureScreen, { rules: RULES, exclude: MATERIAL_SELECTOR });
  expect(issues).toEqual([]);
});

test("the screen detector names each seeded break with how far it is off", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 400 });
  await page.setContent(BAD);
  const { issues } = await page.evaluate(measureScreen, { rules: RULES, exclude: MATERIAL_SELECTOR });
  const found = (rule: string, property?: string) => issues.filter((issue) => issue.rule === rule && (!property || issue.property.startsWith(property)));
  expect(found("font-size-scale")[0]).toMatchObject({ value: 15, deviation: 1 });
  expect(found("spacing-scale", "column-gap")[0]).toMatchObject({ value: 20, deviation: 2 });
  expect(found("button-height").map((issue) => [issue.value, issue.expected])).toEqual(expect.arrayContaining([[31, 34], [34, 30]]));
  expect(found("row-align", "center")[0]!.deviation).toBeGreaterThan(0);
  expect(found("text-clipped")[0]!.deviation).toBeGreaterThan(20);
  expect(found("text-spill")[0]!.deviation).toBeGreaterThan(5);
  expect(found("overlap").length).toBeGreaterThan(0);
  expect(found("outside-window")[0]).toMatchObject({ value: 60 });
  // Each finding carries a signature without positions, so the same rule on the same CSS keeps its id.
  for (const issue of issues) expect(issue.signature).not.toMatch(/\d+px|\d+,\d+/);
});

/**
 * A card that is one button (a picture above its name: templates, materials, chemical structures) is as
 * tall as its picture, so the control heights do not apply. A common `Button` stretched into such a card,
 * a tall button without a picture, and a button whose picture is only an icon are still off.
 */
const CARDS = `
  <style>${ROOT} body { margin: 0; font: 13px sans-serif; } button { display: block; padding: 0; border: 1px solid #ccc; background: #fff; font-size: 12px; }
    .preview { display: grid; place-items: center; height: 108px; }
    .tall { height: 64px; }
  </style>
  <button class="wide-card"><span class="preview" aria-hidden="true"><svg width="90" height="20"></svg></span><span>横長の絵</span></button>
  <button class="image-card"><img alt="" width="90" height="100"><span>絵</span></button>
  <button class="stretched" data-tone="secondary" data-size="md"><span class="preview" aria-hidden="true"><svg width="90" height="90"></svg></span><span>共通ボタン</span></button>
  <button class="tall text-only">文字だけ</button>
  <button class="tall with-icon"><span aria-hidden="true"><svg width="16" height="16"></svg></span><span>アイコン</span></button>`;

test("a picture card is not held to the control heights, a stretched button still is", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 800 });
  await page.setContent(CARDS);
  const { issues } = await page.evaluate(measureScreen, { rules: RULES, exclude: MATERIAL_SELECTOR });
  const off = issues.filter((issue) => /^(button|control)-height$/.test(issue.rule)).map((issue) => [issue.rule, issue.text]);
  expect(off).toEqual([["button-height", "共通ボタン"], ["control-height", "文字だけ"], ["control-height", "アイコン"]]);
});

/**
 * A page as the editor lays it out, cut down: a scroll area shorter than the page (as on screen), and a
 * box whose piece is cut with the same kind of `clip-path` the app writes (`max()` with `%`).
 */
const PAPER = `
  <style>body { margin: 0; font: 16px/20px sans-serif; } .shell { height: 300px; overflow: hidden; }
    .editor-canvas { height: 300px; overflow: auto; } .page-canvas { position: relative; width: 400px; height: 1000px; }
    .page-flow { position: absolute; inset: 0; overflow-y: clip; }
    .sigma-doc-box-block { margin: 40px 20px 0; border: 2px solid #111; clip-path: inset(-10px 0px max(0px, 100% - 150px) -20px); }
    p { margin: 0; }
  </style>
  <div class="shell"><section class="editor-canvas"><div class="page-canvas" data-page-count="1" data-page-height="1000" data-page-stride="1000"><div class="page-flow">
    <section class="sigma-doc-box-block" data-sigma-doc-id="box">${Array.from({ length: 10 }, (_, index) => `<p data-sigma-doc-id="p${index}">行${index}</p>`).join("")}</section>
    <p data-sigma-doc-id="after" style="margin-top: 500px">画面の外の行</p>
  </div></div></section></div>`;

test("pieces are cut where clip-path's max() and % put the cut, and the scroll area does not cut the page", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 300 });
  await page.setContent(PAPER);
  const measured = await page.evaluate(measureBoxes, { excluded: EXCLUDED_SELECTOR, fragmentRoots: FRAGMENT_ROOT_SELECTOR, marginsMm: { top: 0, right: 0, bottom: 0, left: 0 }, columns: 1, columnGapMm: 0 });
  // The box starts at 40px and its piece shows its top 150px: lines past 190px are hidden.
  expect(measured.frames).toHaveLength(1);
  expect(measured.frames[0]!.visBottom).toBeCloseTo(190, 0);
  const texts = measured.items.map((item) => item.text);
  expect(texts).toContain("行6");
  expect(texts).not.toContain("行8");
  // Below the 300px scroll area, still on the page.
  expect(texts).toContain("画面の外の行");
  const audit = await auditPagination(page, { marginTopMm: 0, marginBottomMm: 0, pageHeightMm: 1000 * 25.4 / 96 });
  expect(audit.lines.map((line) => line.text)).toContain("画面の外の行");
  expect(audit.lines.map((line) => line.text)).not.toContain("行8");
});

/**
 * A framed problem area cut by a page break, as `problem-area-view.tsx` draws it: the section keeps its
 * box model with a transparent border (`.frame-split`) and runs past the cut, and each visible piece is
 * an `aria-hidden` child (`ProblemAreaFrameFragmentPieces`) with the engine's rect, open at the cut.
 * MISS.md R8: the piece ends at its last line, not at the body's edge. Beside it, an uncut framed area.
 */
const SPLIT_FRAME = (coverLeftLine: boolean) => `
  <style>body { margin: 0; font: 16px/20px sans-serif; background: #fff; }
    .page-canvas { position: relative; width: 800px; height: 1000px; }
    .page-flow { position: absolute; inset: 0; overflow-y: clip; }
    p { margin: 0; }
    .problem-area-flow-unit.with-frame { box-sizing: border-box; padding: 8px 10px; border-left: 2px solid #111; border-right: 2px solid #111; }
    .problem-area-flow-unit.with-frame.first-frame-area { border-top: 2px solid #111; }
    .problem-area-flow-unit.with-frame.last-frame-area { border-bottom: 2px solid #111; }
    .problem-area-flow-unit.with-frame.frame-split { border-color: transparent; }
  </style>
  <section class="editor-canvas"><div class="page-canvas" data-page-count="1" data-page-height="1000" data-page-stride="1000"><div class="page-flow">
    <section class="problem-area-flow-unit with-frame frame-split first-frame-area last-frame-area" data-problem-area="prompt" data-problem-id="q_split"
      style="position: absolute; left: 20px; top: 40px; width: 360px; height: 1200px">
      <div aria-hidden="true" class="problem-area-flow-unit with-frame first-frame-area" style="position: absolute; left: -2px; top: -2px; width: 360px; height: 250px; margin: 0; padding: 0; pointer-events: none"></div>
      ${Array.from({ length: 11 }, (_, index) => `<p data-sigma-doc-id="s${index}">行${index}</p>`).join("")}
    </section>
    <section class="problem-area-flow-unit with-frame first-frame-area last-frame-area" data-problem-area="prompt" data-problem-id="q_whole"
      style="position: absolute; left: 420px; top: 40px; width: 360px">
      ${Array.from({ length: 4 }, (_, index) => `<p data-sigma-doc-id="w${index}">行${index}</p>`).join("")}
    </section>
    ${coverLeftLine ? `<div style="position: absolute; left: 10px; top: 150px; width: 20px; height: 80px; background: #fff"></div>` : ""}
  </div></div></section>`;

async function measureSplitFrame(page: Page, coverLeftLine: boolean) {
  await page.setViewportSize({ width: 800, height: 1000 });
  await page.setContent(SPLIT_FRAME(coverLeftLine));
  const measured = await page.evaluate(measureBoxes, { excluded: EXCLUDED_SELECTOR, fragmentRoots: FRAGMENT_ROOT_SELECTOR, marginsMm: { top: 0, right: 0, bottom: 0, left: 0 }, columns: 1, columnGapMm: 0 });
  const image = await loadImage(await page.screenshot({ clip: { x: 0, y: 0, width: 800, height: 1000 } }));
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const picture: Picture = { width: image.width, height: image.height, rgba: context.getImageData(0, 0, image.width, image.height).data };
  return { measured, issues: checkFrameEdges(measured.frames, new Map([[0, picture]]), "editor") };
}

test("a cut framed problem area is measured by the pieces it draws, not by its lineless section", async ({ page }) => {
  const { measured, issues } = await measureSplitFrame(page, false);
  const split = measured.frames.filter((frame) => frame.key === "q_split:prompt");
  // One piece, from the section's top edge to the piece's open bottom (40 + 250), not to the paper's edge.
  expect(split).toHaveLength(1);
  expect(split[0]!.visTop).toBeCloseTo(40, 0);
  expect(split[0]!.visBottom).toBeCloseTo(290, 0);
  expect(split[0]!.bottom).toBeGreaterThan(split[0]!.visBottom);
  // The lines inside still belong to the cut area's frame.
  expect(measured.items.find((item) => item.text === "行3")?.frames).toEqual(["q_split:prompt"]);
  expect(measured.frames.filter((frame) => frame.key === "q_whole:prompt")).toHaveLength(1);
  expect(issues).toEqual([]);
});

test("a cut piece whose side line really breaks is still reported", async ({ page }) => {
  const { issues } = await measureSplitFrame(page, true);
  expect(issues.map((issue) => [issue.kind, issue.property, issue.detail.split(":")[0]])).toEqual([["side-gap-at-cut", "left line drawn", "q_split"]]);
});

/**
 * Two columns (20–180 and 220–380px) with formulas 300px wide, as the editor draws them: cut at the
 * column's right edge in a split block's source (the app's own `clip-path`) and in its continuation (a
 * viewport that cuts its content), and drawn whole over the right column where no break cuts the block.
 * The last rows are ordinary faults: two lines drawn on each other, a formula drawn on the line below it
 * in its own column, and a line of text cut at the side.
 */
const COLUMNS = `
  <style>body { margin: 0; font: 16px/20px sans-serif; } .page-canvas { position: relative; width: 400px; height: 600px; }
    .page-flow { position: absolute; inset: 0; overflow-y: clip; }
    p, .cut, .viewport { position: absolute; margin: 0; width: 160px; height: 20px; white-space: nowrap; }
    .cut p, .viewport p { top: 0; left: 0; }
    .text-flow-box-fragment-source { clip-path: inset(-600px 0 max(0px, 100% - var(--text-flow-box-fragment-visible-height, 100%)) 0); }
    .viewport { overflow: clip; }
    .ML__latex { display: inline-block; width: 300px; height: 20px; vertical-align: top; }
    .left { left: 20px; } .right { left: 220px; }
  </style>
  <section class="editor-canvas"><div class="page-canvas" data-page-count="1" data-page-height="600" data-page-stride="600"><div class="page-flow">
    <div class="cut left text-flow-box-fragment-source" style="top: 40px; --text-flow-box-fragment-visible-height: 20px"><p data-sigma-doc-id="m1"><span class="ML__latex">x</span></p></div>
    <p class="right" style="top: 40px" data-sigma-doc-id="t1">隣の段の行</p>
    <div class="viewport editor-box-fragment-viewport left" style="top: 80px"><p data-sigma-doc-id="m2"><span class="ML__latex">x</span></p></div>
    <p class="right" style="top: 80px" data-sigma-doc-id="t2">続きの隣の行</p>
    <p class="left" style="top: 120px" data-sigma-doc-id="m3"><span class="ML__latex">x</span></p>
    <p class="right" style="top: 120px" data-sigma-doc-id="t3">重なる隣の行</p>
    <p class="right" style="top: 160px" data-sigma-doc-id="t4">普通の行</p>
    <p class="right" style="top: 168px" data-sigma-doc-id="t5">乗った行</p>
    <p class="left" style="top: 200px" data-sigma-doc-id="m4"><span class="ML__latex">x</span></p>
    <p class="left" style="top: 208px" data-sigma-doc-id="t6">数式の下の行</p>
    <div class="viewport left" style="top: 260px"><p data-sigma-doc-id="t7">右の端で切れて読めなくなるとても長い文章の行</p></div>
  </div></div></section>`;

test("a formula cut at its column's edge overlaps nothing, one drawn over the next column is the known limit, and lines on each other are still reported", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.setContent(COLUMNS);
  const pxToMm = 25.4 / 96;
  const measured = await page.evaluate(measureBoxes, { excluded: EXCLUDED_SELECTOR, fragmentRoots: FRAGMENT_ROOT_SELECTOR, marginsMm: { top: 0, right: 20 * pxToMm, bottom: 0, left: 20 * pxToMm }, columns: 2, columnGapMm: 40 * pxToMm });
  expect(measured.items.filter((item) => item.kind === "math")).toHaveLength(4);
  expect(checkOverlap(measured).map((issue) => [issue.kind, issue.severity, /「([^」]+)」[^「]*「([^」]+)」/.exec(issue.detail)!.slice(1).filter((text) => text !== "math")])).toEqual([
    ["formula-wider-than-column:math+text", "low", ["重なる隣の行"]],
    ["text+text", "high", ["普通の行", "乗った行"]],
    ["math+text", "high", ["数式の下の行"]],
  ]);
  // What the cut hides still counts as past its line: a formula as the known limit, text as lost.
  const overflow = checkOverflow(measured);
  expect(overflow.filter((issue) => issue.kind === "formula-wider-than-column:math").map((issue) => [issue.value, issue.expected])).toEqual([[300, 160], [300, 160], [300, 160], [300, 160]]);
  expect(overflow.filter((issue) => issue.severity === "high").map((issue) => /「([^」]+)」/.exec(issue.detail)![1])).toEqual(["右の端で切れて読めなくなるとても長い文章の行"]);
});

/**
 * Lists cut by a page break, as the editor draws them: the source on page 1 shows only its top through
 * `--text-flow-box-fragment-visible-height` (and the `clip-path` the app writes from it, which also cuts a
 * line wider than the list at its right edge), and page 2 shows the rest in a viewport over a copy moved
 * up. The PDF holds each item once, on the page it is seen on, and nothing of what is cut at the side.
 */
const SPLIT = `
  <style>body { margin: 0; font: 16px/20px sans-serif; } .editor-canvas { height: 400px; overflow: auto; }
    .page-canvas { position: relative; width: 400px; height: 640px; }
    .page-flow { position: absolute; inset: 0; }
    ul, ol { position: absolute; left: 40px; margin: 0; padding-left: 24px; width: 300px; }
    li { height: 20px; }
    .text-flow-box-fragment-source { clip-path: inset(-300px 0 max(0px, 100% - var(--text-flow-box-fragment-visible-height, 100%)) 0); }
    .page-flow-extension-fragment { position: absolute; left: 0; width: 400px; height: 40px; top: 340px; overflow: hidden; }
  </style>
  <section class="editor-canvas"><div class="page-canvas" data-page-count="2" data-page-height="300" data-page-stride="320"><div class="page-flow">
    <ol class="text-flow-box-fragment-source" style="top: 60px; --text-flow-box-fragment-visible-height: 40px"><li>一の項目</li><li>二の項目</li><li>隠れた番号</li></ol>
    <ul class="text-flow-box-fragment-source" style="top: 180px; --text-flow-box-fragment-visible-height: 40px"><li style="white-space: nowrap">見える項目${"の続き".repeat(10)}</li><li>次の項目</li><li>続きの項目</li><li>最後の項目</li></ul>
    <div class="page-flow-extension-fragment"><ul style="top: -40px"><li>見える項目</li><li>次の項目</li><li>続きの項目</li><li>最後の項目</li></ul></div>
  </div></div></section>`;

const textOf = (runs: readonly EditorTextRun[] | undefined) => (runs ?? []).map((run) => run.str);

test("the PDF comparison counts only the part of a cut list that its page shows", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 400 });
  await page.setContent(SPLIT);
  const { textRuns } = await captureEditorPages(page, [0, 1], { captureImages: false });
  // Page 1: the first two items of each list and their numbers. The rest is drawn on page 2.
  const [wide, ...others] = textRuns.get(0)!.splice(2, 1);
  expect(others).toEqual([]);
  expect(textOf(textRuns.get(0))).toEqual(["一の項目", "二の項目", "次の項目", "1.", "2."]);
  // The wide line keeps only what shows left of the list's right edge (40 + 24 + 300 px).
  expect(wide!.str.startsWith("見える項目の続き")).toBe(true);
  expect(wide!.str.length).toBeLessThan(35);
  expect(Math.max(...wide!.chars!.map((char) => char.x + char.width / 2))).toBeLessThanOrEqual(364);
  expect(wide!.x + wide!.width).toBeGreaterThan(340);
  expect(textOf(textRuns.get(1))).toEqual(["続きの項目", "最後の項目"]);

  // With the PDF holding what page 1 shows, nothing is off; a character the PDF really lacks is still found.
  const pdfOf = (runs: readonly EditorTextRun[]): PdfTextItem[] => runs.map((run) => ({
    pageIndex: run.pageIndex, str: run.str, x: run.x, baselineY: run.baselineY, width: run.width, height: run.height, fontName: "f",
  }));
  const shown = [wide!, ...textRuns.get(0)!];
  expect(comparePageTextPositions(0, shown, pdfOf(shown)).charCountMismatches).toEqual([]);
  const missing = comparePageTextPositions(0, shown, pdfOf(shown.filter((run) => run.str !== "次の項目")));
  expect(missing.charCountMismatches.map((entry) => entry.char)).toContain("次");
});

/**
 * One letter per row, its ink placed to a fraction of a px around the side of a cut, which falls on
 * 220.6px, 220.4px, 20.6px or 20.4px of the paper. `ink` is where the letter's ink starts (at a right
 * edge) or ends (at a left one), from the written edge. Chromium rounds an `overflow` to a whole px and
 * leaves a `clip-path` as written, and its PDF has the letters whose ink gets past that line.
 */
const CUT_LETTERS: { letter: string; cut: "overflow" | "clip-path"; side: "left" | "right"; edge: number; ink: number; shown: boolean }[] = [
  { letter: "b", cut: "overflow", side: "right", edge: 220.6, ink: 0.06, shown: true },
  { letter: "h", cut: "overflow", side: "right", edge: 220.6, ink: 0.2, shown: true },
  { letter: "k", cut: "overflow", side: "right", edge: 220.6, ink: 0.6, shown: false },
  { letter: "n", cut: "overflow", side: "right", edge: 220.4, ink: -0.2, shown: false },
  { letter: "m", cut: "overflow", side: "right", edge: 220.4, ink: -0.6, shown: true },
  { letter: "D", cut: "clip-path", side: "right", edge: 220.6, ink: 0.2, shown: false },
  { letter: "E", cut: "clip-path", side: "right", edge: 220.6, ink: -0.2, shown: true },
  { letter: "d", cut: "overflow", side: "left", edge: 20.6, ink: 0.2, shown: false },
  { letter: "q", cut: "overflow", side: "left", edge: 20.4, ink: -0.2, shown: true },
];

test("a letter at the side of a cut is counted exactly when Chromium's PDF has it", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.setContent(`
    <style>@page { size: 400px 600px; margin: 0; } body { margin: 0; font: 16px/20px sans-serif; }
      .page-canvas { position: relative; width: 400px; height: 600px; } .page-flow { position: absolute; inset: 0; }
      .cut { position: absolute; height: 20px; } .cut span { position: absolute; top: 0; }
    </style>
    <section class="editor-canvas"><div class="page-canvas" data-page-count="1" data-page-height="600" data-page-stride="600"><div class="page-flow"></div></div></section>`);
  await page.evaluate((letters) => {
    const pen = document.createElement("canvas").getContext("2d")!;
    pen.font = getComputedStyle(document.body).font;
    letters.forEach(({ letter, cut, side, edge, ink }, row) => {
      const box = document.createElement("div");
      box.className = "cut";
      const left = side === "left" ? edge : 20;
      box.style.cssText = `top: ${row * 30 + 10}px; left: ${left}px; width: ${(side === "right" ? edge : 300) - left}px; ${cut === "overflow" ? "overflow: clip" : "clip-path: inset(-300px 0 0 0)"}`;
      const glyph = document.createElement("span");
      glyph.textContent = letter;
      const extent = pen.measureText(letter);
      glyph.style.left = `${edge + ink - left + (side === "right" ? extent.actualBoundingBoxLeft : -extent.actualBoundingBoxRight)}px`;
      box.append(glyph);
      document.querySelector(".page-flow")!.append(box);
    });
  }, CUT_LETTERS);
  const editor = (await captureEditorPages(page, [0], { captureImages: false })).textRuns.get(0)!;
  const pdf = (await inspectPdf(await page.pdf({ preferCSSPageSize: true }), { renderPageIndices: [] })).pages[0]!.textItems;
  const shown = CUT_LETTERS.filter((entry) => entry.shown).map((entry) => entry.letter);
  expect(pdf.map((item) => item.str)).toEqual(shown);
  expect(textOf(editor)).toEqual(shown);
  expect(comparePageTextPositions(0, editor, pdf).charCountMismatches).toEqual([]);

  // A letter at the cut that the PDF lacks, or has though it is cut away, is still found.
  const withoutH = pdf.filter((item) => item.str !== "h");
  expect(comparePageTextPositions(0, editor, withoutH).charCountMismatches).toEqual([{ char: "h", editorCount: 1, pdfCount: 0 }]);
  expect(comparePageTextPositions(0, editor, [...pdf, { ...pdf[0]!, str: "k" }]).charCountMismatches).toEqual([{ char: "k", editorCount: 0, pdfCount: 1 }]);
});

/**
 * Numbered items whose first child is taller than their first line, as the editor draws them: an item
 * that wraps, an item holding only a fraction (MathLive's struts, its baseline lowered into the
 * denominator), and an item at the page's foot whose formula is wider than the column, so that
 * ProseMirror's separator keeps the number alone on the last line and the formula moves past the page.
 * Chromium draws each number on the baseline of its item's first line, and on that line's page.
 */
const NUMBERS = `
  <style>body { margin: 0; font: 16px/20px sans-serif; } .editor-canvas { height: 640px; overflow: auto; }
    .page-canvas { position: relative; width: 400px; height: 640px; }
    .page-flow { position: absolute; inset: 0; }
    ol { position: absolute; left: 40px; top: 40px; margin: 0; padding-left: 24px; width: 200px; }
    p { margin: 0 0 8px; }
    .ML__latex { display: inline-block; line-height: 1.2; white-space: nowrap; }
    .ML__strut { display: inline-block; height: 1.6em; }
    .ML__strut--bottom { display: inline-block; height: 2.6em; vertical-align: -1em; }
    .ML__base { display: inline-block; }
    .frac { display: inline-block; vertical-align: -1em; text-align: center; }
    .frac > span { display: block; }
    .wide { display: inline-block; width: 260px; height: 120px; vertical-align: -10px; background: #ddd; }
  </style>
  <section class="editor-canvas"><div class="page-canvas" data-page-count="2" data-page-height="300" data-page-stride="320"><div class="page-flow">
    <ol>
      <li><p>折り返す長い項目の文章がここで次の行へ続いていく</p></li>
      <li><p><img class="ProseMirror-separator" alt=""><span class="ML__latex"><span class="ML__strut"></span><span class="ML__strut--bottom"></span><span class="ML__base"><span class="frac"><span>x+1</span><span>x−1</span></span></span></span></p></li>
      <li style="margin-top: 92px"><p><img class="ProseMirror-separator" alt=""><span class="wide"></span></p></li>
    </ol>
  </div></div></section>`;

test("a list number is measured on its item's first line, on the page that line is on", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 640 });
  await page.setContent(NUMBERS);
  const { textRuns } = await captureEditorPages(page, [0, 1], { captureImages: false });
  const numbers = (index: number) => (textRuns.get(index) ?? []).filter((run) => /^\d+\.$/.test(run.str));
  // Where Chromium puts each first line's baseline: a zero-size inline box placed at its start.
  const baselines = await page.evaluate(() => Array.from(document.querySelectorAll("li > p")).map((p) => {
    const probe = document.createElement("span");
    probe.style.cssText = "display:inline-block;width:0;height:0";
    p.prepend(probe);
    const baseline = probe.getBoundingClientRect().bottom - document.querySelector(".page-canvas")!.getBoundingClientRect().top;
    probe.remove();
    return baseline;
  }));
  // The third item's first line is on page 1 though its formula runs past the page's foot (300px).
  expect(baselines[2]).toBeLessThan(300);
  expect(numbers(0).map((run) => run.str)).toEqual(["1.", "2.", "3."]);
  expect(numbers(1)).toEqual([]);
  numbers(0).forEach((run, index) => expect(Math.abs(run.baselineY - baselines[index]!)).toBeLessThan(0.75));

  // Against a PDF that draws the numbers on those baselines nothing is off, and a number drawn a line
  // lower is still found.
  const pdfOf = (shift: number): PdfTextItem[] => numbers(0).map((run, index) => ({
    pageIndex: 0, str: run.str, x: run.x, baselineY: baselines[index]! + (index === 1 ? shift : 0), width: run.width, height: run.height, fontName: "f",
  }));
  expect(comparePageTextPositions(0, numbers(0), pdfOf(0)).maxDyPx).toBeLessThan(0.75);
  expect(comparePageTextPositions(0, numbers(0), pdfOf(20)).unmatchedSamples.join(" ")).toContain("2.");
});

test("a list number remains on an empty first line even when its continuation is on the next page", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 640 });
  await page.setContent(NUMBERS);
  await page.locator("ol").evaluate((ol) => {
    (ol as HTMLElement).style.top = "280px";
    ol.innerHTML = `<li><p style="margin-bottom:32px"><br class="ProseMirror-trailingBreak"></p><p>Continuation</p></li><li><p><br class="ProseMirror-trailingBreak"></p></li>`;
  });
  const { textRuns } = await captureEditorPages(page, [0, 1], { captureImages: false });
  const baselines = await page.evaluate(() => Array.from(document.querySelectorAll("li > p:first-child")).map((p) => {
    const probe = document.createElement("span");
    probe.style.cssText = "display:inline-block;width:0;height:0";
    p.prepend(probe);
    const baseline = probe.getBoundingClientRect().bottom - document.querySelector(".page-canvas")!.getBoundingClientRect().top;
    probe.remove();
    return baseline;
  }));
  const numbers = (index: number) => (textRuns.get(index) ?? []).filter((run) => /^\d+\.$/.test(run.str));
  expect(baselines[0]).toBeLessThan(300);
  expect(baselines[1]).toBeGreaterThan(320);
  expect(textOf(textRuns.get(1))).toContain("Continuation");
  expect(numbers(0).map((run) => run.str)).toEqual(["1."]);
  expect(numbers(1).map((run) => run.str)).toEqual(["2."]);
  expect(Math.abs(numbers(0)[0]!.baselineY - baselines[0]!)).toBeLessThan(0.75);
  expect(Math.abs(numbers(1)[0]!.baselineY - (baselines[1]! - 320))).toBeLessThan(0.75);
});

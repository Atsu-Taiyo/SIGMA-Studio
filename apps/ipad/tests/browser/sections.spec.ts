import { expect, test, type Page } from "@playwright/test";
import { addPage, button, line, LONG, pencil, ready, sample, shapesOf, sheetsOf, text } from "./notebook";

/** The app side of the bridge. The page saves through it, and it can answer that a file of its own was made. */
async function open(page: Page, doc: object, name = "教材") {
  await page.addInitScript(() => {
    const sent: object[] = [];
    Object.assign(window, { sent, webkit: { messageHandlers: { notebook: { postMessage: (message: object) => sent.push(message) } } } });
  });
  await page.goto("/");
  await page.waitForFunction(() => (window as unknown as { sent: { action: string }[] }).sent.some(m => m.action === "ready"));
  await again(page, doc, name);
}
async function again(page: Page, doc: object, name = "教材", session = "s") {
  await page.evaluate(detail => { (window as unknown as { sent: object[] }).sent.length = 0; window.dispatchEvent(new CustomEvent("sigma-open", { detail })); }, { json: JSON.stringify(doc), name, session });
  await ready(page);
}
const saves = async (page: Page) => (await page.evaluate(() => (window as unknown as { sent: { action: string; json?: string; separate?: boolean }[] }).sent.filter(m => m.action === "save")))
  .map(({ json, separate }) => ({ separate, doc: JSON.parse(json!) }));
const latest = async (page: Page) => (await saves(page)).at(-1)!;
/** Every line of the body, every running line and every figure, with the place where it is drawn. */
const layout = (page: Page) => page.evaluate(() => {
  const canvas = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!, origin = canvas.getBoundingClientRect();
  const place = ({ x, y, width, height }: DOMRect) => [x - origin.x, y - origin.y, width, height];
  const lines: (string | number)[][] = [], figures: Record<string, number[]> = {};
  const texts = document.createTreeWalker(canvas, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    // The mark of a break is on the screen only.
    if (texts.currentNode.parentElement!.closest("[data-page-break-marker]")) continue;
    const range = document.createRange();
    range.selectNodeContents(texts.currentNode);
    for (const rect of range.getClientRects()) if (rect.width) lines.push([texts.currentNode.textContent!.slice(0, 12), ...place(rect)]);
  }
  for (const el of canvas.querySelectorAll<HTMLElement>("[data-overlay-shape-id]")) figures[el.dataset.overlayShapeId!] = place(el.getBoundingClientRect());
  return { pages: canvas.dataset.pageCount, lines, figures };
});
/** The same, with every place to less than half a pixel. */
const near = (value: unknown): unknown => typeof value === "number" ? expect.closeTo(value, 0) : Array.isArray(value) ? value.map(near)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, each]) => [key, near(each)])) : value;

const broken = { pagination: { break: true } };
const rectangle = (id: string, y: number, more: object = {}) => ({ id, type: "geo", x: 520, y, props: { w: 90, h: 40, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" }, ...more });
const region = (block: object) => ({ enabled: true, heightMm: 9, offsetMm: 8, showOnFirstPage: true, blocks: [block] });
/** Two breaks by hand, a text long enough for a page of its own, a header, a footer with numbers, and figures of every kind. */
function material(columnCount = 1) {
  const long = Array.from({ length: 14 }, (_, i) => text(`l${i}`, LONG));
  const doc = sample([text("a", "一枚目の本文"), text("b", "その続き"), { ...text("c", "二枚目の本文"), ...broken }, ...long, { ...text("z", "最後の紙"), ...broken }],
    [rectangle("free", 260), rectangle("paper", 40, { anchor: { type: "page" }, locked: true }), rectangle("tied", 300, { anchor: { type: "block", blockId: "z", dy: 12 } })]) as { pageLayout: Record<string, unknown> };
  return { ...doc, pageLayout: { ...doc.pageLayout, preset: "B5", orientation: "landscape", pageSize: { widthMm: 257, heightMm: 182 }, marginsMm: { top: 27, right: 31, bottom: 24, left: 23 }, background: "grid",
    flow: { type: "columns", columnCount, columnGapMm: 11 },
    header: region(text("head", "数学 小テスト {title}")), footer: region(text("foot", "{page} / {total}")) } };
}
/** The same material as a note of version 2.1: its pages are cut into sheets when it opens. */
const note = (doc: ReturnType<typeof material>) => ({ ...doc, version: "2.1" });

// Unsteady: on a busy machine a figure is tied to the text before the letters are there, and moves. The desktop app has it mended (#1107).
for (const columns of [1, 2]) test(`the cutting changes nothing on the paper (${columns})`, { tag: "@unsteady" }, async ({ page }) => {
  await open(page, material(columns));
  // Again, now that the letters are there: where they come late, a figure which is not tied to the text moves by a pixel.
  await again(page, material(columns), "教材", "r");
  const before = await layout(page);
  expect(Number(before.pages)).toBeGreaterThan(columns === 1 ? 3 : 1);
  expect(Object.keys(before.figures).sort()).toEqual(["free", "paper", "tied"]);
  const shown = before.lines.join("\n");
  for (const words of ["一枚目の本文", "二枚目の本文", "最後の紙", "数学 小テスト", "改行の確認", " / ", LONG.slice(0, 12)]) expect(shown).toContain(words);
  await again(page, note(material(columns)), "教材", "t");
  expect(await layout(page)).toEqual(near(before));
});

test("a note of the first builds opens as it was, and is kept in the settled form once it is written on", async ({ page }) => {
  const ink = (id: string, x: number, y: number, pin?: object) => ({ id, type: "line", x, y, stackLayer: "foreground", props: { kind: "freehand", closed: false, color: "#1e263b", dash: "solid", size: "xl",
    strokeScale: .5, strokeOpacity: 1, points: [{ x: 0, y: 0 }, { x: 40, y: 12 }, { x: 90, y: -4 }], ink: { brush: "pen", width: 2.5, ...(pin && { pin }) } } });
  const doc = material(), sheet = { type: "sheet", sectionId: "s_2", leaf: 0, dx: 120, dy: 150 };
  const shapes = [...doc.pageLayout.overlay.overlaySnapshot.shapes, ink("on_sheet", 0, 0, sheet), ink("on_text", 0, 0, { type: "text", blockId: "b", offset: 1, dx: 0, dy: 20 }), ink("loose", 400, 300)];
  await open(page, { ...note(doc), pageLayout: { ...doc.pageLayout, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } },
    sections: [{ id: "s_1", startBlockId: "a" }, { id: "s_2", startBlockId: "c", background: "lines" }, { id: "s_3", startBlockId: "z" }] } });
  const before = await layout(page);
  expect(Object.keys(before.figures).sort()).toEqual(["free", "loose", "on_sheet", "on_text", "paper", "tied"]);
  // Opening it alone writes nothing.
  await page.waitForTimeout(1500);
  expect(await saves(page)).toEqual([]);
  await pencil(page, line(200, 260, 380, 280));
  await expect.poll(async () => (await saves(page)).length).toBeGreaterThan(0);
  const saved = (await latest(page)).doc;
  expect(saved.pageLayout.sections).toBeUndefined();
  expect(sheetsOf(saved)).toMatchObject([{ id: "s_1" }, { id: "s_2", background: "lines" }, { id: "s_3" }]);
  const [onSheet, onText, loose, written] = saved.ink.chunks.flatMap((chunk: { strokes: object[] }) => chunk.strokes);
  expect([onSheet, onText, loose, written].map(stroke => stroke.pin.type)).toEqual(["sheet", "text", "free", expect.stringMatching(/sheet|text/)]);
  expect(onSheet.pin).toEqual(sheet);
  await again(page, saved, "教材", "t");
  const { figures: { [written.id]: _new, ...figures }, ...paper } = await layout(page);
  expect({ ...paper, figures }).toEqual(near(before));
});

test("opening a material of the desktop app does not write to it", async ({ page }) => {
  await open(page, material());
  // The figure without an anchor is tied to the text a moment after the page has settled.
  await page.waitForTimeout(1500);
  expect(await saves(page)).toEqual([]);
});

test("a material stays 2.0 while its text is edited and its pages are moved", async ({ page }) => {
  await open(page, material());
  await addPage(page);
  await expect.poll(async () => (await saves(page)).length).toBeGreaterThan(0);
  const { doc, separate } = await latest(page);
  expect(separate).toBeUndefined();
  expect(doc.version).toBe("2.0");
  expect(sheetsOf(doc)).toEqual([]);
  expect(doc.content.filter((block: { pagination?: object }) => block.pagination)).toHaveLength(3);
  expect(doc.pageLayout).toMatchObject({ marginsMm: material().pageLayout.marginsMm, header: { enabled: true }, background: "grid" });
});

test("a stroke on a material goes into a note of its own", async ({ page }) => {
  await open(page, material());
  await pencil(page, line(200, 260, 380, 280));
  await expect.poll(async () => (await saves(page)).length).toBeGreaterThan(0);
  const first = await latest(page);
  expect(first.separate).toBe(true);
  expect(first.doc.version).toBe("2.1");
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-separated", { detail: { from: "教材", to: "教材（iPad）" } })));
  await expect(page.getByText("書き込みは「教材（iPad）」に保存しています")).toBeVisible();
  await pencil(page, line(200, 320, 380, 340));
  await expect.poll(async () => shapesOf((await latest(page)).doc).length).toBe(5);
  expect((await latest(page)).separate).toBeUndefined();
  // The new file opens as it was left.
  const { doc } = await latest(page), before = await layout(page);
  await again(page, doc, "教材（iPad）", "t");
  expect(await layout(page)).toEqual(near(before));
});

test("a figure fixed to the paper goes with its sheet", async ({ page }) => {
  const doc = material();
  const shapes = [rectangle("on-last", 0, { anchor: { type: "page" }, locked: true })];
  await open(page, { ...doc, pageLayout: { ...doc.pageLayout, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } } } });
  const { stride, pages } = await page.evaluate(() => {
    const { pageStride, pageCount } = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!.dataset;
    return { stride: Number(pageStride), pages: Number(pageCount) };
  });
  shapes[0].y = (pages - 1) * stride + 50;
  await again(page, { ...doc, pageLayout: { ...doc.pageLayout, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } } } }, "教材", "t");
  // A new sheet between the first and the second moves the last one down by a page.
  await addPage(page);
  await expect.poll(async () => (await saves(page)).length).toBeGreaterThan(0);
  expect((await latest(page)).doc.pageLayout.overlay.overlaySnapshot.shapes[0].y).toBeCloseTo(pages * stride + 50, 0);
});

test("taking away a break in the text joins the two sheets", async ({ page }) => {
  await open(page, material());
  const before = await page.locator(".editor-canvas .page-canvas").getAttribute("data-page-count");
  // The marks of the breaks are shown with the tools of the desktop app.
  await button(page, "テキスト・数式").click();
  await button(page, "書式").click();
  await button(page, "書式・数式ツール").click();
  const mark = page.locator(".editor-canvas .page-break-marker[data-page-break-block-id=z]").first();
  await mark.hover();
  await mark.getByRole("button").click();
  await expect.poll(async () => (await saves(page)).length).toBeGreaterThan(0);
  const { doc } = await latest(page);
  expect(doc.version).toBe("2.0");
  expect(doc.content.filter((block: { pagination?: object }) => block.pagination).map((block: { id: string }) => block.id)).toEqual(["c"]);
  await expect.poll(() => page.locator(".editor-canvas .page-canvas").getAttribute("data-page-count")).toBe(String(Number(before) - 1));
});

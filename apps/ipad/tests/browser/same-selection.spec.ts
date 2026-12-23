import { devices, expect, test, type Page } from "@playwright/test";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import "../../../desktop/tests/electron/node-mathlive";
import { CHOICES, FIGURE_ASSETS, FIGURES, type Choice } from "../../../desktop/tests/helpers/chosen-figures";
import { openInApp } from "./fixtures";
import { material } from "./material";
import { button, stylus } from "./notebook";

/**
 * What is chosen in a note looks as in the editor of the material. The same page of figures is open in both, the same
 * ones are chosen by hand, and what the browser draws around them is compared: the place and the size of each frame,
 * handle and number, and everything its style comes to. `notebook/same-selection.test.tsx` compares the elements alone.
 */
test.describe.configure({ mode: "default" });
let editor: Page, note: Page;
test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  const { project } = test.info(), dir = join(project.outputDir, "pc-page"), doc = material(FIGURES, FIGURE_ASSETS);
  await promisify(execFile)(process.execPath, [join(__dirname, "pc-page/build.mjs"), dir]);
  editor = await browser.newPage({ ...devices["Desktop Safari"], viewport: { width: 1500, height: 1400 }, locale: "ja-JP" });
  await editor.route("http://editor.test/**", route => route.fulfill({ path: join(dir, new URL(route.request().url()).pathname) }));
  await editor.goto("http://editor.test/index.html");
  await editor.waitForFunction(() => "openMaterial" in window);
  await editor.evaluate(doc => (window as unknown as { openMaterial(doc: object): void }).openMaterial(doc), JSON.parse(JSON.stringify(doc)));
  await expect(editor.locator(".sigma-studio-editor-loading-cover")).toHaveCount(0, { timeout: 20_000 });
  // The bar of what is chosen would lie over the next figure.
  await editor.addStyleTag({ content: ".selection-action-popover { visibility: hidden !important; pointer-events: none !important }" });
  // A window in which the paper is as large as in the editor.
  note = await browser.newPage({ ...project.use, viewport: { width: 812, height: 1194 } });
  await openInApp(note, doc);
  for (const page of [editor, note]) expect(await zoom(page)).toBeCloseTo(1, 2);
});
test.afterAll(async () => { await editor?.close(); await note?.close(); });

const paper = (page: Page) => page.locator(".page-canvas").first();
const zoom = (page: Page) => paper(page).evaluate((el: HTMLElement) => el.getBoundingClientRect().width / el.offsetWidth);
/** Where a figure is pressed to be chosen: on its line, or in the middle of one which is a whole. `edge`: on that line of a solid. */
const placeOf = (page: Page, id: string, edge?: number) => page.locator(`.page-canvas [data-overlay-shape-id="${id}"]`).first().evaluate((el, [id, of]): [number, number] => {
  const box = el.getBoundingClientRect(), line = ["image", "table", "graph", "scene", "text"].includes(id) ? undefined : el.querySelector<SVGGeometryElement>(of);
  if (!line) return [box.left + box.width / 2, box.top + box.height / 2];
  const at = line.getPointAtLength(line.getTotalLength() * .3).matrixTransform(line.getScreenCTM()!);
  return [at.x, at.y];
}, [id, edge === undefined ? "svg :is(path, polygon, polyline, line, rect, ellipse)" : `[data-solid-edge="${edge}"]`]);
/** A place of the paper where nothing lies. */
const margin = (page: Page) => paper(page).evaluate((el): [number, number] => { const { left, top } = el.getBoundingClientRect(); return [left + 620, top + 1060]; });
const frames = (page: Page) => page.locator(".page-canvas .overlay-selection-box");

async function chooseInEditor({ ids, crop, edge }: Choice) {
  // Nothing is chosen, nor cut, any more.
  for (let i = 0; i < 2; i++) await editor.keyboard.press("Escape");
  await editor.mouse.click(...await margin(editor));
  await expect(frames(editor)).toHaveCount(0);
  for (const [i, id] of ids.entries()) {
    const key = i ? "Shift" : "ControlOrMeta";
    await editor.keyboard.down(key); await editor.mouse.click(...await placeOf(editor, id)); await editor.keyboard.up(key);
  }
  if (crop) await editor.mouse.dblclick(...await placeOf(editor, ids[0]));
  if (edge !== undefined) await editor.mouse.click(...await placeOf(editor, ids[0], edge));
  await editor.mouse.move(2, 2);
  await expect(frames(editor)).not.toHaveCount(0);
  await editor.waitForTimeout(200);
}
async function chooseInNote({ ids, crop, edge }: Choice) {
  const tap = async (line?: number) => { await note.waitForTimeout(550); await note.touchscreen.tap(...await placeOf(note, ids[0], line)); };
  if (ids.length === 1) await tap();
  else {
    const boxes = await Promise.all(ids.map(async id => (await note.locator(`.page-canvas [data-overlay-shape-id="${id}"]`).first().boundingBox())!));
    const [l, t, r, b] = [Math.min(...boxes.map(b => b.x)) - 12, Math.min(...boxes.map(b => b.y)) - 12, Math.max(...boxes.map(b => b.x + b.width)) + 12, Math.max(...boxes.map(b => b.y + b.height)) + 12];
    await button(note, "なげなわ").tap();
    await stylus(note, [[l, t], [r, t], [r, b], [l, b], [l, t + 2]]);
  }
  if (crop) await note.locator(".notebook-actions").getByRole("button", { name: "切り抜く" }).tap();
  if (edge !== undefined) await tap(edge);
  await note.waitForTimeout(250);
}
/** What a style says beside how it looks: who takes the pointer, and values which are only named. */
const UNSEEN = "^(--|pointer-events|accent-color|-webkit-tap-highlight-color)";
/** What the browser draws around the choice, and to cut a graph: each frame, handle and number with its place on the paper, and all that its style comes to. */
const look = (page: Page) => page.evaluate(unseen => {
  const canvas = document.querySelector(".page-canvas")!, paper = canvas.getBoundingClientRect(), skip = new RegExp(unseen), place = /^(top|right|bottom|left|inset)/;
  const style = (el: Element, part?: string) => {
    const all = getComputedStyle(el, part);
    // Where an element lies is measured. What is drawn before and after it has no place but this.
    return Object.fromEntries(Array.from(all).filter(name => !skip.test(name) && (part || !place.test(name))).map(name => [name, all.getPropertyValue(name)]));
  };
  return Array.from(canvas.querySelectorAll(`.overlay-selection-box, .overlay-selection-box *, .overlay-shape-dimension-label, .overlay-snap-guides > *, .overlay-snap-guides g > *, .cropping :is(rect[stroke-dasharray], circle:not([fill="transparent"]))`), el => {
    const { left, top, width, height } = el.getBoundingClientRect(), label = el.classList.contains("overlay-shape-dimension-label");
    return { is: `${el.tagName} ${(el.getAttribute("class") ?? "").replace(/\s+/g, " ").trim()} ${label ? el.textContent : ""}`.trim(), at: [left - paper.left, top - paper.top, width, height],
      style: style(el), before: style(el, "::before"), after: style(el, "::after") };
  }).sort((a, b) => a.is < b.is ? -1 : a.is > b.is ? 1 : a.at[0] - b.at[0] || a.at[1] - b.at[1]);
}, UNSEEN);

/** The handles which are seen, but have no grip of the note where they lie. */
const withoutGrip = () => paper(note).evaluate(canvas => {
  const middle = (el: Element) => { const { left, top, width, height } = el.getBoundingClientRect(); return { x: left + width / 2, y: top + height / 2 }; };
  const grips = Array.from(canvas.querySelectorAll("[data-grip]"), middle), seen = ["rotate", "point", "line-insert", "resize", "crop"].map(name => `.overlay-${name}-handle:not(.hit-only)`).join();
  // The middle of a handle lies up to 1.5 px inside the edge which it stands on, and that of a cut corner 3 px.
  return Array.from(canvas.querySelectorAll(seen)).filter(handle => { const { x, y } = middle(handle); return !grips.some(grip => Math.hypot(grip.x - x, grip.y - y) < 5); }).map(handle => handle.getAttribute("class"));
});

for (const [name, choice] of Object.entries(CHOICES)) test(`${name}: the frame and its handles are those of the editor of the material`, async () => {
  await Promise.all([chooseInEditor(choice), chooseInNote(choice)]);
  const [there, here] = await Promise.all([look(editor), look(note)]);
  expect(here.map(part => part.is)).toEqual(there.map(part => part.is));
  for (const [i, { is, at, ...drawn }] of here.entries()) {
    const { at: place, is: _, ...own } = there[i];
    expect(at, is).toEqual(place.map(n => expect.closeTo(n, 1)));
    expect(drawn, is).toEqual(own);
  }
  if (name !== "locked") expect(await withoutGrip()).toEqual([]);
});

/** Pulled by a mouse in both, and held there while they are looked at. Then it goes back to where it was. */
async function pulled(pull: (page: Page) => Promise<[from: [number, number], to: [number, number]]>, shown: string) {
  const seen = [];
  for (const page of [editor, note]) {
    const [from, to] = await pull(page);
    await page.mouse.move(...from); await page.mouse.down();
    await page.mouse.move(...to, { steps: 8 });
    await expect(page.locator(".overlay-snap-guides " + shown)).not.toHaveCount(0);
    seen.push((await look(page)).filter(({ is }) => /^(g|line|polyline|circle)\b/i.test(is)));
    await page.mouse.move(...from, { steps: 8 }); await page.mouse.up();
  }
  // The paper of the note is as good as as large as that of the editor: a handle is 4.00007 wide in one, and 4 in the other.
  const [there, here] = seen.map(parts => JSON.parse(JSON.stringify(parts), (_, value) => typeof value === "string" ? value.replace(/\d+\.\d+/g, n => String(+(+n).toFixed(2))) : value) as typeof parts);
  expect(here.map(({ is }) => is)).toEqual(there.map(({ is }) => is));
  for (const [i, { is, at, ...drawn }] of here.entries()) {
    const { at: place, is: _, ...own } = there[i];
    expect(at, is).toEqual(place.map(n => expect.closeTo(n, 0)));
    expect(drawn, is).toEqual(own);
  }
}
test("a figure which is dragged shows the guides of the editor of the material", async () => {
  await Promise.all([chooseInEditor({ ids: ["one"] }), chooseInNote({ ids: ["one"] })]);
  // Its left side lies below that of the figures above it, and is held there.
  await pulled(async page => { const [x, y] = await placeOf(page, "one"); return [[x, y], [x + 4, y + 21]]; }, ".overlay-snap-guide-line");
});
test("the end of a line shows where it can be joined to a figure, as in the editor of the material", async () => {
  await Promise.all([chooseInEditor({ ids: ["line"] }), chooseInNote({ ids: ["line"] })]);
  await pulled(async page => {
    const canvas = (await paper(page).boundingBox())!, on = (x: number, y: number): [number, number] => [canvas.x + x, canvas.y + y];
    return [on(740, 150), on(484, 353)];
  }, ".overlay-connection-guide .active");
});

for (const id of ["text", "table", "callout"]) test(`${id}: the frame stays while it is written in, without the handles which do not move it then`, async () => {
  await chooseInNote({ ids: [id] });
  const place = await frames(note).last().boundingBox();
  await note.locator(".notebook-actions").getByRole("button", { name: "編集", exact: true }).tap();
  await expect(note.locator(".notebook-shape-editor")).toBeVisible();
  expect(await frames(note).last().boundingBox()).toEqual(Object.fromEntries(Object.entries(place!).map(([name, n]) => [name, expect.closeTo(n, 0)])));
  await expect(note.locator(".page-canvas :is(.overlay-rotate-handle, .overlay-point-handle, .overlay-resize-handle)").filter({ visible: true })).toHaveCount(0);
  await note.getByRole("button", { name: "閉じる", exact: true }).tap();
  await expect(note.locator(".notebook-shape-editor")).toHaveCount(0);
});

test("on a larger paper the line of the frame, its handles and the size are as large on the screen as before", async () => {
  const sizes = () => paper(note).evaluate(canvas => {
    const of = (name: string) => canvas.querySelector<HTMLElement>(name)!, frame = of(".overlay-selection-box");
    const parts = [".overlay-resize-handle.nw", ".overlay-rotate-handle", ".overlay-shape-dimension-label"].map(name => { const { width, height } = of(name).getBoundingClientRect(); return [width, height]; });
    return [[parseFloat(getComputedStyle(frame).borderTopWidth) * frame.getBoundingClientRect().width / frame.offsetWidth], ...parts];
  });
  await chooseInNote({ ids: ["rectangle"] });
  const before = await sizes();
  await note.setViewportSize({ width: 1500, height: 1194 });
  await expect.poll(() => zoom(note)).toBeGreaterThan(1.3);
  await chooseInNote({ ids: ["rectangle"] });
  expect(await sizes()).toEqual(before.map(size => size.map(n => expect.closeTo(n, 1))));
});

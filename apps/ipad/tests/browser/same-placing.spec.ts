import { expect, test, type Page } from "@playwright/test";
import { join } from "node:path";
import { openInApp } from "./fixtures";
import { hover, touch, zoomed } from "./fingers";
import { kept, material, type Kept } from "./material";
import { button, LONG, onScreen, settled, shapesOf, stylus, text, type At } from "./notebook";
import { alikeParts, looks, materialOf, onPaper, openEditor, within, zoom } from "./pc-page/page";
import { area, asked, idle, ORIGIN, press, take, type Hand, type Part } from "./placing";

/**
 * A graph, a 3D figure and a table go to the paper of a note in the steps of the editor of the material. The same page of
 * text is open in both, and the same is done by hand in each: with the mouse there, with a finger and with the pencil
 * here. What is seen at each step is compared, and what is kept in the end.
 */
test.describe.configure({ mode: "default" });
/** Lines of text, on which the parts are hung. */
const PAGE = material([], {}, ["p_a", "p_b", "p_c", "p_d"].map(id => text(id, LONG)));
let editor: Page, note: Page;
test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  const { project } = test.info();
  editor = await openEditor(browser, join(project.outputDir, "pc-page-placing"), PAGE);
  // The bar and the settings of what is chosen would lie over the next area.
  await editor.addStyleTag({ content: ".selection-action-popover, .graph-inspector { visibility: hidden !important; pointer-events: none !important }" });
  // A window in which the whole page is seen, as large as in the editor.
  note = await browser.newPage({ ...project.use, viewport: { width: 812, height: 1400 } });
  await openInApp(note, PAGE);
  for (const page of [editor, note]) expect(await zoom(page)).toBeCloseTo(1, 2);
});
test.afterAll(async () => { await editor?.close(); await note?.close(); });

const drawnIn = (page: Page) => page.locator(".page-canvas .overlay-shape[data-overlay-shape-id]:not(.notebook-preview *, .overlay-insert-preview-shape)");
/** Takes the part in the editor of the material, and holds the mouse where the area ends. */
async function pullInEditor(part: Part, from: At, to: At) {
  await editor.getByRole("button", { name: part, exact: true }).click();
  const [a, b] = await onPaper(editor, [from, to]);
  await editor.mouse.move(...a);
  await editor.mouse.down();
  await editor.mouse.move(...b, { steps: 6 });
}
const pointInEditor = async (at: At) => { const [place] = await onPaper(editor, [at]); await editor.mouse.move(...place, { steps: 3 }); };
/** Nothing is chosen in the editor any more. */
const clearChoice = async () => { await editor.mouse.move(2, 2); await editor.keyboard.press("Escape"); await settled(editor); };
/** Nothing is on the paper of the editor any more, whatever was open. */
async function clearEditor() {
  await editor.mouse.move(2, 2);
  for (let i = 0; i < 3; i++) await editor.keyboard.press("Escape");
  for (let i = 0; i < 4 && await drawnIn(editor).count(); i++) { await editor.keyboard.press("ControlOrMeta+z"); await settled(editor); }
  await expect(drawnIn(editor)).toHaveCount(0);
}
/** What is kept of a part, with the names which each side gives numbered in their order, and where it lies: all of that in pixels of the paper, with the origin of a graph and the length of one unit in it. */
function parts(shapes: Kept[]) {
  const names: string[] = [], known = JSON.stringify(PAGE);
  const named: Kept[] = JSON.parse(JSON.stringify(shapes).replace(/\b((?:[a-z]+_)+)[0-9a-z]+(?:-[0-9a-z]+)+\b/g, (name, kind) => {
    if (known.includes(name)) return name;
    if (!names.includes(name)) names.push(name);
    return `${kind}#${names.indexOf(name)}`;
  }));
  return named.map(({ x, y, anchor, props: { w, h, spec, ...props }, ...shape }: Record<string, any>) => {
    const { dx, dy, line, ...hangs } = anchor, { viewBox, width, height, ...shows } = spec ?? {}, where: Record<string, number> = { x, y, w, h, dx, dy, lineDy: line.dy };
    if (viewBox) {
      const [left, right, bottom, top] = ["xMin", "xMax", "yMin", "yMax"].map(name => +viewBox[name]), unit = [w / (right - left), h / (top - bottom)];
      Object.assign(where, { width, height, originX: x - left * unit[0], originY: y + top * unit[1], unitX: unit[0], unitY: unit[1] });
    }
    return { where, what: { ...shape, props, shows, hangs, line: line.index } };
  });
}
/** A finger and a mouse are at whole pixels of the screen, and neither paper begins at one. */
const OFF = 1.5;
const near = (where: Record<string, number>, off: number) => Object.fromEntries(Object.entries(where).map(([name, value]) => [name, within(value, off)]));
/** The same is kept in both. A pixel of the screen is more of the paper where the note is zoomed out. */
async function same(count = 1, scale = 1) {
  const own = parts(await kept(note));
  expect(own).toHaveLength(count);
  await expect(drawnIn(editor)).toHaveCount(count);
  await expect.poll(async () => parts(shapesOf(await materialOf(editor)))).toEqual(own.map(({ what, where }) => ({ what, where: near(where, OFF / Math.min(scale, 1)) })));
  return own;
}

const FROM: At = [160, 180], TO: At = [460, 380], IN: At = [235, 330];
const CASES: [name: string, part: Part, from: At, to: At, origin?: At, scale?: number][] = [
  ["a graph from its top left", "グラフ", FROM, TO, IN], ["a graph from its bottom right", "グラフ", TO, FROM, IN],
  ["a graph from its top right", "グラフ", [460, 180], [160, 380], [400, 200]], ["a graph from its bottom left", "グラフ", [160, 380], [460, 180], [180, 366]],
  ["a graph whose origin is in a corner", "グラフ", FROM, TO, [162, 377]],
  ["a graph from an area which is too small for it", "グラフ", [300, 300], [312, 305], [340, 320]],
  ["a graph over the right edge of the paper", "グラフ", [690, 500], [800, 640], [740, 560]], ["a graph over the left edge of the paper", "グラフ", [90, 500], [-6, 620], [30, 560]],
  ["a graph over the bottom of the paper", "グラフ", [300, 1010], [470, 1140], [360, 1080]],
  ["a graph on a note which is zoomed in", "グラフ", [240, 340], [440, 480], [300, 440], 1.6], ["a graph on a note which is zoomed out", "グラフ", FROM, TO, IN, .6],
  ["a 3D figure", "3D教材", [200, 240], [470, 400]], ["a 3D figure from its bottom right", "3D教材", [470, 400], [200, 240]], ["a small 3D figure", "3D教材", [200, 240], [212, 245]],
  ["a table", "表", [200, 240], [470, 400]], ["a table from its bottom right", "表", [470, 400], [200, 240]], ["a table by one press", "表", [200, 240], [200, 240]],
];
for (const [name, part, from, to, origin, scale] of CASES) test(`${name} is the same as in the editor of the material`, async () => {
  if (scale) { await zoomed(note, scale); await settled(note); expect(await zoom(note)).toBeCloseTo(scale, 1); }
  await pullInEditor(part, from, to);
  await editor.mouse.up();
  if (origin) { await pointInEditor(origin); await editor.mouse.down(); await editor.mouse.up(); }
  await expect(drawnIn(editor)).toHaveCount(1);
  for (const by of ["finger", "pencil"] as Hand[]) {
    await take(note, part);
    if (from.join() === to.join()) await press(note, from, by); else await area(note, from, to, by);
    if (origin) { await expect(asked(note, ORIGIN)).toBeVisible(); await press(note, origin, by); }
    await idle(note);
    const own = await same(1, scale);
    // All steps go with one undo, and come back with one.
    await button(note, "取り消す").tap();
    await expect(drawnIn(note)).toHaveCount(0);
    expect(await kept(note)).toEqual([]);
    await button(note, "やり直す").tap();
    await expect(drawnIn(note)).toHaveCount(1);
    expect(parts(await kept(note))).toEqual(own);
    await button(note, "取り消す").tap();
    await expect(drawnIn(note)).toHaveCount(0);
    // A finger right after the pencil is the hand which writes.
    if (by === "pencil") await note.waitForTimeout(600);
  }
  if (scale) { await zoomed(note, 1 / scale); await settled(note); expect(await zoom(note)).toBeCloseTo(1, 1); }
  await clearEditor();
});

/** The area with what will be in it, and a table with the cells it would have. */
const AREA = ".overlay-insert-preview-frame, .overlay-insert-preview-shape, .overlay-insert-preview-shape *", CELLS = ".table-grid-placement-lines, .table-placement-hint";
const seen = async (page: Page, part: Part) => {
  const shape = page.locator(".overlay-insert-preview-shape");
  await expect(shape).toBeVisible();
  // Its letters come when they are used for the first time.
  await settled(page);
  await page.evaluate(async () => { await document.fonts.ready; });
  // The editor of the material shows a table on top of its window, and the rest on its paper.
  return part === "表" ? { parts: await looks(page, CELLS, "body"), cells: await shape.evaluate((el: HTMLElement) => [el.dataset.tablePreviewRows, el.dataset.tablePreviewColumns]) } : { parts: await looks(page, AREA) };
};
/** A finger or the pencil comes down, moves and lifts, one after the other. */
const steps = {
  finger: { down: (at: At) => touch(note, "touchStart", at), move: (at: At) => touch(note, "touchMove", at), up: (at: At) => touch(note, "touchEnd", at) },
  pencil: { down: (at: At) => stylus(note, [at], { lift: false }), move: (at: At) => stylus(note, [at, at], { down: false, lift: false }), up: (at: At) => stylus(note, [at], { down: false }) },
};
const undone = async () => { await button(note, "取り消す").tap(); await expect(drawnIn(note)).toHaveCount(0); };
for (const [part, from, to] of [["グラフ", FROM, TO], ["グラフ", TO, FROM], ["3D教材", [200, 240], [470, 400]], ["表", [200, 240], [470, 400]], ["表", [470, 400], [200, 240]]] as [Part, At, At][])
  test(`${part}: the area from ${from} to ${to} looks as in the editor of the material while it is pulled`, async () => {
    await pullInEditor(part, from, to);
    const there = await seen(editor, part);
    await editor.mouse.up();
    for (const by of ["finger", "pencil"] as Hand[]) {
      await take(note, part);
      const [a, b] = await onScreen(note, [from, to]), half: At = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      await steps[by].down(a); await steps[by].move(half); await steps[by].move(b);
      const here = await seen(note, part);
      alikeParts(here.parts, there.parts, OFF);
      expect(here.cells).toEqual(there.cells);
      await steps[by].up(b);
      if (part === "グラフ") await note.locator("[data-toast]").getByRole("button").tap();
      await idle(note);
      await undone();
      if (by === "pencil") await note.waitForTimeout(600);
    }
    await clearEditor();
  });

test("a table is seen under the pencil before it touches the paper, as under the mouse in the editor of the material", async () => {
  await editor.getByRole("button", { name: "表", exact: true }).click();
  await pointInEditor([300, 420]);
  const there = await seen(editor, "表");
  await take(note, "表");
  const [at, next] = await onScreen(note, [[200, 300], [300, 420]]);
  await hover(note, at); await hover(note, next);
  const here = await seen(note, "表");
  alikeParts(here.parts, there.parts, OFF);
  expect(here.cells).toEqual(there.cells);
  // It is on the paper only.
  await hover(note, [400, 60]);
  await expect(note.locator(".overlay-insert-preview-shape")).toHaveCount(0);
  await note.locator("[data-toast]").getByRole("button").tap();
  await idle(note);
  await clearEditor();
});

/** The axes which come up where the origin would be, and the sign on it. */
const AXES = ".graph-origin-preview, .graph-origin-preview *";
test("the origin looks as in the editor of the material where it is pointed at, and the graph once it is picked", async () => {
  await pullInEditor("グラフ", FROM, TO);
  await editor.mouse.up();
  const there = [];
  for (const place of [IN, [420, 200]] as At[]) {
    await pointInEditor(place);
    await expect(editor.locator(".graph-origin-preview-marker")).toBeVisible();
    await settled(editor);
    there.push(await looks(editor, AXES));
  }
  await editor.mouse.down(); await editor.mouse.up();
  await expect(editor.locator(".graph-origin-preview-marker")).toHaveCount(0);
  await clearChoice();
  const graph = await looks(editor, ".overlay-shape .graph2d-container, .overlay-shape .graph2d-container *");
  for (const by of ["finger", "pencil"] as Hand[]) {
    await take(note, "グラフ");
    await area(note, FROM, TO, by);
    await expect(asked(note, ORIGIN)).toBeVisible();
    const [first, last] = await onScreen(note, [IN, [420, 200]]);
    await steps[by].down(first);
    await expect(note.locator(".graph-origin-preview-marker")).toBeVisible();
    alikeParts(await looks(note, AXES), there[0], OFF);
    await steps[by].move(last);
    await settled(note);
    alikeParts(await looks(note, AXES), there[1], OFF);
    await steps[by].up(last);
    await idle(note);
    await expect(note.locator(".graph-origin-preview-marker")).toHaveCount(0);
    await settled(note);
    alikeParts(await looks(note, ".overlay-shape .graph2d-container, .overlay-shape .graph2d-container *"), graph, OFF);
    await undone();
    if (by === "pencil") await note.waitForTimeout(600);
  }
  await clearEditor();
});

/** The tool of the editor of the material is put down again, or still in hand. */
const armed = (part: Part) => editor.getByRole("button", { name: part, exact: true }).getAttribute("aria-pressed");
const release = () => editor.mouse.up();
/** How it can end before all steps are done, by hand in both. `kept`: what is on the paper then, and `goesOn`: the next area is asked for. */
const ENDS: { name: string; part: Part; there(): Promise<unknown>; here(): Promise<unknown>; kept: number; goesOn?: boolean }[] = [
  { name: "a press is no area for a graph", part: "グラフ", kept: 0,
    there: async () => { await pullInEditor("グラフ", FROM, FROM); await release(); }, here: async () => { await take(note, "グラフ"); await press(note, FROM); } },
  { name: "a press is no area for a 3D figure", part: "3D教材", kept: 0,
    there: async () => { await pullInEditor("3D教材", FROM, FROM); await release(); }, here: async () => { await take(note, "3D教材"); await press(note, FROM); } },
  { name: "Escape while the area is pulled", part: "グラフ", kept: 0, goesOn: true,
    there: async () => { await pullInEditor("グラフ", FROM, TO); await editor.keyboard.press("Escape"); await release(); },
    here: async () => {
      await take(note, "グラフ");
      const [a, b] = await onScreen(note, [FROM, TO]);
      await steps.finger.down(a); await steps.finger.move(b);
      await expect(note.locator(".overlay-insert-preview-frame")).toBeVisible();
      await note.keyboard.press("Escape");
      await expect(note.locator(".overlay-insert-preview-frame")).toHaveCount(0);
      await steps.finger.up(b);
    } },
  { name: "Escape while the origin is asked for", part: "グラフ", kept: 1, goesOn: true,
    there: async () => { await pullInEditor("グラフ", FROM, TO); await release(); await expect(drawnIn(editor)).toHaveCount(1); await editor.keyboard.press("Escape"); },
    here: async () => { await take(note, "グラフ"); await area(note, FROM, TO); await expect(asked(note, ORIGIN)).toBeVisible(); await note.keyboard.press("Escape"); } },
  { name: "a press beside the graph while its origin is asked for", part: "グラフ", kept: 1,
    there: async () => { await pullInEditor("グラフ", FROM, TO); await release(); await expect(drawnIn(editor)).toHaveCount(1); await pointInEditor([600, 700]); await editor.mouse.down(); await release(); },
    here: async () => { await take(note, "グラフ"); await area(note, FROM, TO); await expect(asked(note, ORIGIN)).toBeVisible(); await press(note, [600, 700]); } },
  { name: "an undo while the origin is asked for", part: "グラフ", kept: 0, goesOn: true,
    there: async () => { await pullInEditor("グラフ", FROM, TO); await release(); await expect(drawnIn(editor)).toHaveCount(1); await editor.keyboard.press("ControlOrMeta+z"); },
    here: async () => { await take(note, "グラフ"); await area(note, FROM, TO); await expect(asked(note, ORIGIN)).toBeVisible(); await button(note, "取り消す").tap(); } },
];
for (const { name, part, there, here, kept: count, goesOn } of ENDS) test(`${name} ends as in the editor of the material`, async () => {
  await there();
  await here();
  await expect(drawnIn(note)).toHaveCount(count);
  await same(count);
  if (goesOn) {
    // The tool is still in hand: the next graph is pulled at once.
    const [a, b, o] = await onPaper(editor, [[200, 600], [500, 800], [300, 700]]);
    await editor.mouse.move(...a); await editor.mouse.down(); await editor.mouse.move(...b, { steps: 6 }); await release();
    await editor.mouse.move(...o, { steps: 3 }); await editor.mouse.down(); await release();
    await area(note, [200, 600], [500, 800]);
    await expect(asked(note, ORIGIN)).toBeVisible();
    await press(note, [300, 700]);
    await same(count + 1);
  }
  await idle(note);
  expect(await armed(part)).toBe("false");
  for (let left = count + (goesOn ? 1 : 0); left; left--) { await button(note, "取り消す").tap(); await expect(drawnIn(note)).toHaveCount(left - 1); }
  await clearEditor();
});

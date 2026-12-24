import { expect, test, type Locator, type Page } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { CHOICES, FIGURE_ASSETS, FIGURES, type Choice } from "../../../desktop/tests/helpers/chosen-figures";
import { openInApp } from "./fixtures";
import { kept, material, tab, type Kept } from "./material";
import { button, settled, shapesOf, stylus } from "./notebook";
import { openEditor, placeOf } from "./pc-page/open";

/**
 * What is chosen in a note looks as in the editor of the material. The same page of figures is open in both, the same
 * ones are chosen by hand, and what the browser draws around them is compared: the place and the size of each frame,
 * handle and number, and everything its style comes to; then the tools for them, and what opens from each.
 * `notebook/same-selection.test.tsx` compares the elements alone.
 */
test.describe.configure({ mode: "default" });
let editor: Page, note: Page;
test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  const doc = material(FIGURES, FIGURE_ASSETS);
  editor = await openEditor(browser, test.info(), doc);
  // The bar of what is chosen would lie over the next figure.
  await editor.addStyleTag({ content: ".selection-action-popover { visibility: hidden !important; pointer-events: none !important }" });
  // A window in which the paper is as large as in the editor.
  note = await browser.newPage({ ...test.info().project.use, viewport: { width: 812, height: 1194 } });
  await openInApp(note, doc);
  for (const page of [editor, note]) expect(await zoom(page)).toBeCloseTo(1, 2);
});
test.afterAll(async () => { await editor?.close(); await note?.close(); });

const paper = (page: Page) => page.locator(".page-canvas").first();
const zoom = (page: Page) => paper(page).evaluate((el: HTMLElement) => el.getBoundingClientRect().width / el.offsetWidth);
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
    // The next one is pressed only when this one is chosen: each has a frame, and several have one more around all of them.
    await expect(frames(editor)).toHaveCount(i ? i + 2 : 1);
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
  if (crop) await note.locator(".notebook-actions").getByRole("button", { name: "トリミング" }).tap();
  if (edge !== undefined) await tap(edge);
  await note.waitForTimeout(250);
}
/** What a style says beside how it looks: who takes the pointer, and values which are only named. */
const UNSEEN = "^(--|pointer-events|accent-color|-webkit-tap-highlight-color)";
const AROUND = `.overlay-selection-box, .overlay-selection-box *, .overlay-shape-dimension-label, .overlay-snap-guides > *, .overlay-snap-guides g > *, .cropping :is(rect[stroke-dasharray], circle:not([fill="transparent"]))`;
/** What the browser draws around the choice, and to cut a graph: each frame, handle and number with its place on the paper, and all that its style comes to. */
const look = (page: Page, of = AROUND) => page.evaluate(([unseen, of]) => {
  const canvas = document.querySelector(".page-canvas")!, paper = canvas.getBoundingClientRect(), skip = new RegExp(unseen), place = /^(top|right|bottom|left|inset)/;
  const style = (el: Element, part?: string) => {
    const all = getComputedStyle(el, part);
    // Where an element lies is measured. What is drawn before and after it has no place but this.
    return Object.fromEntries(Array.from(all).filter(name => !skip.test(name) && (part || !place.test(name))).map(name => [name, all.getPropertyValue(name)]));
  };
  return Array.from(canvas.querySelectorAll(of), el => {
    const { left, top, width, height } = el.getBoundingClientRect(), label = el.classList.contains("overlay-shape-dimension-label");
    return { is: `${el.tagName} ${(el.getAttribute("class") ?? "").replace(/\s+/g, " ").trim()} ${label ? el.textContent : ""}`.trim(), text: el.textContent!, at: [left - paper.left, top - paper.top, width, height],
      style: style(el), before: style(el, "::before"), after: style(el, "::after") };
  }).sort((a, b) => a.is < b.is ? -1 : a.is > b.is ? 1 : a.at[0] - b.at[0] || a.at[1] - b.at[1]);
}, [UNSEEN, of] as const);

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
    // A guide of a step on the way may be the one which is seen first.
    await settled(page);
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

/** How a part lies on the page is not how it looks: it is as large at every zoom in the note, and over all else there. Its size is measured, and the cursor is the one of what lies below. */
const LAID = ["transform", "transform-origin", "perspective-origin", "z-index", "width", "height", "inline-size", "block-size", "cursor"];
const drawn = ({ style }: Awaited<ReturnType<typeof look>>[number]) => Object.fromEntries(Object.entries(style).filter(([name]) => !LAID.includes(name)));
/** The same parts at the same places, with the same look. */
function alikeParts(here: Awaited<ReturnType<typeof look>>, there: typeof here) {
  expect(there.length).toBeGreaterThan(0);
  expect(here.map(({ is }) => is)).toEqual(there.map(({ is }) => is));
  for (const [i, part] of here.entries()) {
    expect(part.at, part.is).toEqual(there[i].at.map(n => expect.closeTo(n, 0)));
    expect(drawn(part), part.is).toEqual(drawn(there[i]));
  }
}
/** The pencil above the paper, which it does not touch. */
const hovering = (page: Page, [x, y]: [number, number]) => page.evaluate(([clientX, clientY]) => {
  document.elementFromPoint(clientX, clientY)!.dispatchEvent(new PointerEvent("pointermove", { pointerId: 9, pointerType: "pen", clientX, clientY, bubbles: true, cancelable: true, composed: true, buttons: 0, button: -1 }));
}, [x, y] as const);
const onPaper = async (page: Page, points: [number, number][]) => { const { x, y } = (await paper(page).boundingBox())!; return points.map(([dx, dy]): [number, number] => [x + dx, y + dy]); };

test("a rectangle which is pulled around figures looks as in the editor of the material", async () => {
  const PULLED: [number, number][] = [[270, 226], [130, 282]], box = ".overlay-marquee-box";
  await chooseInEditor({ ids: ["one"] });
  await editor.keyboard.press("Escape"); await editor.mouse.click(...await margin(editor));
  const [from, to] = await onPaper(editor, PULLED);
  await editor.keyboard.down("ControlOrMeta");
  await editor.mouse.move(...from); await editor.mouse.down(); await editor.mouse.move(...to, { steps: 6 });
  await expect(editor.locator(box)).toBeVisible();
  // It is seen from the first step on.
  await settled(editor);
  const there = await look(editor, box);
  await editor.mouse.up(); await editor.keyboard.up("ControlOrMeta");
  await button(note, "なげなわ").tap();
  await button(note, "四角で囲む").tap();
  const [a, b] = await onPaper(note, PULLED);
  await stylus(note, [a, [(a[0] + b[0]) / 2, a[1]], b], { lift: false });
  await settled(note);
  const here = await look(note, box);
  await stylus(note, [b], { down: false });
  await expect(note.locator(box)).toHaveCount(0);
  await button(note, "自由に囲む").tap();
  alikeParts(here, there);
});

test("the points of a line which is placed point by point look as in the editor of the material, also the one which closes it", async () => {
  // The next part is not nearly flat: the note would lay it straight.
  const POINTS: [number, number][] = [[90, 242], [200, 242], [200, 282]], NEXT: [number, number] = [140, 262], marks = ".overlay-drawing-vertex-marker";
  await editor.keyboard.press("Escape"); await editor.mouse.click(...await margin(editor));
  await editor.getByRole("button", { name: "線", exact: true }).click();
  await editor.getByRole("menuitem", { name: "折れ線", exact: true }).click();
  for (const at of await onPaper(editor, POINTS)) await editor.mouse.click(...at);
  const [next, first] = await onPaper(editor, [NEXT, POINTS[0]]);
  await editor.mouse.move(...next, { steps: 4 });
  const going = await look(editor, marks);
  await editor.mouse.move(...first, { steps: 4 });
  await expect(editor.locator(marks + ".close-target")).toHaveCount(1);
  const closing = await look(editor, marks);
  await editor.keyboard.press("Escape");
  await expect(editor.locator(marks)).toHaveCount(0);

  await button(note, "図形").tap(); await button(note, "ほかの図形").tap(); await note.getByRole("menuitem", { name: "折れ線", exact: true }).tap();
  for (const at of await onPaper(note, POINTS)) await stylus(note, [at]);
  // Between two taps nothing hovers. The point which closes the figure shows all the same.
  alikeParts(await look(note, marks), closing);
  const [on, start] = await onPaper(note, [NEXT, POINTS[0]]);
  await stylus(note, [[on[0] + 20, on[1]], on], { lift: false });
  alikeParts(await look(note, marks), going);
  await stylus(note, [on, start], { down: false, lift: false });
  alikeParts(await look(note, marks), closing);
  await stylus(note, [start], { down: false });
  await expect(note.locator(marks)).toHaveCount(0);
  await button(note, "取り消す").tap();
});

/** A menu of figures: the menu, its groups with their names, and its figures, each with its picture and all that its style comes to. How much place there is for each figure is for a finger to say. */
const listed = (page: Page) => page.getByRole("menu").evaluate((menu, unseen) => {
  const skip = new RegExp(unseen), style = (el: Element) => { const all = getComputedStyle(el); return Object.fromEntries(Array.from(all).filter(name => !skip.test(name)).map(name => [name, all.getPropertyValue(name)])); };
  return { style: style(menu), groups: Array.from(menu.querySelectorAll("[role=group]"), group => {
    const [title, grid] = Array.from(group.children);
    return { name: title.textContent, looks: [group, title, grid].map(style), figures: Array.from(grid.children, figure => {
      const { width, height } = figure.getBoundingClientRect(), picture = figure.querySelector("svg")!;
      return { name: figure.getAttribute("aria-label")!, room: Math.min(width, height), now: figure.hasAttribute("data-current"), looks: { picture: picture.innerHTML, line: style(picture), face: style(figure) } };
    }) };
  }) };
}, `${UNSEEN}|^(cursor|transform|transform-origin|perspective-origin|grid-template-(columns|rows)|row-gap|column-gap|top|right|bottom|left|inset.*|((min|max)-)?(width|height|inline-size|block-size))$`);

test("all figures are in the list of the editor of the material: the groups, the order, the pictures and the look are the same, and each has the place which a finger needs", async () => {
  await inBlue(note);
  await chooseInEditor({ ids: ["rectangle"] });
  const closed = async (page: Page) => { await page.keyboard.press("Escape"); await expect(page.getByRole("menu")).toHaveCount(0); };
  // Where the kind of a figure is changed, the editor has figures and lines in one list.
  await editor.getByRole("button", { name: "図形の種類を変更", exact: true }).first().click();
  await editor.mouse.move(2, 2);
  const there = await listed(editor);
  await closed(editor);
  await button(note, "図形").tap(); await button(note, "ほかの図形").tap();
  const here = await listed(note), place = (await note.getByRole("menu").boundingBox())!, window = note.viewportSize()!;
  await closed(note);
  expect(here.style).toEqual(there.style);
  expect(here.groups.map(({ name }) => name)).toEqual(there.groups.map(({ name }) => name));
  // No kind to change to is an arc through three points, and a graph has its own button there. A line drawn by hand is one of the pens here.
  const own = ["3点円弧", "グラフ"], pens = ["フリーハンド"];
  expect(here.groups.flatMap(({ figures }) => figures).filter(({ name }) => own.includes(name))).toHaveLength(own.length);
  for (const [i, group] of here.groups.entries()) {
    expect(group.looks, group.name!).toEqual(there.groups[i].looks);
    const [mine, theirs] = [group.figures.filter(({ name }) => !own.includes(name)), there.groups[i].figures.filter(({ name }) => !pens.includes(name))];
    expect(mine.map(({ name }) => name)).toEqual(theirs.map(({ name }) => name));
    for (const [n, { name, now, looks }] of mine.entries()) if (!now) expect(looks, name).toEqual(theirs[n].looks);
    for (const { name, room } of group.figures) expect(room, name).toBeGreaterThanOrEqual(44);
  }
  expect(place.x).toBeGreaterThanOrEqual(0); expect(place.x + place.width).toBeLessThanOrEqual(window.width);
  expect(place.y).toBeGreaterThanOrEqual(0); expect(place.y + place.height).toBeLessThanOrEqual(window.height);

  // The one in hand is marked in both.
  await editor.getByRole("button", { name: "図形", exact: true }).first().click(); await editor.getByRole("menuitem", { name: "正五角形", exact: true }).click();
  await editor.getByRole("button", { name: "図形", exact: true }).first().click(); await editor.mouse.move(2, 2);
  await button(note, "ほかの図形").tap(); await note.getByRole("menuitem", { name: "正五角形", exact: true }).tap(); await button(note, "ほかの図形").tap();
  const [held, taken] = (await Promise.all([editor, note].map(listed))).map(({ groups }) => groups.flatMap(({ figures }) => figures).filter(({ now }) => now).map(({ name, looks }) => ({ name, looks })));
  expect(held.map(({ name }) => name)).toEqual(["正五角形"]);
  expect(taken).toEqual(held);
  for (const page of [editor, note]) await closed(page);
  await editor.keyboard.press("Escape");
  await button(note, "線").tap();
});

test("the kind of the line of the next figure is chosen in the row of the format of a figure", async () => {
  const row = (page: Page) => page.locator(".whiteboard-style-row").filter({ has: page.getByRole("button", { name: "点線", exact: true }) });
  const seen = async () => { await expect(row(note)).toHaveCount(1); return { title: await row(note).locator("> span").evaluate(el => { const { fontSize, color, lineHeight } = getComputedStyle(el); return { text: el.textContent, fontSize, color, lineHeight }; }), kinds: await offered(row(note)) }; };
  await chooseInNote({ ids: ["rectangle"] });
  await note.locator(".notebook-actions").getByRole("button", { name: "書式", exact: true }).tap();
  await tab(note, "線");
  const there = await seen();
  expect(there.kinds.map(({ name }) => name)).toEqual(["実線", "破線", "点線"]);
  await note.getByRole("button", { name: "閉じる", exact: true }).tap();
  await button(note, "図形").tap(); await button(note, "太さ 3.5").tap();
  expect(await seen()).toEqual(there);
  await note.keyboard.press("Escape");
});

test("where the tip hovers over a line of the chosen solid, that edge shines as in the editor of the material", async () => {
  const shines = ".overlay-solid-edge-highlight.hover", all = `${shines}, ${shines} *`;
  await chooseInEditor({ ids: ["solid"] });
  await expect(editor.locator(shines)).toHaveCount(0);
  await editor.mouse.move(...await placeOf(editor, "solid", 9), { steps: 3 });
  await expect(editor.locator(shines)).toHaveCount(1);
  const there = await look(editor, all);
  await editor.mouse.move(2, 2);

  await button(note, "なげなわ").tap();
  const [x, y] = await placeOf(note, "solid", 9);
  await stylus(note, [[x, y]]);
  await expect(frames(note)).toHaveCount(1);
  await expect(note.locator(shines)).toHaveCount(0);
  await hovering(note, [x, y]);
  await expect(note.locator(shines)).toHaveCount(1);
  alikeParts(await look(note, all), there);
  // A pencil which goes away does not say so.
  await expect(note.locator(shines)).toHaveCount(0);
  // The tap takes the edge which has shone.
  await stylus(note, [[x, y]]);
  await expect(note.locator(".overlay-solid-edge-highlight:not(.hover)")).toHaveCount(1);
  await hovering(note, [x, y]);
  await note.waitForTimeout(100);
  await expect(note.locator(shines)).toHaveCount(0);
});

for (const id of ["callout", "arc"]) test(`${id}: what is said of its points while they are pulled is said and looks as in the editor of the material`, async () => {
  await Promise.all([chooseInEditor({ ids: [id] }), chooseInNote({ ids: [id] })]);
  const points = ".page-canvas .overlay-adjust-handle", said = ".overlay-drag-readout", seen: Awaited<ReturnType<typeof look>>[] = [];
  const count = await editor.locator(points).count();
  expect(count).toBeGreaterThan(1);
  let texts = 0;
  for (let i = 0; i < count; i++) {
    for (const page of [editor, note]) {
      const { x, y, width, height } = (await page.locator(points).nth(i).boundingBox())!, from: [number, number] = [x + width / 2, y + height / 2], to: [number, number] = [from[0] + 14, from[1] + 11];
      await page.mouse.move(...from); await page.mouse.down(); await page.mouse.move(...to, { steps: 6 });
      await settled(page);
      seen[page === note ? 1 : 0] = await look(page, said);
      if (page === note) for (const label of await page.locator(said).all()) {
        // The hand does not lie over it.
        const { y: top, height } = (await label.boundingBox())!;
        expect(top + height).toBeLessThan(to[1] - 40);
      }
      await page.mouse.move(...from, { steps: 6 }); await page.mouse.up();
    }
    const [there, here] = seen;
    expect(here.length).toBe(there.length);
    if (there.length) {
      texts++;
      // Where it stands is not compared: a point goes as far as the hand here, and there under the pointer.
      expect(here[0].text.replace(/\d+/g, "#")).toBe(there[0].text.replace(/\d+/g, "#"));
      const numbers = (text: string) => Array.from(text.matchAll(/\d+/g), n => +n[0]);
      expect(numbers(here[0].text)).toEqual(numbers(there[0].text).map(n => expect.closeTo(n, -.7)));
      expect(drawn(here[0])).toEqual(drawn(there[0]));
      expect(here[0].at[3]).toBeCloseTo(there[0].at[3], 0);
    }
  }
  expect(texts).toBeGreaterThan(0);
});

/** The figures as both have them, and what of them a pull at a handle may change. The note tells what it has saved, which is nothing before the first change. */
const lying = async (page: Page, ids: string[]) => {
  const own: Kept[] = page === note ? await kept(note) : shapesOf(await editor.evaluate(() => (window as unknown as { material: object }).material)), all = own.length ? own : FIGURES as unknown as Kept[];
  return ids.map(id => { const { x, y, rotation = 0, props } = all.find(s => s.id === id)!; return { id, x, y, rotation, props }; });
};
/** Numbers which lie as near to each other as the two papers do. */
const alike = (value: unknown): unknown => typeof value === "number" ? expect.closeTo(value, 1) : Array.isArray(value) ? value.map(alike)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, alike(inner)])) : value;
const PULLS: [choice: string, handle: string, by: [number, number], shift?: boolean][] = [
  ["rectangle", ".overlay-resize-handle.se", [41, 13]], ["rectangle", ".overlay-resize-handle.se", [41, 13], true], ["turned", ".overlay-resize-handle.e", [30, 34]],
  ["image", ".overlay-resize-handle.se", [41, 13]], ["image", ".overlay-resize-handle.se", [41, 13], true],
  ["rectangle", ".overlay-rotate-handle", [57, 21]], ["rectangle", ".overlay-rotate-handle", [57, 21], true], ["several", ".overlay-resize-handle.ne", [33, -9]], ["several", ".overlay-rotate-handle", [57, 21]],
];
for (const [name, handle, by, shift] of PULLS) test(`${name}: pulled by ${handle}${shift ? " with Shift" : ""} it becomes what it becomes in the editor of the material`, async () => {
  const choice = CHOICES[name], after: unknown[] = [];
  await Promise.all([chooseInEditor(choice), chooseInNote(choice)]);
  for (const page of [editor, note]) {
    const before = await lying(page, choice.ids), { x, y, width, height } = (await page.locator(".page-canvas " + handle).last().boundingBox())!, from = [x + width / 2, y + height / 2] as const;
    if (shift) await page.keyboard.down("Shift");
    await page.mouse.move(...from); await page.mouse.down();
    await page.mouse.move(from[0] + by[0], from[1] + by[1], { steps: 8 }); await page.mouse.up();
    if (shift) await page.keyboard.up("Shift");
    await expect.poll(() => lying(page, choice.ids)).not.toEqual(before);
    after.push(await lying(page, choice.ids));
    if (page === note) await button(note, "取り消す").tap(); else await editor.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => lying(page, choice.ids)).toEqual(before);
  }
  expect(after[1]).toEqual(alike(after[0]));
});

test("several: the frame around all of them has the dashes which the desktop app draws, 3 px long and 1.5 px apart", { tag: "@picture" }, async () => {
  // Both pages here are drawn by WebKit, whose own dashes are longer and thicker than those of the desktop app.
  await chooseInNote(CHOICES.several);
  const { x, y, height } = (await note.locator(".overlay-selection-box.multi").boundingBox())!, side = { x: Math.floor(x) - 2, y: Math.floor(y + height * .6), width: 6, height: 45 };
  const shot = await note.screenshot({ clip: side, animations: "disabled" });
  const runs = await note.evaluate(async data => {
    const image = new Image(); image.src = "data:image/png;base64," + data; await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }), context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const blue = Array.from({ length: image.height }, (_, row) => { const line = context.getImageData(0, row, image.width, 1).data; let n = 0; for (let i = 0; i < line.length; i += 4) if (line[i + 2] - line[i] > 90) n++; return n; });
    const all: { on: boolean; long: number; thick: number }[] = [];
    for (const n of blue) { const last = all.at(-1); if (last?.on === n > 0) { last.long++; last.thick = Math.max(last.thick, n); } else all.push({ on: n > 0, long: 1, thick: n }); }
    return all.slice(1, -1).map(({ on, long, thick }) => [on ? "dash" : "gap", long / devicePixelRatio, thick / devicePixelRatio].join(" "));
  }, shot.toString("base64"));
  expect(new Set(runs)).toEqual(new Set(["dash 3 1.5", "gap 1.5 0"]));
});

/** What the bar of a note has beside the tools of the editor of the material: there it is in the toolbar, on the keyboard, or under a double click. The shelf is not in a note. */
const OWN = ["SIGMA AI に質問", "編集", "書式", "複製", "削除"], SHELF = "ポケットに追加", MORE = "その他";
/** What the letters of a box are now is not asked of the editor of the material: its toolbar tells there how the body is written. */
const LETTERS = /^(選択範囲|囲み文字|文字色|文字背景色|フォント)/;
/** The buttons and what is offered to choose from: the name, the picture, and the colors of both. How large they are is for a finger to say. */
const offered = (at: Locator) => at.evaluate(host => {
  const colors = (el: Element) => { const { color, backgroundColor, opacity, fill, stroke, accentColor, boxShadow } = getComputedStyle(el); return { color, backgroundColor, opacity, fill, stroke, accentColor, boxShadow }; };
  const alone = (el: Element) => { const own = el.cloneNode() as Element; if (own.tagName === "svg") for (const size of ["width", "height"]) own.removeAttribute(size); return own.outerHTML; };
  return Array.from(host.querySelectorAll<HTMLElement>("button, input, [role^=menuitem], [role=option]"), el => ({
    name: (el.getAttribute("aria-label") ?? el.title) || el.textContent!.trim(), is: el.getAttribute("role") ?? el.tagName, off: el.matches(":disabled, [aria-disabled=true]"), opens: el.getAttribute("aria-haspopup"),
    on: el.getAttribute("aria-pressed") ?? el.getAttribute("aria-checked") ?? el.getAttribute("aria-selected"), colors: colors(el),
    drawn: Array.from(el.querySelectorAll("svg, svg *, .toolbar-icon-color-stripe"), part => ({ is: alone(part), ...colors(part) })),
  }));
});
const card = (page: Page) => page.locator(".selection-action-popover").first();
const compared = (all: Awaited<ReturnType<typeof offered>>) => all.map(tool => LETTERS.test(tool.name) ? { name: tool.name.replace(/: .*/, ""), opens: tool.opens } : tool);
/** Its tools without the menu of everything, which stands first there and last in a note. */
const toolsOf = async (page: Page) => {
  const all = await offered(card(page));
  expect(all.map(({ name }) => name)).toContain(MORE);
  return compared(all.filter(({ name }) => ![...OWN, SHELF, MORE].includes(name)));
};
/** On the iPad the editor is grey where it is blue on the desktop (`:root` in `tablet.css`). Without that nothing else may differ. */
const inBlue = (page: Page) => page.evaluate(() => {
  for (const { cssRules } of document.styleSheets) for (const rule of cssRules) if (rule instanceof CSSStyleRule && rule.selectorText === ":root" && rule.style.getPropertyValue("--note-bar"))
    for (const name of Array.from(rule.style)) if (/^(--primary|--accent|--outline-focus|--shadow-focus-ring|--editor-selection|accent-color)/.test(name)) rule.style.removeProperty(name);
});
const TOOLS = Object.entries(CHOICES).filter(([, { crop }]) => !crop);

for (const [name, choice] of TOOLS) test(`${name}: the bar has the tools of the editor of the material`, async () => {
  await inBlue(note);
  await Promise.all([chooseInEditor(choice), chooseInNote(choice)]);
  const there = await toolsOf(editor);
  expect(there.length).toBeGreaterThan(1);
  expect(await toolsOf(note)).toEqual(there);
});

for (const name of ["rectangle", "text", "image", "several"]) test(`${name}: from the bar opens what opens in the editor of the material`, async () => {
  await inBlue(note);
  await Promise.all([chooseInEditor(CHOICES[name]), chooseInNote(CHOICES[name])]);
  const opening = (await toolsOf(editor)).filter(({ opens }) => opens).map(({ name }) => name);
  expect(opening.length).toBeGreaterThan(0);
  for (const tool of opening) {
    const [there, here] = await Promise.all([editor, note].map(async page => {
      const button = card(page).locator("button").and(page.getByLabel(new RegExp("^" + tool.replace(/[()]/g, ".") + "($|:)"))).first(), open = page.locator("[data-toolbar-popover], [role=menu]");
      const press = () => button.evaluate((el: HTMLElement) => el.click());
      await press();
      await expect(open, tool).toHaveCount(1);
      const all = await offered(open);
      await press();
      await expect(open, tool).toHaveCount(0);
      return LETTERS.test(tool) ? all.map(({ name, is }) => ({ name, is })) : all;
    }));
    expect(there.length, tool).toBeGreaterThan(0);
    expect(here, tool).toEqual(there);
  }
});

for (const [name, choice] of TOOLS) test(`${name}: the looks are set in the menu with what sets them in the menu of the editor of the material, each as large as a finger needs`, async () => {
  await inBlue(note);
  await Promise.all([chooseInEditor(choice), chooseInNote(choice)]);
  const [there, here] = await Promise.all([editor, note].map(async page => {
    await card(page).locator("button").and(page.getByLabel(MORE, { exact: true })).evaluate((el: HTMLElement) => el.click());
    // The pictures of the first row, or how much is seen of a picture.
    const row = page.locator(".overlay-shape-context-menu :is(.overlay-menu-format, .overlay-shape-context-menu-opacity)");
    await expect(row).toHaveCount(1);
    return { tools: compared(await offered(row)), sizes: await row.locator("button, input").evaluateAll(all => all.map(el => { const { width, height } = el.getBoundingClientRect(); return Math.min(width, height); })) };
  }));
  expect(there.tools.length).toBeGreaterThan(0);
  expect(here.tools).toEqual(there.tools);
  for (const size of here.sizes) expect(size).toBeGreaterThanOrEqual(43.5);
  for (const page of [editor, note]) { await page.keyboard.press("Escape"); await expect(page.locator(".overlay-shape-context-menu")).toHaveCount(0); }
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

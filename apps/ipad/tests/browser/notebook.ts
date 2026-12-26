import { expect, type Locator, type Page } from "@playwright/test";
import { barTools, barWidth } from "../../../desktop/src/components/editor/notebook/bar-items";
import type { SigmaDocument } from "../../../desktop/src/features/document";
import { inkShapes } from "../../../desktop/src/lib/notebook-ink";
import { fromTrial } from "../../trial-notes";

export const text = (id: string, value: string) => ({ type: "paragraph", id, children: [{ type: "text", text: value }] });
export const LONG = "数列の極限を調べるときは、まず単調性と有界性を確かめる。次に収束する値を式から求め、最後に元の条件へ戻して正しいかを確かめる。";

export function sample(content: object[], shapes: object[] = [], version = "2.0") {
  return {
    version, docId: "doc_browser_test", metadata: { title: "改行の確認" }, content,
    outputProfiles: { student: {}, teacher: { showSolutions: true, showHints: true }, answerBook: { includeAnswers: true, onlySolutions: true } },
    ...(shapes.length ? { pageLayout: { preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 }, marginsMm: { top: 18, right: 17, bottom: 18, left: 17 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 }, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } } } } : {}),
  };
}

/**
 * The notes of these tests are written as the page draws them: each stroke as a line, and a list of the sheets. This is
 * such a note as the app keeps it, with the sheets in the body and the strokes in `ink`.
 */
export const stored = (doc: object) => fromTrial(doc) as object;
/** The figures of a kept note, with its strokes as the lines which the page draws. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const shapesOf = (doc: any): any[] => doc ? inkShapes(doc as SigmaDocument) : [];
/** The sheets of a kept note, and its text without them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const sheetsOf = (doc: any): any[] => doc.content.filter((block: { type: string }) => block.type === "pageSection");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const bodyOf = (doc: any): any[] => doc.content.filter((block: { type: string }) => block.type !== "pageSection");

export async function open(page: Page, doc: object) {
  await page.addInitScript((json) => { if (!localStorage.getItem("sigma-ipad")) localStorage.setItem("sigma-ipad", json); }, JSON.stringify(stored(doc)));
  await page.goto("/");
  await ready(page);
}
/** The page of `SIGMA_NOTE_TEST_SLOW` (`late.js`). How fast it is, and what each of its frames shows, says nothing about the app. */
export const slowPage = !!process.env.SIGMA_NOTE_TEST_SLOW;
/** The tools take a stroke once they have found the page, and figures settle a moment after opening. */
export async function ready(page: Page) {
  // A note in a tab behind keeps a screen of its own, hidden.
  // A note of thousands of strokes takes a slow machine long to open.
  await expect(page.locator(".tablet-editor:not([hidden]) .editor-canvas .page-canvas")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".tablet-editor:not([hidden]) .editor-canvas .notebook-preview")).toBeAttached();
  // The logo which a slow machine shows meanwhile lies over the note until it has been seen (`Loading.tsx`).
  await expect(page.locator(".note-loading")).toHaveCount(0);
  await page.waitForTimeout(700);
  await lettersThere(page);
}
/** The letters come in pieces, and what is written on the text goes with every one of them. */
export async function lettersThere(page: Page) {
  await page.evaluate(async () => { await document.fonts.ready; });
  await settled(page);
}
/** Until the page has drawn all that followed: nothing in it changes for four rounds of its own timers, which take longer where it is slow. */
export const settled = (page: Page) => page.evaluate(async () => {
  let changed = false;
  const watch = new MutationObserver(() => { changed = true; });
  watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  for (let still = 0, round = 0; still < 4 && round < 100; round++) {
    changed = false;
    await new Promise(done => setTimeout(done, 30));
    await new Promise(done => requestAnimationFrame(done));
    still = changed ? 0 : still + 1;
  }
  watch.disconnect();
});
export async function reopen(page: Page) {
  await page.reload();
  await ready(page);
}
/** What is in the file. Strokes still waiting to be taken in go in first, as when the app is left. */
export const saved = (page: Page) => page.evaluate(async () => {
  window.dispatchEvent(new CustomEvent("sigma-flush", { detail: true }));
  for (let i = 0; i < 2; i++) await new Promise(r => requestAnimationFrame(r));
  return JSON.parse(localStorage.getItem("sigma-ipad")!);
});

/** Client position of a character in the body, found by its text. */
export function glyph(page: Page, value: string, at = 0) {
  return page.evaluate(([needle, index]) => {
    const root = document.querySelector(".editor-canvas .page-canvas")!;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const offset = node.data.indexOf(needle as string);
      if (offset < 0) continue;
      const range = document.createRange();
      range.setStart(node, offset + (index as number));
      range.setEnd(node, offset + (index as number) + 1);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x, y, width, height };
    }
    throw Error("Missing text " + needle);
  }, [value, at] as const);
}
export async function shape(page: Page, id: string) {
  return page.evaluate((name) => {
    const { x, y, width, height } = document.querySelector(`.editor-canvas [data-overlay-shape-id="${name}"]`)!.getBoundingClientRect();
    return { x, y, width, height };
  }, id);
}
/** What is marked on the paper, and the words which are drawn there: those of a box, if the body has some behind it. */
export const marked = (page: Page, now: boolean) => page.evaluate(now => Array.from(document.querySelectorAll(`.page-canvas > .notebook-found${now ? "[data-now]" : ":not([data-now])"}`), mark => {
  const { x, y, width, height } = mark.getBoundingClientRect(), walker = document.createTreeWalker(mark.parentElement!, NodeFilter.SHOW_TEXT), range = document.createRange();
  let words = "", at: Element | null = null, box: Element | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) for (let i = 0; i < node.length; i++) {
    range.setStart(node, i); range.setEnd(node, i + 1);
    const glyph = range.getBoundingClientRect(), [cx, cy] = [glyph.x + glyph.width / 2, glyph.y + glyph.height / 2];
    if (!glyph.width || cx <= x || cx >= x + width || cy <= y || cy >= y + height) continue;
    const own = node.parentElement!.closest("[data-overlay-shape-id]");
    if (own !== box) { words = ""; box = own; }
    words += node.data[i]; at = node.parentElement;
  }
  return { words, box: box?.getAttribute("data-overlay-shape-id") ?? null, line: at?.closest("p")?.textContent, x, y, width, height };
}), now);
/** The arrows say what comes back ("書いた線を戻す"), so undo and redo are found by what they do. */
const ARROWS: Record<string, string> = { "取り消す": "undo", "やり直す": "redo" };
export const button = (page: Page, name: string) => ARROWS[name] ? page.locator(`button[data-hint=${ARROWS[name]}]`).first() : page.getByRole("button", { name, exact: true }).first();
/** All which goes out of a note, and all which comes in, is chosen in one dialog each. */
export const transfer = (page: Page, name: "出力する" | "取り込む") => page.getByRole("dialog", { name, exact: true });
/** Opens it from the 「…」 of the note, on one of its rows, or on the one it chooses by itself (the PDF, until something else was used). */
export async function openTransfer(page: Page, name: "出力する" | "取り込む", row?: string) {
  await button(page, "その他").click();
  await button(page, name + "…").click();
  const dialog = transfer(page, name);
  if (row) await dialog.getByRole("radio", { name: row, exact: true }).click();
  return dialog;
}
/** What `read` tells once it stays the same for `gap` ms and a frame: for what comes to rest on its own and does not say when, as the list of the pages, which is drawn more than once after a change. */
export async function atRest<T>(page: Page, read: () => Promise<T>, gap = 250): Promise<T> {
  let now = await read();
  await expect.poll(async () => {
    const before = JSON.stringify(now);
    await page.waitForTimeout(gap);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(done)));
    now = await read();
    return JSON.stringify(now) === before;
  }).toBe(true);
  return now;
}
/** The paper has come to rest, and the sheet which came up past the last page has gone again or is laid out as a page (`NextSheet.tsx`). */
export const nothingComes = (page: Page) => expect(page.locator(".notebook-next > *").filter({ visible: true })).toHaveCount(0);
/** Where these pages of the list lie. */
export const listPlaces = (page: Page, ...numbers: number[]) => atRest(page, () => Promise.all(numbers.map(async number => {
  const at = button(page, number + " ページ");
  let place = await at.boundingBox();
  await expect.poll(async () => place ??= await at.boundingBox()).toBeTruthy();
  return place!;
})));
/**
 * Writes where a finger taps with the text tool, in a new box or in the text which is there. The keys are pressed once the
 * caret is there: a box opens in its own time, longer on a busy machine, and what is typed before that goes nowhere.
 */
export async function writeAt(page: Page, x: number, y: number, typed = "") {
  await page.touchscreen.tap(x, y);
  await expect.poll(() => page.evaluate(([x, y]) => {
    const editor = document.activeElement?.closest("[contenteditable=true]"), caret = window.getSelection();
    if (!editor || !caret?.rangeCount || !editor.contains(caret.anchorNode)) return "nowhere";
    // An empty line has no letters to measure: the line itself is the place.
    const node = caret.anchorNode!, line = caret.getRangeAt(0).getClientRects()[0] ?? (node instanceof Element ? node : node.parentElement!).getBoundingClientRect();
    const { left, right } = editor.getBoundingClientRect();
    return x > left - 24 && x < right + 24 && y > line.top - 12 && y < line.bottom + 12 ? "there" : "elsewhere";
  }, [x, y] as const), { message: `the caret where ${Math.round(x)}, ${Math.round(y)} was tapped` }).toBe("there");
  if (!typed) return;
  await page.keyboard.type(typed);
  // A space at the end of a line is kept as one which does not break.
  await expect.poll(() => page.evaluate(() => (document.activeElement?.textContent ?? "").replace(/\s/g, " "))).toContain(typed);
}
/** A dialog which has just opened, to type in. It takes the focus in its first frame: what is typed in a field before that goes nowhere. */
export async function opened(dialog: Locator) {
  await expect(dialog.locator(":focus")).toHaveCount(1);
  return dialog;
}
/** What the buttons in `at` are called, and "!" before one which shows a word as well. */
export const named = (at: Locator) => at.getByRole("button").evaluateAll(all => all.map(el => ((el as HTMLElement).innerText.trim() ? "!" : "") + (el.getAttribute("aria-label") ?? el.title)));
/** Types into the formula which has the focus. It takes the keys in a moment after they are pressed: `tex` is what it holds then. */
export async function formula(page: Page, keys: string, tex = keys) {
  await page.keyboard.type(keys);
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.value)).toBe(tex);
}
/** A page after the one in view, from the menu "…". */
export async function addPage(page: Page) {
  await button(page, "その他").click();
  await button(page, "ページを追加").click();
}
/** The kinds of "書く", in the row below the bar while "書く" is in hand. */
export const KINDS = ["ボールペン", "万年筆", "鉛筆", "蛍光ペン", "マスキングテープ"];
/**
 * Takes a tool of the bar, or a kind of "書く" ("書く", then the kind in the island; where that has no room, all kinds open from
 * the one in hand). Where the bar has no room for the pointer, it is in "…".
 */
export async function pick(page: Page, name: string) {
  if (KINDS.includes(name)) {
    await pick(page, "書く");
    const folded = page.locator("[data-island=tool] [data-row=write] > .notebook-folded");
    if (await folded.count()) {
      if ((await folded.getAttribute("aria-label"))!.endsWith(name)) return;
      await folded.click();
      return page.locator(".notebook-pop[data-menu=folded]").getByRole("button", { name, exact: true }).click();
    }
  }
  if (name === "赤のポインタ" && !barTools(barWidth(page.viewportSize()!.width)).includes("pointer")) await button(page, "その他").click();
  if (await button(page, name).getAttribute("aria-pressed") !== "true") await button(page, name).click();
}

/** What the eraser can take, in the order of its settings. */
export const ERASED = ["ペン", "鉛筆", "蛍光ペン", "マスキングテープ", "図形"];
/** The settings of the eraser, which open from their button beside its sizes, or from the arc beside the tip. */
export const eraserSettings = (page: Page) => page.locator(".notebook-pop[data-menu=eraser]");
export const eraserButton = (page: Page) => page.locator("[data-island=tool] [data-row=eraser] > [aria-haspopup=dialog]");
export async function openEraser(page: Page, press = (control: Locator) => control.click()) {
  await pick(page, "消しゴム");
  if (!await eraserSettings(page).isVisible()) await press(eraserButton(page));
  await expect(eraserSettings(page)).toBeVisible();
  return eraserSettings(page);
}
/** Which kinds are on, in their order, in the settings of the eraser or in those of the app. */
export const erased = (at: Locator) => at.getByRole("group", { name: "何を消すか" }).getByRole("switch").evaluateAll(all =>
  all.filter(el => el.getAttribute("aria-checked") === "true").map(el => el.getAttribute("aria-label")));
/** Takes the eraser and sets it as someone does: how it erases, its size, and what it takes. */
export async function setEraser(page: Page, { mode, size, takes }: { mode?: "部分" | "線ごと"; size?: number; takes?: readonly string[] }) {
  const settings = await openEraser(page);
  if (mode) { await settings.getByText(mode, { exact: true }).click(); await expect(settings.getByRole("radio", { name: mode })).toBeChecked(); }
  if (takes) {
    const now = await erased(settings);
    for (const kind of ERASED) if (now.includes(kind) !== takes.includes(kind)) await settings.getByText(kind, { exact: true }).click();
    await expect.poll(() => erased(settings)).toEqual(ERASED.filter(kind => takes.includes(kind)));
  }
  await eraserButton(page).click();
  await expect(settings).toBeHidden();
  if (!size) return;
  const own = page.locator("[data-island=tool]").getByRole("button", { name: `消しゴムの大きさ ${size}`, exact: true });
  // Pressed again, the size in hand opens its slider.
  if (!await own.count()) await slideEraser(page, size);
  else if (await own.getAttribute("aria-pressed") !== "true") await own.click();
  await expect(own).toHaveAttribute("aria-pressed", "true");
}
/** What opens from the size in hand in the island, and its slider. */
export const fineEraser = (page: Page) => page.getByRole("dialog", { name: "消しゴムの大きさを細かく変える", exact: true });
export async function openFineEraser(page: Page, press = (control: Locator) => control.click()) {
  await pick(page, "消しゴム");
  if (!await fineEraser(page).isVisible()) await press(page.locator("[data-island=tool] .notebook-eraser-size[aria-pressed=true]"));
  await expect(fineEraser(page)).toBeVisible();
  return fineEraser(page);
}
/** Sets the size in hand to one which is not among the three. */
export async function slideEraser(page: Page, size: number) {
  await (await openFineEraser(page)).getByRole("slider").fill(String(size));
  await page.keyboard.press("Escape");
  await expect(fineEraser(page)).toBeHidden();
}

type Tip = { altitude?: number; azimuth?: number; pressure?: number };
declare global { interface Window { pen(name: string, point: readonly [number, number], tip?: Tip, time?: number): void } }
/** `pen` in the page sends what WebKit makes of an Apple Pencil. It is gone after a reload. */
export const givePen = (page: Page) => page.evaluate(() => {
  if (window.pen) return;
  // A made-up pointer cannot be captured. A real one still is: else a slow page loses what the mouse drags.
  for (const name of ["setPointerCapture", "releasePointerCapture"] as const) {
    const real = Element.prototype[name];
    Element.prototype[name] = function (id) { try { real.call(this, id); } catch { /* made up */ } };
  }
  window.pen = (name, [clientX, clientY], { altitude = 1.1, azimuth = .8, pressure = .4 } = {}, time) => {
    const event = new PointerEvent(name, { pointerId: 21, pointerType: "pen", clientX, clientY, bubbles: true, cancelable: true, composed: true,
      isPrimary: true, button: 0, buttons: 1, pressure });
    // The browser of the tests does not take these from its options.
    Object.defineProperties(event, { altitudeAngle: { value: altitude }, azimuthAngle: { value: azimuth }, ...(time !== undefined && { timeStamp: { value: time } }) });
    (document.elementFromPoint(clientX, clientY) ?? document.body).dispatchEvent(event);
  };
});

/** One stroke of the pencil at once. `held` rests at its end before it lifts. */
export async function pencil(page: Page, points: [number, number][], options: { step?: number; held?: boolean } = {}) {
  await givePen(page);
  await page.evaluate(async ([list, step, held]) => {
    const tip = { pressure: .56, altitude: 1.24, azimuth: 1.9 };
    window.pen("pointerdown", list[0], tip, 0);
    list.slice(1).forEach((p, i) => window.pen("pointermove", p, tip, (i + 1) * step));
    if (held) await new Promise(r => setTimeout(r, 600));
    window.pen("pointerup", list[list.length - 1], tip);
  }, [points, options.step ?? 12, options.held ?? false] as const);
  await page.waitForTimeout(120);
}
export const line = (a: number, b: number, c: number, d: number, n = 12) =>
  Array.from({ length: n + 1 }, (_, i): [number, number] => [a + (c - a) * i / n, b + (d - b) * i / n]);
export const strokes = async (page: Page) => shapesOf(await saved(page));

/**
 * The pencil at the speed of a hand: the app says that it writes, then the page receives the same pointer events as on an iPad.
 * With `lift: false` the pencil stays on the glass, so that the picture under it can be looked at.
 */
export async function stylus(page: Page, points: [number, number][], { lift = true, down = true, hold = 0, ...tip }: Tip & { lift?: boolean; down?: boolean; hold?: number } = {}) {
  await givePen(page);
  await page.evaluate(async ([list, held, begins, ends, rest]) => {
    const app = (writes: boolean) => window.dispatchEvent(new CustomEvent("sigma-writing", { detail: writes }));
    if (begins) { app(true); window.pen("pointerdown", list[0], held); }
    for (const p of list.slice(1)) { window.pen("pointermove", p, held); await new Promise(r => setTimeout(r, 4)); }
    if (rest) await new Promise(r => setTimeout(r, rest));
    if (ends) { app(false); window.pen("pointerup", list[list.length - 1], held); }
  }, [points, tip as Tip, down, lift, hold] as const);
  await page.waitForTimeout(lift ? 200 : 60);
}
/** The tip lands on a control. The app speaks before WebKit has made a click of it. */
export async function stylusTap(page: Page, control: string | Locator) {
  const { x, y, width, height } = (await (typeof control === "string" ? button(page, control) : control).boundingBox())!;
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-writing", { detail: true })));
  await page.waitForTimeout(60);
  await page.touchscreen.tap(x + width / 2, y + height / 2);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-writing", { detail: false })));
  await page.waitForTimeout(60);
}

/** The lasso goes around freely or as a rectangle. A rectangle goes from where the pencil lands to where it is lifted. */
export type Lasso = "自由に囲む" | "四角で囲む";
export const around = ([l, t, r, b]: number[]): [number, number][] => [[l, t], [r, t], [r, b], [l, b], [l, t + 2]];
export async function lassoKind(page: Page, kind: Lasso) {
  if (await button(page, "なげなわ").getAttribute("aria-pressed") !== "true") await button(page, "なげなわ").click();
  await button(page, kind).click();
  await expect(button(page, kind)).toHaveAttribute("aria-pressed", "true");
}
export async function lasso(page: Page, kind: Lasso, area: number[]) {
  await lassoKind(page, kind);
  await stylus(page, kind === "四角で囲む" ? line(area[0], area[1], area[2], area[3]) : around(area));
}

export type At = [x: number, y: number];
/** Figures as the editor of the material keeps them, at places of the paper. */
export const PEN = { color: "#1f2937", labelColor: "#1f2937", dash: "solid", size: "m" };
export const HEADS = { arrowheadStart: "none", arrowheadEnd: "none" };
export const geo = (id: string, geo: string, [x, y]: At, [w, h]: At, props: object = {}, more: object = {}) =>
  ({ id, type: "geo", x, y, rotation: 0, ...more, props: { geo, w, h, fill: "none", fillColor: "#ffffff", ...PEN, ...props } });
export const lined = (id: string, kind: string, [x, y]: At, points: At[], props: object = {}) =>
  ({ id, type: "line", x, y, rotation: 0, props: { kind, points: points.map(([x, y]) => ({ x, y })), closed: false, fill: "none", ...HEADS, ...PEN, ...props } });
/** Where a place of the paper is on the screen. */
export async function onScreen(page: Page, points: readonly At[]): Promise<At[]> {
  const { left, top, scale } = await page.locator(".editor-canvas .page-canvas").first().evaluate(canvas => {
    const box = canvas.getBoundingClientRect();
    return { left: box.left, top: box.top, scale: box.width / (canvas as HTMLElement).offsetWidth };
  });
  return points.map(([x, y]) => [left + x * scale, top + y * scale]);
}
/** A finger from one place of the paper to another, as WebKit sends it. */
export async function finger(page: Page, from: At, to: At) {
  const [a, b] = await onScreen(page, [from, to]);
  await givePen(page);
  await page.evaluate(async list => {
    const target = document.elementFromPoint(...list[0])!;
    const send = (name: string, [clientX, clientY]: [number, number]) => target.dispatchEvent(new PointerEvent(name,
      { pointerId: 11, pointerType: "touch", clientX, clientY, bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1 }));
    send("pointerdown", list[0]);
    for (const p of list.slice(1)) { send("pointermove", p); await new Promise(r => setTimeout(r, 8)); }
    send("pointerup", list[list.length - 1]);
  }, line(...a, ...b));
  await page.waitForTimeout(200);
}

export async function writingSettings(page: Page) {
  await button(page, "その他").click();
  await button(page, "設定").click();
  const dialog = page.getByRole("dialog", { name: "設定", exact: true });
  await dialog.getByRole("button", { name: "書く", exact: true }).click();
  return dialog;
}

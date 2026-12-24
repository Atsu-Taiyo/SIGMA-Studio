import { devices, expect, type Browser, type Page } from "@playwright/test";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import type { At } from "../notebook";

/** The editor of the material in a window of its own, with the material open, to do there what is done in a note. It is built into `dir`. */
export async function openEditor(browser: Browser, dir: string, doc: object): Promise<Page> {
  await promisify(execFile)(process.execPath, [join(__dirname, "build.mjs"), dir]);
  const editor = await browser.newPage({ ...devices["Desktop Safari"], viewport: { width: 1500, height: 1400 }, locale: "ja-JP" });
  await editor.route("http://editor.test/**", route => route.fulfill({ path: join(dir, new URL(route.request().url()).pathname) }));
  await editor.goto("http://editor.test/index.html");
  await editor.waitForFunction(() => "openMaterial" in window);
  await editor.evaluate(doc => (window as unknown as { openMaterial(doc: object): void }).openMaterial(doc), JSON.parse(JSON.stringify(doc)));
  await expect(editor.locator(".sigma-studio-editor-loading-cover")).toHaveCount(0, { timeout: 20_000 });
  return editor;
}
/** What has become of the material. */
export const materialOf = (editor: Page) => editor.evaluate(() => (window as unknown as { material: object }).material);

export const paper = (page: Page) => page.locator(".page-canvas").first();
export const zoom = (page: Page) => paper(page).evaluate((el: HTMLElement) => el.getBoundingClientRect().width / el.offsetWidth);
/** Places of a paper which is as large in both. */
export const onPaper = async (page: Page, points: At[]) => { const { x, y } = (await paper(page).boundingBox())!; return points.map(([dx, dy]): At => [x + dx, y + dy]); };

/** What a style says beside how it looks: who takes the pointer, what can be selected, and values which are only named. */
const UNSEEN = "^(--|pointer-events|accent-color|-webkit-tap-highlight-color|-webkit-user-select)";
/** What the browser draws for these parts of the paper, or of all that is in `within`: each with its place on the paper, and all that its style comes to. */
export const look = async (page: Page, of: string, within = ".page-canvas") => (await looks(page, of, within)).sort((a, b) => a.is < b.is ? -1 : a.is > b.is ? 1 : a.at[0] - b.at[0] || a.at[1] - b.at[1]);
/** The same in the order of the page, for what one part of the editor draws in both. */
export const looks = (page: Page, of: string, within = ".page-canvas") => page.evaluate(([unseen, of, within]) => {
  const canvas = document.querySelector(".page-canvas")!, paper = canvas.getBoundingClientRect(), skip = new RegExp(unseen), place = /^(top|right|bottom|left|inset)/;
  const style = (el: Element, part?: string) => {
    const all = getComputedStyle(el, part);
    // Where an element lies is measured. What is drawn before and after it has no place but this.
    // What a style names has another name each time it is drawn.
    return Object.fromEntries(Array.from(all).filter(name => !skip.test(name) && (part || !place.test(name))).map(name => [name, all.getPropertyValue(name).replace(/url\("?#[^)]*\)/g, "url(#)")]));
  };
  // The title of a drawing, and what something else is cut with, are nowhere on the page.
  return Array.from(document.querySelector(within)!.querySelectorAll(of)).filter(el => el.getClientRects().length).map(el => {
    const { left, top, width, height } = el.getBoundingClientRect(), label = el.classList.contains("overlay-shape-dimension-label");
    return { is: `${el.tagName} ${(el.getAttribute("class") ?? "").replace(/\s+/g, " ").trim()} ${label ? el.textContent : ""}`.trim(), text: el.textContent!, at: [left - paper.left, top - paper.top, width, height],
      style: style(el), before: style(el, "::before"), after: style(el, "::after") };
  });
}, [UNSEEN, of, within] as const);
export type Look = Awaited<ReturnType<typeof look>>;

export const within = (value: number, off: number) => expect.closeTo(value, -Math.log10(2 * off));
/** How a part lies on the page is not how it looks: it is as large at every zoom in the note, and over all else there. Its size is measured, and the cursor is the one of what lies below. */
const LAID = ["transform", "transform-origin", "perspective-origin", "z-index", "width", "height", "inline-size", "block-size", "grid-template-columns", "grid-template-rows", "cursor"];
/** The numbers a line is drawn with, where what is drawn does not lie at the very same place. */
const LINES = ["d", "x", "y", "cx", "cy"];
export const drawn = ({ style, text }: Look[number], off = .5) => Object.fromEntries(Object.entries(style).filter(([name]) =>
  !LAID.includes(name) && !(off > .5 && LINES.includes(name)) && !(!text && name === "font-family")));
/** The same parts at the same places, less than `off` pixels apart, with the same look. */
export function alikeParts(here: Look, there: Look, off = .5) {
  expect(there.length).toBeGreaterThan(0);
  expect(here.map(({ is }) => is)).toEqual(there.map(({ is }) => is));
  for (const [i, part] of here.entries()) {
    expect(part.at, part.is).toEqual(there[i].at.map(n => within(n, off)));
    expect(drawn(part, off), part.is).toEqual(drawn(there[i], off));
  }
}
/** Numbers which lie as near to each other as the two papers do. */
export const alike = (value: unknown): unknown => typeof value === "number" ? expect.closeTo(value, 1) : Array.isArray(value) ? value.map(alike)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, alike(inner)])) : value;

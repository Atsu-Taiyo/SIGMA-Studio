import { expect, type Page } from "@playwright/test";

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

export async function open(page: Page, doc: object) {
  await page.addInitScript((json) => { if (!localStorage.getItem("sigma-ipad")) localStorage.setItem("sigma-ipad", json); }, JSON.stringify(doc));
  await page.goto("/");
  await ready(page);
}
/** The tools take a stroke once they have found the page, and figures settle a moment after opening. */
export async function ready(page: Page) {
  await expect(page.locator(".editor-canvas .page-canvas")).toBeVisible();
  await expect(page.locator(".editor-canvas .notebook-preview")).toBeAttached();
  await page.waitForTimeout(700);
}
export async function reopen(page: Page) {
  await page.reload();
  await ready(page);
}
export const saved = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("sigma-ipad")!));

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
export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).first();

/** The same event the native PencilKit layer sends when a stroke ends. */
export async function pencil(page: Page, points: [number, number][], options: { step?: number; held?: boolean } = {}) {
  await page.evaluate(([list, step, held]) => {
    const samples = list.map(([x, y], i) => ({ x, y, time: i * step, pressure: .56, altitude: 1.24, azimuth: 1.9 }));
    window.dispatchEvent(new CustomEvent("sigma-pencil", { detail: held ? { points: samples, held } : samples }));
  }, [points, options.step ?? 12, options.held ?? false] as const);
  await page.waitForTimeout(120);
}
export const line = (a: number, b: number, c: number, d: number, n = 12) =>
  Array.from({ length: n + 1 }, (_, i): [number, number] => [a + (c - a) * i / n, b + (d - b) * i / n]);
export const strokes = async (page: Page) => (await saved(page)).pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];

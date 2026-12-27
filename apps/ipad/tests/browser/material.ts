import { expect, type Page, type TestInfo } from "@playwright/test";
import "../../../desktop/tests/electron/node-mathlive";
import { LocalSigmaDocStore } from "../../../desktop/electron/local-sigma-doc-store";
import { buildInsertShape } from "../../../desktop/src/components/editor/overlay-canvas/shapes/create-shape";
import type { SigmaDocument } from "../../../desktop/src/features/document";
import { createBlankDocument } from "../../../desktop/src/lib/blank-document";
import { openAgain, openInApp, savedInApp } from "./fixtures";
import { button, givePen, line, settled, shape, shapesOf, stylus } from "./notebook";

/** A material made and read with the code of the desktop app, and what is pressed to change what it shows. */
export type Kept = { id: string; type: string; x: number; y: number; rotation?: number; flipX?: boolean; opacity?: number; locked?: boolean; parentId?: string; stackLayer?: string; props: Record<string, unknown> };
export const make = (command: string, id: string, x: number, y: number, w: number, h: number) =>
  buildInsertShape({ kind: "insert", command } as Parameters<typeof buildInsertShape>[0], { x, y }, { x: x + w, y: y + h }, id)!;
export const material = (shapes: object[], assets: object = {}, content?: object[]) => {
  const document = createBlankDocument();
  if (content) document.content = content as never;
  document.pageLayout!.overlay = { overlaySnapshot: { version: 1, shapes, assets } as never };
  return document;
};
const opened = new WeakMap<Page, object>();
export async function start(page: Page, document: SigmaDocument) {
  opened.set(page, document);
  await openInApp(page, document);
  await button(page, "なげなわ").tap();
}
/** Made in the library of the desktop app, and opened in the app. */
export async function library(page: Page, info: TestInfo, shapes: object[], assets?: object, content?: object[]) {
  const dir = info.outputPath("library"), store = new LocalSigmaDocStore(dir);
  const { file } = await store.createFileFromDocument({ document: material(shapes, assets, content) });
  await start(page, (await store.loadDocument(file.fileId))!);
  return {
    /** Saved by the app, read again with the code of the desktop app, and shown: nothing looks different. */
    async roundTrip(): Promise<Kept[]> {
      await page.waitForTimeout(300);
      await settled(page);
      const seen = await looks(page);
      await kept(page);
      const note = await savedInApp(page) as SigmaDocument;
      expect(await store.saveDocument(file.fileId, note, { expectedRevision: file.revision })).toMatchObject({ ok: true });
      const back = (await new LocalSigmaDocStore(dir).loadDocument(file.fileId))!;
      const own = shapesOf(back) as Kept[];
      expect(own).toEqual(shapesOf(note));
      await openAgain(page, back, "desktop");
      await expect.poll(() => looks(page)).toEqual(seen);
      return own;
    },
  };
}
/** What the page draws for each figure, without what is only there while it is chosen, and how each word of the body is set. Ids are new each time it is drawn. */
export const looks = (page: Page) => page.evaluate(() => {
  const own = (value: string) => value.replace(/(url\(["']?)?#[^"')\s]+/g, "$1#").replace(/\d+\.\d+/g, n => String(Math.round(+n * 100) / 100)).split(/; ?/).filter(Boolean).sort().join(";");
  const tree = (el: Element): unknown[] => [el.tagName,
    Array.from(el.attributes).filter(a => a.name !== "id" && !a.name.startsWith("data-") && !a.name.startsWith("aria-")).map(a => `${a.name}=${a.name === "class" ? a.value : own(a.value)}`).sort(),
    el.children.length ? Array.from(el.children, tree) : el.textContent];
  const words: unknown[] = [];
  for (const body of document.querySelectorAll(".tablet-editor:not([hidden]) .page-canvas .ProseMirror:not([data-overlay-shape-id] *)")) {
    const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let word = walk.nextNode(); word; word = walk.nextNode()) {
      const { fontFamily, fontSize, fontWeight, fontStyle, color, backgroundColor, textAlign, lineHeight } = getComputedStyle(word.parentElement!);
      if (word.textContent!.trim()) words.push([word.textContent, word.parentElement!.closest("p, h1, h2, h3, li, pre")?.tagName, fontFamily, fontSize, fontWeight, fontStyle, color, backgroundColor, textAlign, lineHeight]);
    }
  }
  return Object.fromEntries([["body", words], ...Array.from(document.querySelectorAll(".tablet-editor:not([hidden]) .page-canvas [data-overlay-shape-id]:not(.notebook-reshaped *, .notebook-preview *)"),
    el => [el.getAttribute("data-overlay-shape-id"), tree(el)] as const)]);
});
export const kept = async (page: Page): Promise<Kept[]> => shapesOf(await note(page));
export const note = async (page: Page): Promise<SigmaDocument> => {
  // What was pressed or typed just before has reached the note.
  await settled(page);
  await page.evaluate(async () => {
    window.dispatchEvent(new CustomEvent("sigma-flush", { detail: true }));
    for (let i = 0; i < 2; i++) await new Promise(r => requestAnimationFrame(r));
  });
  return (await savedInApp(page) ?? opened.get(page)) as SigmaDocument;
};
export const one = async (page: Page, id: string) => (await kept(page)).find(s => s.id === id)!;
/** A material with solutions opens with its problems alone, to be solved (`problem-view.ts` of the editor). */
export const showSolutions = async (page: Page) => {
  const chip = page.locator("[data-problem-display-chip]");
  await chip.getByRole("button", { name: "すべて表示に戻す" }).tap();
  await expect(chip).toHaveCount(0);
  await settled(page);
};
export const actions = (page: Page) => page.locator(".notebook-actions");
export const action = (page: Page, name: string) => actions(page).getByRole("button", { name, exact: true });
/** What a button of the bar opens to choose a color from. */
export const colors = (page: Page) => page.locator(".color-popover");
export const paint = async (page: Page, name: "枠線" | "内部塗りつぶし", color: string) => { await action(page, name).tap(); await colors(page).getByRole("option", { name: color }).first().tap(); };
/** The bar says with the name of these how the line is now. */
export const lineAs = async (page: Page, name: "線種" | "線幅", as: string) => { await actions(page).getByRole("button", { name }).tap(); await page.getByRole("menuitemradio", { name: as, exact: true }).tap(); };
export const panel = (page: Page) => page.getByRole("dialog", { name: "書式" });
/** The panel finds its place once more when the part which is open has another height. */
export const tab = async (page: Page, name: string) => { await panel(page).getByRole("group", { name: "書式" }).getByRole("button", { name, exact: true }).tap(); await settled(page); };
export const row = (page: Page, name: string) => panel(page).getByRole("group", { name, exact: true });
export const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
/** A finger right after the pencil is the hand which writes. */
export const touch = async (page: Page, x: number, y: number) => { await page.waitForTimeout(600); await page.touchscreen.tap(x, y); };
/** A tap on the left edge of a figure. */
export const tap = async (page: Page, id: string) => { await touch(page, ...await edge(page, id)); await expect(page.locator(".notebook-selection")).toBeVisible(); };
export const around = async (page: Page, [l, t, r, b]: [number, number, number, number]) => stylus(page, [[l, t], [r, t], [r, b], [l, b], [l, t + 2]]);
/** A press which rests, by a finger or the pencil. */
export async function hold(page: Page, [x, y]: [number, number], pointerType: "touch" | "pen", wait = 620) {
  if (pointerType === "pen") { await stylus(page, [[x, y]], { hold: wait }); return; }
  await page.waitForTimeout(600);
  await page.evaluate(async ([x, y, wait]) => {
    const target = document.elementFromPoint(x, y)!;
    const send = (name: string) => target.dispatchEvent(new PointerEvent(name, { pointerId: 41, pointerType: "touch", clientX: x, clientY: y,
      bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1 }));
    send("pointerdown");
    await new Promise(r => setTimeout(r, wait));
    send("pointerup");
    target.dispatchEvent(new MouseEvent("click", { clientX: x, clientY: y, bubbles: true, cancelable: true, composed: true }));
  }, [x, y, wait] as const);
}
/** A finger which pulls from one place to another. */
export async function pull(page: Page, [x, y]: [number, number], [toX, toY]: [number, number]) {
  await givePen(page);
  await page.evaluate(async list => {
    const target = document.elementFromPoint(...list[0])!;
    const send = (name: string, [clientX, clientY]: [number, number]) => target.dispatchEvent(new PointerEvent(name,
      { pointerId: 21, pointerType: "touch", clientX, clientY, bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1 }));
    send("pointerdown", list[0]);
    for (const p of list.slice(1)) { send("pointermove", p); await new Promise(r => setTimeout(r, 8)); }
    send("pointerup", list[list.length - 1]);
  }, line(x, y, toX, toY));
}
export const edge = async (page: Page, id: string): Promise<[number, number]> => { const b = await shape(page, id); return [b.x + 2, b.y + b.height / 2]; };
export const apart = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x >= b.x + b.width || a.x + a.width <= b.x || a.y >= b.y + b.height || a.y + a.height <= b.y;

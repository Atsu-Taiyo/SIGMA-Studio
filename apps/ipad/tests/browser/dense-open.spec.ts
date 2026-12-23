import { expect, test, type Page } from "@playwright/test";
import { filledNote, inkInApp, openAgain, openInApp } from "./fixtures";
import { compare, drawn, handwriting, play } from "./handwriting";

const STROKES = 3000;
const tape = (n: number) => ({ brush: "tape", width: 18, pin: { type: "sheet", sectionId: "section_0", leaf: 0, dx: 60, dy: 40 + n * 20 } });
/** A page full of handwriting with figures between the strokes, some of them under later ones, and tape. */
function fullNote() {
  const doc = filledNote(1, STROKES), { shapes } = doc.pageLayout.overlay.overlaySnapshot as unknown as { shapes: Record<string, unknown>[] };
  for (let n = 0; n < 20; n++) shapes.splice(n * 140 + 9, 0, {
    id: "figure_" + n, type: "geo", x: 60 + (n % 5) * 120, y: 90 + Math.floor(n / 5) * 200, stackLayer: "foreground",
    props: { geo: "rectangle", w: 70, h: 40, color: "#ce4751", labelColor: "black", fill: "solid", dash: "solid", size: "m" },
  });
  for (let n = 0; n < 3; n++) { const props = shapes[n * 500 + 1].props as Record<string, unknown>; shapes[n * 500 + 1].props = { ...props, ink: tape(n) }; }
  return doc;
}
const ids = (doc: ReturnType<typeof fullNote>) => (doc.pageLayout.overlay.overlaySnapshot.shapes as { id: string }[]).map(shape => shape.id);
const onPaper = (page: Page) => page.evaluate(() => [...document.querySelectorAll(".tablet-editor:not([hidden]) .page-overlay-preview > [data-overlay-shape-id]")].map(el => el.getAttribute("data-overlay-shape-id")));
/** What was on the paper in each frame in which that changed. */
const watch = (page: Page) => page.addInitScript(() => {
  const seen: { lines: number; figures: number; tape: number }[] = []; Object.assign(window, { seen });
  const look = () => {
    const paper = document.querySelector(".editor-canvas .page-canvas");
    if (paper) {
      const count = (what: string) => paper.querySelectorAll(what).length, last = seen.at(-1);
      const now = { lines: count("[data-ink-brush]:not([data-ink-brush=tape])"), figures: count(".overlay-shape-geo"), tape: count("[data-ink-brush=tape]") };
      if (!last || last.lines !== now.lines || last.figures !== now.figures || last.tape !== now.tape) seen.push(now);
    }
    requestAnimationFrame(look);
  };
  look();
});
/** From the time the paper is there, the strokes wait until `letInk`: what comes next happens in the middle of opening. */
const holdInk = (page: Page) => page.addInitScript(() => {
  const later = window.setTimeout.bind(window), waiting: (() => void)[] = [];
  let holding = false;
  new MutationObserver((_, observer) => { if (document.querySelector(".page-canvas")) { holding = true; observer.disconnect(); } }).observe(document, { childList: true, subtree: true });
  // `ink-after-paper.ts` goes on from a timer without a delay.
  window.setTimeout = ((then: () => void, ms?: number, ...rest: unknown[]) => holding && ms === undefined ? waiting.push(then) : later(then, ms, ...rest)) as typeof setTimeout;
  Object.assign(window, { letInk() { holding = false; waiting.splice(0).forEach(then => then()); } });
});
const letInk = (page: Page) => page.evaluate(() => (window as unknown as { letInk(): void }).letInk());
const lines = (page: Page) => page.locator("[data-ink-brush]:not([data-ink-brush=tape])").count();
type Seen = { lines: number; figures: number; tape: number }[];

test("線の多いノートは紙と図形とテープが先に出て、線が続き、並ぶ順は変わらない", async ({ page }) => {
  const doc = fullNote();
  await watch(page);
  await openInApp(page, doc);
  await expect.poll(() => onPaper(page).then(all => all.length), { timeout: 20_000 }).toBe(ids(doc).length);
  expect(await onPaper(page)).toEqual(ids(doc));
  const seen = await page.evaluate(() => (window as unknown as { seen: Seen }).seen);
  // Nothing under the tape is ever seen, and no line is taken away again.
  expect(seen[0]).toEqual({ lines: 0, figures: 20, tape: 3 });
  expect(seen.map(now => now.lines)).toEqual([...seen.map(now => now.lines)].sort((a, b) => a - b));
  expect(seen.at(-1)!.lines).toBe(STROKES - 3);
  // Opening alone does not write to the file.
  expect(await page.evaluate(() => window.tablet.saves)).toBe(0);
});

test("線が出そろう前に書き始めても、書いた線も元の線も順番どおりに残る", async ({ page }) => {
  const doc = fullNote(), before = ids(doc);
  await holdInk(page);
  await openInApp(page, doc);
  await expect(page.locator(".editor-canvas .page-canvas")).toBeVisible();
  const { strokes: planned, steps } = handwriting(12, { seed: 11 });
  expect(await lines(page)).toBe(0);
  await play(page, steps);
  // What is written is there at once, while the strokes from before are still to come.
  await expect.poll(() => lines(page)).toBe(12);
  await letInk(page);
  await expect.poll(() => onPaper(page).then(all => all.length), { timeout: 20_000 }).toBe(before.length + 12);
  const now = await onPaper(page);
  expect(now.slice(0, before.length)).toEqual(before);
  expect(compare(planned, await drawn(page, new Set(before)))).toMatchObject({ missing: 0, joined: 0, short: 0, extra: 0 });
  await expect.poll(() => inkInApp(page).then(all => all.length)).toBe(before.length + 12);
  expect((await inkInApp(page)).map(shape => shape.id).slice(0, before.length)).toEqual(before);
});

test("線が出そろう前に別のノートを開いても、元のノートは書き変わらず、開き直せば全部ある", async ({ page }) => {
  const doc = fullNote();
  await holdInk(page);
  await openInApp(page, doc);
  await expect(page.locator(".editor-canvas .page-canvas")).toBeVisible();
  expect(await lines(page)).toBe(0);
  await openAgain(page, filledNote(1, 5), "other");
  await letInk(page);
  await expect.poll(() => onPaper(page).then(all => all.length)).toBe(5);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.tablet.saves)).toBe(0);
  await openAgain(page, doc, "again");
  await expect.poll(() => onPaper(page).then(all => all.length), { timeout: 20_000 }).toBe(ids(doc).length);
  expect(await onPaper(page)).toEqual(ids(doc));
});

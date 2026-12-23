import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { compare, drawn, handwriting, play, quantiles, type Played } from "./handwriting";
import { filledNote, inkInApp, openInApp } from "./fixtures";
import { slowPage } from "./notebook";

/** Where `SIGMA_STATE_LABEL` puts the measurements of each kind of note. */
const OUT = resolve(__dirname, "../../../../tmp/ipad/state") + "/";
const label = process.env.SIGMA_STATE_LABEL;

const notes = {
  blank: () => filledNote(1, 0),
  dense: () => filledNote(1, 5000),
  pages: () => filledNote(30, 100),
};

function summary(played: Played, kept: ReturnType<typeof compare>) {
  const moves = played.events.filter(e => e.type === "move");
  const downs = played.events.filter(e => e.type === "down");
  const ups = played.events.filter(e => e.type === "up");
  const gaps = played.frames.slice(1).map((f, i) => f - played.frames[i]);
  return {
    ...kept,
    // From the time a point is due until the frame which shows it.
    shown: quantiles(moves.map(e => e.shown ?? NaN)),
    // How long the page kept the next stroke waiting after a lift.
    nextStroke: quantiles(downs.slice(1).map(e => e.late)),
    liftHandler: quantiles(ups.map(e => e.took)),
    moveHandler: quantiles(moves.map(e => e.took)),
    frameGap: quantiles(gaps),
  };
}

async function measure(page: Page, kind: keyof typeof notes, count: number) {
  const doc = notes[kind]();
  // TEMPORARY
  page.on("pageerror", e => console.info("DIAG pageerror", e.message.slice(0, 300)));
  page.on("console", m => { if (m.type() === "error" || m.type() === "warning") console.info("DIAG console", m.text().slice(0, 300)); });
  page.on("crash", () => console.info("DIAG crash"));
  await openInApp(page, doc);
  await page.waitForTimeout(800);
  const before = new Set(doc.pageLayout.overlay.overlaySnapshot.shapes.map(s => s.id));
  const { strokes: planned, steps } = handwriting(count);
  const played = await play(page, steps);
  // What the page keeps once the writing has settled. A page full of strokes takes a slow machine long. What is lost is told by `compare`.
  const settled = async () => [(await drawn(page, before)).length, (await inkInApp(page)).length - before.size];
  // TEMPORARY
  const look = () => page.evaluate(async () => {
    const t = (window as any).tablet, began = performance.now();
    const frame = await Promise.race([new Promise(done => requestAnimationFrame(() => done("frame after " + Math.round(performance.now() - began)))), new Promise(done => setTimeout(() => done("no frame in 4 s"), 4000))]);
    return JSON.stringify({ now: Math.round(performance.now()), hidden: document.hidden, ink: t.ink.length, saves: t.saves, frame, preview: document.querySelectorAll(".notebook-preview *").length,
      strokes: document.querySelectorAll(".editor-canvas [data-ink-brush]").length, tools: document.querySelectorAll("[aria-pressed=true]").length });
  });
  console.info("DIAG played", kind, await look());
  await expect.poll(settled, { timeout: 60_000 }).toEqual([count, count]).catch(() => {});
  if (slowPage) for (let i = 0; i < 3; i++) { console.info("DIAG after", kind, await look()); if (i < 2) await page.waitForTimeout(6000); }
  const kept = compare(planned, await drawn(page, before));
  const savedCount = (await inkInApp(page)).length - before.size;
  return { kind, count, savedCount, ...summary(played, kept) };
}

test.describe.configure({ mode: "serial" });

for (const kind of Object.keys(notes) as (keyof typeof notes)[]) {
  test(`速く続けて書いた300画が、${kind === "blank" ? "白いノート" : kind === "dense" ? "線が5千本あるページ" : "30ページのノート"}で全部残る`, async ({ page }) => {
    test.setTimeout(240_000);
    const result = await measure(page, kind, 300);
    if (label) {
      await mkdir(OUT, { recursive: true });
      await writeFile(OUT + `${label}-${kind}.json`, JSON.stringify(result, null, 1));
    }
    console.info(JSON.stringify(result));
    expect({ missing: result.missing, joined: result.joined, short: result.short, extra: result.extra, saved: result.savedCount })
      .toEqual({ missing: 0, joined: 0, short: 0, extra: 0, saved: 300 });
    // The next stroke does not wait for the ones before it to be taken in. Loose bounds: a busy machine is slower.
    // The machines of the CI draw without a graphics card, so their speed says nothing about an iPad.
    if (process.env.CI || slowPage) return;
    expect(result.nextStroke.median).toBeLessThan(50);
    expect(result.nextStroke.p95).toBeLessThan(250);
  });
}

const signal = (page: Page, name: string) => page.evaluate((name) => window.dispatchEvent(new CustomEvent(name, { detail: true })), name);

test("書いた直後に取り消すと、最後の線から1本ずつ消え、やり直すと順に戻る", async ({ page }) => {
  const doc = notes.blank();
  await openInApp(page, doc);
  const { strokes: planned, steps } = handwriting(12, { seed: 3 });
  await play(page, steps);
  // Before the strokes have settled into the note.
  await signal(page, "sigma-undo");
  await signal(page, "sigma-undo");
  await page.waitForTimeout(600);
  expect(compare(planned.slice(0, 10), await drawn(page, new Set()))).toMatchObject({ missing: 0, joined: 0, short: 0, extra: 0 });
  expect(await inkInApp(page)).toHaveLength(10);
  await signal(page, "sigma-redo");
  await page.waitForTimeout(400);
  expect(compare(planned.slice(0, 11), await drawn(page, new Set()))).toMatchObject({ missing: 0, joined: 0, short: 0, extra: 0 });
  expect(await inkInApp(page)).toHaveLength(11);
});

test("書いた直後にアプリを離れても、線は書いた順にすべて保存される", async ({ page }) => {
  await openInApp(page, notes.blank());
  const { strokes: planned, steps } = handwriting(30, { seed: 5 });
  await play(page, steps);
  // What the app sends when it is about to leave the screen; the file is written right after it.
  await signal(page, "sigma-flush");
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const ink = await inkInApp(page);
  expect(ink).toHaveLength(30);
  // In the order of writing: from one stroke to the next, the saved ones move the same way as the written ones.
  const saved = ink as unknown as { x: number; y: number }[];
  const turns = planned.slice(1).map((p, i) => [p.points[0][0] - planned[i].points[0][0], p.points[0][1] - planned[i].points[0][1]]);
  const wrong = turns.filter(([dx, dy], i) => (Math.abs(dx) > 8 && Math.sign(dx) !== Math.sign(saved[i + 1].x - saved[i].x))
    || (Math.abs(dy) > 8 && Math.sign(dy) !== Math.sign(saved[i + 1].y - saved[i].y)));
  expect(wrong).toEqual([]);
});

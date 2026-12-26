import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { compare, drawn, handwriting, play, quantiles, type Played, type Step } from "./handwriting";
import { filledNote, inkInApp, openInApp } from "./fixtures";
import { onScreen, pick, slowPage, type At } from "./notebook";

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
  await openInApp(page, doc);
  await page.waitForTimeout(800);
  const before = new Set(doc.pageLayout.overlay.overlaySnapshot.shapes.map(s => s.id));
  const { strokes: planned, steps } = handwriting(count);
  const played = await play(page, steps);
  // What the page keeps once the writing has settled. A page full of strokes takes a slow machine long. What is lost is told by `compare`.
  const settled = async () => [(await drawn(page, before)).length, (await inkInApp(page)).length - before.size];
  await expect.poll(settled, { timeout: 90_000 }).toEqual([count, count]).catch(() => {});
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

/** The eraser goes over the page at the speed of a hand, to and fro, and its places come at 120 Hz. */
for (const [mode, says] of [["partial", "部分"], ["stroke", "線ごと"]] as const) test(`線が5千本あるページで、${says}でいちばん大きい消しゴムを速く動かしても遅くならず、通った所だけが消える`, async ({ page }) => {
  test.setTimeout(240_000);
  const doc = notes.dense(), way = Array.from({ length: 73 }, (_, i): At => [150 + 14 * (i < 37 ? i : 72 - i), i < 37 ? 400 : 440]);
  /** How far the way comes to the nearest and to the farthest point of a stroke. */
  const reach = ({ x, y, props: { points } }: ReturnType<typeof filledNote>["pageLayout"]["overlay"]["overlaySnapshot"]["shapes"][number]) => {
    const all = points.map(p => Math.min(...way.slice(1).map(([bx, by], i) => {
      const [ax, ay] = way[i], dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x + p.x - ax) * dx + (y + p.y - ay) * dy) / (dx * dx + dy * dy)));
      return Math.hypot(x + p.x - ax - t * dx, y + p.y - ay - t * dy);
    })));
    return [Math.min(...all), Math.max(...all)];
  };
  const far = doc.pageLayout.overlay.overlaySnapshot.shapes.map(s => ({ id: s.id, reach: reach(s) })), took: Record<number, ReturnType<typeof quantiles>> = {};
  for (const size of [16, 48]) {
    await page.addInitScript(([eraser, size]) => localStorage.setItem("sigma-notebook-inks", JSON.stringify({ eraser, eraserSize: { widths: [4, size, 16], at: 1 } })), [mode, size] as const);
    await openInApp(page, doc);
    await pick(page, "消しゴム");
    const places = await onScreen(page, way), end = places.length * 1000 / 120;
    const played = await play(page, [...places.map(([x, y], i): Step => ({ t: i * 1000 / 120, type: i ? "move" : "down", stroke: 0, x, y })), { t: end, type: "up", stroke: 0, x: places[72][0], y: places[72][1] }]);
    await expect.poll(async () => (await inkInApp(page)).length, { timeout: 60_000 }).not.toBe(5000);
    const left = new Set((await inkInApp(page)).map(s => s.id));
    // Within two points of the edge of the eraser a stroke may be touched or not: it is that wide itself.
    expect(far.filter(({ id, reach: [near] }) => near > size + 2 && !left.has(id)), `${size}`).toEqual([]);
    expect(far.filter(({ id, reach: [near, farthest] }) => (mode === "stroke" ? near : farthest) < size - 2 && left.has(id)), `${size}`).toEqual([]);
    took[size] = quantiles(played.events.filter(e => e.type === "move").map(e => e.took));
  }
  console.info(mode, JSON.stringify(took));
  // As above, the speed is looked at on a Mac only.
  if (process.env.CI || slowPage) return;
  expect(took[48].median).toBeLessThan(Math.max(25, 2 * took[16].median));
});

/** The next sheet comes up past the end of the note, and is a page of it once the hand has gone (`next-sheet.spec.ts`). */
test("線が5千本あるページの先に次の紙が出て、ページになる間、紙は引っかからずに動く", async ({ page }) => {
  test.setTimeout(120_000);
  await openInApp(page, notes.dense());
  // On the iPad and on a Mac, what scrolls has a surface of its own, which is only moved. The WebKit which Playwright builds for
  // Linux has none: unless the paper has one there, all its strokes are painted anew in each frame, which takes about a second.
  if (process.platform === "linux") await page.addStyleTag({ content: ".page-stack { will-change: transform }" });
  await page.waitForTimeout(800);
  const measured = await page.evaluate(async () => {
    const scroller = document.querySelector<HTMLElement>(".tablet-editor:not([hidden]) .editor-canvas")!, mode = scroller.querySelector<HTMLElement>(".page-mode")!;
    const frame = () => new Promise<number>(done => requestAnimationFrame(done)), pages = () => scroller.querySelector<HTMLElement>(".page-canvas")!.dataset.pageCount;
    /** How long the frames take while the paper moves on by so much in each. */
    const gaps = async (count: number, by = 0) => {
      const all: number[] = [];
      for (let i = 0, last = await frame(); i < count; i++) { if (by) scroller.scrollTop += by; const now = await frame(); all.push(now - last); last = now; }
      return all;
    };
    /** How long the page takes to follow a variable on the box around all pages. */
    const follows = (name: string) => {
      const before = mode.style.getPropertyValue(name), from = performance.now();
      mode.style.setProperty(name, "1234px");
      void scroller.scrollHeight;
      const took = performance.now() - from;
      mode.style.setProperty(name, before);
      void scroller.scrollHeight;
      return took;
    };
    const hold = (detail: boolean) => window.dispatchEvent(new CustomEvent("sigma-hold", { detail }));
    const rounds = [];
    for (let round = 0; round < 3; round++) {
      scroller.scrollTop = 0;
      for (let i = 0; i < 90 && pages() !== "1"; i++) await frame();
      await gaps(10);
      const alone = pages();
      // All the strokes are styled again for a variable which they inherit.
      const whole = follows("--everything"), height = follows("--page-stack-natural-height");
      scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - 240;
      await gaps(10);
      const plain = await gaps(20, 12);
      hold(true);
      const pull = await gaps(20, 12);
      hold(false);
      const stays = await gaps(30);
      rounds.push({ pages: [alone, pages()], whole, height, plain, pull, stays: Math.max(...stays) });
    }
    return rounds;
  });
  const middle = (all: number[]) => quantiles(all).median, whole = middle(measured.map(r => r.whole)), stays = Math.min(...measured.map(r => r.stays));
  const plain = middle(measured.flatMap(r => r.plain)), pull = middle(measured.flatMap(r => r.pull)), height = middle(measured.map(r => r.height));
  console.info(JSON.stringify({ whole, height, stays, plain, pull }));
  expect(measured.map(r => r.pages)).toEqual(Array(3).fill(["1", "2"]));
  // A page more does not style the strokes again: that alone would hold the paper still for a third of a second.
  expect(height).toBeLessThan(whole / 4);
  // As above, the speed is looked at on a Mac only.
  if (process.env.CI || slowPage) return;
  expect(stays).toBeLessThan(whole);
  expect(pull).toBeLessThan(1.5 * plain);
});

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

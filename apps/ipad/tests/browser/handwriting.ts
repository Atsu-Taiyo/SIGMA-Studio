import type { Page } from "@playwright/test";

/**
 * Handwriting at the speed of a hand: 5 to 8 strokes a second, 40 to 80 ms between them, with dots and sweeps.
 * The points come at 120 Hz. The same seed gives the same writing.
 */
export interface PlannedStroke { kind: "dot" | "line" | "sweep"; points: [number, number][]; box: { left: number; top: number; right: number; bottom: number } }
export interface Step { t: number; type: "down" | "move" | "up"; stroke: number; x: number; y: number }

export function handwriting(count: number, { left = 130, top = 230, cell = 46, columns = 12, seed = 7 } = {}) {
  let state = seed;
  const random = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
  const between = (a: number, b: number) => a + (b - a) * random();
  const strokes: PlannedStroke[] = [], steps: Step[] = [];
  let t = 0, letter = 0, inLetter = 0, perLetter = 4;
  for (let n = 0; n < count; n++) {
    if (inLetter >= perLetter) { letter++; inLetter = 0; perLetter = 3 + Math.floor(random() * 4); }
    inLetter++;
    const ox = left + (letter % columns) * cell, oy = top + Math.floor(letter / columns) * cell * 1.3;
    const roll = random();
    const kind: PlannedStroke["kind"] = roll < .18 ? "dot" : roll < .7 ? "line" : "sweep";
    const x0 = ox + between(4, cell - 14), y0 = oy + between(4, cell - 14);
    let points: [number, number][];
    if (kind === "dot") {
      points = [[x0, y0], [x0 + 1, y0 + 1], [x0 + 1.5, y0 + 2]];
    } else {
      // A stroke of a letter takes 60 to 140 ms. A sweep speeds up and bends at its end.
      const length = between(14, cell - 8), angle = between(0, Math.PI * 2), frames = Math.round(between(8, 17));
      points = Array.from({ length: frames + 1 }, (_, i): [number, number] => {
        const s = i / frames, along = kind === "sweep" ? s * s : s, bend = kind === "sweep" ? Math.sin(s * Math.PI / 2) * 8 * s : 0;
        return [x0 + Math.cos(angle) * length * along - Math.sin(angle) * bend, y0 + Math.sin(angle) * length * along + Math.cos(angle) * bend];
      });
      const fx = Math.min(1, Math.max(0, (ox + cell - 4 - Math.max(...points.map(p => p[0])))));
      points = points.map(([x, y]) => [Math.min(x + fx, ox + cell), Math.max(oy, Math.min(y, oy + cell))]);
    }
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    strokes.push({ kind, points, box: { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) } });
    points.forEach(([x, y], i) => {
      steps.push({ t, type: i === 0 ? "down" : "move", stroke: n, x, y });
      t += 1000 / 120;
    });
    steps.push({ t, type: "up", stroke: n, x: points.at(-1)![0], y: points.at(-1)![1] });
    t += between(40, 80);
  }
  return { strokes, steps, duration: t };
}

export interface Played {
  /** When each event was handled, how late it was, and how long its handlers took. */
  events: { type: Step["type"]; stroke: number; late: number; took: number; shown?: number }[];
  /** Frames during the writing. */
  frames: number[];
  /** What the page had of each stroke while it was drawn: the points of the live stroke at its last move. */
  live: number[];
}

/**
 * Plays the steps the way the system delivers them: each event is due at its time, and when the page is busy the
 * events wait in order and come together. `shown` is the first frame after the event.
 */
export async function play(page: Page, steps: Step[]): Promise<Played> {
  await page.evaluate(() => { Element.prototype.setPointerCapture = () => {}; });
  return page.evaluate(async (list) => {
    const app = (writes: boolean) => window.dispatchEvent(new CustomEvent("sigma-writing", { detail: writes }));
    const events: Played["events"] = [], frames: number[] = [], live: number[] = [];
    let running = true;
    const frame = (time: number) => { frames.push(time); if (running) requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
    const start = performance.now() + 30;
    // A touch keeps the element it landed on, as WebKit on an iPad does. Only the first event looks for it.
    let target: Element = document.body;
    const pen = (name: string, clientX: number, clientY: number, time: number) => {
      if (name === "pointerdown") target = document.elementFromPoint(clientX, clientY) ?? document.body;
      const event = new PointerEvent(name, { pointerId: 21, pointerType: "pen", clientX, clientY, bubbles: true, cancelable: true, composed: true,
        isPrimary: true, button: 0, buttons: 1, pressure: .5 });
      Object.defineProperties(event, { altitudeAngle: { value: 1.1 }, azimuthAngle: { value: .8 }, timeStamp: { value: time } });
      target.dispatchEvent(event);
    };
    await new Promise<void>(done => {
      let i = 0;
      const pump = () => {
        while (i < list.length && start + list[i].t <= performance.now()) {
          const step = list[i++], at = performance.now();
          const entry: Played["events"][number] = { type: step.type, stroke: step.stroke, late: at - (start + step.t), took: 0 };
          if (step.type === "down") { app(true); pen("pointerdown", step.x, step.y, start + step.t); }
          else if (step.type === "move") pen("pointermove", step.x, step.y, start + step.t);
          else {
            const shown = document.querySelector(".notebook-live:last-of-type path, .notebook-live:last-of-type")?.innerHTML.length ?? 0;
            live[step.stroke] = shown;
            app(false); pen("pointerup", step.x, step.y, start + step.t);
          }
          entry.took = performance.now() - at;
          const due = start + step.t;
          requestAnimationFrame(time => { entry.shown = time - due; });
          events.push(entry);
        }
        if (i < list.length) setTimeout(pump, Math.max(0, start + list[i].t - performance.now()));
        else done();
      };
      pump();
    });
    await new Promise(r => setTimeout(r, 50));
    running = false;
    return { events, frames, live };
  }, steps);
}

/** The strokes on the page, as boxes on the screen, in the order they were made. */
export async function drawn(page: Page, before: ReadonlySet<string>) {
  return page.evaluate((known) => {
    const ids = new Set(known);
    return Array.from(document.querySelectorAll<HTMLElement>(".editor-canvas [data-overlay-shape-id]"))
      .filter(el => !ids.has(el.dataset.overlayShapeId!) && el.dataset.inkBrush)
      .map(el => { const r = el.getBoundingClientRect(); return { id: el.dataset.overlayShapeId!, left: r.left, top: r.top, right: r.right, bottom: r.bottom }; });
  }, [...before]);
}

/**
 * Each planned stroke against what was kept. A stroke is missing, joined to another, cut short, or kept as it was.
 * `width` is how far the ink reaches beyond the line of its points.
 */
export function compare(planned: PlannedStroke[], kept: { id: string; left: number; top: number; right: number; bottom: number }[], width = 6) {
  const used = new Set<number>();
  const result = { planned: planned.length, kept: kept.length, missing: 0, joined: 0, short: 0, extra: 0, misplaced: [] as number[] };
  planned.forEach((stroke, n) => {
    const { box } = stroke;
    const around = (k: typeof kept[number]) => k.left <= box.left + width && k.right >= box.right - width && k.top <= box.top + width && k.bottom >= box.bottom - width;
    const near = kept.findIndex((k, i) => !used.has(i) && Math.abs((k.left + k.right) / 2 - (box.left + box.right) / 2) < width + (box.right - box.left) / 2
      && Math.abs((k.top + k.bottom) / 2 - (box.top + box.bottom) / 2) < width + (box.bottom - box.top) / 2);
    if (near < 0) {
      // Taken into a stroke which reaches over another one.
      if (kept.some(around)) result.joined++; else result.missing++;
      result.misplaced.push(n);
      return;
    }
    used.add(near);
    const k = kept[near];
    if (!around(k)) { result.short++; result.misplaced.push(n); return; }
    // A box much larger than the stroke holds a second one.
    if (k.right - k.left > box.right - box.left + 4 * width || k.bottom - k.top > box.bottom - box.top + 4 * width) { result.joined++; result.misplaced.push(n); }
  });
  result.extra = kept.length - used.size;
  return result;
}

export function quantiles(values: number[]) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const at = (q: number) => sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] * 10) / 10 : NaN;
  return { median: at(.5), p95: at(.95), max: sorted.length ? Math.round(sorted.at(-1)! * 10) / 10 : NaN, n: sorted.length };
}

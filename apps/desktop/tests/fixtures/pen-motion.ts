import type { InkPoint } from "@/features/drawing/ink";
import type { Chance } from "./scribbles";

/**
 * A hand moving an Apple Pencil, as the page hears it. Lengths given to these functions are millimetres on the glass;
 * the points come out in the units of the page at `zoom` (points of the screen per unit of the page).
 *
 * What is modelled: the pencil reports 240 times a second; a hand goes slower where the way bends (the two-thirds
 * power law), starts and stops softly, trembles at 8–12 Hz, wanders slowly, and the sensor adds a little noise.
 * A hand which stops does not stand still: it settles with a small hook and then creeps and trembles.
 */
export const MM_PER_POINT = 25.4 / 132;
export type Spot = [x: number, y: number];

export interface Hand {
  /** Points of the screen per unit of the page. */
  zoom: number;
  /** Millimetres a second on a straight part. */
  speed: number;
  /** Amplitude of the 8–12 Hz tremor, of the slow wander, and of the noise of the sensor, in millimetres. */
  tremor: number; wander: number; noise: number;
  hz: number;
}
export interface Stop {
  /** How long the pencil rests at the end, in ms. Nothing for a stroke which is lifted. */
  rest: number;
  /** The small way the tip goes on after the hand has stopped, in mm. */
  hook: number;
  /** How fast the resting tip creeps, mm a second. */
  creep: number;
  /** The tremor while resting, in mm. A hand which presses on the glass trembles less than one in the air. */
  still: number;
}

export const between = (next: Chance, from: number, to: number) => from + (to - from) * next();
const normal = (next: Chance) => { let s = 0; for (let i = 0; i < 6; i++) s += next(); return (s - 3) / Math.SQRT1_2 / 1.73; };

/** Sinusoids of random phase between two frequencies: a smooth signal of about the given amplitude. */
function wobble(next: Chance, amplitude: number, low: number, high: number, parts = 4) {
  const waves = Array.from({ length: parts }, () => ({ f: between(next, low, high), p: next() * 2 * Math.PI, a: between(next, .5, 1) }));
  const norm = Math.sqrt(waves.reduce((s, w) => s + w.a * w.a / 2, 0)) || 1;
  return (t: number) => amplitude * waves.reduce((s, w) => s + w.a * Math.sin(2 * Math.PI * w.f * t + w.p), 0) / norm;
}

/** The way through `spots` (mm) at even small steps, with the time a hand takes for each. */
function timed(spots: readonly Spot[], speed: number) {
  const fine: Spot[] = [spots[0]];
  for (let i = 1; i < spots.length; i++) {
    const [ax, ay] = spots[i - 1], [bx, by] = spots[i], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / .05));
    for (let k = 1; k <= n; k++) fine.push([ax + (bx - ax) * k / n, ay + (by - ay) * k / n]);
  }
  const n = fine.length, step = (i: number) => Math.hypot(fine[i][0] - fine[i - 1][0], fine[i][1] - fine[i - 1][1]);
  const length: number[] = [0];
  for (let i = 1; i < n; i++) length.push(length[i - 1] + step(i));
  const total = length[n - 1];
  // The radius of the bend over about a millimetre either side.
  const radius = fine.map((_, i) => {
    let a = i, b = i;
    while (a > 0 && length[i] - length[a] < 1) a--;
    while (b < n - 1 && length[b] - length[i] < 1) b++;
    if (a === i || b === i) return 1e3;
    const ux = fine[i][0] - fine[a][0], uy = fine[i][1] - fine[a][1], vx = fine[b][0] - fine[i][0], vy = fine[b][1] - fine[i][1];
    const turn = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
    return turn < 1e-4 ? 1e3 : (length[b] - length[a]) / turn;
  });
  const time: number[] = [0];
  for (let i = 1; i < n; i++) {
    const s = length[i], ease = Math.min(1, .25 + s / 4, .2 + (total - s) / 5);
    const v = Math.max(8, speed * Math.min(1, Math.cbrt(radius[i] / 12)) * ease);
    time.push(time[i - 1] + step(i) / v * 1000);
  }
  return { fine, time };
}

/** What the pencil reports while a hand follows `spots`, in mm on the glass, and maybe rests at the end. */
export function penStream(next: Chance, spots: readonly Spot[], hand: Hand, stop?: Stop): InkPoint[] {
  const { fine, time } = timed(spots, hand.speed);
  const tremor = [wobble(next, hand.tremor, 8, 12), wobble(next, hand.tremor, 8, 12)];
  const wander = [wobble(next, hand.wander, .4, 2), wobble(next, hand.wander, .4, 2)];
  const pressure = wobble(next, .12, .5, 3), base = between(next, .25, .6);
  const end = time[time.length - 1], period = 1000 / hand.hz;
  const out: InkPoint[] = [];
  const put = (x: number, y: number, t: number, shake = 1) => {
    const s = t / 1000, k = 1 / MM_PER_POINT / hand.zoom;
    out.push({
      x: (x + (tremor[0](s) * shake + wander[0](s) + normal(next) * hand.noise)) * k,
      y: (y + (tremor[1](s) * shake + wander[1](s) + normal(next) * hand.noise)) * k,
      time: t, pressure: Math.max(.02, Math.min(1, (base + pressure(s)) * Math.min(1, t / 40 + .2))),
    });
  };
  let j = 0;
  for (let t = 0; t <= end; t += period) {
    while (j < time.length - 2 && time[j + 1] < t) j++;
    const f = (t - time[j]) / Math.max(1e-6, time[j + 1] - time[j]);
    put(fine[j][0] + (fine[j + 1][0] - fine[j][0]) * Math.min(1, f), fine[j][1] + (fine[j + 1][1] - fine[j][1]) * Math.min(1, f), t);
  }
  if (!stop) return out;
  const [lx, ly] = fine[fine.length - 1], [px, py] = fine[Math.max(0, fine.length - 20)];
  const along = Math.atan2(ly - py, lx - px) + between(next, -.8, .8), creep = between(next, 0, 2 * Math.PI);
  const settle = 70, still = stop.still / Math.max(hand.tremor, 1e-6);
  for (let t = end + period; t <= end + stop.rest; t += period) {
    const since = t - end, hook = stop.hook * Math.min(1, since / settle) ** .5, drift = stop.creep * since / 1000;
    put(lx + Math.cos(along) * hook + Math.cos(creep) * drift, ly + Math.sin(along) * hook + Math.sin(creep) * drift, t, since < settle ? 1 : still);
  }
  return out;
}

/** The events of WebKit: one each frame of the screen, with the points of the pencil since the last one. */
export function frames(points: readonly InkPoint[], hz = 120): InkPoint[][] {
  const result: InkPoint[][] = [];
  for (const p of points) {
    const frame = Math.floor(p.time! / (1000 / hz));
    if (!result.length || Math.floor(result[result.length - 1][0].time! / (1000 / hz)) !== frame) result.push([]);
    result[result.length - 1].push(p);
  }
  return result;
}

export const hands = (next: Chance, kind: "calm" | "usual" | "shaky" = "usual", zoom = between(next, .8, 2)): Hand => ({
  zoom, hz: 240,
  speed: kind === "calm" ? between(next, 40, 90) : kind === "usual" ? between(next, 70, 200) : between(next, 150, 320),
  tremor: kind === "shaky" ? between(next, .08, .2) : between(next, .02, .08),
  wander: kind === "shaky" ? between(next, .2, .5) : between(next, .05, .25),
  noise: between(next, .01, .04),
});
export const stops = (next: Chance, kind: "firm" | "usual" | "loose" = "usual", rest = 1200): Stop => ({
  rest,
  hook: kind === "firm" ? between(next, 0, .3) : kind === "usual" ? between(next, .2, 1) : between(next, .5, 2),
  creep: kind === "firm" ? between(next, 0, .3) : kind === "usual" ? between(next, .2, 1.2) : between(next, .8, 2.5),
  still: kind === "firm" ? between(next, .01, .04) : kind === "usual" ? between(next, .03, .1) : between(next, .08, .2),
});

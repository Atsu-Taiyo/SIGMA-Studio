import type { InkStyle } from "@/features/document";
import type { InkPoint, InkStroke } from "@/features/drawing/ink";

/**
 * Handwriting which a scribble has to take away, and handwriting which only looks like a scribble.
 * Every case is made several times, with another hand each time: size, tremor, speed and the way it is drawn differ.
 */
export interface ScratchCase { name: string; line: InkPoint[]; under: InkStroke[] }
type Spot = [x: number, y: number];
export type Chance = () => number;

/** The same numbers each time. */
export function chance(seed: number): Chance {
  let state = seed * 7919 + 13;
  return () => (state = state * 48271 % 2147483647) / 2147483647;
}
const between = (next: Chance, from: number, to: number) => from + (to - from) * next();

let count = 0;
export function inkOf(spots: readonly Spot[], brush: InkStyle["brush"] = "pen", width = 3.5): InkStroke {
  const [x, y] = spots[0];
  return { type: "line", id: "s" + count++, x, y, stackLayer: "foreground", props: { kind: "freehand", closed: false, color: "#000", dash: "solid", size: "xl",
    points: spots.map(([px, py]) => ({ x: px - x, y: py - y })), ink: { brush, width } } } as InkStroke;
}
/** The path of a hand at `speed` points a second, as the pencil reports it: 240 times a second and with a tremor. */
export function drawn(next: Chance, spots: readonly Spot[], speed: number, tremor = .35): InkPoint[] {
  const line: InkPoint[] = [], step = speed / 240;
  let time = 0, rest = 0;
  for (let i = 1; i < spots.length; i++) {
    const [ax, ay] = spots[i - 1], [bx, by] = spots[i], length = Math.hypot(bx - ax, by - ay);
    for (; rest < length; rest += step, time += 1000 / 240) {
      line.push({ x: ax + (bx - ax) * rest / length + (next() - .5) * tremor, y: ay + (by - ay) * rest / length + (next() - .5) * tremor, time });
    }
    rest -= length;
  }
  return line;
}
const curve = (parts: number, at: (t: number) => Spot): Spot[] => Array.from({ length: parts + 1 }, (_, i) => at(i / parts));

const GLYPHS: Record<string, Spot[][]> = {
  1: [[[.3, .2], [.5, 0], [.5, 1]]], 2: [[[.1, .25], [.3, 0], [.7, .05], [.75, .35], [.1, 1], [.85, 1]]],
  3: [[[.1, .1], [.5, 0], [.75, .22], [.4, .45], [.8, .7], [.5, 1], [.05, .9]]], 7: [[[.05, .05], [.85, .05], [.35, 1]]],
  8: [[[.7, .15], [.4, 0], [.2, .2], [.7, .6], [.65, .95], [.3, 1], [.15, .75], [.75, .2]]],
  x: [[[.05, .1], [.85, 1]], [[.8, .05], [.1, 1]]], y: [[[.05, .05], [.4, .5]], [[.85, 0], [.15, 1]]],
  a: [[[.8, .35], [.4, .2], [.1, .6], [.35, .95], [.75, .6], [.8, .3], [.8, 1]]], n: [[[.1, .3], [.12, 1], [.15, .5], [.5, .3], [.75, .5], [.78, 1]]],
  "+": [[[.05, .5], [.9, .5]], [[.48, .1], [.48, .9]]], "=": [[[.05, .35], [.9, .33]], [[.05, .68], [.9, .7]]],
  // A character with many strokes.
  "日": [[[.1, 0], [.1, 1]], [[.1, 0], [.8, 0], [.8, 1]], [[.1, .5], [.8, .5]], [[.1, 1], [.8, 1]]],
  "木": [[[0, .3], [1, .3]], [[.5, 0], [.5, 1]], [[.5, .3], [0, .9]], [[.5, .3], [1, .9]]],
  "Σ": [[[.85, .05], [.05, .05], [.5, .5], [.05, 1], [.9, 1]]],
};
export function written(next: Chance, text: string, x: number, y: number, size: number): InkStroke[] {
  return Array.from(text).flatMap((letter, i) => GLYPHS[letter].map(spots => {
    const dx = x + i * size * .95 + (next() - .5) * 2, dy = y + (next() - .5) * 3;
    return inkOf(spots.map(([px, py]): Spot => [dx + px * size * .8, dy + py * size]));
  }));
}
const place = (spots: Spot[], x: number, y: number, size: number) => spots.map(([px, py]): Spot => [x + px * size, y + py * size]);

interface Hand { passes: number; angle?: number; bow?: number; perSecond?: number; back?: boolean; beyond?: number; uneven?: number }
/** Back and forth over a box. `angle` is the direction of the ways across, `bow` turns the zigzag into loops. */
export function scribble(next: Chance, [x, y, w, h]: [number, number, number, number], { passes, angle = 80, bow = .04, perSecond = 9, back = false, beyond = .18, uneven = .25 }: Hand): InkPoint[] {
  const slope = angle * Math.PI / 180, ux = Math.cos(slope), uy = Math.sin(slope), upright = Math.abs(uy) > .5;
  const half = upright ? h / 2 / Math.abs(uy) : w / 2 / Math.abs(ux), drift = upright ? w / 2 : h / 2;
  const steps = Array.from({ length: passes + 1 }, () => 1 + uneven * (2 * next() - 1)), sum = steps.reduce((a, b) => a + b, 0);
  let at = -steps[0] / sum * (passes + 1) / passes, side = next() < .5 ? 1 : -1;
  const ends = steps.map((step): Spot => {
    at += step / sum * (passes + 1) / passes;
    const t = back ? 1 - Math.abs(2 * at - 1) : at, a = half * (1 + beyond * (.4 + 1.2 * next())) * side, d = drift * (2 * t - 1) * 1.04;
    side = -side;
    return [x + w / 2 + ux * a + (upright ? d : 0), y + h / 2 + uy * a + (upright ? 0 : d)];
  });
  const line: InkPoint[] = [], parts = Math.max(5, Math.round(240 / perSecond));
  for (let i = 1; i < ends.length; i++) for (let k = 0; k < parts; k++) {
    // Slow where it turns, quick in between.
    const t = k / parts, e = (1 - Math.cos(Math.PI * t)) / 2, [ax, ay] = ends[i - 1], [bx, by] = ends[i];
    const out = bow * Math.sin(Math.PI * t) * Math.hypot(bx - ax, by - ay) * (i % 2 ? 1 : -1);
    line.push({ x: ax + (bx - ax) * e + (upright ? out : 0) + (next() - .5) * .5, y: ay + (by - ay) * e + (upright ? 0 : out) + (next() - .5) * .5,
      time: ((i - 1) + t) * 1000 / perSecond });
  }
  return line;
}

const zigzag = (count: number, from: (t: number) => Spot, to: (t: number) => Spot): Spot[] =>
  Array.from({ length: count + 1 }, (_, i) => (i % 2 ? to : from)(i / count));
const ground = (y: number, x0 = -150, x1 = 450) => inkOf([[x0, y], [x1, y + 1]]);
const upright = (x: number, y0 = -200, y1 = 300) => inkOf([[x, y0], [x, y1]]);
/** The quick strokes of someone who shades, up to those of someone in a hurry. */
const shading = (next: Chance) => between(next, 180, 750);

type Make = (next: Chance) => Omit<ScratchCase, "name">;
const word = (text: string, hand: (next: Chance, w: number) => Hand, size: [number, number] = [18, 32]): Make => next => {
  const s = between(next, ...size), w = text.length * s * .95 - s * .15;
  return { under: written(next, text, 40, 40, s), line: scribble(next, [38, 38, w + 4, s + 4], hand(next, w)) };
};
const dense = (from: number, to: number, least = 7) => (next: Chance, w: number) => Math.max(least, Math.round(w / between(next, from, to)));

const ERASE: Record<string, Make> = {
  "1文字を縦に": word("8", (n, w) => ({ passes: dense(3, 5)(n, w) })),
  "1文字を斜めに": word("x", (n, w) => ({ passes: dense(3, 5, 8)(n, w), angle: 55 })),
  "1文字を横に": word("3", n => ({ passes: 7 + Math.floor(3 * n()), angle: 8 })),
  "数字3つを縦に": word("237", (n, w) => ({ passes: dense(5, 9)(n, w) })),
  "数字3つを斜めに": word("187", (n, w) => ({ passes: dense(5, 9)(n, w), angle: 60 })),
  "数字3つを横に": word("321", n => ({ passes: 5 + Math.floor(4 * n()), angle: 3 }), [20, 30]),
  "式を縦に": word("x+y=8", (n, w) => ({ passes: dense(5, 9)(n, w), angle: 100 })),
  "式を大きく斜めに": word("2x+3y", (n, w) => ({ passes: dense(6, 10)(n, w), angle: 65 })),
  "式を横に": word("a+x=n", n => ({ passes: 6 + Math.floor(4 * n()), angle: -4 }), [20, 30]),
  "行って戻る": word("7x8", (n, w) => ({ passes: 2 * dense(8, 12, 5)(n, w), back: true })),
  "輪を描くように": word("n23", (n, w) => ({ passes: dense(5, 8)(n, w), bow: .2 })),
  "1文字を輪で": word("2", (n, w) => ({ passes: dense(3, 4.5, 8)(n, w), bow: .18 })),
  "画数の多い字": word("日", (n, w) => ({ passes: dense(3, 5)(n, w), angle: 70 }), [24, 36]),
  "漢字2つ": word("木日", (n, w) => ({ passes: dense(5, 8)(n, w) }), [24, 36]),
  "Σの書き損じ": word("Σ", (n, w) => ({ passes: dense(3, 5, 8)(n, w) }), [26, 40]),
  "急いで粗く": word("83", (n, w) => ({ passes: dense(5, 8)(n, w), perSecond: 13, uneven: .4, beyond: .3 })),
  "ゆっくりめに": word("83", (n, w) => ({ passes: dense(4, 6, 8)(n, w), perSecond: 6 })),
  "長い式": word("x+y=8a+n=2", (n, w) => ({ passes: dense(6, 10)(n, w), angle: 75 })),
  "分数の分子だけ": next => {
    const s = between(next, 18, 26);
    return { under: [...written(next, "2x", 40, 40, s), inkOf([[36, 48 + s], [44 + 2 * s, 48 + s]]), ...written(next, "3", 50, 56 + s, s)],
      line: scribble(next, [38, 38, 2 * s, s + 3], { passes: 9 + Math.floor(4 * next()), beyond: .08 }) };
  },
  "マーカーを引いた字": next => {
    const s = between(next, 18, 26);
    return { under: [inkOf([[30, 50], [60 + 3 * s, 51]], "highlighter", 21), ...written(next, "x=3", 40, 40, s)], line: scribble(next, [34, 36, 3 * s + 6, s + 8], { passes: 12 + Math.floor(5 * next()) }) };
  },
  "短いマーカー": next => ({ under: [inkOf([[40, 50], [90, 51]], "highlighter", 13)], line: scribble(next, [36, 42, 58, 18], { passes: 10 + Math.floor(4 * next()), angle: 65 }) }),
  "短いテープ": next => ({ under: [inkOf([[40, 50], [100, 50]], "tape", 21)], line: scribble(next, [36, 38, 68, 26], { passes: 11 + Math.floor(5 * next()) }) }),
  "長い下線の上の字": next => {
    const s = between(next, 18, 28);
    return { under: [...written(next, "73", 60, 40, s), inkOf([[-80, 44 + s], [300, 45 + s]])], line: scribble(next, [57, 37, 2 * s, s + 5], { passes: 9 + Math.floor(5 * next()) }) };
  },
  "長い線の一部を縦に": next => ({ under: [ground(50)], line: scribble(next, [60, 38, between(next, 60, 110), 24], { passes: 24 + Math.floor(8 * next()), perSecond: 11 }) }),
};

const letter = (spots: Spot[], over: string, size: [number, number] = [18, 34]): Make => next => {
  const s = between(next, ...size);
  return { under: written(next, over, 40, 40, s), line: drawn(next, place(spots, 40 + between(next, -3, 3), 40 + between(next, -3, 3), s), between(next, 120, 520)) };
};
const SIGMA: Spot[] = [[.95, .15], [.9, 0], [.05, .02], [.55, .5], [.05, 1], [.95, 1], [1, .85]];
const XI: Spot[] = [[.7, 0], [.25, .08], [.2, .28], [.6, .32], [.15, .45], [.1, .62], [.65, .72], [.7, .85], [.45, 1.05]];
const ZETA: Spot[] = [[.3, 0], [.4, .1], [.8, .05], [.2, .45], [.15, .8], [.6, .85], [.65, 1], [.45, 1.15]];
const M: Spot[] = [[0, 1], [.05, .3], [.08, .95], [.28, .35], [.5, .4], [.52, 1], [.56, .5], [.8, .33], [1, .45], [1.03, 1]];
const W: Spot[] = [[0, 0], [.22, 1], [.45, .1], [.7, 1], [.95, 0]];
const OMEGA: Spot[] = [[.15, .2], [0, .6], [.2, 1], [.45, .8], [.47, .4], [.5, .8], [.75, 1], [.95, .6], [.8, .2]];

/** A region under a curve, between two upright lines, and the axes. */
const region = (next: Chance) => {
  const w = between(next, 60, 180), top = (t: number) => -30 - 30 * Math.sin(t * 2.6) - 10 * next() * 0, at = (t: number): Spot => [40 + w * t, 100 + top(t)];
  return { w, at, under: [ground(100), upright(10), inkOf(curve(40, t => at(1.6 * t - .3))), inkOf([[40, 100], at(0)]), inkOf([[40 + w, 100], at(1)])] };
};
const STAY: Record<string, Make> = {
  "曲線の下の斜線を一筆で": next => {
    const { w, at, under } = region(next), n = Math.round(w / between(next, 3, 9));
    return { under, line: drawn(next, zigzag(n, t => [40 + w * t, 98], t => at(Math.min(1, t + .06))), shading(next)) };
  },
  "領域の斜線が縦軸をまたぐ": next => {
    const h = between(next, 40, 90), w = between(next, 60, 140), n = Math.round(w / between(next, 4, 9));
    return { under: [ground(100), upright(100), inkOf(curve(30, t => [30 + w * 1.4 * t, 100 - h - 6 * Math.sin(6 * t)]))],
      line: drawn(next, zigzag(n, t => [100 - w / 2 + w * t, 98], t => [100 - w / 2 + w * t + 14, 102 - h]), shading(next)) };
  },
  "領域の斜線の中に文字がある": next => {
    const { w, at, under } = region(next), n = Math.round(w / between(next, 3, 8));
    return { under: [...under, ...written(next, "8", 40 + w / 2 - 8, 74, 16)], line: drawn(next, zigzag(n, t => [40 + w * t, 98], t => at(Math.min(1, t + .06))), shading(next)) };
  },
  "三角形の中の斜線": next => {
    const s = between(next, 40, 110), n = Math.round(s / between(next, 3, 8));
    return { under: [inkOf([[0, s], [s, s]]), inkOf([[0, s], [s / 2, 0]]), inkOf([[s, s], [s / 2, 0]]), inkOf([[s / 2, 0], [s / 2, s]])],
      line: drawn(next, zigzag(n, t => [s * t, s - 2], t => [s * t, s - 2 * s * Math.min(t, 1 - t) + 2]), shading(next)) };
  },
  "ベン図の重なりの斜線": next => {
    const r = between(next, 34, 60), n = Math.round(r * 1.4 / between(next, 3, 8)), ring = (cx: number) => inkOf(curve(50, t => [cx + r * Math.cos(6.4 * t), r * Math.sin(6.4 * t)]));
    const half = (y: number) => Math.max(1, Math.sqrt(Math.max(0, r * r - y * y)) - r * .5);
    return { under: [ring(-r / 2), ring(r / 2)], line: drawn(next, zigzag(n, t => [-half(r * (1.5 * t - .75)), r * (1.5 * t - .75)], t => [half(r * (1.5 * t - .75)), r * (1.5 * t - .75)]), shading(next)) };
  },
  "斜線に別の向きの斜線を重ねる": next => {
    const s = between(next, 50, 100), n = Math.round(s / between(next, 4, 8));
    return { under: [inkOf(zigzag(n, t => [s * t, 0], t => [s * t + 12, s * .7]))], line: drawn(next, zigzag(n, t => [s * t + 12, 0], t => [s * t, s * .7]), shading(next)) };
  },
  "1本ずつ引いた斜線に重ねる": next => {
    const s = between(next, 50, 100), n = Math.round(s / between(next, 5, 9));
    return { under: Array.from({ length: n }, (_, i) => inkOf([[s * i / n, 40], [s * i / n + 14, 0]])), line: drawn(next, zigzag(n, t => [s * t + 14, 40], t => [s * t, 0]), shading(next)) };
  },
  "棒グラフの棒を塗る": next => {
    const w = between(next, 22, 40), h = between(next, 40, 90), n = Math.round(h / between(next, 3, 5));
    return { under: [ground(100), inkOf([[40, 100], [40, 100 - h], [40 + w, 100 - h], [40 + w, 100]])], line: drawn(next, zigzag(n, t => [42, 98 - (h - 4) * t], t => [38 + w, 97 - (h - 4) * t]), shading(next)) };
  },
  "軸の上に黒丸を打つ": next => {
    const r = between(next, 3, 8), turns = between(next, 3, 6);
    return { under: [ground(50), upright(80)], line: drawn(next, curve(90, t => [80 + r * (1 - .8 * t) * Math.cos(6.28 * turns * t), 50 + r * (1 - .8 * t) * Math.sin(6.28 * turns * t)]), between(next, 90, 420)) };
  },
  "白丸を塗って黒丸にする": next => {
    const r = between(next, 4, 8), n = 6 + Math.floor(6 * next()), half = (t: number) => Math.sqrt(Math.max(.05, 1 - (2 * t - 1) ** 2)) * r;
    return { under: [ground(50), inkOf(curve(20, t => [80 + r * Math.cos(6.4 * t), 50 + r * Math.sin(6.4 * t)]))],
      line: drawn(next, zigzag(n, t => [80 - half(t), 50 - r + 2 * r * t], t => [80 + half(t), 50 - r + 2 * r * t]), between(next, 90, 420)) };
  },
  "矢印の先を塗る": next => ({ under: [ground(50, 0, 100), inkOf([[88, 43], [101, 50], [88, 57]])], line: drawn(next, zigzag(7, t => [88 + 12 * t, 50 - 7 * (1 - t)], t => [88 + 12 * t, 50 + 7 * (1 - t)]), between(next, 90, 350)) }),
  "正弦の波を軸に重ねる": next => {
    const periods = 3 + Math.floor(6 * next()), a = between(next, 12, 40), l = between(next, 16, 40);
    return { under: [ground(50), upright(20)], line: drawn(next, curve(periods * 24, t => [20 + periods * l * t, 50 - a * Math.sin(6.283 * periods * t)]), between(next, 150, 600)) };
  },
  "だんだん詰まる波": next => ({ under: [ground(50), upright(20)], line: drawn(next, curve(900, t => [220 - 194 * t, 50 - 34 * Math.sin(420 / (212 - 194 * t))]), between(next, 150, 600)) }),
  "弱まる振動": next => ({ under: [ground(50), upright(20)], line: drawn(next, curve(500, t => [20 + 170 * t, 50 - 40 * Math.exp(-2.2 * t) * Math.cos(6.283 * 9 * t)]), between(next, 150, 600)) }),
  "字の下の波線": next => {
    const n = 5 + Math.floor(6 * next());
    return { under: written(next, "237", 40, 40, 24), line: drawn(next, curve(n * 16, t => [38 + 74 * t, 68 + 3.5 * Math.sin(6.283 * n * t)]), between(next, 120, 500)) };
  },
  "ばねを輪で": next => {
    const n = 5 + Math.floor(6 * next()), r = between(next, 8, 13), pitch = between(next, 7, 12);
    return { under: [ground(50), inkOf([[36, 30], [36, 70]])], line: drawn(next, curve(n * 24, t => [40 + pitch * n * t + r * .8 * Math.sin(6.283 * n * t), 50 - r * Math.cos(6.283 * n * t)]), between(next, 150, 600)) };
  },
  "ばねを折れ線で": next => {
    const n = 8 + Math.floor(8 * next()), a = between(next, 8, 14), pitch = between(next, 5, 9);
    return { under: [ground(50), inkOf([[36, 30], [36, 70]])], line: drawn(next, zigzag(n, t => [40 + pitch * n * t, 50 - a], t => [40 + pitch * n * t, 50 + a]), between(next, 150, 600)) };
  },
  "壁の斜線を一筆で": next => {
    const n = 14 + Math.floor(14 * next());
    return { under: [ground(50, 20, 160)], line: drawn(next, zigzag(n, t => [22 + 130 * t, 51 - 3 * next()], t => [16 + 130 * t, 61]), shading(next)) };
  },
  "数直線の範囲を塗る": next => {
    const w = between(next, 60, 140), n = Math.round(w / between(next, 3, 7));
    return { under: [ground(50), inkOf([[40, 34], [40, 50]]), inkOf([[40 + w, 34], [40 + w, 50]]), inkOf([[40, 34], [40 + w, 34]])], line: drawn(next, zigzag(n, t => [41 + w * t, 49], t => [45 + w * t, 36]), shading(next)) };
  },
  "Σを書き直す": letter(SIGMA, "Σ"), "Σを数字の上に": letter(SIGMA, "8"),
  "ξを書き直す": letter(XI, "3"), "ζを書き直す": letter(ZETA, "2"), "mをnの上に": letter(M, "n"), "wをxの上に": letter(W, "x"), "ωをaの上に": letter(OMEGA, "a"),
  "続け字のmmを重ねる": letter([...M, ...M.map(([x, y]): Spot => [x + 1.1, y])], "nn"),
  "続け字のeeeeを重ねる": next => {
    const s = between(next, 14, 22), n = 4 + Math.floor(3 * next());
    return { under: written(next, "aaa", 40, 40, s), line: drawn(next, curve(n * 20, t => [40 + s * .8 * n * t - s * .3 * Math.sin(6.283 * n * t), 40 + s / 2 + s / 2 * Math.cos(6.283 * n * t)]), between(next, 120, 500)) };
  },
  "線を何度もなぞって太くする": next => {
    const n = 5 + Math.floor(6 * next()), w = between(next, 30, 120);
    return { under: [inkOf([[40, 50], [40 + w, 50]])], line: drawn(next, zigzag(n, t => [40, 48.5 + 3 * t], t => [40 + w, 48.5 + 3 * t]), between(next, 200, 900)) };
  },
  "縦の棒を太くする": next => ({ under: written(next, "1", 40, 40, 30), line: drawn(next, zigzag(6 + Math.floor(4 * next()), t => [51 + 3 * t, 40], t => [51 + 3 * t, 70]), between(next, 200, 900)) }),
  "二重の取り消し線": next => ({ under: written(next, "327", 40, 40, 24), line: drawn(next, [[36, 48], [112, 46], [110, 56], [36, 58]], between(next, 200, 900)) }),
  "筆算の取り消し線を斜めに": next => ({ under: written(next, "8", 40, 40, 24), line: drawn(next, zigzag(1 + Math.floor(4 * next()), t => [38 + 6 * t, 66], t => [60 + 6 * t, 38]), between(next, 200, 900)) }),
  "×を重ねて書く": next => ({ under: written(next, "23", 40, 40, 24), line: drawn(next, [[36, 38], [88, 68], [88, 38], [36, 68], [38, 40]], between(next, 200, 900)) }),
  "白い所のぐちゃぐちゃ": next => ({ under: [ground(200), ...written(next, "237", 40, 120, 24)], line: scribble(next, [40, 40, between(next, 30, 120), 26], { passes: 8 + Math.floor(14 * next()) }) }),
  "字のすぐ横のぐちゃぐちゃ": next => ({ under: written(next, "237", 40, 40, 24), line: scribble(next, [116, 40, between(next, 30, 90), 26], { passes: 8 + Math.floor(10 * next()) }) }),
  "破線の入った領域の斜線": next => {
    const { w, at, under } = region(next), n = Math.round(w / between(next, 3, 8)), x = 40 + w / 2;
    return { under: [...under, ...Array.from({ length: 5 }, (_, i) => inkOf([[x, 50 + i * 10], [x, 55 + i * 10]]))], line: drawn(next, zigzag(n, t => [40 + w * t, 98], t => at(Math.min(1, t + .06))), shading(next)) };
  },
};

const made = (cases: Record<string, Make>, times: number): ScratchCase[] => Object.entries(cases).flatMap(([name, make], i) =>
  Array.from({ length: times }, (_, k) => ({ name, ...make(chance(i * 1000 + k + 1)) })));
export const toErase = (times: number) => made(ERASE, times);
export const toStay = (times: number) => made(STAY, times);

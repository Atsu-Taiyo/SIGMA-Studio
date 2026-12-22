import type { InkPoint, InkStroke } from "@/features/drawing/ink";
import { between, hands, MM_PER_POINT, penStream, stops, type Hand, type Spot } from "./pen-motion";
import { chance, inkOf, type Chance } from "./scribbles";

/**
 * Strokes as a hand on an iPad makes them, for measuring what the page makes of them. Sizes are millimetres on the
 * glass. Each case says what it should become: a shape, a scribble which takes the `target` strokes away, or nothing.
 */
export interface PenCase {
  group: string; name: string;
  points: InkPoint[];
  /** The shape a held stroke should become, "none" when it should stay as drawn. */
  shape?: "line" | "polyline" | "triangle" | "quadrilateral" | "ellipse" | "none";
  /** Scribbles: what lies on the page, and which of it is meant. */
  under?: InkStroke[]; target?: Set<string>; text?: string;
  hand: Hand;
}

const turn = ([x, y]: Spot, a: number): Spot => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
const shift = (spots: Spot[], dx: number, dy: number) => spots.map(([x, y]): Spot => [x + dx, y + dy]);

/** An ellipse of `w`×`h` mm turned by `angle`, from `from` over `sweep` turns, with a wobbling radius. */
export function ring(next: Chance, w: number, h: number, angle: number, sweep: number, wobble = .04): Spot[] {
  const from = next() * 2 * Math.PI, sense = next() < .5 ? 1 : -1, n = Math.ceil(120 * sweep);
  const harm = [2, 3, 4].map(k => ({ k, a: between(next, -wobble, wobble), p: next() * 6.3 }));
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = from + sense * 2 * Math.PI * sweep * i / n, r = 1 + harm.reduce((s, h) => s + h.a * Math.sin(h.k * t + h.p), 0);
    return turn([w / 2 * r * Math.cos(t), h / 2 * r * Math.sin(t)], angle);
  });
}
/** A polygon through `corners`, its corners rounded by `round` mm, its sides bowed by `bow` of their length, closed with `over`. */
export function polygon(next: Chance, corners: Spot[], { round = .6, bow = .02, over = 0, closed = true } = {}): Spot[] {
  const ring = closed ? [...corners, corners[0]] : corners, out: Spot[] = [];
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1], [bx, by] = ring[i], l = Math.hypot(bx - ax, by - ay), b = between(next, -bow, bow) * l;
    const nx = -(by - ay) / l, ny = (bx - ax) / l, cut = Math.min(round, l / 3) / l;
    for (let k = 0; k <= 20; k++) {
      const t = cut + (1 - 2 * cut) * k / 20, s = Math.sin(Math.PI * t) * b;
      if (i === 1 && k === 0 && !closed) out.push([ax, ay]);
      out.push([ax + (bx - ax) * t + nx * s, ay + (by - ay) * t + ny * s]);
    }
    if (i === ring.length - 1 && !closed) out.push([bx, by]);
  }
  if (closed && over > 0) {
    const [ax, ay] = ring[0], [bx, by] = ring[1];
    out.push([ax + (bx - ax) * over, ay + (by - ay) * over]);
  }
  return out;
}

const SIZE = { tiny: [5, 10], small: [10, 15], usual: [15, 40], large: [40, 80] } as const;

/** Shapes drawn and held, and the ways a hand draws them less than perfectly. */
export function heldShapes(seed: number, times: number): PenCase[] {
  const all: PenCase[] = [];
  const add = (name: string, shape: PenCase["shape"], make: (next: Chance) => Spot[], kind: "calm" | "usual" | "shaky" = "usual", stopKind: "firm" | "usual" | "loose" = "usual") => {
    for (let k = 0; k < times; k++) {
      const next = chance(seed * 100000 + all.length + 1), hand = hands(next, kind);
      all.push({ group: "図形", name, shape, hand, points: penStream(next, shift(make(next), 60, 60), hand, stops(next, stopKind)) });
    }
  };
  const size = (next: Chance, s: keyof typeof SIZE = "usual") => between(next, SIZE[s][0], SIZE[s][1]);
  const circle = (s: keyof typeof SIZE, sweep: [number, number] = [1.02, 1.12], squash: [number, number] = [.9, 1], wobble = .04) => (next: Chance) => {
    const d = size(next, s);
    return ring(next, d, d * between(next, ...squash), next() * Math.PI, between(next, ...sweep), wobble);
  };
  add("丸", "ellipse", circle("usual"));
  add("傾いた楕円", "ellipse", circle("usual", [1.02, 1.12], [.45, .8]));
  add("閉じきらない丸", "ellipse", circle("usual", [.8, .93]));
  add("行き過ぎた丸", "ellipse", circle("usual", [1.15, 1.4]));
  add("いびつな丸", "ellipse", circle("usual", [1, 1.1], [.85, 1], .09));
  add("早く描いた丸", "ellipse", circle("usual"), "shaky");
  add("ゆっくり描いた丸", "ellipse", circle("usual"), "calm");
  add("ゆるく止めた丸", "ellipse", circle("usual"), "usual", "loose");
  add("小さい丸 10〜15mm", "ellipse", circle("small"));
  add("小さい丸 5〜10mm", "ellipse", circle("tiny"));
  add("大きい丸", "ellipse", circle("large"));
  const quad = (next: Chance) => {
    const w = size(next), h = w * between(next, .5, 1.4), a = next() < .6 ? between(next, -.05, .05) : between(next, -.5, .5);
    const corners: Spot[] = [[0, 0], [w, 0], [w, h], [0, h]].map(c => turn(c as Spot, a));
    const start = Math.floor(next() * 4);
    return polygon(next, [...corners.slice(start), ...corners.slice(0, start)], { round: between(next, .3, 1.5), over: between(next, 0, .15) });
  };
  add("四角", "quadrilateral", quad);
  add("早く描いた四角", "quadrilateral", quad, "shaky");
  const tri = (next: Chance) => {
    const w = size(next), a = next() * 6.3;
    const corners: Spot[] = [[0, 0], [w, between(next, -.1, .1) * w], [w * between(next, .3, .7), w * between(next, .6, 1)]].map(c => turn(c as Spot, a));
    return polygon(next, corners, { round: between(next, .3, 1.2), over: between(next, 0, .15) });
  };
  add("三角", "triangle", tri);
  add("早く描いた三角", "triangle", tri, "shaky");
  add("直線", "line", next => { const l = size(next, "usual") * 1.5, a = next() * 6.3; return polygon(next, [[0, 0], turn([l, 0], a)], { closed: false, bow: .02, round: 0 }); });
  add("折れ線", "polyline", next => {
    const n = 2 + Math.floor(next() * 3), l = size(next) / 1.5;
    let at: Spot = [0, 0], a = next() * 6.3;
    const corners: Spot[] = [at];
    for (let i = 0; i < n; i++) { a += (next() < .5 ? 1 : -1) * between(next, .8, 2.2); at = [at[0] + l * Math.cos(a), at[1] + l * Math.sin(a)]; corners.push(at); }
    return polygon(next, corners, { closed: false, round: between(next, .2, .8) });
  });
  return all;
}

/** Spots in mm on the glass as a stroke on the page. */
export const pageInk = (spots: Spot[], hand: Hand, brush: "pen" | "highlighter" = "pen") =>
  inkOf(spots.map(([x, y]): Spot => [x / MM_PER_POINT / hand.zoom, y / MM_PER_POINT / hand.zoom]), brush, brush === "pen" ? 2 / MM_PER_POINT / 4 / hand.zoom : 21);

/** Simple letters in a box of 1×1, as `scribbles.ts` writes them, and some more. */
export const GLYPHS: Record<string, Spot[][]> = {
  1: [[[.3, .2], [.5, 0], [.5, 1]]], 2: [[[.1, .25], [.3, 0], [.7, .05], [.75, .35], [.1, 1], [.85, 1]]],
  3: [[[.1, .1], [.5, 0], [.75, .22], [.4, .45], [.8, .7], [.5, 1], [.05, .9]]], 7: [[[.05, .05], [.85, .05], [.35, 1]]],
  8: [[[.7, .15], [.4, 0], [.2, .2], [.7, .6], [.65, .95], [.3, 1], [.15, .75], [.75, .2]]],
  x: [[[.05, .1], [.85, 1]], [[.8, .05], [.1, 1]]], a: [[[.8, .35], [.4, .2], [.1, .6], [.35, .95], [.75, .6], [.8, .3], [.8, 1]]],
  n: [[[.1, .3], [.12, 1], [.15, .5], [.5, .3], [.75, .5], [.78, 1]]], "+": [[[.05, .5], [.9, .5]], [[.48, .1], [.48, .9]]],
  "=": [[[.05, .35], [.9, .33]], [[.05, .68], [.9, .7]]], "日": [[[.1, 0], [.1, 1]], [[.1, 0], [.8, 0], [.8, 1]], [[.1, .5], [.8, .5]], [[.1, 1], [.8, 1]]],
  "木": [[[0, .3], [1, .3]], [[.5, 0], [.5, 1]], [[.5, .3], [0, .9]], [[.5, .3], [1, .9]]],
};
export const TEXTS = ["8", "x", "3", "a", "23", "x+1", "an", "日", "木", "2x=7", "a+n"];

/** A line of text and the lines above and below it, which must stay. */
export function page(next: Chance, text: string, hand: Hand, height: number) {
  const line = (t: string, y: number) => Array.from(t).flatMap((c, i) => GLYPHS[c].map(s =>
    pageInk(s.map(([px, py]): Spot => [20 + i * height * .9 + px * height * .8 + between(next, -.2, .2), y + py * height]), hand)));
  const gap = height * between(next, 1.5, 2.2);
  const target = line(text, 40), before = line("x+1=n", 40 - gap), after = line("2a+3", 40 + gap);
  const beside = Array.from("=8").flatMap((c, i) => GLYPHS[c].map(s =>
    pageInk(s.map(([px, py]): Spot => [20 + (text.length + 1 + i) * height * .9 + height * .5 + px * height * .8, 40 + py * height]), hand)));
  return { target, under: [...before, ...target, ...beside, ...after], box: [20, 40, text.length * height * .9 - height * .1, height] as const };
}

/** Back and forth over a box, `passes` ways across, in a direction, or round in loops. */
export function scratch(next: Chance, [x, y, w, h]: readonly [number, number, number, number], passes: number, way: "横" | "縦" | "斜め" | "輪"): Spot[] {
  const beyond = () => between(next, .02, .25), out: Spot[] = [];
  if (way === "輪") {
    const loops = passes / 2, r = h / 2 * between(next, .7, 1.05);
    for (let i = 0; i <= loops * 40; i++) {
      const t = i / 40, a = 2 * Math.PI * t;
      out.push([x + w * Math.min(1, t / loops) + r * .9 * Math.cos(a), y + h / 2 + r * Math.sin(a)]);
    }
    return out;
  }
  const angle = way === "横" ? between(next, -.2, .2) : way === "縦" ? Math.PI / 2 + between(next, -.25, .25) : between(next, .7, 1.1) * (next() < .5 ? 1 : -1);
  const ux = Math.cos(angle), uy = Math.sin(angle), cx = x + w / 2, cy = y + h / 2;
  // How far the box reaches along the ways across, and across them.
  const reach = (Math.abs(ux) * w + Math.abs(uy) * h) / 2, spread = (Math.abs(uy) * w + Math.abs(ux) * h) / 2;
  let side = next() < .5 ? 1 : -1;
  for (let i = 0; i <= passes; i++) {
    const t = passes ? i / passes : .5;
    if (way === "横") {
      const d = spread * (2 * t - 1) * .9, a = reach * (1 + beyond()) * side;
      out.push([cx + ux * a - uy * d + between(next, -.3, .3), cy + uy * a + ux * d + between(next, -.3, .3)]);
    } else {
      // Slanting ways which go over the height of the letters, one beside the other along the line.
      const a = h / 2 / Math.abs(uy) * (1 + beyond()) * side, along = x + w * (between(next, -.12, 0) + between(next, 1, 1.12) * t);
      out.push([along + ux * a + between(next, -.3, .3), cy + uy * a + between(next, -.3, .3)]);
    }
    side = -side;
  }
  // A hand rounds the turns.
  return out.flatMap((p, i) => {
    if (i === 0 || i === out.length - 1) return [p];
    const a = out[i - 1], b = out[i + 1], k = .12;
    return [[p[0] + (a[0] - p[0]) * k, p[1] + (a[1] - p[1]) * k], p, [p[0] + (b[0] - p[0]) * k, p[1] + (b[1] - p[1]) * k]] as Spot[];
  });
}

/** Scribbles meant to take away writing, as many kinds of hands make them. */
export function scratches(seed: number, times: number): PenCase[] {
  const all: PenCase[] = [];
  const add = (name: string, passes: [number, number], way: "横" | "縦" | "斜め" | "輪", texts = TEXTS, kind: "calm" | "usual" | "shaky" = "shaky", height: [number, number] = [4, 8]) => {
    for (let k = 0; k < times; k++) {
      const next = chance(seed * 100000 + all.length + 1), hand = hands(next, kind), h = between(next, ...height);
      const text = texts[Math.floor(next() * texts.length)], { target, under, box } = page(next, text, hand, h);
      const n = Math.round(between(next, passes[0], passes[1] + .99) - .49);
      const spots = scratch(next, box, n, way);
      all.push({ group: "消す", name, text, hand, under, target: new Set(target.map(s => s.id)), points: penStream(next, spots, { ...hand, speed: hand.speed * 1.2 }) });
    }
  };
  add("2往復ちょうど（反転4回）縦", [4, 4], "縦");
  add("2往復半〜3往復（反転5〜6回）縦", [5, 6], "縦");
  add("4〜6往復 縦", [8, 12], "縦");
  add("2往復半〜3往復 横", [5, 6], "横");
  add("4〜6往復 横", [8, 12], "横");
  add("2往復半〜3往復 斜め", [5, 6], "斜め");
  add("4〜6往復 斜め", [8, 12], "斜め");
  add("輪で3〜6周", [6, 12], "輪");
  add("1文字を2往復半〜3往復", [5, 6], "縦", ["8", "x", "3", "a", "日"]);
  add("1文字を4〜6往復", [8, 12], "縦", ["8", "x", "3", "a", "日"]);
  add("ゆっくり4〜6往復", [8, 12], "縦", TEXTS, "calm");
  add("大きい字を2往復半〜3往復", [5, 6], "縦", TEXTS, "shaky", [8, 14]);
  return all;
}

/** Strokes of everyday writing and drawing, near and over other writing, which must stay. */
export function writing(seed: number, times: number): PenCase[] {
  const all: PenCase[] = [];
  const add = (name: string, make: (next: Chance, h: number) => Spot[], over: boolean, kind: "calm" | "usual" | "shaky" = "usual") => {
    for (let k = 0; k < times; k++) {
      const next = chance(seed * 100000 + all.length + 1), hand = hands(next, kind), h = between(next, 4, 8);
      const { under, box } = page(next, "23", hand, h);
      const spots = make(next, h).map(([x, y]): Spot => [x + (over ? box[0] : box[0] + box[2] + 3 * h), y + box[1]]);
      all.push({ group: "残す", name, hand, under, points: penStream(next, spots, hand) });
    }
  };
  const glyph = (spots: Spot[]) => (next: Chance, h: number) => spots.map(([x, y]): Spot => [x * h + between(next, -.1, .1), y * h]);
  const W: Spot[] = [[0, 0], [.22, 1], [.45, .1], [.7, 1], [.95, 0]];
  const M: Spot[] = [[0, 1], [.05, .3], [.08, .95], [.28, .35], [.5, .4], [.52, 1], [.56, .5], [.8, .33], [1, .45], [1.03, 1]];
  const SIGMA: Spot[] = [[.95, .15], [.9, 0], [.05, .02], [.55, .5], [.05, 1], [.95, 1], [1, .85]];
  const INF: Spot[] = Array.from({ length: 81 }, (_, i) => { const t = i / 80 * 2 * Math.PI; return [.6 + .6 * Math.sin(t), .5 + .3 * Math.sin(2 * t)]; });
  const EIGHT: Spot[] = Array.from({ length: 81 }, (_, i) => { const t = i / 80 * 2 * Math.PI; return [.4 + .3 * Math.sin(2 * t), .5 - .5 * Math.cos(t)]; });
  const MM: Spot[] = [...M, ...M.map(([x, y]): Spot => [x + 1.1, y]), ...M.map(([x, y]): Spot => [x + 2.2, y])];
  for (const over of [false, true]) {
    const where = over ? "（字の上）" : "（字の横）";
    add("W" + where, glyph(W), over); add("m" + where, glyph(M), over); add("mmm" + where, glyph(MM), over);
    add("Σ" + where, glyph(SIGMA), over); add("∞" + where, glyph(INF), over); add("8" + where, glyph(EIGHT), over);
    add("早いW" + where, glyph(W), over, "shaky"); add("早いmmm" + where, glyph(MM), over, "shaky");
  }
  add("波線（字の下）", (next, h) => Array.from({ length: 121 }, (_, i) => [i / 120 * 3 * h, 1.15 * h + .15 * h * Math.sin(i / 120 * 2 * Math.PI * between(next, 3, 6))]), true);
  add("取り消し線1本", (_next, h) => [[-.2 * h, .5 * h], [2 * h, .45 * h]], true);
  add("筆算の横線", (_next, h) => [[-.3 * h, 1.2 * h], [2.2 * h, 1.2 * h]], true);
  add("斜線で塗る（ハッチング）", (next, h) => scratch(next, [0, 0, 3 * h, 2 * h], 12, "斜め").map(([x, y]): Spot => [x, y + 2 * h]), false, "calm");
  add("斜線で字の上を塗る（消すのと区別できない・参考）", (next, h) => scratch(next, [0, 0, 2 * h, h], 10, "斜め"), true, "calm");
  return all;
}

/** Spots of a stroke drawn by a person, as page units at the hand's zoom. */
export const toPage = (points: { x: number; y: number }[], hand: Hand) =>
  points.map(p => ({ x: p.x / MM_PER_POINT / hand.zoom, y: p.y / MM_PER_POINT / hand.zoom }));
export { hands, stops, penStream };

import { evaluateExpression } from "@/lib/graph2d";

/**
 * The points a high-school graph is drawn with: where the curve meets the axes, and its highest and lowest points.
 * They are found on the curve itself, and kept only when their coordinates are exact (an integer, a fraction with a
 * small denominator, or such a multiple of π): a value that is only near is not written on the graph.
 */
export interface KeyPoint {
  x: number; y: number;
  /** As the graph writes it next to the point. */
  label: string;
  /** Where the label goes from the point: the side the curve does not pass through (on the y-axis, left of it: the axis' name is on its right). */
  placement: "n" | "s" | "w" | "ne" | "nw" | "se" | "sw";
  /** A top or a bottom: drawn with dashed lines to the axes. */
  extremum: boolean;
}

const SAMPLES = 600;

/** A number as TeX when it is exact: 2, -\frac{1}{2}, \frac{\pi}{2}; otherwise null. */
export function exactTex(value: number): string | null {
  if (!Number.isFinite(value)) return null;
  // The top of a smooth curve is found to about 1e-8 (the values there are equal to the last digit).
  if (Math.abs(value) < 1e-6) return "0";
  const fraction = (v: number, unit: string) => {
    for (let q = 1; q <= 12; q++) {
      const p = Math.round(v * q);
      if (p !== 0 && Math.abs(v * q - p) < 1e-6 * Math.max(1, Math.abs(p))) {
        const sign = p < 0 ? "-" : "", a = Math.abs(p);
        const g = gcd(a, q), num = a / g, den = q / g;
        const top = unit ? (num === 1 ? unit : `${num}${unit}`) : String(num);
        return den === 1 ? `${sign}${top}` : `${sign}\\frac{${top}}{${den}}`;
      }
    }
    return null;
  };
  return fraction(value, "") ?? fraction(value / Math.PI, "\\pi");
}
const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a;

function refine(f: (x: number) => number, a: number, b: number, kind: "root" | "min" | "max"): number {
  if (kind === "root") {
    let fa = f(a);
    for (let i = 0; i < 80; i++) {
      const m = (a + b) / 2, fm = f(m);
      if (Math.sign(fm) === Math.sign(fa)) { a = m; fa = fm; } else b = m;
    }
    return (a + b) / 2;
  }
  const better = kind === "min" ? (u: number, v: number) => u < v : (u: number, v: number) => u > v;
  for (let i = 0; i < 120; i++) {
    const m1 = a + (b - a) / 3, m2 = b - (b - a) / 3;
    if (better(f(m1), f(m2))) b = m2; else a = m1;
  }
  return (a + b) / 2;
}
/** A value as found, snapped to the exact one it is close to (so 0.9999999 is written and placed as 1). */
const snap = (v: number) => {
  const tex = exactTex(v);
  if (!tex) return null;
  if (tex === "0") return 0;
  for (const unit of [1, Math.PI]) for (let q = 1; q <= 12; q++) {
    const p = Math.round(v / unit * q);
    if (Math.abs(v / unit * q - p) < 1e-5) return p / q * unit;
  }
  return null;
};

/** The exact points where y = f(x) meets the axes or turns, inside the view. */
export function keyPoints(expr: string, view: { xMin: number; xMax: number; yMin: number; yMax: number }): KeyPoint[] {
  const f = (x: number) => { try { return evaluateExpression(expr, x); } catch { return Number.NaN; } };
  const { xMin, xMax, yMin, yMax } = view;
  const step = (xMax - xMin) / SAMPLES;
  const xs = Array.from({ length: SAMPLES + 1 }, (_, i) => xMin + i * step), ys = xs.map(f);
  const inView = (x: number, y: number) => x > xMin + step / 2 && x < xMax - step / 2 && y >= yMin && y <= yMax;
  const found: { x: number; y: number; kind: "root" | "min" | "max" | "yint" | "end" }[] = [];
  const steep = (x: number) => (f(x + 1e-4) - f(x - 1e-4)) / 2e-4;
  for (let i = 1; i < SAMPLES; i++) {
    const [y0, y1, y2] = [ys[i - 1], ys[i], ys[i + 1]];
    if (![y0, y1, y2].every(Number.isFinite)) continue;
    // Tops and bottoms, smooth or sharp (|x-2|).
    if ((y1 < y0 && y1 <= y2) || (y1 > y0 && y1 >= y2)) {
      const kind = y1 < y0 ? "min" : "max";
      const x = refine(f, xs[i - 1], xs[i + 1], kind);
      if (Number.isFinite(f(x))) found.push({ x, y: f(x), kind });
    }
  }
  for (let i = 0; i < SAMPLES; i++) {
    const [y0, y1] = [ys[i], ys[i + 1]];
    if (!Number.isFinite(y0) || !Number.isFinite(y1)) continue;
    if (y0 === 0) found.push({ x: xs[i], y: 0, kind: "root" });
    else if (Math.sign(y0) !== Math.sign(y1) && y1 !== 0) {
      const x = refine(f, xs[i], xs[i + 1], "root");
      // Not a jump across an asymptote (1/x): the curve is really at 0 there.
      if (Math.abs(f(x)) < 1e-6) found.push({ x, y: 0, kind: "root" });
    }
  }
  // Where the curve starts or stops inside the view (y = √(x+2) starts at (-2, 0)).
  for (let i = 1; i <= SAMPLES; i++) {
    const [y0, y1] = [ys[i - 1], ys[i]];
    if (Number.isFinite(y0) === Number.isFinite(y1)) continue;
    let [a, b] = [xs[i - 1], xs[i]];
    const defined = Number.isFinite(y0) ? a : b;
    for (let k = 0; k < 80; k++) { const m = (a + b) / 2; if (Number.isFinite(f(m)) === Number.isFinite(f(defined))) { if (defined === xs[i - 1]) a = m; else b = m; } else if (defined === xs[i - 1]) b = m; else a = m; }
    const x = defined === xs[i - 1] ? a : b, y = f(x);
    if (Number.isFinite(y)) found.push({ x, y, kind: Math.abs(y) < 1e-6 ? "root" : "end" });
  }
  if (xMin < 0 && xMax > 0 && Number.isFinite(f(0))) found.push({ x: 0, y: f(0), kind: "yint" });
  const points: KeyPoint[] = [];
  for (const point of found) {
    const x = snap(point.x), y = snap(point.y);
    if (x === null || y === null || !inView(x, y)) continue;
    // Tops and bottoms on an axis are written once, as tops and bottoms.
    if (points.some(p => Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - y) < 1e-6)) continue;
    const extremum = point.kind === "min" || point.kind === "max";
    if (extremum && found.some(other => other !== point && (other.kind === "min" || other.kind === "max") && Math.abs(other.x - point.x) < step * 3 && other.kind !== point.kind)) continue;
    // The origin is named O on the axes.
    if (x === 0 && y === 0) continue;
    const xTex = exactTex(x)!, yTex = exactTex(y)!;
    const rising = steep(x) > 0;
    if (extremum) points.push({ x, y, label: `(${xTex},\\,${yTex})`, placement: x === 0 ? "w" : point.kind === "min" ? "s" : "n", extremum: true });
    else if (point.kind === "end") points.push({ x, y, label: `(${xTex},\\,${yTex})`, placement: "n", extremum: false });
    // On the side the curve leaves empty, away from the origin (where O is written).
    else if (point.kind === "root") points.push({ x, y, label: xTex, placement: rising ? (x < 0 ? "nw" : "se") : (x < 0 ? "sw" : "ne"), extremum: false });
    else points.push({ x, y, label: yTex, placement: rising ? (y > 0 ? "nw" : "se") : (y > 0 ? "ne" : "sw"), extremum: false });
  }
  // Tops and bottoms first: they say the most.
  return [...points.filter(p => p.extremum), ...points.filter(p => !p.extremum)].slice(0, 6)
    .sort((a, b) => a.x - b.x);
}

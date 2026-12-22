import type { InkStyle, OverlayPoint } from "@/features/document";
import { describe, expect, it } from "vitest";
import { inkExtent, inkParts, inkWidths, ribbon, type Nib } from "./ink-look";

const flat = Math.PI / 6, upright = Math.PI / 2;
type Hand = { pressure?: number; altitude?: number; azimuth?: number };
const ink = (brush: InkStyle["brush"], width: number, count: number, { pressure = .5, altitude = upright, azimuth = 0 }: Hand = {}): InkStyle =>
  ({ brush, width, samples: Array.from({ length: count }, (_, i) => [pressure, altitude, azimuth, i * 8]).flat() });
const line = (dx: number, dy: number, count = 20): OverlayPoint[] => Array.from({ length: count }, (_, i) => ({ x: i * dx, y: i * dy }));

const oval = (long: number, short: number, angle: number): Nib => ({ long, short, ux: Math.cos(angle), uy: Math.sin(angle) });
/** Where a point lies as seen from an oval: inside it is less than 1. */
const from = ({ long, short, ux, uy }: Nib, dx: number, dy: number) => Math.hypot((dx * ux + dy * uy) / long, (dy * ux - dx * uy) / short);

/** The nonzero winding rule, on the polygons and the ovals an outline is made of. */
function filled(d: string) {
  const pieces = d.split("Z").filter(Boolean).map(piece => {
    const found = /^M(\S+) (\S+)a(\S+) (\S+) (\S+) 1 ([01]) (\S+) (\S+?)a/.exec(piece);
    if (!found) return { points: piece.slice(1).split("L").map(p => p.split(" ").map(Number)) };
    const [x, y, long, short, turn, way, dx, dy] = found.slice(1).map(Number);
    return { x: x + dx / 2, y: y + dy / 2, nib: oval(long, short, turn * Math.PI / 180), way: way ? 1 : -1 };
  });
  return (x: number, y: number) => {
    let winding = 0;
    for (const piece of pieces) {
      if (piece.points === undefined) { if (from(piece.nib, x - piece.x, y - piece.y) <= 1) winding += piece.way; continue; }
      piece.points.forEach(([ax, ay], i) => {
        const [bx, by] = piece.points[(i + 1) % piece.points.length];
        if ((ay > y) === (by > y)) return;
        if (x < (bx - ax) * (y - ay) / (by - ay) + ax) winding += by > ay ? 1 : -1;
      });
    }
    return winding !== 0;
  };
}
/** What the tip leaves on the paper when it is pressed on it at every place of its way. */
const covers = (points: OverlayPoint[], nibs: Nib[], grow: number) => (x: number, y: number) => points.some((b, i) => {
  const k = Math.max(0, i - 1), a = points[k];
  if (Math.hypot(x - b.x, y - b.y) > Math.hypot(b.x - a.x, b.y - a.y) + Math.max(nibs[k].long, nibs[i].long) + 1) return false;
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / .5));
  return Array.from({ length: steps + 1 }, (_, n) => n / steps).some(t => {
    const mixed = { ...nibs[i], long: nibs[k].long * (1 - t) + nibs[i].long * t + grow, short: nibs[k].short * (1 - t) + nibs[i].short * t + grow };
    return mixed.long > 0 && mixed.short > 0 && from(mixed, x - a.x - (b.x - a.x) * t, y - a.y - (b.y - a.y) * t) <= 1;
  });
});
function compare(points: OverlayPoint[], nibs: Nib[]) {
  const inside = filled(ribbon(points, nibs)), more = covers(points, nibs, .75), less = covers(points, nibs, -.75);
  const wrong: string[] = [];
  const xs = points.map(p => p.x), ys = points.map(p => p.y), r = Math.max(...nibs.map(nib => nib.long));
  for (let x = Math.min(...xs) - r; x < Math.max(...xs) + r; x += 1.13) for (let y = Math.min(...ys) - r; y < Math.max(...ys) + r; y += 1.17) {
    if (inside(x, y) ? !more(x, y) : less(x, y)) wrong.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return wrong;
}

describe("the outline of a line whose width changes", () => {
  const along = (n: number, at: (t: number) => OverlayPoint) => Array.from({ length: n + 1 }, (_, i) => at(i / n));
  const shapes: Record<string, OverlayPoint[]> = {
    "a wave": along(60, t => ({ x: t * 160, y: Math.sin(t * 12) * 20 })),
    "a small loop": along(40, t => ({ x: t * 30 + Math.sin(t * 6.3) * 9, y: -Math.cos(t * 6.3) * 9 })),
    "a loop tighter than the line": along(40, t => ({ x: Math.cos(t * 6.3) * 2, y: Math.sin(t * 6.3) * 2 })),
    "a hairpin": [...along(20, t => ({ x: t * 60, y: 0 })), ...along(20, t => ({ x: 60 - t * 60, y: 1 }))],
    "a corner": [...along(12, t => ({ x: t * 30, y: 0 })), ...along(12, t => ({ x: 30, y: (t + .05) * 30 }))],
  };
  it.each(Object.entries(shapes))("has no hole in %s, whichever way it is drawn", (_name, points) => {
    for (const way of [points, [...points].reverse(), points.map(p => ({ x: p.x, y: -p.y }))]) {
      expect(compare(way, way.map(() => oval(4, 4, 0))).slice(0, 5)).toEqual([]);
      expect(compare(way, way.map((_, i) => { const r = 2.5 + 2 * Math.sin(i / 6); return oval(r, r, 0); })).slice(0, 5)).toEqual([]);
      // The side of a pencil lying down, and a nib.
      for (const angle of [0, .6, 1.57, 2.5]) expect(compare(way, way.map(() => oval(7, 2, angle))).slice(0, 5)).toEqual([]);
    }
  });
  it("draws nothing where the line has no width", () => {
    const points = line(3, 0, 31);
    const inside = filled(ribbon(points, points.map((_, i) => i < 10 || i > 20 ? oval(3, 3, 0) : oval(0, 0, 0))));
    expect([15, 45, 75].map(x => inside(x, .1))).toEqual([true, false, true]);
  });
});

describe("the look of each tool", () => {
  it("keeps one width for a pen, a marker and a tape, however the pencil is held", () => {
    for (const [brush, cap] of [["pen", "round"], ["highlighter", "butt"], ["tape", "butt"]] as const) {
      const look = (hand: Hand) => inkParts(ink(brush, 6, 20, hand), line(4, 1), .37);
      expect(look({ altitude: flat, pressure: .9, azimuth: 1 })).toEqual(look({}));
      expect(look({})).toMatchObject([{ opacity: .37, line: { width: 6, cap } }]);
      expect(look({})).toHaveLength(1);
    }
  });
  const width = (brush: InkStyle["brush"], points: OverlayPoint[], hand: Hand) => inkWidths(ink(brush, 4, points.length, hand), points)[10];
  it("turns the width of a fountain pen with its nib", () => {
    const hand = { altitude: Math.PI / 3.5, azimuth: 0 };
    const across = width("fountain", line(0, 4), hand), pulled = width("fountain", line(4, 0), hand), slanted = width("fountain", line(3, 3), hand);
    expect(pulled / across).toBeGreaterThan(2.5);
    expect(slanted).toBeGreaterThan(across);
    expect(slanted).toBeLessThan(pulled);
    // Turning the pen by a quarter swaps the two.
    expect(width("fountain", line(0, 4), { ...hand, azimuth: Math.PI / 2 })).toBeCloseTo(pulled);
    expect(width("fountain", line(4, 0), { ...hand, azimuth: Math.PI / 2 })).toBeCloseTo(across);
  });
  it("writes harder with more pressure", () => {
    for (const brush of ["fountain", "pencil"] as const) {
      expect(width(brush, line(3, 3), { pressure: .6 })).toBeGreaterThan(width(brush, line(3, 3), { pressure: .1 }) * 1.4);
    }
  });
  it("gives a pencil lying down a broad and pale side", () => {
    const points = line(4, 0);
    const lying = { altitude: flat, azimuth: Math.PI / 2 };
    expect(width("pencil", points, lying)).toBeGreaterThan(width("pencil", points, {}) * 4);
    // Moved along itself it leaves a narrow strip.
    expect(width("pencil", points, { ...lying, azimuth: 0 })).toBeLessThan(width("pencil", points, lying) * .5);
    // Its end still reaches as far as the pencil lies on the paper.
    expect(inkExtent(ink("pencil", 4, points.length, { ...lying, azimuth: 0 }), points)[10]).toBeCloseTo(width("pencil", points, lying));
    const [upright, down] = [{}, lying].map(hand => inkParts(ink("pencil", 4, points.length, hand), points));
    expect(upright.some(part => part.grain !== undefined)).toBe(false);
    expect(down.filter(part => part.grain !== undefined)).toHaveLength(2);
    expect(down.find(part => part.grain === undefined && !part.line && part.opacity < .3)).toBeTruthy();
  });
  it("goes from the point to the side of the pencil without a step", () => {
    const points = line(4, 0);
    const widths = Array.from({ length: 61 }, (_, i) => width("pencil", points, { altitude: (20 + i) * Math.PI / 180, azimuth: Math.PI / 2 }));
    for (let i = 1; i < widths.length; i++) expect(Math.abs(widths[i] - widths[i - 1])).toBeLessThan(3.5);
  });
  it("does not mind the seam where the direction of the pencil passes from minus to plus half a turn", () => {
    const points = line(3, 1);
    const samples = points.flatMap((_, i) => [.5, Math.PI / 3, i % 2 ? Math.PI - .02 : -Math.PI + .02, i * 8]);
    const widths = inkWidths({ brush: "fountain", width: 4, samples }, points);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(.2);
  });
  it("draws a stroke of two or three points, and of points on one place", () => {
    for (const brush of ["fountain", "pencil"] as const) for (const count of [2, 3]) {
      expect(inkParts(ink(brush, 4, count), line(20, 3, count)).every(part => part.d.length > 20)).toBe(true);
      expect(JSON.stringify(inkParts(ink(brush, 4, count), line(0, 0, count)))).not.toContain("NaN");
    }
  });
});

describe("the ends of a marker and a tape", () => {
  // A hand trembles on the glass before it sets off, and again before it lifts.
  const tremor: OverlayPoint[] = [[0, 0], [.4, .5], [.2, 1.1], [-.5, 1.4], [-.2, .6], [.6, .2]].map(([x, y]) => ({ x, y }));
  const way = Array.from({ length: 30 }, (_, i) => ({ x: 2 + i * 4, y: .4 * (i % 2) }));
  const back = tremor.map(({ x, y }) => ({ x: 119 - x, y: y - .5 }));
  const turns = (d: string) => {
    const at = d.replace(/[A-Z]/g, " ").trim().split(/[\s,]+/).map(Number), points = at.flatMap((x, i) => i % 2 ? [] : [[x, at[i + 1]]]);
    const angles = points.slice(1).map(([x, y], i) => [x - points[i][0], y - points[i][1]]).filter(([x, y]) => Math.hypot(x, y) > .01).map(([x, y]) => Math.atan2(y, x));
    return Math.max(...angles.map(Math.abs));
  };
  it.each(["highlighter", "tape"] as const)("are flat from the first moment on (%s)", brush => {
    for (const points of [[...tremor, ...way], [...tremor, ...way, ...back], [...tremor, ...way.slice(0, 3)]]) {
      const [part, ...more] = inkParts(ink(brush, 20, points.length), points);
      expect(more).toEqual([]);
      expect(part.line!.cap).toBe("butt");
      // Where a line this wide turns round, a piece of a circle appears.
      expect(turns(part.d)).toBeLessThan(.3);
    }
  });
  it.each(["highlighter", "tape"] as const)("leave nothing of a touch which goes nowhere (%s)", brush => {
    expect(inkParts(ink(brush, 20, 1), [tremor[0]])).toEqual([]);
    expect(inkParts(ink(brush, 20, tremor.length), tremor)).toEqual([]);
  });
  it("a pen still makes a dot", () => {
    expect(inkParts(ink("pen", 3, 1), [tremor[0]])[0].line!.cap).toBe("round");
  });
});

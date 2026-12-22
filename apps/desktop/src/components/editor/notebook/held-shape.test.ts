import { describe, expect, it } from "vitest";
import { HOLD_MS, holdFor, recognizeShape, resizeShape, shapePoints, SHAPE_HOLD_MS, Stillness, STILL_MM, type HeldShape } from "./held-shape";
import { frames, hands, penStream, stops } from "../../../../tests/fixtures/pen-motion";
import { ring } from "../../../../tests/fixtures/pen-cases";
import { chance } from "../../../../tests/fixtures/scribbles";
import { judge, letters, shapes, type Drawn } from "./held-shape-strokes";

const rate = (all: Drawn[]) => {
  const by = new Map<string, { right: number; all: number; wrong: string[] }>();
  for (const drawn of all) {
    const shape = recognizeShape(drawn.points, "pen"), key = drawn.expected === "letter" ? drawn.name : drawn.expected;
    const row = by.get(key) ?? { right: 0, all: 0, wrong: [] };
    row.all++;
    if (judge(drawn, shape)) row.right++; else row.wrong.push(drawn.name + "→" + (shape?.kind ?? "none"));
    by.set(key, row);
  }
  return by;
};
const total = (by: ReturnType<typeof rate>) => [...by.values()].reduce((s, r) => ({ right: s.right + r.right, all: s.all + r.all }), { right: 0, all: 0 });

describe("shapes made by resting the pencil", () => {
  it("recognizes nearly every drawn shape, and where it was drawn", () => {
    const by = rate(shapes(11, 60));
    for (const [kind, row] of by) expect(row.right / row.all, kind + ": " + row.wrong.slice(0, 8).join(", ")).toBeGreaterThanOrEqual(.95);
  });
  it("leaves handwriting alone", () => {
    const by = rate(letters(5, 30, [4, 12]));
    const { right, all } = total(by);
    const changed = [...by].filter(([, r]) => r.right < r.all).map(([name, r]) => name + " " + (r.all - r.right) + "/" + r.all);
    // A straight letter such as l or 1 still becomes straight, as before. Nothing else may change.
    const lines = letters(5, 30, [4, 12]).filter(d => recognizeShape(d.points, "pen")?.kind === "line").length;
    expect((all - right - lines) / all, changed.join(", ")).toBeLessThanOrEqual(.01);
  });
  it("takes less than 5 ms for a stroke", () => {
    const all = shapes(3, 20), long = all.map(d => ({ ...d, points: [...d.points, ...d.points, ...d.points] }));
    const start = performance.now();
    for (const d of [...all, ...long]) recognizeShape(d.points, "pen");
    expect((performance.now() - start) / (all.length * 2)).toBeLessThan(5);
  });

  const draw = (points: [number, number][], rest = 20) => {
    const way = points.flatMap(([x, y], i) => {
      if (!i) return [{ x, y, pressure: .5 }];
      const [px, py] = points[i - 1], steps = Math.ceil(Math.hypot(x - px, y - py) / 3);
      return Array.from({ length: steps }, (_, k) => ({ x: px + (x - px) * (k + 1) / steps, y: py + (y - py) * (k + 1) / steps, pressure: .5 }));
    });
    const end = way[way.length - 1];
    return [...way, ...Array.from({ length: rest }, (_, i) => ({ ...end, x: end.x + (i % 2) * .5 }))];
  };
  it("makes a nearly level rectangle exactly level, and a nearly square one square", () => {
    const shape = recognizeShape(draw([[100, 100], [302, 104], [300, 200], [98, 198], [104, 96]]), "pen")!;
    expect(shape.kind).toBe("quadrilateral");
    const xs = new Set(shape.corners.map(p => Math.round(p.x * 1000))), ys = new Set(shape.corners.map(p => Math.round(p.y * 1000)));
    expect([xs.size, ys.size]).toEqual([2, 2]);
    const square = recognizeShape(draw([[100, 100], [200, 102], [203, 197], [100, 205], [100, 100]]), "pen")!;
    const [a, b, c] = square.corners;
    expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(Math.hypot(c.x - b.x, c.y - b.y), 6);
  });
  it("keeps the slope of a clearly turned square", () => {
    const shape = recognizeShape(draw([[200, 100], [300, 160], [240, 260], [140, 200], [200, 100]]), "pen")!;
    expect(shape.kind).toBe("quadrilateral");
    const [a, b] = shape.corners;
    expect(Math.abs(Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI) % 90).toBeGreaterThan(20);
  });
  it("closes a triangle whose end stops short of its start or runs past it", () => {
    const short = draw([[140, 120], [260, 300], [40, 300], [125, 147]]), past = draw([[140, 120], [260, 300], [40, 300], [140, 120], [158, 147]]);
    for (const stroke of [short, past]) expect(recognizeShape(stroke, "pen")?.kind).toBe("triangle");
  });
  it("makes a nearly round ellipse a circle and keeps the end of a polyline at the pencil", () => {
    const ring = Array.from({ length: 80 }, (_, i): [number, number] => [300 + 100 * Math.cos(i / 76 * 2 * Math.PI), 300 + 95 * Math.sin(i / 76 * 2 * Math.PI)]);
    const circle = recognizeShape(draw(ring), "pen")!;
    expect(circle.ellipse!.rx).toBe(circle.ellipse!.ry);
    const zigzag = recognizeShape(draw([[100, 300], [200, 150], [300, 300], [400, 150]]), "pen")!;
    expect(zigzag.kind).toBe("polyline");
    expect(zigzag.corners).toHaveLength(4);
  });
  it("grows with the pencil, and draws corners sharp", () => {
    const shape = recognizeShape(draw([[100, 100], [300, 100], [300, 200], [100, 200], [100, 100]]), "pen")!;
    const bigger = resizeShape(shape, { x: shape.grip.x - 100, y: shape.grip.y - 50 });
    const width = (s: HeldShape) => Math.max(...s.corners.map(p => p.x)) - Math.min(...s.corners.map(p => p.x));
    expect(width(bigger) / width(shape)).toBeCloseTo(2, 2);
    const points = shapePoints(bigger);
    expect(points).toHaveLength(4 * 2);
    expect(points[1]).toEqual(points[2]);
    expect(points[0]).toMatchObject({ pressure: .5 });
    const line = recognizeShape(draw([[0, 0], [200, 3]]), "pen")!;
    expect(line.kind).toBe("line");
    expect(holdFor(line)).toBe(HOLD_MS);
    expect(holdFor(shape)).toBe(SHAPE_HOLD_MS);
    expect(resizeShape(line, { x: 300, y: 8 }).corners[1]).toEqual({ x: 300, y: 0 });
  });
  it("lets tape only become straight", () => {
    expect(recognizeShape(draw([[100, 100], [300, 100], [300, 200], [100, 200], [100, 100]]), "tape")).toBeUndefined();
  });
});

describe("a marker", () => {
  it("becomes a line when it wavers along text, as before", () => {
    const wave = Array.from({ length: 30 }, (_, i) => ({ x: 150 + i * 8, y: 420 + Math.sin(i / 4) * 24, pressure: .5 }));
    expect(recognizeShape(wave, "highlighter")?.kind).toBe("line");
    expect(recognizeShape(wave, "pen")).toBeUndefined();
  });

  it("counts a trembling, creeping pencil as resting, and a moving one as not", () => {
    for (let k = 1; k <= 40; k++) {
      const next = chance(k), hand = hands(next), points = penStream(next, ring(next, 30, 28, 0, 1.05), hand, stops(next, "usual", 1000));
      const still = new Stillness(STILL_MM, hand.zoom);
      let since = 0;
      for (const frame of frames(points)) if (still.add(frame)) since = still.since;
      const end = points[points.length - 1].time! - 1000;
      // It rests from about the end of the stroke, and the hand did not stop before.
      expect(since - end, "hand " + k).toBeLessThan(400);
      expect(since - end, "hand " + k).toBeGreaterThan(-100);
    }
  });
  it("judges the size of a shape on the glass, whatever the zoom", () => {
    for (const zoom of [.8, 1, 2]) {
      const next = chance(3), hand = { ...hands(next, "calm", zoom) }, round = (mm: number) => penStream(next, ring(next, mm, mm, 0, 1.06, .02), hand, stops(next, "firm", 600));
      expect(recognizeShape(round(20), "pen", zoom)?.kind, "20 mm at " + zoom).toBe("ellipse");
      expect(recognizeShape(round(9), "pen", zoom)?.kind, "9 mm at " + zoom).toBe("ellipse");
      expect(recognizeShape(round(6), "pen", zoom), "6 mm at " + zoom).toBeUndefined();
    }
  });

  it("leaves a short stroke of a letter which rests as it is, at any zoom", () => {
    const bar = (mm: number, zoom: number) => Array.from({ length: 30 }, (_, i) => ({ x: 10 + i / 29 * mm / (25.4 / 132) / zoom, y: 40 + (i % 2) * .2, time: i * 8 }));
    for (const zoom of [.8, 1, 2]) {
      expect(recognizeShape(bar(5, zoom), "pen", zoom), "5 mm at " + zoom).toBeUndefined();
      expect(recognizeShape(bar(20, zoom), "pen", zoom)?.kind, "20 mm at " + zoom).toBe("line");
    }
  });
});

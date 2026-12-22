// @vitest-environment jsdom
import { afterAll, describe, expect, it } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { evaluateExpression } from "@/lib/graph2d";
import type { OverlayShape } from "@/features/document";
import { buildInsertion } from "../../ai/insert";
import { boxCrosses, noteTex, polygonOf, roundOf, type Box, type Pt } from "../../ai/figure-notes";
import { EXAMPLES } from "./insert-corpus";

// Run from apps/desktop: pnpm exec vitest run --root ../ipad --config ../desktop/vitest.config.ts tests/unit
const CM = 38;
const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;
/** Side lengths (cm) and inner angles (degrees) of a closed polyline as it is in the note. */
function measure(points: Pt[]) {
  const sides = points.map((p, i) => Math.hypot(points[(i + 1) % points.length].x - p.x, points[(i + 1) % points.length].y - p.y) / CM);
  const angles = points.map((p, i) => {
    const a = points[(i + points.length - 1) % points.length], b = points[(i + 1) % points.length];
    const u = { x: a.x - p.x, y: a.y - p.y }, v = { x: b.x - p.x, y: b.y - p.y };
    return Math.acos((u.x * v.x + u.y * v.y) / Math.hypot(u.x, u.y) / Math.hypot(v.x, v.y)) * 180 / Math.PI;
  });
  return { sides, angles };
}
/** Every word and formula written on the parts: texts, cells, a graph's point labels and the name of its origin. */
function written(value: unknown, into: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach(item => written(item, into));
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string" && ["tex", "text", "label", "originLabel"].includes(key)) into.push(item.trim());
    else written(item, into);
  }
  return into;
}
const isText = (shape: OverlayShape) => shape.type === "text";
const box = (shape: OverlayShape): Box => { const p = shape.props as { w: number; h: number }; return { x: shape.x, y: shape.y, w: p.w, h: p.h }; };
const rightMark = (shape: OverlayShape) => {
  const props = shape.props as { kind?: string; points?: Pt[]; closed?: boolean };
  return shape.type === "line" && props.kind === "polyline" && !props.closed && props.points?.length === 3;
};

let values = 0, found = 0, complete = 0;
afterAll(() => console.log(`values of the problems written on the parts: ${found}/${values}; examples with all of them: ${complete}/${EXAMPLES.length}`));

describe("high-school examples: the right call makes the right part, with the values of the problem on it", () => {
  expect(EXAMPLES.length).toBeGreaterThanOrEqual(30);
  for (const example of EXAMPLES) it(example.name, async () => {
    const built = await buildInsertion(createBlankDocument("note"), [{ id: "call_1", name: example.tool, arguments: JSON.stringify(example.arguments) }]);
    expect(built.results[0].text).not.toMatch(/^Not made/);
    const part = built.insertion!;
    if (example.expect.readings) expect(part.readings.slice(0, example.expect.readings.length)).toEqual(example.expect.readings);
    if (example.tool === "insert_graph") expect(part.shapes.some(shape => shape.type === "graph2dShape")).toBe(true);
    const polygon = part.shapes.map(polygonOf).find(Boolean);
    if (example.expect.sides?.length) {
      const { sides, angles } = measure(polygon!);
      // The same sides and angles, whichever vertex the figure starts from.
      const sorted = (list: number[], digits: number) => list.map(value => round(value, digits)).sort((a, b) => a - b);
      expect(sorted(sides, 1)).toEqual(sorted(example.expect.sides, 1));
      expect(sorted(angles, 0)).toEqual(sorted(example.expect.angles!, 0));
    }
    const circle = part.shapes.map(roundOf).find(Boolean);
    if (example.expect.radius) {
      expect(round(circle!.r / CM)).toBe(example.expect.radius);
      if (example.expect.sweep) expect(round((circle!.end! - circle!.start!) * 180 / Math.PI, 0)).toBe(example.expect.sweep);
    }
    if (example.expect.cells) {
      const table = part.shapes.find(shape => shape.type === "tableShape")!;
      expect((table.props as { table: { rows: unknown[] } }).table.rows.length).toBe(example.expect.cells);
    }
    if (example.expect.tex) expect(JSON.stringify(part.blocks)).toContain(JSON.stringify(example.expect.tex).slice(1, -1));

    // A graph's points are inside what it draws: its axes' range and the range it shows.
    for (const shape of part.shapes.filter(s => s.type === "graph2dShape")) {
      const spec = (shape.props as { spec: { viewBox: Record<string, string>; graphViewBox?: Record<string, string>; points?: { x: string; y: string }[] } }).spec;
      const value = (text: string) => evaluateExpression(text, 0);
      for (const range of [spec.viewBox, spec.graphViewBox ?? spec.viewBox]) for (const point of spec.points ?? []) {
        expect(value(point.x)).toBeGreaterThanOrEqual(value(range.xMin));
        expect(value(point.x)).toBeLessThanOrEqual(value(range.xMax));
        expect(value(point.y)).toBeGreaterThanOrEqual(value(range.yMin));
        expect(value(point.y)).toBeLessThanOrEqual(value(range.yMax));
      }
    }

    // The values of the problem on the part: a right angle as its mark, the rest as written.
    const words = [...written(part.shapes), ...written(part.blocks)];
    const missing = example.expect.shown.filter(value => {
      const tex = noteTex(value);
      if (/^90\^\\circ$/.test(tex) && part.shapes.some(rightMark)) return false;
      return !words.includes(value) && !words.includes(tex);
    });
    values += example.expect.shown.length;
    found += example.expect.shown.length - missing.length;
    if (!missing.length) complete += 1;
    expect(missing).toEqual([]);

    // No label of a figure lies on its lines, or on another label (a graph's labels too).
    const labels = part.shapes.filter(isText).map(box);
    const lines: [Pt, Pt][] = [];
    if (polygon) polygon.forEach((p, i) => lines.push([p, polygon[(i + 1) % polygon.length]]));
    if (circle) {
      const from = circle.start ?? 0, to = circle.end ?? 2 * Math.PI;
      const arc = Array.from({ length: 65 }, (_, i) => ({ x: circle.c.x + circle.r * Math.cos(from + (to - from) * i / 64), y: circle.c.y + circle.r * Math.sin(from + (to - from) * i / 64) }));
      arc.slice(1).forEach((p, i) => lines.push([arc[i], p]));
      if (circle.start !== undefined) lines.push([circle.c, arc[0]], [circle.c, arc.at(-1)!]);
    }
    for (const label of labels) expect(boxCrosses(label, lines)).toBe(false);
    labels.forEach((a, i) => labels.slice(i + 1).forEach(b =>
      expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false)));
  });
});

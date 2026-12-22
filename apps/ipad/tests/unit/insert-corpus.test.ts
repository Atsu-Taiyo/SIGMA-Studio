// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import type { OverlayShape } from "@/features/document";
import { buildInsertion } from "../../ai/insert";
import { EXAMPLES } from "./insert-corpus";

// Run from apps/desktop: pnpm exec vitest run --root ../ipad --config "$PWD/vitest.config.ts" tests/unit
const CM = 38;
type Point = { x: number; y: number };
const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;
/** Side lengths (cm) and inner angles (degrees) of a closed polyline as it is in the note. */
function measure(shape: OverlayShape) {
  const points = (shape.props as { points: Point[] }).points;
  const sides = points.map((p, i) => Math.hypot(points[(i + 1) % points.length].x - p.x, points[(i + 1) % points.length].y - p.y) / CM);
  const angles = points.map((p, i) => {
    const a = points[(i + points.length - 1) % points.length], b = points[(i + 1) % points.length];
    const u = { x: a.x - p.x, y: a.y - p.y }, v = { x: b.x - p.x, y: b.y - p.y };
    return Math.acos((u.x * v.x + u.y * v.y) / Math.hypot(u.x, u.y) / Math.hypot(v.x, v.y)) * 180 / Math.PI;
  });
  return { sides, angles };
}

describe("high-school examples: the right call makes the right part", () => {
  expect(EXAMPLES.length).toBeGreaterThanOrEqual(30);
  for (const example of EXAMPLES) it(example.name, async () => {
    const built = await buildInsertion(createBlankDocument("note"), [{ id: "call_1", name: example.tool, arguments: JSON.stringify(example.arguments) }]);
    expect(built.results[0].text).not.toMatch(/^Not made/);
    const part = built.insertion!;
    if (example.expect.readings) expect(part.readings).toEqual(example.expect.readings);
    if (example.tool === "insert_graph") expect(part.shapes.some(shape => shape.type === "graph2dShape")).toBe(true);
    if (example.expect.sides?.length) {
      const polygon = part.shapes.find(shape => shape.type === "polyline" || shape.type === "line")!;
      const { sides, angles } = measure(polygon);
      // The same sides and angles, whichever vertex the figure starts from.
      const sorted = (values: number[], digits: number) => values.map(value => round(value, digits)).sort((a, b) => a - b);
      expect(sorted(sides, 1)).toEqual(sorted(example.expect.sides, 1));
      expect(sorted(angles, 0)).toEqual(sorted(example.expect.angles!, 0));
    }
    if (example.expect.radius) {
      const round_ = part.shapes.find(shape => shape.type === "arc" || (shape.type === "geo" && (shape.props as { geo?: string }).geo === "ellipse"))!;
      const props = round_.props as { r?: number; w?: number; startAngle?: number; endAngle?: number };
      expect(round((props.r ?? props.w! / 2) / CM)).toBe(example.expect.radius);
      if (example.expect.sweep) expect(round(((props.endAngle ?? 0) - (props.startAngle ?? 0)) * 180 / Math.PI, 0)).toBe(example.expect.sweep);
    }
    if (example.expect.cells) {
      const table = part.shapes.find(shape => shape.type === "tableShape")!;
      expect((table.props as { table: { rows: unknown[] } }).table.rows.length).toBe(example.expect.cells);
    }
    if (example.expect.tex) expect(JSON.stringify(part.blocks)).toContain(JSON.stringify(example.expect.tex).slice(1, -1));
  });
});

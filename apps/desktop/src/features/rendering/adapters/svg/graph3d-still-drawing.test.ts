import { describe, expect, it } from "vitest";

import type { Graph3DObject, Graph3DSpec } from "@/features/document";
import { createGraph3DSpecPreset } from "@/features/drawing";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";

import { createGraph3DSceneSvg } from "./graph3d-scene-svg";
import { drawGraph3DStill, findGraph3DMissingParts } from "./graph3d-still-drawing";

const SIZE = { width: 320, height: 240 };
const names = buildGraph3DPresetNames(createTranslator("ja", "shape"));

const bounds = (half: number) => ({
  x: { min: `${-half}`, max: `${half}` },
  y: { min: `${-half}`, max: `${half}` },
  z: { min: `${-half}`, max: `${half}` },
});

function figure(...objects: object[]): Graph3DSpec {
  return {
    ...createGraph3DSpecPreset("blank", names),
    objects: objects.map((object, index) => ({ id: `part-${index}`, name: `立体${index}`, ...object })) as Graph3DObject[],
  };
}

const solid = (inequalities: string[], half: number, resolution: number) => (
  { kind: "boundedSolid", inequalities, bounds: bounds(half), resolution }
);
const ball = solid(["x^2+y^2+z^2 <= 1"], 1, 128);
/** A wall of 0.16 in a box of 4: whole at 44 cells, full of holes at 16. */
const bowl = (resolution: number) => solid(["x^2+y^2+z^2 <= 4", "x^2+y^2+z^2 >= 3.4", "z <= 0.5"], 2, resolution);

// A figure over the budget takes about a second to sample, and many times that on a busy machine.
describe("drawGraph3DStill", { timeout: 60_000 }, () => {
  it.each(["revolution", "surface", "tricylinder", "sphereTetrahedron", "blank"] as const)(
    "draws the %s preset exactly as every headless still",
    (preset) => {
      const spec = createGraph3DSpecPreset(preset, names);
      expect(drawGraph3DStill(spec, SIZE)).toEqual({ svg: createGraph3DSceneSvg(spec, SIZE)!.svg, problems: [] });
    },
  );

  it("draws a figure over the budget more coarsely, without touching the authored spec", () => {
    const spec = figure(...Array.from({ length: 8 }, () => ball));
    const authored = structuredClone(spec);
    expect(createGraph3DSceneSvg(spec, SIZE)!.svg).toBeNull();

    const { svg, problems } = drawGraph3DStill(spec, SIZE);
    expect(svg).toMatch(/<path/);
    expect(problems).toEqual([]);
    expect(spec).toEqual(authored);
  });

  it("thins out a large curved solid, which has no resolution of its own to lower", () => {
    const spec = figure({
      kind: "primitive", primitive: "sphere",
      center: { x: "0", y: "0", z: "0" }, size: { x: "100", y: "100", z: "100" },
    });
    expect(createGraph3DSceneSvg(spec, SIZE)!.svg).toBeNull();
    expect(drawGraph3DStill(spec, SIZE)).toMatchObject({ svg: expect.any(String), problems: [] });
  });

  it("draws a shape the usual density loses as densely as it was authored", () => {
    // Twelve turns on 240 points: at the usual density there are too few points left for one turn.
    const spec = figure({
      kind: "parametricCurve", x: "cos(t)", y: "sin(t)", z: "t/40", parameter: "t",
      range: { min: "0", max: "24*pi", samples: 240 },
    });
    const { svg, problems } = drawGraph3DStill(spec, SIZE);
    const pieces = (markup: string) => markup.split("<path").length;
    expect(pieces(svg!) - pieces(createGraph3DSceneSvg(spec, SIZE)!.svg!)).toBeGreaterThan(180);
    expect(problems).toEqual([]);
  });

  it("names the parts that lost their shape to the budget", () => {
    expect(drawGraph3DStill(figure(bowl(44)), SIZE).problems).toEqual([]);

    const { svg, problems } = drawGraph3DStill(figure(...Array.from({ length: 4 }, () => bowl(128)), ball), SIZE);
    expect(svg).not.toBeNull();
    expect(problems).toEqual([0, 1, 2, 3].map((index) => ({ kind: "rough", part: `立体${index}` })));
  });

  it("says when no density fits", () => {
    expect(drawGraph3DStill(figure(...Array.from({ length: 60 }, () => ball)), SIZE))
      .toEqual({ svg: null, problems: [{ kind: "tooDense" }] });
  });

  it("says which parts cannot be computed", () => {
    const spec = figure(ball, {
      kind: "plane", plane: { kind: "pointNormal", point: { x: "0", y: "0", z: "0" }, normal: { x: "0", y: "0", z: "0" } },
    });
    const missing = [{ kind: "missing", part: "立体1", code: "planeNormalZero" }];
    expect(drawGraph3DStill(spec, SIZE)).toMatchObject({ svg: expect.any(String), problems: missing });
    expect(findGraph3DMissingParts(spec)).toEqual(missing);
    expect(findGraph3DMissingParts(figure(ball))).toEqual([]);
  });

  it("reports a figure without a size instead of drawing it", () => {
    expect(drawGraph3DStill(figure(ball), { width: 0, height: 240 })).toEqual({ svg: null, problems: [{ kind: "failed" }] });
  });
});

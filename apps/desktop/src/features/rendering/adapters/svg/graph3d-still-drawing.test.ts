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
/** Radius 0.021 in a box of 2: the grids of 24, 31 and 41 cells a thinned figure is checked on all miss it. */
const speck = (resolution: number) => solid(["(x-0.01)^2+(y-0.053)^2+(z-0.082)^2 <= 0.000441"], 1, resolution);
const nothing = (resolution: number) => solid(["x^2+y^2+z^2 <= -1"], 1, resolution);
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

  it("draws a solid that every thinned grid misses, as it was authored", () => {
    // The solid is red, and its shading keeps it a red: its faces can be told from the rest.
    const faces = (svg: string | null) => svg!.match(/fill="#[0-9a-f]{2}0000"/gu)?.length ?? 0;
    const alone = figure({ ...speck(80), style: { color: "#ff0000", opacity: 1 } });
    expect(faces(createGraph3DSceneSvg(alone, SIZE)!.svg)).toBe(0);

    for (const spec of [alone, figure(...alone.objects, ...Array.from({ length: 8 }, () => ball))]) {
      const { svg, problems } = drawGraph3DStill(spec, SIZE);
      expect(faces(svg)).toBe(72);
      expect(problems).toEqual([]);
    }
  });

  it("draws a common part that every thinned grid misses", () => {
    const spec = figure(
      { kind: "primitive", primitive: "sphere", center: { x: "0", y: "0", z: "0" }, size: { x: "2", y: "2", z: "2" } },
      speck(80),
    );
    const part = { id: "common", kind: "objectIntersection", objectIds: ["part-0", "part-1"], resolution: 80, fill: { mode: "solid", color: "#ff0000", opacity: 1 } };
    const { svg, problems } = drawGraph3DStill({ ...spec, regions: [part as unknown as Graph3DSpec["regions"][number]] }, SIZE);
    expect(problems).toEqual([]);
    expect(svg!.split("<path").length).toBeGreaterThan(drawGraph3DStill(spec, SIZE).svg!.split("<path").length);
  });

  it("says when nothing of a part is seen, and draws the rest as usual", () => {
    const rest = figure(bowl(44));
    const spec = { ...rest, objects: [...rest.objects, ...figure({ ...nothing(44), id: "none", name: "空の式" }).objects] };
    const { svg, problems } = drawGraph3DStill(spec, SIZE);
    expect(problems).toEqual([{ kind: "unseen", part: "空の式" }]);
    expect(svg).toBe(drawGraph3DStill(rest, SIZE).svg);
  });

  it("says nothing about solids that simply do not meet", () => {
    const at = (x: number) => ({ kind: "primitive", primitive: "sphere", center: { x: `${x}`, y: "0", z: "0" }, size: { x: "1", y: "1", z: "1" } });
    const region = { id: "common", kind: "objectIntersection", objectIds: ["part-0", "part-1"], fill: { mode: "solid", color: "#ff0000", opacity: 1 } };
    for (const distance of [1, 0.505]) {
      const spec = { ...figure(at(-distance), at(distance)), regions: [region as unknown as Graph3DSpec["regions"][number]] };
      expect(drawGraph3DStill(spec, SIZE).problems).toEqual([]);
    }
  });

  it("reports the parts there is no time to look for", () => {
    const { problems } = drawGraph3DStill(figure(...Array.from({ length: 3 }, () => speck(128))), SIZE);
    expect(problems).toEqual([{ kind: "unseen", part: "立体2" }]);
  });

  it("reports a part that only the authored grid fails to compute", () => {
    // Of the grids tried, the one of 80 cells alone has a point at x = 0.125.
    const poleAtAuthored = solid(["(x-0.01)^2+(y-0.053)^2+(z-0.082)^2+0/(x-0.125) <= 0.000441"], 1, 80);
    expect(drawGraph3DStill(figure(poleAtAuthored), SIZE)).toEqual({
      svg: expect.any(String),
      problems: [{ kind: "unseen", part: "立体0" }],
    });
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

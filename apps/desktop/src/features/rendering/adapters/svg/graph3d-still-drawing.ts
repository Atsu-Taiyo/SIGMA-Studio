import type { Graph3DSpec } from "@/features/document";
import {
  buildGraph3DSceneGeometry,
  createGraph3DSampledSpec,
  type Graph3DModelErrorCode,
  type Graph3DSceneBuildIssue,
  type Graph3DSceneGeometry,
} from "@/features/drawing";

import {
  clampGraph3DHeadlessResolution,
  paintGraph3DScene,
  type Graph3DScenePainting,
} from "./graph3d-scene-svg";
import { measureGraph3DShapeDrift } from "./graph3d-shape-drift";

/**
 * The still of a 3D figure for a surface that cannot wait for the live view: paper.
 *
 * Paper carries no word about a figure that is not right, so whoever prints it has to hear it some
 * other way. Every way the still can differ from the authored figure is therefore a `problem`.
 */
export interface Graph3DStillDrawing {
  svg: string | null;
  problems: Graph3DStillProblem[];
}

export type Graph3DStillProblem =
  /** The figure does not fit in one picture at any density. */
  | { kind: "tooDense" }
  /** The figure could not be computed at all. */
  | { kind: "failed" }
  /** Drawn more coarsely than authored, this part no longer has its shape. */
  | { kind: "rough"; part: string }
  /** This part cannot be computed, so the figure is drawn without it. */
  | { kind: "missing"; part: string; code?: Graph3DModelErrorCode; params?: Record<string, string> };

interface Size {
  width: number;
  height: number;
}

/** The share of the authored density every headless still is drawn at ("balanced"). */
const USUAL_DENSITY = 0.65;
/** How far past the estimate each step goes, so that the next picture usually fits. */
const FIT_MARGIN = 0.95;
/** Below this every authored count is on the floor `createGraph3DSampledSpec` keeps. */
const MIN_DENSITY = 0.04;
const MAX_ATTEMPTS = 8;
/** Segments round a curved primitive once a figure is thinned. Left alone, a ball of radius 50 asks for 254. */
const THINNED_PRIMITIVE_RINGS = 36;
/** A curve is one line a sample, never what breaks a budget, so it is not thinned out with the rest. */
const MAX_CURVE_SAMPLES = 256;
/**
 * A part is compared with itself this much denser. A shape the grid resolves looks the same; a wall
 * thinner than the grid shows its holes in other places.
 */
const DENSER = 1.3;
/**
 * The share of a part that may look different there. Measured on balls, tori, saddles, gyroids, boxes
 * and bowls at 10 to 70 cells: every shape drawn more than 5% wrong from holes or lost edges is above
 * it, and one that reads right is below it.
 */
const MAX_DRIFT = 0.02;

/**
 * Draws the figure as every headless still is drawn, and when that does not fit or loses a shape, as
 * densely as one picture can hold. Only the drawing is thinned out; the authored spec never changes.
 */
export function drawGraph3DStill(spec: Graph3DSpec, box: Size): Graph3DStillDrawing {
  const size = { width: Math.round(box.width), height: Math.round(box.height) };
  if (!(size.width > 0 && size.height > 0 && Number.isFinite(size.width * size.height))) {
    return { svg: null, problems: [{ kind: "failed" }] };
  }
  const capped = clampGraph3DHeadlessResolution(spec);
  const usual = paintGraph3DScene(createGraph3DSampledSpec(capped, USUAL_DENSITY), size);
  if (!usual) return { svg: null, problems: [{ kind: "failed" }] };
  if (usual.svg !== null) {
    const denser = createGraph3DSampledSpec(capped, USUAL_DENSITY * DENSER);
    if (findRoughParts(usual.scene, denser, size).length === 0) {
      return { svg: usual.svg, problems: findMissingParts(spec, usual.scene.issues) };
    }
  }

  const densest = paintDensest(spec, size);
  if (!densest) return { svg: null, problems: [{ kind: "tooDense" }] };
  const { density, painting: { svg, scene } } = densest;
  const rough = density === 1 ? [] : findRoughParts(scene, thinOut(spec, Math.min(1, density * DENSER)), size);
  return {
    svg,
    problems: [
      ...findMissingParts(spec, scene.issues),
      ...rough.map(({ scope, id }) => ({ kind: "rough" as const, part: partName(spec, scope, id) })),
    ],
  };
}

/**
 * The parts no picture of this figure can contain, whatever its density: a stored picture that is up to
 * date lacks them too, and nothing in it says so.
 */
export function findGraph3DMissingParts(spec: Graph3DSpec): Graph3DStillProblem[] {
  // A formula fails at the coarsest grid too, for next to nothing. Only a coarse grid that happens to
  // land on a pole fails alone, so the usual density has the last word.
  if (buildGraph3DSceneGeometry(thinOut(spec, MIN_DENSITY)).issues.length === 0) return [];
  const usual = createGraph3DSampledSpec(clampGraph3DHeadlessResolution(spec), USUAL_DENSITY);
  return findMissingParts(spec, buildGraph3DSceneGeometry(usual).issues);
}

/** Null when even the coarsest drawing is over the budget of one picture. */
function paintDensest(spec: Graph3DSpec, size: Size): {
  density: number;
  painting: Extract<Graph3DScenePainting, { scene: Graph3DSceneGeometry }>;
} | null {
  let density = 1;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const painting = paintGraph3DScene(thinOut(spec, density), size);
    if (!painting) return null;
    if (painting.svg !== null) return { density, painting };
    if (density === MIN_DENSITY) return null;
    density = Math.max(MIN_DENSITY, density * painting.fit * FIT_MARGIN);
  }
  return null;
}

function thinOut(spec: Graph3DSpec, density: number): Graph3DSpec {
  const sampled = createGraph3DSampledSpec(spec, density);
  const rings = Math.round(THINNED_PRIMITIVE_RINGS * density);
  return {
    ...sampled,
    objects: sampled.objects.map((object, index) => {
      const authored = spec.objects[index]!;
      if (authored.kind === "parametricCurve") {
        const samples = authored.range.samples;
        return samples !== undefined && samples > MAX_CURVE_SAMPLES
          ? { ...authored, range: { ...authored.range, samples: MAX_CURVE_SAMPLES } }
          : authored;
      }
      if (object.kind === "primitive" && object.primitive !== "box") {
        return { ...object, resolution: Math.min(object.resolution ?? rings, rings) };
      }
      return object;
    }),
  };
}

interface PartRef {
  scope: "object" | "region";
  id: string;
}

/** The parts of a drawn scene that look different in the same figure sampled more densely. */
function findRoughParts(drawn: Graph3DSceneGeometry, denserSpec: Graph3DSpec, size: Size): PartRef[] {
  const denser = buildGraph3DSceneGeometry(denserSpec);
  const { camera } = denserSpec;
  const objects = drawn.objects.filter(({ objectId, geometry }) => {
    const reference = denser.objects.find((item) => item.objectId === objectId);
    return !reference || measureGraph3DShapeDrift(geometry, reference.geometry, camera, size) > MAX_DRIFT;
  });
  const regions = drawn.intersections.filter(({ regionId, geometry }) => {
    const reference = denser.intersections.find((item) => item.regionId === regionId)?.geometry;
    // A common part that is a body on one grid and a curve or nothing on the other is not resolved.
    if (reference?.kind !== geometry.kind) return true;
    return "geometry" in geometry && "geometry" in reference
      && measureGraph3DShapeDrift(geometry.geometry, reference.geometry, camera, size) > MAX_DRIFT;
  });
  return [
    ...objects.map(({ objectId }) => ({ scope: "object" as const, id: objectId })),
    ...regions.map(({ regionId }) => ({ scope: "region" as const, id: regionId })),
  ];
}

function findMissingParts(spec: Graph3DSpec, issues: readonly Graph3DSceneBuildIssue[]): Graph3DStillProblem[] {
  return issues.map(({ scope, id, code, params }) => ({
    kind: "missing",
    part: partName(spec, scope, id),
    ...(code ? { code } : {}),
    ...(params ? { params } : {}),
  }));
}

/** The name the figure's settings list the part under. */
function partName(spec: Graph3DSpec, scope: Graph3DSceneBuildIssue["scope"], id: string): string {
  if (scope === "region") {
    const region = spec.regions.find((candidate) => candidate.id === id);
    return (region?.kind === "objectIntersection" && region.label) || id;
  }
  if (scope === "annotation") return spec.annotations.find((annotation) => annotation.id === id)?.labelTex || id;
  return spec.objects.find((object) => object.id === id)?.name || id;
}

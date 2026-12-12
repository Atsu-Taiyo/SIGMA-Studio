import type { Graph3DSpec, OverlayGraph3DShape, SigmaDocument } from "@/features/document";
import { createGraph3DSpecPreset } from "@/features/drawing";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";

/**
 * A 3D figure whose authored density is past what one still picture may sample: eight curved solids
 * marched at 128. Its material reaches the PDF with a picture of an older figure, or with none.
 */

/** The picture kept from the older figure: one flat colour that no drawing of the figure uses. */
const OLD_PICTURE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAYAAACbU/80AAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAArSURBVEiJ7c4xAQAwDIAwNv+eWxl9ggHyppkO+5dzAAAAAAAAAAAAAICqBUxDAy3CNP2nAAAAAElFTkSuQmCC";
export const OLD_PICTURE_COLOR = { r: 255, g: 0, b: 255 } as const;
export const SOLID_COLOR = "#2563eb";

/** Eight of them fit in one picture at 16 cells a side; sixty do not even at 10. */
export function denseGraph3DSpec(solids = 8): Graph3DSpec {
  const base = createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(createTranslator("ja", "shape")));
  return {
    ...base,
    parameters: [],
    objects: Array.from({ length: solids }, (_, index) => ({
      id: `solid_${index + 1}`,
      name: `立体${index + 1}`,
      kind: "boundedSolid" as const,
      inequalities: ["x^2+y^2+z^2 <= 1"],
      bounds: { x: { min: "-1", max: "1" }, y: { min: "-1", max: "1" }, z: { min: "-1", max: "1" } },
      resolution: 128,
      style: { color: SOLID_COLOR, opacity: 1 },
    })),
    cuts: [],
    regions: [],
    annotations: [],
  };
}

export function graph3DMaterial(title: string, spec: Graph3DSpec, picture: "older" | "none"): SigmaDocument {
  const figure: OverlayGraph3DShape = {
    id: "figure", type: "graph3dShape", x: 0, y: 0, anchor: { type: "block", blockId: "intro", dx: 40, dy: 60 },
    props: { w: 160, h: 120, spec, ...(picture === "older" ? { previewAssetId: "older_picture", previewSourceHash: "v2:fnv1a32:00000000" } : {}) },
  };
  return {
    version: "2.0",
    docId: `graph3d_${picture}`,
    metadata: { title, styleUnits: { fontSize: "pt" } },
    content: [
      { type: "paragraph", id: "intro", children: [{ type: "text", text: "密な立体の図" }] },
      ...Array.from({ length: 12 }, (_, index) => ({ type: "paragraph" as const, id: `spacer_${index}`, children: [{ type: "text" as const, text: "　" }] })),
      { type: "paragraph", id: "last", children: [{ type: "text", text: "図のあと" }] },
    ],
    outputProfiles: { student: { showSolutions: false }, teacher: { showSolutions: true }, answerBook: { showSolutions: true, onlySolutions: true } },
    pageLayout: {
      preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 }, marginsMm: { top: 22, right: 16, bottom: 22, left: 16 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      overlay: { overlaySnapshot: { version: 1, shapes: [figure], assets: picture === "older" ? {
        older_picture: { id: "older_picture", type: "image", props: { w: 320, h: 240, name: "前の図.png", src: OLD_PICTURE, isAnimated: false, mimeType: "image/png", fileSize: 100 } },
      } : {} } },
    },
  };
}

/**
 * A ball of radius 0.021 in a box of 2, seen from close by. Authored at 80 cells it has 72 faces; the
 * grids of 24, 31 and 41 cells that paper draws and checks an ordinary figure on all pass it by.
 */
export function speckGraph3DSpec(): Graph3DSpec {
  const spec = denseGraph3DSpec(1);
  return {
    ...spec,
    camera: { ...spec.camera, target: { x: 0.01, y: 0.053, z: 0.082 }, position: { x: 0.15, y: -0.12, z: 0.19 } },
    objects: spec.objects.map((solid) => (
      { ...solid, name: "小さい球", inequalities: ["(x-0.01)^2+(y-0.053)^2+(z-0.082)^2 <= 0.000441"], resolution: 80 } as typeof solid
    )),
  };
}

/** Seven figures on two pages, all but the second with something to check. */
export function crowdedGraph3DMaterial(title: string): SigmaDocument {
  const material = graph3DMaterial(title, denseGraph3DSpec(60), "older");
  const overlay = material.pageLayout!.overlay!.overlaySnapshot!;
  const figure = overlay.shapes[0] as OverlayGraph3DShape;
  const withInequality = (inequality: string, name: string): Graph3DSpec => {
    const spec = denseGraph3DSpec(2);
    return { ...spec, objects: spec.objects.map((solid, index) => (
      index === 1 ? { ...solid, name, inequalities: [inequality], resolution: 44 } as typeof solid : { ...solid, resolution: 44 } as typeof solid
    )) };
  };
  const at = (id: string, dx: number, dy: number, props: Partial<OverlayGraph3DShape["props"]>, blockId = "intro"): OverlayGraph3DShape => ({
    ...figure, id, anchor: { type: "block", blockId, dx, dy }, props: { w: 160, h: 120, spec: figure.props.spec, ...props },
  });
  overlay.shapes = [
    at("second_page", 40, 40, {}, "last"),
    at("old_picture", 40, 60, { ...figure.props }),
    at("fine", 440, 52, { spec: denseGraph3DSpec(1) }),
    at("blank", 40, 300, {}),
    at("unfinished", 440, 300, { spec: withInequality("x^2+sin( <= 1", "書きかけの立体") }),
    at("nothing", 40, 560, { spec: withInequality("x^2+y^2+z^2 <= -1", "解のない立体") }),
    at("also_blank", 440, 560, {}),
  ];
  return {
    ...material,
    content: [
      material.content[0]!,
      ...Array.from({ length: 48 }, (_, index) => ({ type: "paragraph" as const, id: `line_${index}`, children: [{ type: "text" as const, text: "　" }] })),
      material.content.at(-1)!,
    ],
  };
}

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { OverlayAsset, OverlayGraph3DShape } from "@/features/document";
import { createGraph3DSpecPreset, getGraph3DPreviewSourceHash } from "@/features/drawing";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";

import { Graph3DStill } from "./graph3d-still";
import { PrintedSurfaceContext } from "./printed-surface-context";

const spec = createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(createTranslator("ja", "shape")));
const shape: OverlayGraph3DShape = {
  id: "figure", type: "graph3dShape", x: 0, y: 0, props: { w: 160, h: 120, spec },
};
const STORED_SRC = "data:image/png;base64,AAAA";
const stored: OverlayAsset = {
  id: "picture", type: "image",
  props: { w: 320, h: 240, name: "図", src: STORED_SRC, isAnimated: false, mimeType: "image/png", fileSize: 3 },
} as OverlayAsset;

function render(printed: boolean, figure: OverlayGraph3DShape, picture?: OverlayAsset): string {
  return renderToStaticMarkup(
    <PrintedSurfaceContext.Provider value={printed}>
      <Graph3DStill shape={figure} picture={picture} />
    </PrintedSurfaceContext.Provider>,
  );
}

describe("Graph3DStill", () => {
  it("prints the figure itself when no picture was stored, and notes it on the canvas", () => {
    expect(render(false, shape)).toContain("overlay-graph3d-placeholder");

    const printed = render(true, shape);
    expect(printed).not.toContain("overlay-graph3d-placeholder");
    expect(printed).toContain("data:image/svg+xml");
    expect(printed).toMatch(/%3C(polygon|path)%20/);
  });

  it("prints the current figure when its picture is out of date, without the waiting note", () => {
    const stale = { ...shape, props: { ...shape.props, previewAssetId: "picture", previewSourceHash: "older" } };
    expect(render(false, stale, stored)).toContain("overlay-graph3d-stale");
    expect(render(false, stale, stored)).toContain(STORED_SRC);

    const printed = render(true, stale, stored);
    expect(printed).not.toContain("overlay-graph3d-stale");
    expect(printed).toContain("data:image/svg+xml");
  });

  it("prints the stored picture while it is up to date", () => {
    const current = {
      ...shape,
      props: { ...shape.props, previewAssetId: "picture", previewSourceHash: getGraph3DPreviewSourceHash(spec) },
    };
    expect(render(true, current, stored)).toContain(STORED_SRC);
    expect(render(true, current, stored)).toBe(render(false, current, stored));
  });

  it("leaves the place empty when the figure cannot be drawn at all", () => {
    expect(render(true, { ...shape, props: { ...shape.props, w: 0 } })).toBe("");
  });
});

// @vitest-environment happy-dom

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { OverlayAsset, OverlayGraph3DShape } from "@/features/document";
import { createGraph3DSpecPreset, getGraph3DPreviewSourceHash } from "@/features/drawing";
import { FIGURE_PROBLEMS_ATTRIBUTE } from "@/lib/figure-problems";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";

import { denseGraph3DSpec } from "../../../../tests/electron/pdf-dense-graph3d.fixture";
import { Graph3DStill, isGraph3DPictureStale } from "./graph3d-still";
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

const problems = (markup: string) => {
  const value = new DOMParser().parseFromString(markup, "text/html").querySelector(`[${FIGURE_PROBLEMS_ATTRIBUTE}]`);
  return value ? JSON.parse(value.getAttribute(FIGURE_PROBLEMS_ATTRIBUTE)!) as string[] : [];
};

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

  it("does not print a picture that shows nothing of the figure", () => {
    const current = {
      ...shape,
      props: { ...shape.props, previewAssetId: "picture", previewSourceHash: getGraph3DPreviewSourceHash(spec) },
    };
    const speck = { ...stored, props: { ...stored.props, w: 3, h: 3 } } as OverlayAsset;
    expect(isGraph3DPictureStale(current, stored)).toBe(false);
    expect(isGraph3DPictureStale(current, speck)).toBe(true);
    expect(render(true, current, speck)).toContain("data:image/svg+xml");
  });

  describe("a figure too dense to draw as it is authored", { timeout: 60_000 }, () => {
    const dense = denseGraph3DSpec();
    const tooDense = denseGraph3DSpec(60);
    const figure = (current: typeof dense, hash?: string): OverlayGraph3DShape => ({
      ...shape, props: { ...shape.props, spec: current, ...(hash ? { previewAssetId: "picture", previewSourceHash: hash } : {}) },
    });

    it("is printed as it is now, whether an older picture was stored or none", () => {
      for (const printed of [render(true, figure(dense, "older"), stored), render(true, figure(dense))]) {
        expect(printed).toContain("data:image/svg+xml");
        expect(printed).not.toContain(STORED_SRC);
        expect(problems(printed)).toEqual([]);
      }
    });

    it("is reported when no density fits, with what is printed instead", () => {
      const old = render(true, figure(tooDense, "older"), stored);
      expect(old).toContain(STORED_SRC);
      expect(problems(old)).toEqual([expect.stringContaining("前に保存した絵")]);

      const blank = render(true, figure(tooDense));
      expect(blank).not.toContain("<img");
      expect(problems(blank)).toEqual([expect.stringContaining("空欄")]);
    });

    it("is not reported on the canvas, where the figure carries its own note", () => {
      expect(problems(render(false, figure(tooDense, "older"), stored))).toEqual([]);
    });
  });

  describe("a stored picture that does not say which figure it shows", { timeout: 60_000 }, () => {
    const ball = "(x+0.5)^2+y^2+z^2-0.09";
    const speck = "(x-0.01)^2+(y-0.053)^2+(z-0.082)^2-0.000441";
    const undated = (resolution: number): OverlayGraph3DShape => ({
      ...shape,
      props: {
        ...shape.props, previewAssetId: "picture",
        spec: { ...spec, regions: [], annotations: [], objects: [{ ...denseGraph3DSpec().objects[0]!, inequalities: [`(${ball})*(${speck}) <= 0`], resolution }] } as typeof spec,
      },
    });

    it("is kept, and reported, when the figure can only be drawn more coarsely than authored", () => {
      const printed = render(true, undated(80), stored);
      expect(printed).toContain(STORED_SRC);
      expect(problems(printed)).toEqual([expect.stringContaining("前に保存した絵")]);
    });

    it("is replaced when the figure can be drawn as authored", () => {
      const printed = render(true, undated(40), stored);
      expect(printed).toContain("data:image/svg+xml");
      expect(printed).not.toContain(STORED_SRC);
      expect(problems(printed)).toEqual([]);
      const ordinary = { ...shape, props: { ...shape.props, previewAssetId: "picture" } };
      expect(render(true, ordinary, stored)).toContain("data:image/svg+xml");
    });
  });

  it("reports a part that no picture has, though the stored one is up to date", () => {
    const broken = { ...spec, objects: [...spec.objects, { ...denseGraph3DSpec().objects[0]!, id: "broken", name: "壊れた立体", inequalities: ["x^2+"] }] } as typeof spec;
    const printed = render(true, {
      ...shape,
      props: { ...shape.props, spec: broken, previewAssetId: "picture", previewSourceHash: getGraph3DPreviewSourceHash(broken) },
    }, stored);
    expect(printed).toContain(STORED_SRC);
    expect(printed).toContain("壊れた立体");
  });
});

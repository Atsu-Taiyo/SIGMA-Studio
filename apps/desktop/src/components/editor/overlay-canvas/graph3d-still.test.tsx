// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { OverlayAsset, OverlayGraph3DShape } from "@/features/document";
import type { DocumentSession } from "@/features/document-session/contracts";
import { createGraph3DSpecPreset, getGraph3DPreviewSourceHash } from "@/features/drawing";
import { FIGURE_PROBLEMS_ATTRIBUTE } from "@/lib/figure-problems";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";

import { denseGraph3DSpec } from "../../../../tests/electron/pdf-dense-graph3d.fixture";
import { DocumentSessionContext } from "../document-session-context";
import { Graph3DStill } from "./graph3d-still";
import { PrintedSurfaceContext } from "./printed-surface-context";
import { noopGraphCropEnd, noopGraphSpecChange, ShapeBody } from "./shape-renderer";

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

  it("prints the current figure when its picture is of an earlier one, which the canvas says it is", () => {
    const stale = { ...shape, props: { ...shape.props, previewAssetId: "picture", previewSourceHash: "older" } };
    expect(render(false, stale, stored)).toContain("変更前の絵");
    expect(render(false, stale, stored)).toContain(STORED_SRC);

    const printed = render(true, stale, stored);
    expect(printed).not.toContain("overlay-graph3d-stale");
    expect(printed).toContain("data:image/svg+xml");
  });

  it("shows a picture that does not say which figure it shows without calling it out of date", () => {
    const shown = render(false, { ...shape, props: { ...shape.props, previewAssetId: "picture" } }, stored);
    expect(shown).toContain(STORED_SRC);
    expect(shown).not.toContain("overlay-graph3d-stale");
  });

  it("shows a picture just added to a shared material from this window until it can be read there, and prints its address", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const ADDRESS = "sigma-doc-storage://picture";
    const [figure, picture] = [
      { ...shape, props: { ...shape.props, previewAssetId: "picture", previewSourceHash: getGraph3DPreviewSourceHash(spec) } },
      { ...stored, props: { ...stored.props, src: ADDRESS } } as OverlayAsset,
    ];
    let [reached, version, changed] = [false, 0, () => {}];
    const session = {
      resolveAssetSource: (source) => reached ? source : STORED_SRC,
      assetSourceVersion: () => version,
      subscribeAssets: (listener) => { changed = listener; return () => {}; },
    } as Partial<DocumentSession> as DocumentSession;
    const host = document.createElement("div");
    const root = createRoot(host);
    const sources = (printed: boolean) => {
      act(() => root.render(
        <DocumentSessionContext.Provider value={session}>
          <PrintedSurfaceContext.Provider value={printed}>
            <Graph3DStill shape={figure} picture={picture} />
          </PrintedSurfaceContext.Provider>
        </DocumentSessionContext.Provider>,
      ));
      return host.querySelector("img")!.getAttribute("src");
    };
    expect([sources(false), sources(true), sources(false)]).toEqual([STORED_SRC, ADDRESS, STORED_SRC]);
    act(() => { reached = true; version += 1; changed(); });
    expect(host.querySelector("img")!.getAttribute("src")).toBe(ADDRESS);
    act(() => root.unmount());
    vi.unstubAllGlobals();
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
      // Nor can the canvas draw it, so nobody is sent there.
      expect(problems(old)).toEqual([expect.stringMatching(/前に保存した絵を使っています。$/u)]);

      const blank = render(true, figure(tooDense));
      expect(blank).not.toContain("<img");
      expect(problems(blank)).toEqual([expect.stringContaining("空欄")]);
    });

    it("is not said to be redrawn once it is changed when it also lacks a part, which keeps the older picture", () => {
      const broken = { ...denseGraph3DSpec().objects[0]!, id: "broken", name: "壊れた立体", inequalities: ["x^2+"] };
      const thinShell = { ...broken, id: "shell", name: "薄い殻", resolution: 64, inequalities: ["x^2+y^2+z^2 <= 1", "x^2+y^2+z^2 >= 0.98"] };
      const printed = (...objects: object[]) => problems(render(true, figure({ ...dense, objects } as typeof dense, "older"), stored));
      expect(printed(thinShell)).toEqual([expect.stringMatching(/「薄い殻」の形.*図を変えると/u)]);
      expect(printed(thinShell, broken)).toEqual([
        expect.stringMatching(/「薄い殻」の形が正しく描けていません。$/u),
        expect.stringContaining("「壊れた立体」"),
      ]);
    });

    it("is not reported on the canvas, where the figure carries its own note", () => {
      expect(problems(render(false, figure(tooDense, "older"), stored))).toEqual([]);
    });
  });

  // One rule: such a picture gives way only to a drawing with nothing to report.
  describe("a stored picture that does not say which figure it shows", { timeout: 60_000 }, () => {
    const figure = (...objects: object[]): OverlayGraph3DShape => ({
      ...shape,
      props: {
        ...shape.props, previewAssetId: "picture",
        spec: {
          ...spec, regions: [], annotations: [],
          objects: objects.map((object, index) => ({ ...denseGraph3DSpec().objects[0]!, id: `part_${index}`, name: `立体${index}`, resolution: 48, ...object })),
        } as typeof spec,
      },
    });
    const ball = { inequalities: ["x^2+y^2+z^2 <= 1"], resolution: 24 };
    const uncomputable = { inequalities: ["x^2+y^2+z^2+0/(x-0.125) <= 1"] };

    it.each([
      ["cannot be computed", figure(uncomputable), /「立体0」を計算できないため/u],
      ["has no solution", figure({ inequalities: ["x^2+y^2+z^2 <= -1"] }), /「立体0」.*何も写らないため/u],
      ["has to be drawn more coarsely than authored", figure({ ...ball, resolution: 80 }), /細かすぎて描けないため/u],
      ["has one part that cannot be drawn", figure(ball, uncomputable), /「立体1」を計算できないため/u],
    ])("is kept, and the reason reported, when the figure %s", (_, undated, reason) => {
      const printed = render(true, undated, stored);
      expect(printed).toContain(STORED_SRC);
      expect(printed).not.toContain("data:image/svg+xml");
      expect(problems(printed)).toEqual([expect.stringMatching(reason)]);
      expect(problems(printed)[0]).toContain("前に保存した絵を使っています");
      expect(problems(printed)[0]).not.toMatch(/選[ぶん]/u);
    });

    it.each([
      ["a solid", figure(ball)],
      ["an ordinary figure", { ...shape, props: { ...shape.props, previewAssetId: "picture" } }],
    ])("is replaced without a word by %s that is drawn as authored", (_, undated) => {
      const printed = render(true, undated, stored);
      expect(printed).toContain("data:image/svg+xml");
      expect(printed).not.toContain(STORED_SRC);
      expect(problems(printed)).toEqual([]);
    });
  });

  describe("a figure given a box of other proportions than its picture", () => {
    const wide = (hash: string | undefined, current: typeof spec): OverlayGraph3DShape => ({
      ...shape, props: { w: 260, h: 120, spec: current, previewAssetId: "picture", ...(hash ? { previewSourceHash: hash } : {}) },
    });
    const uncomputable = { ...spec, regions: [], annotations: [], objects: [{ ...denseGraph3DSpec().objects[0]!, inequalities: ["x^2+"] }] } as typeof spec;
    const frameOf = (markup: string) => {
      const image = new DOMParser().parseFromString(markup, "text/html").querySelector<HTMLElement>("img")!;
      const { left, top, width, height } = image.parentElement!.style;
      return { left, top, width, height };
    };

    it("shows all of the one it has, on paper as on the canvas, when no better one can be drawn", () => {
      for (const printed of [true, false]) {
        const markup = render(printed, wide(undefined, uncomputable), stored);
        expect(markup).toContain(STORED_SRC);
        expect(frameOf(markup)).toEqual({ left: "50px", top: "0px", width: "160px", height: "120px" });
        expect(markup).not.toContain("overlay-graph3d-stale");
      }
      expect(problems(render(true, wide(undefined, uncomputable), stored))).toEqual([expect.stringContaining("前に保存した絵を使っています")]);
    });

    it("is printed for that box when it can be drawn", () => {
      const printed = render(true, wide(getGraph3DPreviewSourceHash(spec), spec), stored);
      expect(printed).toContain("data:image/svg+xml");
      expect(printed).not.toContain(STORED_SRC);
      expect(frameOf(printed).width).toBe("");
    });

    it("has its picture fill the box it was made for", () => {
      expect(frameOf(render(false, { ...shape, props: { ...shape.props, previewAssetId: "picture" } }, stored)).width).toBe("");
    });
  });

  it("stays in the place of the live view on the canvas while the figure is being resized", () => {
    const wide: OverlayGraph3DShape = { ...shape, props: { ...shape.props, w: 320, previewAssetId: "picture" } };
    const renderOnCanvas = (resizing: boolean, figure: OverlayGraph3DShape, wanted = true) => renderToStaticMarkup(
      <ShapeBody
        shape={figure}
        assets={{ picture: stored }}
        bounds={{ x: 0, y: 0, w: figure.props.w, h: figure.props.h }}
        externalRevision={0}
        editing={false}
        resizing={resizing}
        disableGraphCrop
        hideGraphAxes={false}
        originPickPreview={null}
        onGraphSpecChange={noopGraphSpecChange}
        onGraphCropEnd={noopGraphCropEnd}
        editorRenderers={{ isGraph3DPictureWanted: () => wanted, renderGraph3DEditor: () => "live", renderTableEditor: () => null, renderTextEditor: () => null }}
      />,
    );
    expect(renderOnCanvas(true, wide)).toContain(STORED_SRC);
    expect(renderOnCanvas(false, wide)).toContain("live");
    // Mere selection has no capture request, even for a picture of another size or an earlier spec.
    expect(renderOnCanvas(false, wide, false)).toContain(STORED_SRC);
    expect(renderOnCanvas(false, { ...wide, props: { ...wide.props, previewSourceHash: "older" } }, false)).toContain(STORED_SRC);
    // One that was live already stays so.
    expect(renderOnCanvas(true, { ...wide, props: { ...wide.props, previewSourceHash: "older" } })).toContain("live");
  });

  it("reports a part that no picture has, though the stored one is up to date", () => {
    const broken = { ...spec, objects: [...spec.objects, { ...denseGraph3DSpec().objects[0]!, id: "broken", name: "壊れた立体", inequalities: ["x^2+"] }] } as typeof spec;
    const printed = render(true, {
      ...shape,
      props: { ...shape.props, spec: broken, previewAssetId: "picture", previewSourceHash: getGraph3DPreviewSourceHash(broken) },
    }, stored);
    expect(printed).toContain(STORED_SRC);
    expect(problems(printed)).toEqual([expect.stringMatching(/「壊れた立体」は、計算できないため描かれていません/u)]);
  });
});

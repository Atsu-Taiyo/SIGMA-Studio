import { describe, expect, it } from "vitest";

import type { OverlayAsset, OverlayGraph3DShape } from "@/features/document";
import { createGraph3DSpecPreset, getGraph3DPreviewSourceHash } from "@/features/drawing";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";

import {
  changeGraph3DSpec,
  isGraph3DPictureDue,
  mayReplaceGraph3DPicture,
  readGraph3DPictureState,
  type Graph3DCapture,
} from "./graph3d-picture";

const spec = createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(createTranslator("ja", "shape")));
const CURRENT = getGraph3DPreviewSourceHash(spec);

function figure(previewSourceHash?: string): OverlayGraph3DShape {
  return {
    id: "figure", type: "graph3dShape", x: 0, y: 0,
    props: { w: 160, h: 120, spec, previewAssetId: "picture", ...(previewSourceHash === undefined ? {} : { previewSourceHash }) },
  };
}

function picture(props: Partial<OverlayAsset["props"]> = {}): OverlayAsset {
  return {
    id: "picture", type: "image",
    props: { w: 480, h: 360, name: "図", src: "data:image/png;base64,AAAA", isAnimated: false, mimeType: "image/png", fileSize: 3, ...props },
  } as OverlayAsset;
}

const capture = (props: Partial<Graph3DCapture> = {}): Graph3DCapture => (
  { width: 480, height: 360, animated: false, complete: true, ...props }
);

describe("the state of a picture stored with a 3D figure", () => {
  it.each([
    ["none", "no picture is stored", figure(), undefined],
    ["none", "it is a speck that shows nothing, though its hash matches", figure(CURRENT), picture({ w: 3, h: 3 })],
    ["undated", "it does not say which figure it shows", figure(), picture()],
    ["older", "the figure was changed after it", figure("v2:fnv1a32:00000000"), picture()],
    ["current", "it shows the figure as it is", figure(CURRENT), picture()],
  ] as const)("is %s when %s", (state, _, shape, stored) => {
    expect(readGraph3DPictureState(shape, stored)).toBe(state);
    expect(isGraph3DPictureDue(state)).toBe(state === "none" || state === "older");
  });
});

describe("whether a picture just taken may replace the stored one", () => {
  it("gives a figure without a picture whatever could be drawn", () => {
    expect(mayReplaceGraph3DPicture(figure(), undefined, capture({ complete: false }))).toBe(true);
    expect(mayReplaceGraph3DPicture(figure(CURRENT), picture({ w: 3, h: 3 }), capture())).toBe(true);
  });

  it("never replaces a picture that may be the right one", () => {
    expect(mayReplaceGraph3DPicture(figure(), picture(), capture())).toBe(false);
    expect(mayReplaceGraph3DPicture(figure(), picture(), capture({ animated: true }))).toBe(false);
  });

  it("replaces a picture of an earlier figure only with one that lacks nothing", () => {
    expect(mayReplaceGraph3DPicture(figure("older"), picture(), capture())).toBe(true);
    expect(mayReplaceGraph3DPicture(figure("older"), picture(), capture({ complete: false }))).toBe(false);
  });

  it("leaves an up-to-date picture alone unless it lacks the motion or the figure's new box", () => {
    const shape = figure(CURRENT);
    expect(mayReplaceGraph3DPicture(shape, picture(), capture())).toBe(false);
    // Taken on a display of another density: the stored one is still large enough for the figure.
    expect(mayReplaceGraph3DPicture(shape, picture({ w: 240, h: 180 }), capture())).toBe(false);
    expect(mayReplaceGraph3DPicture(shape, picture({ isAnimated: true }), capture())).toBe(false);

    expect(mayReplaceGraph3DPicture(shape, picture(), capture({ animated: true }))).toBe(true);
    expect(mayReplaceGraph3DPicture(shape, picture({ w: 480, h: 480 }), capture())).toBe(true);
    expect(mayReplaceGraph3DPicture(shape, picture({ w: 120, h: 90 }), capture())).toBe(true);
    expect(mayReplaceGraph3DPicture(shape, picture({ w: 480, h: 480 }), capture({ complete: false }))).toBe(false);
  });
});

describe("changing the figure of a picture", () => {
  const changed = { ...spec, view: { ...spec.view, showGrid: !spec.view.showGrid } };

  it("makes a picture that did not say which figure it shows one of an earlier figure", () => {
    const next = changeGraph3DSpec(figure(), changed);
    expect(next.props.spec).toBe(changed);
    expect(readGraph3DPictureState(next, picture())).toBe("older");
    expect(readGraph3DPictureState(changeGraph3DSpec(next, spec), picture())).toBe("older");
  });

  it("leaves it as it was when nothing about the figure changed, or there is no picture", () => {
    expect(changeGraph3DSpec(figure(), { ...spec })).toEqual(figure());
    const bare: OverlayGraph3DShape = { ...figure(), props: { w: 160, h: 120, spec } };
    expect(changeGraph3DSpec(bare, changed).props).toEqual({ w: 160, h: 120, spec: changed });
  });

  it("keeps the hash of a picture that has one, so going back finds it up to date", () => {
    const next = changeGraph3DSpec(figure(CURRENT), changed);
    expect(readGraph3DPictureState(next, picture())).toBe("older");
    expect(readGraph3DPictureState(changeGraph3DSpec(next, spec), picture())).toBe("current");
  });
});

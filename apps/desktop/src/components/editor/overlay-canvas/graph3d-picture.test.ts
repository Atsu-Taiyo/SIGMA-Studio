import { describe, expect, it } from "vitest";

import type { Graph3DSpec, OverlayAsset, OverlayGraph3DShape, OverlayShape } from "@/features/document";
import { createGraph3DSpecPreset, getGraph3DPreviewSourceHash, recordGraph3DPictureAsEarlier } from "@/features/drawing";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";

import { denseGraph3DSpec } from "../../../../tests/electron/pdf-dense-graph3d.fixture";
import {
  createGraph3DPictureLog,
  isGraph3DPictureBroughtBack,
  isGraph3DPictureDue,
  mayReplaceGraph3DPicture,
  outdateReshapedGraph3DPictures,
  placeGraph3DPicture,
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

const changed: Graph3DSpec = { ...spec, view: { ...spec.view, showGrid: !spec.view.showGrid } };
const withSpec = (shape: OverlayGraph3DShape, next: Graph3DSpec): OverlayGraph3DShape => ({ ...shape, props: { ...shape.props, spec: next } });
const withBox = (shape: OverlayGraph3DShape, w: number, h: number): OverlayGraph3DShape => ({ ...shape, props: { ...shape.props, w, h } });

describe("the state of a picture stored with a 3D figure", () => {
  it.each([
    ["none", "no picture is stored", figure(), undefined],
    ["none", "it is a speck that shows nothing, though its hash matches", figure(CURRENT), picture({ w: 3, h: 3 })],
    ["undated", "it does not say which figure it shows", figure(), picture()],
    ["older", "the figure was changed after it", figure("v2:fnv1a32:00000000"), picture()],
    ["reshaped", "the figure got a box of other proportions after it", withBox(figure("before-reshape"), 258, 120), picture()],
    ["undated", "that box was put back", figure("before-reshape"), picture()],
    ["current", "it shows the figure as it is", figure(CURRENT), picture()],
  ] as const)("is %s when %s", (state, _, shape, stored) => {
    expect(readGraph3DPictureState(shape, stored)).toBe(state);
    expect(isGraph3DPictureDue(state, shape.props.spec)).toBe(state === "none" || state === "older" || state === "reshaped");
  });

  it("is enough to show a figure by when the canvas could not draw it", () => {
    const [drawable, tooDense] = [denseGraph3DSpec(16), denseGraph3DSpec(60)];
    for (const state of ["older", "reshaped"] as const) {
      expect(isGraph3DPictureDue(state, drawable)).toBe(true);
      expect(isGraph3DPictureDue(state, tooDense)).toBe(false);
    }
    expect(isGraph3DPictureDue("none", tooDense)).toBe(true);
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

  it("does not take one made while the figure was on its way to another box for the figure's own", () => {
    expect(mayReplaceGraph3DPicture(figure("older"), picture(), capture({ width: 600 }))).toBe(false);
    expect(mayReplaceGraph3DPicture(figure(CURRENT), picture({ w: 480, h: 480 }), capture({ width: 600 }))).toBe(false);
    // What the canvas draws is inside the border of the box, and measured in whole pixels.
    expect(mayReplaceGraph3DPicture(figure("older"), picture(), capture({ width: 474, height: 354 }))).toBe(true);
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
  const change = (shape: OverlayGraph3DShape, next: Graph3DSpec) => recordGraph3DPictureAsEarlier(shape, withSpec(shape, next));

  it("makes a picture that did not say which figure it shows one of an earlier figure", () => {
    const next = change(figure(), changed);
    expect(next.props.spec).toBe(changed);
    expect(readGraph3DPictureState(next, picture())).toBe("older");
    expect(readGraph3DPictureState(change(next, spec), picture())).toBe("older");
  });

  it("leaves it as it was when nothing about the figure changed, or there is no picture", () => {
    expect(change(figure(), { ...spec })).toEqual(figure());
    const bare: OverlayGraph3DShape = { ...figure(), props: { w: 160, h: 120, spec } };
    expect(change(bare, changed).props).toEqual({ w: 160, h: 120, spec: changed });
  });

  it("keeps the hash of a picture that has one, so going back finds it up to date", () => {
    const next = change(figure(CURRENT), changed);
    expect(readGraph3DPictureState(next, picture())).toBe("older");
    expect(readGraph3DPictureState(change(next, spec), picture())).toBe("current");
  });
});

describe("giving the figure of a picture another box", () => {
  const assets = { picture: picture() };
  const write = (before: OverlayGraph3DShape, after: OverlayGraph3DShape, next = assets) => (
    outdateReshapedGraph3DPictures({ version: 1, shapes: [before], assets }, [after], next)
  );
  const stateAfter = (before: OverlayGraph3DShape, after: OverlayGraph3DShape) => (
    readGraph3DPictureState(write(before, after)[0] as OverlayGraph3DShape, picture())
  );

  it.each([["undated", undefined, "reshaped"], ["current", CURRENT, "reshaped"], ["older", "older", "older"]] as const)(
    "outdates its %s picture, in other proportions only", (state, hash, outdated) => {
      expect(stateAfter(figure(hash), withBox(figure(hash), 258, 120))).toBe(outdated);
      expect(stateAfter(figure(hash), withBox(figure(hash), 320, 240))).toBe(state);
      expect(stateAfter(figure(hash), { ...figure(hash), x: 50 })).toBe(state);
    },
  );

  it("changes nothing else, and no picture that was taken again in the new box", () => {
    const wide = withBox(figure(CURRENT), 258, 120);
    const taken = { picture: picture({ w: 774, h: 360, src: "data:image/png;base64,BBBB" }) };
    expect(write(figure(CURRENT), wide, taken)[0]).toBe(wide);
    const other = { id: "other", type: "geo", x: 0, y: 0 } as unknown as OverlayShape;
    const shapes = [other, { ...figure(), x: 50 }];
    expect(outdateReshapedGraph3DPictures({ version: 1, shapes: [figure()], assets }, shapes, assets)).toBe(shapes);
  });

  it("leaves the picture one of an earlier figure once the figure is changed as well, and never one of the new", () => {
    const [wide] = write(figure(CURRENT), withBox(figure(CURRENT), 258, 120)) as [OverlayGraph3DShape];
    const redefined = recordGraph3DPictureAsEarlier(wide, withSpec(wide, changed));
    expect(stateAfter(wide, redefined)).toBe("older");
    expect(readGraph3DPictureState(withBox(redefined, 160, 120), picture())).toBe("older");
    expect(stateAfter(redefined, withBox(redefined, 400, 120))).toBe("older");
    expect(stateAfter(wide, withSpec(withBox(figure(), 258, 120), spec))).toBe("reshaped");
  });

  it("goes by where a drag ends, though it rested and was written on its way", () => {
    for (const hash of [undefined, CURRENT]) {
      const [rested] = write(figure(hash), withBox(figure(hash), 210, 120)) as [OverlayGraph3DShape];
      expect(readGraph3DPictureState(rested, picture())).toBe("reshaped");
      // The rest of the drag works from the figure as it was when it began, and may change only where it is.
      expect(stateAfter(rested, withBox(figure(hash), 258, 120))).toBe("reshaped");
      expect(stateAfter(rested, { ...withBox(figure(hash), 210, 120), x: 5 })).toBe("reshaped");
      expect(stateAfter(rested, figure(hash))).toBe(hash === undefined ? "undated" : "current");
    }
  });
});

describe("where a picture is drawn in the box", () => {
  it("fills a box of its proportions, with a border or rounded to whole pixels", () => {
    for (const size of [{ w: 480, h: 360 }, { w: 474, h: 354 }, { w: 475, h: 353 }]) {
      expect(placeGraph3DPicture({ w: 160, h: 120 }, size)).toBeNull();
    }
  });

  it("is whole, in the middle, in a box of others", () => {
    expect(placeGraph3DPicture({ w: 258, h: 120 }, { w: 320, h: 240 })).toEqual({ x: 49, y: 0, w: 160, h: 120 });
    expect(placeGraph3DPicture({ w: 160, h: 240 }, { w: 320, h: 240 })).toEqual({ x: 0, y: 60, w: 160, h: 120 });
  });
});

describe("an older picture its author went back to", () => {
  const assets = { picture: picture() };
  const replaced = { picture: picture({ src: "data:image/png;base64,BBBB" }) };
  /** Other tests leave their figures behind, as materials do. */
  const named = (id: string, hash?: string): OverlayGraph3DShape => ({ ...figure(hash), id });
  const mayReplace = (shape: OverlayGraph3DShape) => mayReplaceGraph3DPicture(shape, picture(), capture());

  it("is not replaced twice, on whichever canvas the figure is next, until the figure is changed", () => {
    const shape = named("twice", "older");
    const first = createGraph3DPictureLog();
    first.follow([shape], assets);
    expect(mayReplace(shape)).toBe(true);
    expect(first.replace(shape, picture())).toEqual({ ownStep: true });
    first.follow([named("twice", CURRENT)], replaced);

    const second = createGraph3DPictureLog();
    second.follow([named("twice", CURRENT)], replaced);
    second.follow([shape], assets);
    expect(mayReplace(shape)).toBe(false);
    expect(isGraph3DPictureBroughtBack(shape)).toBe(true);
    expect(mayReplace(named("another", "older"))).toBe(true);

    const next = withSpec(shape, changed);
    second.follow([next], assets);
    expect(mayReplace(next)).toBe(true);
    expect(second.replace(next, picture())).toEqual({ ownStep: false });
    const wide = withBox(shape, 320, 240);
    second.follow([shape], assets);
    second.follow([wide], assets);
    expect(mayReplace(wide)).toBe(true);
  });

  it("stays when the change that would have replaced it is undone before it was", () => {
    const shape = named("undone", "older");
    const log = createGraph3DPictureLog();
    log.follow([shape], assets);
    log.follow([withSpec(shape, changed)], assets);
    log.follow([shape], assets);
    expect(mayReplace(shape)).toBe(false);
  });

  it("is told from a figure that only moved", () => {
    const shape = named("moved", "older");
    const log = createGraph3DPictureLog();
    log.follow([shape], assets);
    log.follow([{ ...shape, x: 10 }], assets);
    expect(mayReplace(shape)).toBe(true);
    expect(log.replace(shape, picture())).toEqual({ ownStep: true });
  });
});

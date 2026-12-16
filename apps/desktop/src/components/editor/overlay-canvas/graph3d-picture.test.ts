import { describe, expect, it, vi } from "vitest";

import type { Graph3DSpec, OverlayAsset, OverlayGraph3DShape, OverlayShape, OverlaySnapshot } from "@/features/document";
import { separateInsertedIds } from "@/features/collaboration/model/inserted-ids";
import { createGraph3DSpecPreset, getGraph3DPreviewSourceHash } from "@/features/drawing";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";

import { denseGraph3DSpec } from "../../../../tests/electron/pdf-dense-graph3d.fixture";
import {
  isGraph3DPictureDue,
  isGraph3DPictureWanted,
  isSameGraph3DFigure,
  judgeGraph3DCapture,
  placeGraph3DPicture,
  readGraph3DPictureState,
  requestGraph3DPictures,
  requestMovingGraph3DPicture,
  type Graph3DCapture,
  waitForGraph3DPictures,
  type Graph3DPictureRequests,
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
/** The same figure once a shared document has given its parts ids of their own. */
const renamed = (source: Graph3DSpec): Graph3DSpec => {
  const shape = { id: "figure", type: "graph3dShape", x: 0, y: 0, props: { spec: source } };
  const written = separateInsertedIds({ shapes: [] }, JSON.parse(JSON.stringify({ shapes: [shape] })), () => false, new Map());
  return (written as unknown as { shapes: OverlayGraph3DShape[] }).shapes[0]!.props.spec;
};
const withSpec = (shape: OverlayGraph3DShape, next: Graph3DSpec): OverlayGraph3DShape => ({ ...shape, props: { ...shape.props, spec: next } });
const withBox = (shape: OverlayGraph3DShape, w: number, h: number): OverlayGraph3DShape => ({ ...shape, props: { ...shape.props, w, h } });

describe("the state of a picture stored with a 3D figure", () => {
  it.each([
    ["none", "no picture is stored", figure(), undefined],
    ["none", "it is a speck that shows nothing, though its hash matches", figure(CURRENT), picture({ w: 3, h: 3 })],
    ["undated", "it does not say which figure it shows", figure(), picture()],
    ["older", "the figure was changed after it", figure("v2:fnv1a32:00000000"), picture()],
    ["older", "the figure and its box were", withBox(figure("v2:fnv1a32:00000000"), 258, 120), picture()],
    ["reshaped", "the figure got a box of other proportions after it", withBox(figure(CURRENT), 258, 120), picture()],
    ["reshaped", "so did one it may not be of", withBox(figure(), 258, 120), picture()],
    ["current", "it shows the figure as it is", figure(CURRENT), picture()],
    ["current", "sharing renamed the parts of the figure after it", withSpec(figure(CURRENT), renamed(spec)), picture()],
    ["current", "sharing renamed them before it", withSpec(figure(getGraph3DPreviewSourceHash(renamed(spec))), renamed(spec)), picture()],
    ["older", "the figure was changed and shared after it", withSpec(figure(CURRENT), renamed(changed)), picture()],
  ] as const)("is %s when %s", (state, _, shape, stored) => {
    expect(readGraph3DPictureState(shape, stored)).toBe(state);
    expect(isGraph3DPictureDue(state, shape.props.spec)).toBe(state === "none" || state === "older" || state === "reshaped");
  });

  describe("once sharing put the figure's id before those of its parts", () => {
    const [solid] = spec.objects;
    /** A part of every kind that others refer to, and every kind of reference. */
    const connected: Graph3DSpec = {
      ...spec,
      parameters: [{ id: "s", name: "s", value: 1, min: 0, max: 2, step: 0.1 } as Graph3DSpec["parameters"][number]],
      objects: [
        { ...solid!, id: "solid", name: "立体", style: { color: "#336699" } },
        { id: "curve", kind: "parametricCurve", name: "solid", x: "x^2", y: "t", z: "0", parameter: "t", range: { min: "0", max: "1" } } as Graph3DSpec["objects"][number],
      ],
      cuts: [{
        id: "cut", label: "断面", targetObjectIds: ["solid"], plane: { kind: "equation", expression: "z = s" },
        section: { lineColor: "#cc0000" }, trail: { parameterId: "s", samples: 4, color: "#00cc00" },
      }],
      regions: [
        { id: "section", kind: "section", cutId: "cut", fill: { color: "#ffcc00" } as never },
        { id: "common", kind: "objectIntersection", label: "共通部分", objectIds: ["solid", "curve"], fill: { color: "#ffcc00" } as never },
      ],
      annotations: [{ id: "label", kind: "label", position: { x: "1", y: "0", z: "0" }, labelTex: "x^2" }],
    };
    const shared = renamed(connected);
    const REFERENCES = ["id", "parameterId", "targetObjectIds", "cutId", "objectIds"];

    /** Every text in `value` that is neither an id nor a reference, with `value` as it is once that text begins like the id of a part. */
    function listWithPrefixedText<T>(value: T): [path: string, changed: T][] {
      if (typeof value === "string") return [["", `figure_${value}` as T]];
      if (value === null || typeof value !== "object") return [];
      return Object.entries(value).filter(([key]) => !REFERENCES.includes(key)).flatMap(([key, child]) => (
        listWithPrefixedText(child).map(([path, changed]): [string, T] => (
          [`${key}.${path}`, (Array.isArray(value) ? value.with(Number(key), changed) : { ...value, [key]: changed }) as T]
        ))
      ));
    }

    it("is as good as it was", () => {
      // Seven parts, and five references to them.
      expect(JSON.stringify(shared).match(/"figure_/g)).toHaveLength(12);
      expect(readGraph3DPictureState(withSpec(figure(getGraph3DPreviewSourceHash(connected)), shared), picture())).toBe("current");
      expect(isSameGraph3DFigure(withSpec(figure(), connected), withSpec(figure(), shared))).toBe(true);
    });

    it("is of an earlier figure when what changed is a text that begins like such an id", () => {
      const before = withSpec(figure(getGraph3DPreviewSourceHash(connected)), connected);
      const texts = listWithPrefixedText(connected);
      const paths = texts.map(([path]) => path);
      for (const path of ["objects.1.x.", "objects.1.name.", "objects.1.parameter.", "objects.0.style.color.", "cuts.0.label.", "cuts.0.plane.expression.", "annotations.0.labelTex."]) {
        expect(paths).toContain(path);
      }
      for (const [path, changed] of texts) {
        for (const after of [changed, renamed(changed)]) {
          const shape = withSpec(before, after);
          expect(readGraph3DPictureState(shape, picture()), path).toBe("older");
          expect(isSameGraph3DFigure(before, shape), path).toBe(false);
          expect(isSameGraph3DFigure(withSpec(before, shared), shape), path).toBe(false);
        }
      }
    });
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

describe("what to do with a picture that was asked for", () => {
  it.each([
    ["store", "the figure has none, whatever could be drawn", figure(), undefined, { complete: false }],
    ["store", "the figure has a speck that shows nothing", figure(CURRENT), picture({ w: 3, h: 3 }), {}],
    ["store", "the stored one is of an earlier figure", figure("older"), picture(), {}],
    ["keep", "the stored one is, but the new one lacks a part", figure("older"), picture(), { complete: false }],
    ["store", "the stored one is of another box", withBox(figure(CURRENT), 320, 120), picture(), { width: 960 }],
    // What the canvas draws is inside the border of the box, and measured in whole pixels.
    ["store", "it fits the box but for its border", figure("older"), picture(), { width: 474, height: 354 }],
    ["retake", "it was made while the figure was on its way to another box", figure("older"), picture(), { width: 600 }],
    ["keep", "the stored one shows the figure as it is", figure(CURRENT), picture(), {}],
    // Taken on a display of another density: the stored one is still large enough for the figure.
    ["keep", "the stored one does, of fewer pixels", figure(CURRENT), picture({ w: 240, h: 180 }), {}],
    ["store", "the stored one does, of too few pixels for the box", figure(CURRENT), picture({ w: 120, h: 90 }), {}],
    ["store", "the stored one does not move", figure(CURRENT), picture(), { animated: true }],
    ["keep", "the stored one moves", figure(CURRENT), picture({ isAnimated: true }), {}],
  ] as const)("is to %s it when %s", (verdict, _, shape, stored, props) => {
    expect(judgeGraph3DCapture(shape, stored, capture(props))).toBe(verdict);
  });
});

describe("who asks for a picture", () => {
  const assets = { picture: picture() };
  const snapshot = (...shapes: OverlayShape[]): OverlaySnapshot => ({ version: 1, shapes, assets });
  const write = (before: OverlayGraph3DShape | null, after: OverlayGraph3DShape, requests: Graph3DPictureRequests = new Map()) => {
    const base = before ? snapshot(before) : snapshot();
    const [shape] = requestGraph3DPictures(base, [after], assets, requests) as [OverlayGraph3DShape];
    return { shape, requests, wanted: isGraph3DPictureWanted(shape, assets, snapshot(shape), requests) };
  };

  it.each([undefined, "older", CURRENT])("is nobody who selects a figure that has one (hash %s)", (hash) => {
    const shape = figure(hash);
    expect(isGraph3DPictureWanted(shape, assets, snapshot(shape), new Map())).toBe(false);
    expect(isGraph3DPictureWanted(withBox(shape, 258, 120), assets, snapshot(withBox(shape, 258, 120)), new Map())).toBe(false);
    expect(isGraph3DPictureWanted(shape, {}, snapshot(shape), new Map())).toBe(true);
  });

  it.each([
    ["changes the figure", (shape: OverlayGraph3DShape) => withSpec(shape, changed)],
    ["gives it a box of other proportions", (shape: OverlayGraph3DShape) => withBox(shape, 258, 120)],
    ["makes it larger than its picture", (shape: OverlayGraph3DShape) => withBox(shape, 640, 480)],
  ])("is whoever %s, until there is one", (_, edit) => {
    for (const hash of [undefined, "older", CURRENT]) {
      const before = figure(hash);
      // Wanted at once, and still once the edit is written.
      expect(isGraph3DPictureWanted(edit(before), assets, snapshot(before), new Map())).toBe(true);
      const { wanted, requests, shape } = write(before, edit(before));
      expect(wanted).toBe(true);
      // An undo brings back another figure than the one a picture was asked for, and a redo that one again.
      expect(isGraph3DPictureWanted(before, assets, snapshot(before), requests)).toBe(false);
      expect(isGraph3DPictureWanted({ ...shape, x: 50 }, assets, snapshot(shape), requests)).toBe(true);
      requests.delete(shape.id);
      expect(isGraph3DPictureWanted(shape, assets, snapshot(shape), requests)).toBe(false);
    }
  });

  it("is nobody who moves a figure, makes it smaller or puts back what its picture shows", () => {
    for (const hash of [undefined, "older", CURRENT]) {
      expect(write(figure(hash), { ...figure(hash), x: 50 }).wanted).toBe(false);
    }
    expect(write(figure(CURRENT), withBox(figure(CURRENT), 80, 60)).wanted).toBe(false);
    expect(write(withSpec(figure(CURRENT), changed), figure(CURRENT)).wanted).toBe(false);
    expect(write(withBox(figure(), 258, 120), figure()).wanted).toBe(false);
  });

  it("is still the author once a shared document has renamed the parts of the figure", () => {
    const { requests } = write(figure("older"), withSpec(figure("older"), changed));
    const shape = withSpec(figure("older"), renamed(changed));
    expect(isGraph3DPictureWanted(shape, assets, snapshot(shape), requests)).toBe(true);
    expect(write(withSpec(figure("older"), changed), shape).wanted).toBe(false);
  });

  it("is whoever pastes a figure with the picture of an earlier one", () => {
    expect(write(null, figure("older")).wanted).toBe(true);
    expect(write(null, figure(CURRENT)).wanted).toBe(false);
    expect(write(null, figure()).wanted).toBe(false);
  });

  it("is the author who retypes a formula that held nowhere, though it is the one an undo had brought back", () => {
    const before = figure("older");
    const broken = write(before, withSpec(before, changed));
    broken.requests.delete("figure");
    expect(write(broken.shape, withSpec(broken.shape, spec)).wanted).toBe(true);
  });

  it("marks a picture that did not say which figure it shows, once that is changed", () => {
    const { shape } = write(figure(), withSpec(figure(), changed));
    expect(readGraph3DPictureState(shape, picture())).toBe("older");
    expect(readGraph3DPictureState(write(shape, withSpec(shape, spec)).shape, picture())).toBe("older");
    expect(write(figure(), withBox(figure(), 258, 120)).shape.props).not.toHaveProperty("previewSourceHash");

    const bare: OverlayGraph3DShape = { ...figure(), props: { w: 160, h: 120, spec } };
    expect(write(bare, withSpec(bare, changed)).shape.props).toEqual({ w: 160, h: 120, spec: changed });
  });

  it("leaves the shapes alone when there is nothing to mark", () => {
    const other = { id: "other", type: "geo", x: 0, y: 0 } as unknown as OverlayShape;
    const shapes = [other, withSpec(figure(CURRENT), changed)];
    expect(requestGraph3DPictures(snapshot(other, figure(CURRENT)), shapes, assets, new Map())).toBe(shapes);
  });

  it("is the author who opens a figure that moves but has a still picture of it", () => {
    const moving = { ...spec, parameters: [{ id: "t", name: "t", value: 0, min: 0, max: 1, animation: { durationMs: 1_000, loop: "repeat", playOnPage: true } }] } as Graph3DSpec;
    const open = (shape: OverlayGraph3DShape, stored: OverlayAsset) => {
      const requests: Graph3DPictureRequests = new Map();
      requestMovingGraph3DPicture(shape, { picture: stored }, requests);
      return isGraph3DPictureWanted(shape, { picture: stored }, snapshot(shape), requests);
    };
    expect(open(withSpec(figure(getGraph3DPreviewSourceHash(moving)), moving), picture())).toBe(true);
    expect(open(withSpec(figure(getGraph3DPreviewSourceHash(moving)), moving), picture({ isAnimated: true }))).toBe(false);
    expect(open(withSpec(figure("older"), moving), picture())).toBe(false);
    expect(open(withSpec(figure(), moving), picture())).toBe(false);
    expect(open(figure(CURRENT), picture())).toBe(false);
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

// Item 434: a material saved right after its moving figure was resized kept the picture of the old size.
describe("a save that waits for the pictures still owed", () => {
  const snapshot = (shape: OverlayGraph3DShape): OverlaySnapshot => ({ version: 1, shapes: [shape], assets: { picture: picture() } });

  it("waits until the figure as it is now has its picture", async () => {
    vi.useFakeTimers();
    try {
      const resized = withBox(figure(CURRENT), 240, 180);
      const requests: Graph3DPictureRequests = new Map([[resized.id, resized]]);
      let shown = snapshot(resized);
      let done: boolean | undefined;
      void waitForGraph3DPictures(requests, () => shown).then((result) => { done = result; });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(done).toBeUndefined();
      // The canvas stores the picture and answers the request.
      requests.delete(resized.id);
      shown = snapshot(resized);
      await vi.advanceTimersByTimeAsync(100);
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not wait for a request of a figure since changed, undone or removed", async () => {
    const asked = withBox(figure(CURRENT), 240, 180);
    const requests: Graph3DPictureRequests = new Map([[asked.id, asked]]);
    await expect(waitForGraph3DPictures(requests, () => snapshot(figure(CURRENT)))).resolves.toBe(true);
    await expect(waitForGraph3DPictures(requests, () => ({ version: 1, shapes: [], assets: {} }))).resolves.toBe(true);
  });

  it("gives up after its limit", async () => {
    vi.useFakeTimers();
    try {
      const resized = withBox(figure(CURRENT), 240, 180);
      let done: boolean | undefined;
      void waitForGraph3DPictures(new Map([[resized.id, resized]]), () => snapshot(resized), { limitMs: 500 }).then((result) => { done = result; });
      await vi.advanceTimersByTimeAsync(600);
      expect(done).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

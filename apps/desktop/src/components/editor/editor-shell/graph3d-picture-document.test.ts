import { describe, expect, it } from "vitest";

import { DocumentHistoryController, type OverlayAsset, type OverlayGraph3DShape, type OverlayShape, type SigmaDocument } from "@/features/document";
import { createGraph3DSpecPreset, getGraph3DPreviewSourceHash } from "@/features/drawing";
import { createBlankDocument } from "@/lib/blank-document";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";

import { followGraph3DPictures, storeGraph3DPicture } from "./graph3d-picture-document";

const spec = createGraph3DSpecPreset("revolution", buildGraph3DPresetNames(createTranslator("ja", "shape")));
const changedSpec = { ...spec, view: { ...spec.view, showGrid: !spec.view.showGrid } };
const image = (id: string, src: string): OverlayAsset => ({
  id, type: "image", props: { w: 480, h: 360, name: "図", src, isAnimated: false, mimeType: "image/png", fileSize: 3 },
} as OverlayAsset);
const OLD = image("picture", "data:image/png;base64,QUFB");
const NEW = image("picture", "data:image/png;base64,QkJC");
const figure = (props: Partial<OverlayGraph3DShape["props"]> = {}, id = "figure"): OverlayGraph3DShape => ({
  id, type: "graph3dShape", x: 0, y: 0,
  props: { w: 160, h: 120, spec, previewAssetId: "picture", previewSourceHash: getGraph3DPreviewSourceHash(spec), ...props },
});
const changed = figure({ spec: changedSpec });
/** An image the author put on the page, which shows the same data as the picture of the figure. */
const photo: OverlayShape = { id: "photo", type: "image", x: 200, y: 0, props: { w: 160, h: 120, assetId: "picture" } };

type Region = "body" | "header" | "footer";
function withLayer(shapes: OverlayShape[], region: Region = "body", title = "", assets: OverlayAsset[] = [OLD, image("unrelated", "data:image/png;base64,Q0ND")]): SigmaDocument {
  const document = createBlankDocument(title);
  const overlay = { overlaySnapshot: { version: 1 as const, shapes, assets: Object.fromEntries(assets.map((asset) => [asset.id, asset])) } };
  return {
    ...document,
    pageLayout: {
      ...document.pageLayout!,
      ...(region === "body" ? { overlay } : { [region]: { ...document.pageLayout![region], overlay } }),
    },
  } as SigmaDocument;
}
function readLayer(document: SigmaDocument, region: Region = "body") {
  const overlay = region === "body" ? document.pageLayout!.overlay : document.pageLayout![region]!.overlay;
  const { shapes, assets } = overlay!.overlaySnapshot!;
  const { props } = shapes[0] as OverlayGraph3DShape;
  return { props, src: assets[props.previewAssetId ?? ""]?.props.src, assetIds: Object.keys(assets), photoSrc: assets.picture?.props.src };
}

describe("storing the picture of a figure the canvas has left", () => {
  it.each(["body", "header", "footer"] as const)("finds the figure in the %s", (region) => {
    const { props, src, assetIds } = readLayer(storeGraph3DPicture(withLayer([changed], region), changed, NEW), region);
    expect(src).toBe(NEW.props.src);
    expect(props.previewSourceHash).toBe(getGraph3DPreviewSourceHash(changedSpec));
    expect(assetIds.sort()).toEqual(["picture", "unrelated"]);
  });

  it("gives a figure without a picture its first one, under the id it was drawn for", () => {
    const bare = figure({ previewAssetId: undefined, previewSourceHash: undefined });
    const { props, src } = readLayer(storeGraph3DPicture(withLayer([bare]), bare, image("first", "data:image/png;base64,RERE")));
    expect([props.previewAssetId, src]).toEqual(["first", "data:image/png;base64,RERE"]);
  });

  it("changes nothing when the figure is no longer as it was drawn, or is gone", () => {
    for (const shapes of [[], [figure()], [figure({ spec: changedSpec, w: 258 })], [figure({ spec: changedSpec }, "another")]]) {
      const document = withLayer(shapes);
      expect(storeGraph3DPicture(document, changed, NEW)).toBe(document);
      expect(storeGraph3DPicture(document, changed, null)).toBe(document);
    }
    // Moving it is no change of the figure.
    expect(storeGraph3DPicture(withLayer([{ ...changed, x: 50 }]), changed, NEW).pageLayout!.overlay!.overlaySnapshot!.shapes[0]!.x).toBe(50);
  });

  it("drops an outdated picture and its image, and no other", () => {
    const { props, assetIds } = readLayer(storeGraph3DPicture(withLayer([changed]), changed, null));
    expect(props).toEqual({ w: 160, h: 120, spec: changedSpec });
    expect(assetIds).toEqual(["unrelated"]);
    const reshaped = figure({ w: 258 });
    expect(readLayer(storeGraph3DPicture(withLayer([reshaped]), reshaped, null)).src).toBeUndefined();
    const current = withLayer([figure()]);
    expect(storeGraph3DPicture(current, figure(), null)).toBe(current);
  });

  it.each(["body", "header", "footer"] as const)("keeps the data of a picture that an image in the %s shows as well", (region) => {
    const document = withLayer([changed, photo], region);
    const dropped = readLayer(storeGraph3DPicture(document, changed, null), region);
    expect([dropped.src, dropped.photoSrc]).toEqual([undefined, OLD.props.src]);
    const replaced = readLayer(storeGraph3DPicture(document, changed, NEW), region);
    expect([replaced.src, replaced.photoSrc]).toEqual([NEW.props.src, OLD.props.src]);
    expect(replaced.assetIds).toHaveLength(3);
  });
});

describe("a picture that comes after its change", () => {
  const before = withLayer([figure()], "body", "before");
  const left = withLayer([changed], "body", "left");
  const typed = withLayer([changed], "body", "typed");

  /** The figure was changed, then the title was typed, then the picture came. */
  function historyWithPicture(picture: OverlayAsset | null) {
    const history = new DocumentHistoryController<SigmaDocument, null>(10);
    history.record({ document: before, selection: null });
    history.record({ document: left, selection: null });
    const now = storeGraph3DPicture(typed, changed, picture);
    history.amend(followGraph3DPictures(typed, now)!);
    return { history, now };
  }

  it.each([["taken", NEW, NEW.props.src], ["dropped", null, undefined]])("is %s in the states between, but not in the one before the change", (_, picture, src) => {
    const { history, now } = historyWithPicture(picture);
    const undoTyping = history.undo({ document: now, selection: null })!.document;
    expect([undoTyping.metadata.title, readLayer(undoTyping).src]).toEqual(["left", src]);
    const undoChange = history.undo({ document: undoTyping, selection: null })!.document;
    expect(undoChange).toBe(before);
    const redoChange = history.redo({ document: undoChange, selection: null })!.document;
    expect([redoChange.metadata.title, readLayer(redoChange).src]).toEqual(["left", src]);
    expect(history.redo({ document: redoChange, selection: null })!.document).toBe(now);
  });

  it.each([["taken", NEW, NEW.props.src], ["dropped", null, undefined]])("keeps the image that had the same data in the states between when it is %s", (_, picture, src) => {
    // The image was deleted after the figure was changed, so the data is free now but not then.
    const withPhoto = withLayer([changed, photo]);
    const undone = followGraph3DPictures(typed, storeGraph3DPicture(typed, changed, picture))!(withPhoto);
    expect([readLayer(undone).src, readLayer(undone).photoSrc]).toEqual([src, OLD.props.src]);
  });

  it("is none of a change of the figure itself, nor of a figure with another picture", () => {
    expect(followGraph3DPictures(before, left)).toBeNull();
    expect(followGraph3DPictures(left, typed)).toBeNull();
    expect(followGraph3DPictures(before, withLayer([figure({ w: 258 })], "body", "", [NEW]))).toBeNull();

    const follow = followGraph3DPictures(typed, storeGraph3DPicture(typed, changed, NEW))!;
    const earlier = withLayer([changed], "body", "", [image("picture", "data:image/png;base64,RUVF")]);
    expect(follow(earlier)).toBe(earlier);
    expect(follow(before)).toBe(before);
  });
});

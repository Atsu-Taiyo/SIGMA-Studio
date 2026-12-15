import { describe, expect, it } from "vitest";

import { DocumentHistoryController, type OverlayAsset, type OverlayGraph3DShape, type OverlayShape, type SigmaDocument } from "@/features/document";
import type { CollaborationBridge } from "@/features/collaboration/model/bridge";
import { toBase64 } from "@/features/collaboration/model/protocol";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { RendererDocumentSession } from "@/features/collaboration/renderer/session";
import { createGraph3DSpecPreset, getGraph3DPreviewSourceHash } from "@/features/drawing";
import { createBlankDocument } from "@/lib/blank-document";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";

import { createGraph3DPictureAsset } from "../overlay-canvas/graph3d-picture";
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
const unrelated: OverlayShape = { id: "unrelated", type: "image", x: 400, y: 0, props: { w: 160, h: 120, assetId: "unrelated" } };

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
    const { props, src, assetIds } = readLayer(storeGraph3DPicture(withLayer([changed, unrelated], region), changed, NEW), region);
    expect(src).toBe(NEW.props.src);
    expect(props.previewSourceHash).toBe(getGraph3DPreviewSourceHash(changedSpec));
    expect(assetIds).toEqual(["unrelated", props.previewAssetId]);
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
    const { props, assetIds } = readLayer(storeGraph3DPicture(withLayer([changed, unrelated]), changed, null));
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
    expect(replaced.assetIds).toHaveLength(2);
  });
});

it.each([["a", "b"], ["b", "a"]] as const)("a shared document gives two figures their old picture back when that of %s came first", (...order) => {
  // A part has an id of its own in the whole document.
  const specOf = (id: string, grid: boolean) => (
    JSON.parse(JSON.stringify({ ...spec, view: { ...spec.view, showGrid: grid } }).replaceAll('"id":"', `"id":"${id}_`)) as typeof spec
  );
  const source = withLayer([figure({ spec: specOf("a", true) }, "a"), figure({ spec: specOf("b", true) }, "b")], "body", "", [image("picture", "sigma-doc-storage://old")]);
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(source)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: source.docId, localFileId: "file" }, state: toBase64(shared.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update: async () => {}, presence: async () => {} } as unknown as CollaborationBridge,
  );
  const readFigures = () => session.project().pageLayout!.overlay!.overlaySnapshot!.shapes as OverlayGraph3DShape[];
  const read = () => {
    const { assets } = session.project().pageLayout!.overlay!.overlaySnapshot!;
    return readFigures().map(({ props }) => `${props.spec.view.showGrid ? "before" : "after"} ${assets[props.previewAssetId!]?.props.src.replace("sigma-doc-storage://", "")}`);
  };
  try {
    for (const id of ["b", "a"]) {
      const before = session.project();
      const { overlaySnapshot } = before.pageLayout!.overlay!;
      const shapes = overlaySnapshot!.shapes.map((shape) => shape.id === id ? { ...shape, props: { ...shape.props, spec: specOf(id, false) } } as OverlayShape : shape);
      session.change(before, { ...before, pageLayout: { ...before.pageLayout!, overlay: { overlaySnapshot: { ...overlaySnapshot!, shapes } } } });
      // As when the next change comes long after this one.
      session["undo"].stopCapturing();
    }
    for (const id of order) {
      const before = session.project();
      const left = readFigures().find((shape) => shape.id === id)!;
      const next = storeGraph3DPicture(before, left, createGraph3DPictureAsset(`sigma-doc-storage://new-${id}`, { width: 480, height: 360, animated: false, complete: true }, createTranslator("ja", "shape")));
      session.change(before, next, { derived: followGraph3DPictures(before, next) !== null });
    }
    expect(read()).toEqual(["after new-a", "after new-b"]);
    for (let round = 0; round < 2; round += 1) {
      for (const [direction, expected] of [
        ["undo", ["before old", "after new-b"]], ["undo", ["before old", "before old"]],
        ["redo", ["before old", "after new-b"]], ["redo", ["after new-a", "after new-b"]],
      ] as const) {
        session.restore(direction);
        expect(read(), direction).toEqual(expected);
      }
    }
  } finally {
    session.destroy();
    shared.destroy();
  }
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

  it("leaves the old one that two figures had to each of them, whichever picture comes first", () => {
    const [a, b, changedA, changedB] = [figure({}, "a"), figure({}, "b"), figure({ spec: changedSpec }, "a"), figure({ spec: changedSpec }, "b")];
    const pictures = { a: image("new", "data:image/png;base64,QUFhYQ=="), b: image("new", "data:image/png;base64,QmJiYg==") };
    const read = (document: SigmaDocument) => {
      const { shapes, assets } = document.pageLayout!.overlay!.overlaySnapshot!;
      return (shapes as OverlayGraph3DShape[]).map(({ props }) => [props.spec === changedSpec, assets[props.previewAssetId!]!.props.src]);
    };
    const [old, newA, newB] = [[false, OLD.props.src], [true, pictures.a.props.src], [true, pictures.b.props.src]];
    for (const order of [["a", "b"], ["b", "a"]] as const) {
      const history = new DocumentHistoryController<SigmaDocument, null>(10);
      history.record({ document: withLayer([a, b], "body", "", [OLD]), selection: null });
      history.record({ document: withLayer([a, changedB], "body", "", [OLD]), selection: null });
      let now = withLayer([changedA, changedB], "body", "", [OLD]);
      for (const id of order) {
        const next = storeGraph3DPicture(now, id === "a" ? changedA : changedB, pictures[id]);
        history.amend(followGraph3DPictures(now, next)!);
        now = next;
      }
      const last = now;
      expect(read(last)).toEqual([newA, newB]);
      expect(Object.keys(last.pageLayout!.overlay!.overlaySnapshot!.assets)).not.toContain(OLD.id);
      for (let round = 0; round < 2; round += 1) {
        for (const [direction, expected] of [["undo", [old, newB]], ["undo", [old, old]], ["redo", [old, newB]], ["redo", [newA, newB]]] as const) {
          now = history[direction]({ document: now, selection: null })!.document;
          expect(read(now)).toEqual(expected);
        }
        expect(now).toBe(last);
      }
    }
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

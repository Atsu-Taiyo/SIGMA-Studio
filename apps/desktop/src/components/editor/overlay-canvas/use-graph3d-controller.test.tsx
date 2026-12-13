// @vitest-environment happy-dom

import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SELECT_OVERLAY_GRAPH3D_EVENT,
  type SelectedOverlayGraph3D,
} from "@/components/editor/Graph3DSettingsPanel";
import { GRAPH3D_ANIMATION_PREVIEW_EVENT } from "@/components/editor/graph3d-animation-preview";
import type { Graph3DSpec, OverlayAsset, OverlayGraph3DShape, OverlayShape } from "@/features/document";
import { getGraph3DPreviewSourceHash } from "@/features/drawing";

import type { Translate } from "@/lib/i18n";

import { requestGraph3DPictures, type Graph3DPictureRequests } from "./graph3d-picture";
import { useOverlayGraph3DController } from "./use-graph3d-controller";

const cleanups: Array<() => void | Promise<void>> = [];
const tShape = ((key: string) => `${key}.png`) as unknown as Translate<"shape">;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function graph(overrides: Partial<OverlayGraph3DShape> = {}): OverlayGraph3DShape {
  return {
    id: "graph",
    type: "graph3dShape",
    x: 40,
    y: 60,
    rotation: 0,
    props: {
      w: 240,
      h: 200,
      spec: {
        version: 1,
        parameters: [],
        objects: [
          { id: "cube", kind: "primitive", primitive: "box", center: { x: "0", y: "0", z: "0" }, size: { x: "2", y: "2", z: "2" } },
          { id: "sphere", kind: "primitive", primitive: "sphere", center: { x: "1", y: "1", z: "1" }, size: { x: "2", y: "2", z: "2" } },
        ],
        cuts: [],
        regions: [],
        annotations: [],
        camera: { projection: "perspective", position: { x: 4, y: 3, z: 5 }, target: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 } },
        view: { coordinateSystem: "zUp", showAxes: true, showGrid: true, backgroundColor: "#ffffff" },
      },
    },
    ...overrides,
  };
}

function listen<T>(name: string): T[] {
  const details: T[] = [];
  const listener = (event: Event) => details.push((event as CustomEvent<T>).detail);
  window.addEventListener(name, listener);
  cleanups.push(() => window.removeEventListener(name, listener));
  return details;
}

async function mount(source: OverlayGraph3DShape, options: {
  width?: number; height?: number; assets?: Record<string, OverlayAsset>; pictureRequests?: Graph3DPictureRequests;
} = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let mounted = true;
  const unmount = async () => {
    if (!mounted) return;
    mounted = false;
    await act(async () => root.unmount());
    container.remove();
  };
  cleanups.push(unmount);
  const initialShapes = [source];
  const initialAssets = options.assets ?? {};
  const shapesRef = { current: initialShapes as OverlayShape[] };
  const assetsRef = { current: initialAssets };
  const explicitlySavedShapeStatesRef = { current: new WeakSet<OverlayShape[]>() };
  const canvasWidthRef = { current: options.width ?? 800 };
  const canvasHeightRef = { current: options.height ?? 1000 };
  const pictureRequests: Graph3DPictureRequests = options.pictureRequests ?? new Map();
  const overlayBaseRef = { current: { version: 1 as const, shapes: initialShapes as OverlayShape[], assets: initialAssets } };
  /** As the canvas writes: at once here, and as no edit when it only takes something in. */
  const takeIn = () => { overlayBaseRef.current = { version: 1, shapes: shapesRef.current, assets: assetsRef.current }; };
  const unsaved = { current: false };
  const hasUnsavedOverlayChange = () => unsaved.current;
  const extensionsRef = { current: undefined };
  const queueOverlaySave = vi.fn(() => {
    shapesRef.current = requestGraph3DPictures(overlayBaseRef.current, shapesRef.current, assetsRef.current, pictureRequests);
    takeIn();
  });
  const transitionMode = vi.fn();
  let rendered: {
    controller: ReturnType<typeof useOverlayGraph3DController>;
    shapes: OverlayShape[];
    assets: Record<string, OverlayAsset>;
    selectedIds: string[];
    select: (ids: string[]) => void;
    edit: (id: string | null) => void;
    replaceShapes: (shapes: OverlayShape[]) => void;
  };
  function Harness() {
    const [shapes, setShapes] = useState<OverlayShape[]>(initialShapes);
    const [assets, setAssets] = useState(initialAssets);
    const [selectedIds, setSelectedShapeIds] = useState([source.id]);
    const [editingShapeId, edit] = useState<string | null>(null);
    const controller = useOverlayGraph3DController({
      shapes, selectedIds, editingShapeId, pictureRequests, overlayBaseRef, shapesRef, assetsRef, setShapes, setAssets,
      explicitlySavedShapeStatesRef, canvasWidthRef, canvasHeightRef, imageInsertGap: 16, extensionsRef,
      queueOverlaySave, commitOverlayChangeNow: queueOverlaySave, hasUnsavedOverlayChange, setSelectedShapeIds, transitionMode, tShape,
    });
    rendered = {
      controller, shapes, assets, selectedIds, select: setSelectedShapeIds, edit,
      replaceShapes: (next) => { shapesRef.current = next; setShapes(next); },
    };
    return null;
  }
  await act(async () => root.render(<Harness />));
  return {
    read: () => rendered,
    currentGraph: () => shapesRef.current.find((shape): shape is OverlayGraph3DShape => shape.id === source.id && shape.type === "graph3dShape")!,
    shapesRef, assetsRef, pictureRequests, unsaved, takeIn, explicitlySavedShapeStatesRef, queueOverlaySave, transitionMode, unmount,
  };
}

function selected(details: Array<SelectedOverlayGraph3D | null>): SelectedOverlayGraph3D {
  const detail = details.at(-1);
  expect(detail).not.toBeNull();
  return detail!;
}

describe("Graph3D canvas controller", () => {
  it("updates the current spec through stable renderer callbacks and preserves other objects and geometry", async () => {
    const details = listen<SelectedOverlayGraph3D | null>(SELECT_OVERLAY_GRAPH3D_EVENT);
    const source = graph({ anchor: { type: "block", blockId: "paragraph", dx: 12, dy: 20 } });
    const harness = await mount(source);
    const originalCallbacks = harness.read().controller;
    const nextSpec: Graph3DSpec = { ...source.props.spec, view: { ...source.props.spec.view, showGrid: false } };
    await act(async () => selected(details).onSpecChange(nextSpec, { save: false }));
    expect(harness.queueOverlaySave).not.toHaveBeenCalled();
    expect(harness.currentGraph()).toEqual({ ...source, props: { ...source.props, spec: nextSpec } });

    const camera = { ...nextSpec.camera, zoom: 2 };
    await act(async () => originalCallbacks.handleGraph3DCameraChange(source.id, camera));
    const rotation = { x: "10", y: "20", z: "30" };
    await act(async () => originalCallbacks.handleGraph3DObjectRotationChange(source.id, "cube", rotation));
    const translation = { x: "1", y: "2", z: "3" };
    await act(async () => originalCallbacks.handleGraph3DObjectTransformChange(source.id, "cube", { translation }));

    const current = harness.currentGraph();
    expect(current.props.spec.camera).toEqual(camera);
    expect(current.props.spec.view.showGrid).toBe(false);
    expect(current.props.spec.objects[0]).toMatchObject({ rotation, translation });
    expect(current.props.spec.objects[1]).toBe(source.props.spec.objects[1]);
    expect({ ...current, props: source.props }).toEqual(source);
    expect(harness.queueOverlaySave.mock.calls).toEqual([[], [], []]);
    for (const key of Object.keys(originalCallbacks) as Array<keyof typeof originalCallbacks>) {
      expect(harness.read().controller[key]).toBe(originalCallbacks[key]);
    }
  });

  it("rejects a late bitmap after the spec changes, then saves the matching preview as a coalesced edit", async () => {
    const details = listen<SelectedOverlayGraph3D | null>(SELECT_OVERLAY_GRAPH3D_EVENT);
    const source = graph();
    const harness = await mount(source);
    const oldHash = getGraph3DPreviewSourceHash(source.props.spec);
    const nextSpec = { ...source.props.spec, camera: { ...source.props.spec.camera, zoom: 3 } };
    await act(async () => selected(details).onSpecChange(nextSpec, { save: false }));
    const before = harness.read();
    const previewReady = before.controller.handleGraph3DPreviewReady;
    await act(async () => previewReady(source.id, "data:image/png;base64,AAAA", { width: 719.7, height: 600.2 }, oldHash, { animated: true, complete: true }));
    expect(harness.read().shapes).toBe(before.shapes);
    expect(harness.read().assets).toBe(before.assets);
    expect(harness.queueOverlaySave).not.toHaveBeenCalled();

    const hash = getGraph3DPreviewSourceHash(nextSpec);
    await act(async () => previewReady(source.id, "data:image/png;base64,AAAA", { width: 719.7, height: 600.2 }, hash, { animated: true, complete: true }));
    const current = harness.currentGraph();
    const asset = harness.assetsRef.current[current.props.previewAssetId!];
    expect(current.props).toMatchObject({ w: 240, h: 200, spec: nextSpec, previewSourceHash: hash });
    expect(asset).toEqual({
      id: current.props.previewAssetId, type: "image",
      props: { w: 720, h: 600, name: "graph3d.animationFileName.png", isAnimated: true, mimeType: "image/png", src: "data:image/png;base64,AAAA", fileSize: 3 },
    });
    expect(harness.explicitlySavedShapeStatesRef.current.has(harness.read().shapes)).toBe(true);
    expect(harness.queueOverlaySave.mock.calls).toEqual([[{ history: "coalesce" }]]);
    const saved = JSON.parse(JSON.stringify({ shapes: harness.read().shapes, assets: harness.read().assets }));
    expect(saved.assets[saved.shapes[0].props.previewAssetId]).toEqual(asset);
    await act(async () => previewReady(source.id, asset.props.src, { width: 720, height: 600 }, hash, { animated: true, complete: true }));
    expect(harness.queueOverlaySave).toHaveBeenCalledTimes(1);
  });

  it("takes the place of a picture that shows nothing without changing its shape's document dimensions", async () => {
    const source = graph();
    source.props.previewAssetId = "speck";
    const harness = await mount(source);
    await act(async () => harness.read().controller.handleGraph3DPreviewReady(
      source.id, "data:image/png;base64,AA", { width: 0.4, height: 0 }, getGraph3DPreviewSourceHash(source.props.spec), { animated: false, complete: true },
    ));
    const [asset, ...others] = Object.values(harness.read().assets);
    expect([asset.id, others]).toEqual([harness.currentGraph().props.previewAssetId, []]);
    expect(asset.props).toMatchObject({ w: 1, h: 1, name: "graph3d.previewFileName.png", isAnimated: false });
    expect(harness.currentGraph().props).toMatchObject({ w: 240, h: 200 });
  });

  describe("a figure that has a picture", () => {
    const STORED = "data:image/png;base64,QUFB";
    const DRAWN = "data:image/png;base64,QkJC";
    const CURRENT = getGraph3DPreviewSourceHash(graph().props.spec);
    const pictured = (previewSourceHash?: string) => {
      const source = graph();
      source.props = { ...source.props, previewAssetId: "picture", ...(previewSourceHash === undefined ? {} : { previewSourceHash }) };
      return source;
    };
    const picture: OverlayAsset = {
      id: "picture", type: "image",
      props: { w: 480, h: 400, name: "図", src: STORED, isAnimated: false, mimeType: "image/png", fileSize: 3 },
    };
    const mountPictured = (source: OverlayGraph3DShape, pictureRequests?: Graph3DPictureRequests) => mount(source, { assets: { picture }, pictureRequests });
    type Harness = Awaited<ReturnType<typeof mount>>;
    const isWanted = (harness: Harness) => harness.read().controller.isGraph3DPictureWanted("graph");
    const deliver = (harness: Harness, { complete = true, animated = false, width = 720 } = {}) => act(async () => (
      harness.read().controller.handleGraph3DPreviewReady(
        "graph", DRAWN, { width, height: 600 }, getGraph3DPreviewSourceHash(harness.currentGraph().props.spec), { animated, complete },
      )
    ));
    const storedSrc = (harness: Harness) => harness.assetsRef.current[harness.currentGraph().props.previewAssetId!]!.props.src;
    /** What an undo, a redo or someone else hands the canvas. */
    const receive = (harness: Harness, source: OverlayGraph3DShape, asset = picture) => act(async () => {
      harness.assetsRef.current = { picture: asset };
      harness.read().replaceShapes([source]);
      harness.takeIn();
    });
    const showGrid = async (harness: Harness, details: Array<SelectedOverlayGraph3D | null>, value: boolean) => {
      const { spec } = harness.currentGraph().props;
      await act(async () => selected(details).onSpecChange({ ...spec, view: { ...spec.view, showGrid: value } }));
    };

    it.each([
      ["that does not say which figure it shows", undefined],
      ["of an earlier figure", "older"],
      ["that is up to date", CURRENT],
    ])("keeps the picture %s when it is only selected", async (_, hash) => {
      const harness = await mountPictured(pictured(hash));
      const before = harness.read();
      expect(isWanted(harness)).toBe(false);
      await deliver(harness);
      await deliver(harness, { animated: true });
      expect(harness.read().shapes).toBe(before.shapes);
      expect(harness.read().assets).toBe(before.assets);
      expect(harness.queueOverlaySave).not.toHaveBeenCalled();
    });

    it("folds the picture of a change into that change, and takes none once it is undone", async () => {
      const details = listen<SelectedOverlayGraph3D | null>(SELECT_OVERLAY_GRAPH3D_EVENT);
      for (const hash of [undefined, "older", CURRENT]) {
        const source = pictured(hash);
        const harness = await mountPictured(source);
        await showGrid(harness, details, false);
        expect(isWanted(harness)).toBe(true);
        await deliver(harness);
        expect(storedSrc(harness)).toBe(DRAWN);
        expect(harness.queueOverlaySave.mock.calls).toEqual([[], [{ history: "coalesce" }]]);
        expect(harness.pictureRequests.size).toBe(0);

        await receive(harness, source);
        await deliver(harness);
        expect(storedSrc(harness)).toBe(STORED);
        expect(harness.currentGraph()).toEqual(source);
        expect(harness.queueOverlaySave).toHaveBeenCalledTimes(2);
        await harness.unmount();
      }
    });

    it("is not written together with another edit of the canvas, but once that one is", async () => {
      vi.useFakeTimers();
      cleanups.push(() => { vi.useRealTimers(); });
      const details = listen<SelectedOverlayGraph3D | null>(SELECT_OVERLAY_GRAPH3D_EVENT);
      const harness = await mountPictured(pictured(CURRENT));
      await showGrid(harness, details, false);
      harness.unsaved.current = true;
      await deliver(harness);
      await act(async () => vi.advanceTimersByTime(1_000));
      expect(storedSrc(harness)).toBe(STORED);
      expect(harness.queueOverlaySave.mock.calls).toEqual([[]]);

      harness.unsaved.current = false;
      await act(async () => vi.advanceTimersByTime(1_000));
      expect(storedSrc(harness)).toBe(DRAWN);
      expect(harness.queueOverlaySave.mock.calls).toEqual([[], [{ history: "coalesce" }]]);
    });

    it("takes the picture of a change that was undone before there was one only when it is redone", async () => {
      const details = listen<SelectedOverlayGraph3D | null>(SELECT_OVERLAY_GRAPH3D_EVENT);
      const source = pictured("older");
      const harness = await mountPictured(source);
      await showGrid(harness, details, false);
      const changed = harness.currentGraph();
      await receive(harness, source);
      await deliver(harness);
      expect(storedSrc(harness)).toBe(STORED);

      await receive(harness, changed);
      await deliver(harness);
      expect(storedSrc(harness)).toBe(DRAWN);
    });

    // An undo is remembered nowhere, so neither another document with the same figure nor the figure's way back is taken for one.
    it("takes the picture of a figure typed back to what an undo had brought back", async () => {
      const details = listen<SelectedOverlayGraph3D | null>(SELECT_OVERLAY_GRAPH3D_EVENT);
      const source = pictured("older");
      const harness = await mountPictured(source);
      await showGrid(harness, details, false);
      await deliver(harness);
      await receive(harness, source);

      await showGrid(harness, details, false);
      await deliver(harness, { complete: false });
      expect(storedSrc(harness)).toBe(STORED);
      await showGrid(harness, details, true);
      await deliver(harness);
      expect(storedSrc(harness)).toBe(DRAWN);
      expect(harness.currentGraph().props.previewSourceHash).toBe(CURRENT);
    });

    it("fits the picture to a resized figure within the resize, every time it is resized", async () => {
      const source = pictured(CURRENT);
      const harness = await mountPictured(source);
      const resized = { ...source, props: { ...source.props, w: 360 } };
      for (const round of [1, 2]) {
        await act(async () => harness.read().replaceShapes([resized]));
        // One taken on the way to that box is not of it.
        await deliver(harness, { width: 800 });
        expect(storedSrc(harness)).toBe(STORED);
        await deliver(harness, { width: 1080 });
        expect(storedSrc(harness)).toBe(DRAWN);
        expect(harness.queueOverlaySave.mock.calls).toEqual(Array.from({ length: round }, () => [{ history: "coalesce" }]));
        await receive(harness, source);
      }
    });

    it("keeps the earlier picture, as an earlier one, when a change leaves a part that cannot be drawn", async () => {
      const details = listen<SelectedOverlayGraph3D | null>(SELECT_OVERLAY_GRAPH3D_EVENT);
      const harness = await mountPictured(pictured());
      await showGrid(harness, details, false);
      await deliver(harness, { complete: false });
      expect(storedSrc(harness)).toBe(STORED);
      expect(harness.currentGraph().props.previewSourceHash).not.toBe(getGraph3DPreviewSourceHash(harness.currentGraph().props.spec));
      // Nor is it drawn over and over.
      expect(isWanted(harness)).toBe(false);
    });

    it("leaves the picture of a change to whoever draws the figure next when the canvas is gone first", async () => {
      const details = listen<SelectedOverlayGraph3D | null>(SELECT_OVERLAY_GRAPH3D_EVENT);
      const first = await mountPictured(pictured());
      await showGrid(first, details, false);
      const left = first.currentGraph();
      await first.unmount();
      await deliver(first);
      expect(storedSrc(first)).toBe(STORED);

      const second = await mountPictured(left, first.pictureRequests);
      await deliver(second);
      expect(storedSrc(second)).toBe(DRAWN);
    });

    it("gives a figure that moves a picture that does, once it is opened for editing", async () => {
      const source = pictured();
      source.props.spec = { ...source.props.spec, parameters: [{ id: "t", name: "t", value: 0, min: 0, max: 1, animation: { durationMs: 1_000, loop: "repeat", playOnPage: true } }] };
      source.props.previewSourceHash = getGraph3DPreviewSourceHash(source.props.spec);
      const harness = await mountPictured(source);
      expect(isWanted(harness)).toBe(false);
      await act(async () => harness.read().edit("graph"));
      expect(isWanted(harness)).toBe(true);
      await deliver(harness, { animated: true });
      expect(storedSrc(harness)).toBe(DRAWN);
      expect(isWanted(harness)).toBe(false);
    });
  });

  it("saves whatever could be drawn of a figure without a picture, as no step of its own", async () => {
    const harness = await mount(graph());
    await act(async () => harness.read().controller.handleGraph3DPreviewReady(
      "graph", "data:image/png;base64,AAAA", { width: 720, height: 600 },
      getGraph3DPreviewSourceHash(harness.currentGraph().props.spec), { animated: false, complete: false },
    ));
    expect(Object.keys(harness.read().assets)).toEqual([harness.currentGraph().props.previewAssetId]);
    expect(harness.queueOverlaySave.mock.calls).toEqual([[{ history: "coalesce" }]]);
  });

  it.each([
    { name: "beside", width: 800, x: 296, y: 60, dx: 268, dy: 20, lineDy: 7 },
    { name: "below with horizontal clamp", width: 300, x: 0, y: 276, dx: -28, dy: 236, lineDy: 223 },
  ])("inserts a derived image $name with matching block and line offsets", async ({ width, x, y, dx, dy, lineDy }) => {
    const details = listen<SelectedOverlayGraph3D | null>(SELECT_OVERLAY_GRAPH3D_EVENT);
    const source = graph({ anchor: { type: "block", blockId: "paragraph", dx: 12, dy: 20, line: { index: 2, dy: 7 } } });
    const harness = await mount(source, { width, height: 100 });
    await act(async () => selected(details).onInsertImage({ dataUrl: "data:image/svg+xml,svg", width: 300, height: 80, name: "section.svg" }));
    const inserted = harness.read().shapes.find((shape) => shape.id !== source.id)!;
    expect(inserted).toMatchObject({ type: "image", x, y, rotation: 0, props: { w: 300, h: 80 }, anchor: { type: "block", blockId: "paragraph", dx, dy, line: { index: 2, dy: lineDy } } });
    if (inserted.type !== "image") throw new Error("Expected inserted image");
    expect(harness.read().assets[inserted.props.assetId].props).toEqual({ w: 300, h: 80, name: "section.svg", isAnimated: false, mimeType: "image/svg+xml", src: "data:image/svg+xml,svg", fileSize: 22 });
    expect(harness.read().selectedIds).toEqual([inserted.id]);
    expect(harness.transitionMode.mock.calls).toEqual([[{ type: "select" }]]);
    expect(harness.queueOverlaySave.mock.calls).toEqual([[]]);
    expect(details.at(-1)).toBeNull();
  });

  it("preserves an omitted horizontal block offset and clamps unanchored derived specs to the page", async () => {
    const details = listen<SelectedOverlayGraph3D | null>(SELECT_OVERLAY_GRAPH3D_EVENT);
    const source = graph({ anchor: { type: "block", blockId: "paragraph", dy: 20 } });
    const harness = await mount(source, { width: 300, height: 300 });
    const spec = { ...source.props.spec, objects: [] };
    await act(async () => selected(details).onInsertSpec(spec));
    const inserted = harness.read().shapes.find((shape) => shape.id !== source.id)!;
    expect(inserted).toMatchObject({ type: "graph3dShape", x: 40, y: 276, props: { w: 240, h: 200, spec }, anchor: { type: "block", blockId: "paragraph", dy: 236 } });
    expect(inserted.anchor).not.toHaveProperty("dx");
    expect(selected(details).shapeId).toBe(inserted.id);

    await act(async () => harness.read().replaceShapes([graph()]));
    await act(async () => harness.read().select([source.id]));
    await act(async () => selected(details).onInsertSpec(spec));
    const unanchored = harness.read().shapes.find((shape) => shape.id !== source.id)!;
    expect(unanchored).toMatchObject({ x: 40, y: 100, props: { w: 240, h: 200, spec } });
    expect(unanchored).not.toHaveProperty("anchor");
  });

  it("publishes settings and animation events, clears selection and unmount state, and ignores deleted sources", async () => {
    const details = listen<SelectedOverlayGraph3D | null>(SELECT_OVERLAY_GRAPH3D_EVENT);
    const previews = listen(GRAPH3D_ANIMATION_PREVIEW_EVENT);
    const source = graph();
    const harness = await mount(source);
    const detail = selected(details);
    expect(detail).toMatchObject({ shapeId: source.id, spec: source.props.spec, size: { width: 240, height: 200 } });
    detail.onAnimationPreview({ t: 0.5 }, true);
    expect(previews).toEqual([{ shapeId: source.id, overrides: { t: 0.5 }, playing: true }]);
    await act(async () => detail.onClose());
    expect(harness.read().selectedIds).toEqual([]);
    expect(details.at(-1)).toBeNull();
    await act(async () => harness.read().select([source.id, "another-shape"]));
    expect(details.at(-1)).toBeNull();
    await act(async () => harness.read().select([source.id]));
    expect(selected(details).shapeId).toBe(source.id);
    await act(async () => harness.read().replaceShapes([]));
    const callbacks = harness.read().controller;
    await act(async () => {
      callbacks.handleGraph3DCameraChange(source.id, source.props.spec.camera);
      callbacks.handleGraph3DObjectRotationChange(source.id, "cube", { x: "0", y: "0", z: "0" });
      callbacks.handleGraph3DObjectTransformChange(source.id, "cube", { scale: { x: "2", y: "2", z: "2" } });
      callbacks.handleGraph3DPreviewReady(source.id, "data:image/png;base64,AAAA", { width: 100, height: 100 }, getGraph3DPreviewSourceHash(source.props.spec), { animated: false, complete: true });
      detail.onInsertSpec(source.props.spec);
      detail.onInsertImage({ dataUrl: "svg", width: 100, height: 100, name: "part.svg" });
    });
    expect(harness.read().shapes).toEqual([]);
    expect(harness.read().assets).toEqual({});
    expect(harness.queueOverlaySave).not.toHaveBeenCalled();
    const count = details.length;
    await harness.unmount();
    expect(details.slice(count)).toEqual([null]);
  });
});

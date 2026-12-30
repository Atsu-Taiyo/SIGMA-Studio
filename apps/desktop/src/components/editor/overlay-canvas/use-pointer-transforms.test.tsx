// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { createOverlaySnapGeometry, getCroppedImageLayout, getShapeRotationPivot, shapePointTransform } from "@/features/drawing";
import { getRenderableShapes, getUnlockedTransformShapes, groupOverlayShapes } from "./grouping";
import { createInitialOverlayInteractionMode, overlayInteractionModeReducer, resolveMovePointerUp, type OverlayInteractionAction } from "./interaction-mode";
import type { OverlayAsset, OverlayShape } from "./types";
import { useOverlayPointerTransforms } from "./use-pointer-transforms";

const rect = (id: string, x: number, y: number): OverlayShape => ({
  id, type: "geo", x, y,
  props: { w: 60, h: 40, geo: "rectangle", fill: "solid", color: "black", labelColor: "black", dash: "solid", size: "m" },
});

describe("selection click and move preview", () => {
  it.each(["shape", "group", "member"].flatMap(scope => [1, 8].map(zoom => ({ scope, zoom }))))("keeps a $scope still during click jitter at zoom $zoom", async ({ scope, zoom }) => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const members = [rect("a", 100, 100), rect("b", 230, 200)];
    const shapes = scope === "shape" ? members : groupOverlayShapes(members, ["a", "b"], () => "group").shapes;
    shapes.push(rect("nearby", 106, 300));
    const before = structuredClone(shapes);
    const shapesRef = { current: shapes };
    const modeRef = { current: createInitialOverlayInteractionMode() };
    const transitionMode = (action: OverlayInteractionAction) => {
      modeRef.current = overlayInteractionModeReducer(modeRef.current, action);
    };
    const createSnapGeometry = vi.fn((excludedShapeIds?: Iterable<string>) => createOverlaySnapGeometry(getRenderableShapes(shapesRef.current), { excludedShapeIds }));
    const setShapes = vi.fn();
    const clearSnapGuides = vi.fn();
    let transforms!: ReturnType<typeof useOverlayPointerTransforms>;
    function Harness() {
      transforms = useOverlayPointerTransforms({
        session: { transitionMode, lastInteractionPointRef: { current: null }, resizePaddingRef: { current: { left: 0, top: 0, right: 0, bottom: 0 } } },
        editing: { shapesRef, setShapes, assetsRef: { current: {} }, replaceShape: vi.fn() },
        geometry: { clientPointFromPage: point => ({ x: point.x * zoom, y: point.y * zoom }), createSnapGeometry, limitMove: (_shapes, offset) => offset, getOverlaySnapThreshold: () => 8 / zoom, anchorMeasurementsRef: { current: { rects: new Map(), ordered: [] } } },
        snapDisabledRef: { current: false }, setSnapGuides: vi.fn(), clearSnapGuides,
        lastCalloutCornerRadiusRef: { current: 0 }, imageCropDirtyRef: { current: false },
      });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Harness />));
    try {
      const start = { x: 120, y: 120 };
      transitionMode({ type: "startMove", shapes: getUnlockedTransformShapes(shapes, [scope === "group" ? "group" : "a"]), start });
      const applyAt = (point: { x: number; y: number }) => {
        if (modeRef.current.id !== "overlay.move") throw new Error("Expected move mode");
        transforms.applyMoveInteractionAtPoint(modeRef.current, point);
      };
      for (const point of [start, { x: 120 + 1 / zoom, y: 120 + 1 / zoom }, { x: 120 + 2 / zoom, y: 120 }]) applyAt(point);
      expect(createSnapGeometry).not.toHaveBeenCalled();
      if (modeRef.current.id !== "overlay.move") throw new Error("Expected move mode");
      expect(modeRef.current.offset).toBeNull();
      expect(resolveMovePointerUp(modeRef.current, { x: 122, y: 120 })).toEqual({ kind: "noop" });
      expect(setShapes).not.toHaveBeenCalled();
      expect(shapesRef.current).toEqual(before);

      // Crossing the click threshold enables real snapping and uses the same offset on release.
      applyAt({ x: 120 + 5 / zoom, y: 120 });
      expect(createSnapGeometry).toHaveBeenCalledOnce();
      if (modeRef.current.id !== "overlay.move") throw new Error("Expected move mode");
      expect(modeRef.current.offset?.x).toBe(zoom === 1 ? 6 : 5 / zoom);
      expect(resolveMovePointerUp({ ...modeRef.current, start: { x: 120 * zoom, y: 120 * zoom } }, { x: 120 * zoom + 5, y: 120 * zoom })).toEqual({ kind: "commit", offset: modeRef.current.offset });

      // Returning to the click area also removes the visual preview.
      applyAt(start);
      if (modeRef.current.id !== "overlay.move") throw new Error("Expected move mode");
      expect(modeRef.current.offset).toEqual({ x: 0, y: 0 });
      expect(resolveMovePointerUp(modeRef.current, start)).toEqual({ kind: "noop" });
      expect(clearSnapGuides).toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
    }
  });
});

const imageAsset = (id: string): OverlayAsset => ({ id, type: "image", props: { w: 800, h: 400, name: "wide.png", isAnimated: false, mimeType: "image/png", src: "data:image/png;base64,AAAA", fileSize: 4 } });
const TURNS = [0, 0.5].flatMap((rotation) => [false, true].flatMap((flipX) => [false, true].map((flipY) => ({ rotation, flipX, flipY }))));

/** 図形とその画像を持つ、つまみのドラッグ。 */
async function draggingIn(shapes: OverlayShape[]) {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const shapesRef = { current: shapes };
  const setShapes = (next: OverlayShape[] | ((current: OverlayShape[]) => OverlayShape[])) => {
    shapesRef.current = typeof next === "function" ? next(shapesRef.current) : next;
  };
  let transforms!: ReturnType<typeof useOverlayPointerTransforms>;
  function Harness() {
    transforms = useOverlayPointerTransforms({
      session: { transitionMode: vi.fn(), lastInteractionPointRef: { current: null }, resizePaddingRef: { current: { left: 0, top: 0, right: 0, bottom: 0 } } },
      editing: { shapesRef, setShapes, assetsRef: { current: { photo: imageAsset("photo") } }, replaceShape: (shape) => setShapes((current) => current.map((item) => item.id === shape.id ? shape : item)) },
      geometry: { clientPointFromPage: (point) => point, limitMove: (_shapes, offset) => offset, createSnapGeometry: (excludedShapeIds) => createOverlaySnapGeometry(getRenderableShapes(shapesRef.current), { excludedShapeIds }), getOverlaySnapThreshold: () => 8, anchorMeasurementsRef: { current: { rects: new Map(), ordered: [] } } },
      snapDisabledRef: { current: false }, setSnapGuides: vi.fn(), clearSnapGuides: vi.fn(),
      lastCalloutCornerRadiusRef: { current: 0 }, imageCropDirtyRef: { current: false },
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Harness />));
  return { transforms, after: (id: string) => shapesRef.current.find((shape) => shape.id === id)!, close: () => act(async () => root.unmount()) };
}

describe("cropping a mirrored or turned picture", () => {
  const photo = (turn: typeof TURNS[number]): Extract<OverlayShape, { type: "image" }> => ({ id: "photo", type: "image", x: 200, y: 150, ...turn,
    props: { assetId: "photo", w: 240, h: 120, crop: { topLeft: { x: 0.2, y: 0.1 }, bottomRight: { x: 0.7, y: 0.6 } } } });
  /** 元の画像の四隅が、紙の上のどこに来るか。切り抜いている間、絵は動かない。 */
  const pictureOnPage = (shape: Extract<OverlayShape, { type: "image" }>) => {
    const { x, y, width, height } = getCroppedImageLayout(shape, imageAsset("photo")), onPage = shapePointTransform(shape);
    return [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => onPage({ x: shape.x + x + u * width, y: shape.y + y + v * height }));
  };
  /** 枠の角。反転しても、画面に見えている左上が最初に来る。 */
  const frameOnPage = (shape: Extract<OverlayShape, { type: "image" }>) => {
    const onPage = shapePointTransform({ ...shape, flipX: false, flipY: false }), { w, h } = shape.props;
    return [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => onPage({ x: shape.x + u * w, y: shape.y + v * h }));
  };
  const near = (points: { x: number; y: number }[], others: { x: number; y: number }[]) => points.forEach((point, i) => {
    expect(point.x).toBeCloseTo(others[i].x, 6);
    expect(point.y).toBeCloseTo(others[i].y, 6);
  });

  it.each(TURNS)("moves the dragged side with the pointer and leaves the picture on the page (rotation $rotation, flipX $flipX, flipY $flipY)", async (turn) => {
    const before = photo(turn), start = { x: 0, y: 0 }, pull = 20;
    const cos = Math.cos(turn.rotation), sin = Math.sin(turn.rotation);
    // 枠の向きで、右の辺を右へ、下の辺を下へ、左の辺を右へ引く。
    for (const { handle, by, moved } of [
      { handle: "e" as const, by: { x: pull, y: 0 }, moved: [1, 2] }, { handle: "s" as const, by: { x: 0, y: pull }, moved: [2, 3] }, { handle: "w" as const, by: { x: pull, y: 0 }, moved: [0, 3] },
    ]) {
      const drag = await draggingIn([before]), onPage = { x: by.x * cos - by.y * sin, y: by.x * sin + by.y * cos };
      drag.transforms.applyImageCropInteractionAtPoint({ id: "overlay.imageCropResize", tool: { kind: "select" } as never, shape: before, handle, start }, onPage);
      const after = drag.after("photo") as typeof before;
      near(pictureOnPage(after), pictureOnPage(before));
      near(frameOnPage(after), frameOnPage(before).map((corner, i) => moved.includes(i) ? { x: corner.x + onPage.x, y: corner.y + onPage.y } : corner));
      await drag.close();
    }
  });

  it.each(TURNS)("pans the picture under the frame with the pointer (rotation $rotation, flipX $flipX, flipY $flipY)", async (turn) => {
    const before = photo(turn), drag = await draggingIn([before]), by = { x: 12, y: -7 };
    drag.transforms.applyImageCropInteractionAtPoint({ id: "overlay.imageCropPan", tool: { kind: "select" } as never, shape: before, start: { x: 0, y: 0 } }, by);
    const after = drag.after("photo") as typeof before;
    near(frameOnPage(after), frameOnPage(before));
    near(pictureOnPage(after), pictureOnPage(before).map((corner) => ({ x: corner.x + by.x, y: corner.y + by.y })));
    await drag.close();
  });
});

describe("dragging an inner point of a mirrored or turned line", () => {
  const line = (turn: typeof TURNS[number]): Extract<OverlayShape, { type: "line" }> => ({ id: "line", type: "line", x: 300, y: 300, ...turn,
    props: { points: [{ x: 0, y: 0 }, { x: 60, y: 90 }, { x: 160, y: 20 }], color: "black", dash: "solid", size: "m" } } as Extract<OverlayShape, { type: "line" }>);
  const onPage = (shape: Extract<OverlayShape, { type: "line" }>) => shape.props.points.map((point) => shapePointTransform(shape)({ x: shape.x + point.x, y: shape.y + point.y }));

  it.each(TURNS)("takes the point to the pointer, or to what lies near it, and moves nothing else (rotation $rotation, flipX $flipX, flipY $flipY)", async (turn) => {
    const before = line(turn), [first, middle, last] = onPage(before), nearby = { ...rect("nearby", 0, 0), x: middle.x + 40, y: middle.y + 150 };
    const drag = await draggingIn([before, nearby]);
    const interaction = { id: "overlay.point" as const, tool: { kind: "select" } as never, shape: before, handle: { type: "line" as const, index: 1 }, pivot: getShapeRotationPivot(before), rotation: turn.rotation };
    for (const [to, lands] of [
      [{ x: middle.x + 12, y: middle.y + 90 }, { x: middle.x + 12, y: middle.y + 90 }],
      [{ x: nearby.x + 3, y: nearby.y - 4 }, { x: nearby.x, y: nearby.y }],
    ]) {
      drag.transforms.applyPointInteractionAtPoint(interaction, to, { shiftKey: false });
      const after = onPage(drag.after("line") as typeof before);
      [first, lands, last].forEach((point, i) => {
        expect(after[i].x).toBeCloseTo(point.x, 6);
        expect(after[i].y).toBeCloseTo(point.y, 6);
      });
    }
    await drag.close();
  });
});

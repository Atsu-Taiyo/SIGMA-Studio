// @vitest-environment happy-dom
import { act, type PointerEvent as ReactPointerEvent } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { createInitialOverlayInteractionMode, overlayInteractionModeReducer, type OverlayInteractionAction, type OverlayInteractionMode } from "./interaction-mode";
import type { OverlayShape } from "./types";
import { useOverlayPointerLifecycle } from "./use-pointer-lifecycle";
import { useOverlayPointerSession } from "./use-pointer-session";

async function mount() {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const base: OverlayShape = { id: "text", type: "text", x: 10, y: 20, props: { w: 100, h: 30, color: "black", size: "m", blocks: [] } };
  const shapesRef: { current: OverlayShape[] } = { current: [base] }; const modeRef = { current: createInitialOverlayInteractionMode() };
  const surface = document.createElement("div"); const captured = new Set<number>();
  surface.setPointerCapture = vi.fn(id => { captured.add(id); }); surface.hasPointerCapture = vi.fn(id => captured.has(id)); surface.releasePointerCapture = vi.fn(id => { captured.delete(id); });
  const bleedSurfaceRef = { current: surface }; const transitionMode = vi.fn((action: OverlayInteractionAction) => { modeRef.current = overlayInteractionModeReducer(modeRef.current, action); });
  const save = vi.fn(); const noop = vi.fn();
  const restore = vi.fn((interaction: typeof modeRef.current) => { if (interaction.id === "overlay.move") shapesRef.current = interaction.shapes; });
  const updateShapes: Parameters<typeof useOverlayPointerLifecycle>[0]["editing"]["setShapes"] = value => { shapesRef.current = typeof value === "function" ? value(shapesRef.current) : value; };
  const selection = { selectedIdsRef: { current: [base.id] }, focusedGroupIdRef: { current: null }, setSelectedShapeIds: noop, selectShape: noop };
  const geometry = { pagePointFromClient: (x: number, y: number) => ({ x, y }), clientPointFromPage: (p: { x: number; y: number }) => p, getOverlaySnapThreshold: () => 8, getShapeAtPoint: () => undefined, getOpenStrokeShapeAtPoint: () => undefined, refreshAnchorMeasurements: () => ({ rects: new Map(), ordered: [] }) };
  const drawing = { getSnappedDrawingPoint: (p: { x: number; y: number }) => p, getSnappedInsertDragPoint: (_tool: unknown, _start: unknown, p: { x: number; y: number }) => p, createShapeFromInsertDrag: () => null };
  const transforms = { applyMoveInteractionAtPoint: (interaction: Extract<OverlayInteractionMode, { id: "overlay.move" }>, point: { x: number; y: number }) => transitionMode({ type: "updateMove", offset: { x: point.x - interaction.start.x, y: point.y - interaction.start.y } }), applyResizeInteractionAtPoint: noop, applyPointInteractionAtPoint: noop, applyImageCropInteractionAtPoint: noop };
  let session!: ReturnType<typeof useOverlayPointerSession>; let handlers!: ReturnType<typeof useOverlayPointerLifecycle>;
  function Harness() {
    session = useOverlayPointerSession({ documentId: "doc", modeRef, transitionMode, bleedSurfaceRef });
    handlers = useOverlayPointerLifecycle({
      session, editing: { shapesRef, setShapes: updateShapes, editPolicyLockedShapeIdsRef: { current: new Set() } }, selection, geometry, drawing, transforms,
      clearSnapGuides: noop, setAdjustmentDragReadoutPointerPosition: noop, canvasRef: bleedSurfaceRef, autoScrollPanBy: undefined, autoScrollViewportElement: null,
      originPickShapeId: null, updateOriginPickPreviewFromEvent: noop, setHoverSolidEdge: noop, mode: modeRef.current, cancelTablePlacement: noop,
      restoreTransientInteraction: restore, setRegionSelection: noop, handledCommandRequestIdRef: { current: null }, queueOverlaySave: save, documentId: "doc",
      onRequestTextMode: noop, retainEmptySelection: false, externalRevision: 0, onRequestTextSelection: undefined, queueDirtyImageCropSave: noop
    });
    return null;
  }
  const root = createRoot(document.createElement("div")); await act(async () => root.render(<Harness />));
  return { root, base, shapesRef, modeRef, transitionMode, save, restore, captured, session, handlers: () => handlers };
}

it("commits a completed move once but restores previews on cancellation and disposal", async () => {
  const { root, base, shapesRef, modeRef, transitionMode, save, restore, captured, session, handlers: now } = await mount(), handlers = now();
  const begin = (id: number) => { transitionMode({ type: "startMove", shapes: [base], start: { x: base.x, y: base.y } }); session.capturePointer({ pointerId: id, clientX: base.x, clientY: base.y } as ReactPointerEvent<Element>); };
  begin(1); transitionMode({ type: "updateMove", offset: { x: 30, y: 0 } });
  await act(async () => handlers.handlePointerUp({ pointerId: 1, clientX: 40, clientY: 20 } as ReactPointerEvent<HTMLDivElement>));
  expect(shapesRef.current[0].x).toBe(40); expect(save).toHaveBeenCalledOnce(); expect(captured.size).toBe(0);
  begin(2); shapesRef.current = [{ ...base, x: 70 }]; await act(async () => handlers.handlePointerCancel());
  expect(shapesRef.current).toEqual([base]); expect(modeRef.current.id).toBe("overlay.select"); expect(save).toHaveBeenCalledOnce(); expect(captured.size).toBe(0);
  begin(3); shapesRef.current = [{ ...base, x: 100 }]; await act(async () => root.unmount());
  expect(shapesRef.current).toEqual([base]); expect(save).toHaveBeenCalledOnce(); expect(captured.size).toBe(0); expect(restore).toHaveBeenCalledTimes(2);
});

/** A press on the shape at (10, 20) which goes this far to the right, so many ms later. */
async function press(pointerType: string) {
  const { base, root, transitionMode, session, handlers, modeRef, ...rest } = await mount();
  const at = (x: number, ms: number, pointerId = 2) => ({ pointerId, pointerType, clientX: base.x + x, clientY: base.y, timeStamp: 5000 + ms, buttons: 1 }) as ReactPointerEvent<HTMLDivElement>;
  transitionMode({ type: "startMove", shapes: [base], start: { x: base.x, y: base.y }, editOnPointerUp: "text" });
  session.capturePointer(at(0, 0));
  return { ...rest, modeRef, move: (x: number, ms: number) => act(async () => handlers().handlePointerMove(at(x, ms))), up: (x: number, ms: number, id?: number) => act(async () => handlers().handlePointerUp(at(x, ms, id))),
    offset: () => modeRef.current.id === "overlay.move" ? modeRef.current.offset?.x ?? 0 : undefined, leave: () => act(async () => root.unmount()) };
}

it("moves a shape with a finger once that has gone a little way, and leaves it where the finger does", async () => {
  const { shapesRef, save, move, up, offset, leave } = await press("touch");
  await move(8, 300);
  expect(offset()).toBe(0);
  await move(40, 320);
  expect(offset()).toBe(40);
  await up(44, 340);
  expect(shapesRef.current[0].x).toBe(54); expect(save).toHaveBeenCalledOnce();
  await leave();
});

it("leaves a shape where its finger has it when another one leaves", async () => {
  const { shapesRef, move, up, leave } = await press("touch");
  await move(40, 320); await up(90, 340, 3);
  expect(shapesRef.current[0].x).toBe(50);
  await leave();
});

it("takes a finger which has rolled a little for a tap, and what is no finger for a drag from the first pixel on", async () => {
  const finger = await press("touch");
  await finger.move(8, 60); await finger.up(8, 80);
  expect(finger.modeRef.current).toMatchObject({ id: "overlay.textEditing", shapeId: "text" }); expect(finger.shapesRef.current[0].x).toBe(10); expect(finger.save).not.toHaveBeenCalled();
  await finger.leave();
  for (const pointerType of ["pen", "mouse"]) {
    const hand = await press(pointerType);
    await hand.move(2, 5);
    expect(hand.offset()).toBe(2);
    await hand.move(8, 10); await hand.up(8, 15);
    expect(hand.shapesRef.current[0].x).toBe(18); expect(hand.save).toHaveBeenCalledOnce();
    await hand.leave();
  }
});

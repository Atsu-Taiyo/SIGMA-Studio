import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { Graph2DSpec } from "@/features/document";
import { getShapeBounds, getShapeRotation, getShapeRotationPivot } from "@/features/drawing";
import { originPickSpec } from "../overlay-canvas/graph-shape-edits";
import { areOriginPickPreviewsEqual, graphSvgPointFromClient } from "../overlay-canvas/interaction-geometry";
import type { OriginPickPreview } from "../overlay-canvas/shape-editor-types";
import { composeShapeTransform, noopGraphCropEnd, noopGraphSpecChange, noopShapeDoubleClick, noopShapePointerDown, OverlayShapeView } from "../overlay-canvas/shape-renderer";
import type { OverlayGraphShape } from "../overlay-canvas/types";
import { findOverlayShapeElement } from "../page-canvas/comment-geometry";
import { canvasSpace } from "./ink-geometry";
import { besidePencil } from "./pencil-down";

const NO_ASSETS = {};

/**
 * A graph is asked for its origin, as in the editor of the material: its axes are seen where the pointer is, and a click
 * leaves them there. A finger does not point before it presses. The axes come up under it, go with it, and stay where
 * it is let go; a pencil or a mouse which hovers shows them as well. Off the graph, and with a second finger, nothing
 * is picked. The gestures of the paper do not see the layer, so that a finger beside the graph moves the paper as always.
 */
export function GraphOrigin({ graph, canvas, fresh = false, pick }: {
  /** The graph where it is drawn now. */
  graph: OverlayGraphShape; canvas: HTMLElement;
  /** It was just put on the paper. It has no axes yet, and its area stays marked, which is all there is to see of it. */
  fresh?: boolean;
  pick(spec: Graph2DSpec): void;
}) {
  const [preview, setPreview] = useState<OriginPickPreview | null>(null);
  const pressed = useRef<number>(undefined);
  const { id, type } = graph;
  // The page draws a new graph a moment later than it is known here.
  useLayoutEffect(() => {
    const paper = findOverlayShapeElement(canvas, id);
    paper?.setAttribute("data-notebook-editing", type);
    return () => paper?.removeAttribute("data-notebook-editing");
  }, [canvas, graph, id, type]);

  const under = (event: PointerEvent): OriginPickPreview | null => {
    const point = graphSvgPointFromClient(graph, event.clientX, event.clientY, canvasSpace(canvas).point);
    const spec = point && originPickSpec(graph, point);
    return point && spec ? { shapeId: id, spec, point } : null;
  };
  const show = (next: OriginPickPreview | null) => setPreview(now => areOriginPickPreviewsEqual(now, next) ? now : next);
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button) return;
    event.preventDefault();
    if (event.pointerType === "touch" && (!event.isPrimary || besidePencil())) { pressed.current = undefined; show(null); return; }
    pressed.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    show(under(event));
  };
  const move = (event: PointerEvent) => {
    if (pressed.current === undefined ? event.pointerType !== "touch" : pressed.current === event.pointerId) show(under(event));
  };
  const up = (event: PointerEvent) => {
    if (pressed.current !== event.pointerId) return;
    pressed.current = undefined;
    const picked = under(event);
    show(null);
    if (picked) pick(picked.spec);
  };
  const leave = () => { pressed.current = undefined; show(null); };

  const box = getShapeBounds(graph), pivot = getShapeRotationPivot(graph);
  return <>
    <div className="notebook-preview" aria-hidden="true" inert>
      {fresh && <div className="overlay-insert-preview-frame" style={{ left: box.x, top: box.y, width: box.w, height: box.h }}/>}
      <OverlayShapeView shape={{ ...graph, id: "graph-origin" }} assets={NO_ASSETS} externalRevision={0} selected={false} editing={false} disableGraphCrop
        hideGraphAxes={fresh} originPickPreview={preview} dragTranslate={null} onPointerDown={noopShapePointerDown} onDoubleClick={noopShapeDoubleClick}
        onGraphSpecChange={noopGraphSpecChange} onGraphCropEnd={noopGraphCropEnd}/>
    </div>
    <div className="notebook-graph-pick" data-notebook-control="" data-picking="origin"
      style={{ left: box.x, top: box.y, width: box.w, height: box.h, transform: composeShapeTransform(getShapeRotation(graph), null, graph.flipX, graph.flipY),
        transformOrigin: `${pivot.x - box.x}px ${pivot.y - box.y}px` }}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={leave} onPointerLeave={event => { if (pressed.current !== event.pointerId) show(null); }}/>
  </>;
}

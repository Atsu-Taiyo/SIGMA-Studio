import { useMemo, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { GRAPH_FILL_UNRESOLVED_EVENT, type SelectedOverlayGraph } from "@/components/editor/EditorSettings";
import { GraphSettingsPanel } from "@/components/editor/GraphSettingsPanel";
import type { OverlayShape, SigmaDocument } from "@/features/document";
import { getShapeBounds } from "@/features/drawing";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { createId } from "@/lib/id";
import {
  changeGraphSpec, fillPickSpec, graphSettingsView, setGraphAxisLabel, setGraphAxisLabelVisible,
  setGraphFormulaLabelVisible, setGraphSpec,
} from "../overlay-canvas/graph-shape-edits";
import { graphSvgPointFromClient } from "../overlay-canvas/interaction-geometry";
import { isGraph } from "./graph-crop";
import { GraphOrigin } from "./GraphOrigin";
import { canvasSpace } from "./ink-geometry";

type Change = (change: (doc: SigmaDocument) => SigmaDocument, options?: { historyGroup?: string }) => boolean;
type Pick = "origin" | "fill";

/**
 * The settings of a graph on the paper: the panel of the editor of the material, the same parts and the same
 * changes of the shapes (`graph-shape-edits.ts`), written into the note. The editor of the material picks the
 * origin and the filled region with a click on the graph; here the finger or the pencil on the graph does it, on a
 * layer over the graph that the gestures of the paper do not see while it is there. The origin is picked as for a graph
 * which was just put on the paper (`GraphOrigin`).
 */
export function NotebookGraphSettings({ doc, shapeId, drawn, canvas, commit, close }: {
  doc: SigmaDocument; shapeId: string;
  /** The graph where it is drawn now. A graph hung on the text is drawn away from its own place. */
  drawn(): OverlayShape | undefined;
  canvas: HTMLElement; commit: Change; close(): void;
}) {
  const [picking, setPicking] = useState<Pick>();
  /** Who presses where a region is picked, and at which place. */
  const pressed = useRef<{ id: number; x: number; y: number }>(undefined);
  /** All changes made while the panel is open are one step of undo. */
  const group = useMemo(() => createId("graph_settings"), []);
  const shapes = inkShapes(doc);
  const graph = shapes.find(s => s.id === shapeId);
  if (!isGraph(graph)) return null;
  const change = (by: (shapes: OverlayShape[]) => OverlayShape[]) =>
    commit(d => { const before = inkShapes(d), after = by(before); return after === before ? d : withInkShapes(d, after); }, { historyGroup: group });
  const detail: SelectedOverlayGraph = {
    ...graphSettingsView(graph, shapes),
    pickingOrigin: picking === "origin",
    pickingFill: picking === "fill",
    onSpecChange: spec => change(s => changeGraphSpec(s, shapeId, spec)),
    onAxisLabelChange: (key, visible) => change(s => setGraphAxisLabelVisible(s, shapeId, key, visible)),
    onAxisLabelTextChange: (key, text) => change(s => setGraphAxisLabel(s, shapeId, key, text)),
    onFormulaLabelChange: (curveId, visible) => change(s => setGraphFormulaLabelVisible(s, shapeId, curveId, visible,
      { width: canvas.offsetWidth, height: canvas.offsetHeight })),
    onStartOriginPick: () => setPicking(picking === "origin" ? undefined : "origin"),
    onStartFillPick: () => setPicking(picking === "fill" ? undefined : "fill"),
    onClose: close,
  };
  const press = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    pressed.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    if (event.isTrusted) event.currentTarget.setPointerCapture(event.pointerId);
  };
  // Once it is let go: the first of two fingers which zoom the paper picks nothing (`useTwoFingers`).
  const fill = (event: PointerEvent) => {
    const at = pressed.current;
    if (at?.id !== event.pointerId) return;
    pressed.current = undefined;
    const shown = drawn();
    if (!isGraph(shown)) return;
    const space = canvasSpace(canvas);
    const point = graphSvgPointFromClient(shown, at.x, at.y, space.point);
    const spec = point ? fillPickSpec(shown, point) : null;
    if (spec) change(s => setGraphSpec(s, shapeId, spec));
    else window.dispatchEvent(new CustomEvent(GRAPH_FILL_UNRESOLVED_EVENT, { detail: { shapeId } }));
  };
  const shown = picking && drawn(), box = isGraph(shown) ? getShapeBounds(shown) : undefined;
  return <>
    <GraphSettingsPanel selectedOverlayGraph={detail} onClose={close} fitVisibleViewport/>
    {isGraph(shown) && box && createPortal(picking === "origin"
      ? <GraphOrigin graph={shown} canvas={canvas} pick={spec => { change(s => setGraphSpec(s, shapeId, spec)); setPicking(undefined); }}/>
      : <div className="notebook-graph-pick" data-notebook-control="" data-picking="fill"
        style={{ left: box.x, top: box.y, width: box.w, height: box.h }} onPointerDown={press} onPointerUp={fill} onPointerCancel={() => { pressed.current = undefined; }}/>, canvas)}
  </>;
}

import { useMemo, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { GRAPH_FILL_UNRESOLVED_EVENT, type SelectedOverlayGraph } from "@/components/editor/EditorSettings";
import { GraphSettingsPanel } from "@/components/editor/GraphSettingsPanel";
import type { OverlayShape, SigmaDocument } from "@/features/document";
import { getShapeBounds, inkShapes } from "@/features/drawing";
import { withInkShapes } from "@/lib/notebook-ink";
import { createId } from "@/lib/id";
import {
  changeGraphSpec, fillPickSpec, graphSettingsView, originPickSpec, setGraphAxisLabel, setGraphAxisLabelVisible,
  setGraphFormulaLabelVisible, setGraphSpec,
} from "../overlay-canvas/graph-shape-edits";
import { graphSvgPointFromClient } from "../overlay-canvas/interaction-geometry";
import type { OverlayGraphShape } from "../overlay-canvas/types";
import { canvasSpace } from "./ink-geometry";

type Change = (change: (doc: SigmaDocument) => SigmaDocument, options?: { historyGroup?: string }) => boolean;
type Pick = "origin" | "fill";

const isGraph = (shape: OverlayShape | undefined): shape is OverlayGraphShape => shape?.type === "graph2dShape";

/**
 * The settings of a graph on the paper: the panel of the editor of the material, the same parts and the same
 * changes of the shapes (`graph-shape-edits.ts`), written into the note. The editor of the material picks the
 * origin and the filled region with a click on the graph; here a tap of the finger or the pencil on the graph
 * does it, on a layer over the graph that the gestures of the paper do not see while it is there.
 */
export function NotebookGraphSettings({ doc, shapeId, drawn, canvas, commit, close }: {
  doc: SigmaDocument; shapeId: string;
  /** The graph where it is drawn now. A graph hung on the text is drawn away from its own place. */
  drawn(): OverlayShape | undefined;
  canvas: HTMLElement; commit: Change; close(): void;
}) {
  const [picking, setPicking] = useState<Pick>();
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
  const pick = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const shown = drawn();
    if (!isGraph(shown)) return;
    const space = canvasSpace(canvas);
    const point = graphSvgPointFromClient(shown, event.clientX, event.clientY, space.point);
    if (picking === "origin") {
      const spec = point && originPickSpec(shown, point);
      if (spec) { change(s => setGraphSpec(s, shapeId, spec)); setPicking(undefined); }
      return;
    }
    const spec = point ? fillPickSpec(shown, point) : null;
    if (spec) change(s => setGraphSpec(s, shapeId, spec));
    else window.dispatchEvent(new CustomEvent(GRAPH_FILL_UNRESOLVED_EVENT, { detail: { shapeId } }));
  };
  const shown = picking && drawn(), box = isGraph(shown) ? getShapeBounds(shown) : undefined;
  return <>
    <GraphSettingsPanel selectedOverlayGraph={detail} onClose={close} fitVisibleViewport/>
    {box && createPortal(<div className="notebook-graph-pick" data-notebook-control="" data-picking={picking}
      style={{ left: box.x, top: box.y, width: box.w, height: box.h }} onPointerDown={pick}/>, canvas)}
  </>;
}

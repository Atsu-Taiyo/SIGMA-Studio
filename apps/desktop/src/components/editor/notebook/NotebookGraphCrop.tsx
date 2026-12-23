import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import type { OverlayShape } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { createId } from "@/lib/id";
import { areStructurallyEqual } from "@/lib/structural-equality";
import { noopShapeDoubleClick, noopShapePointerDown, OverlayShapeView } from "../overlay-canvas/shape-renderer";
import type { OverlayGraphShape } from "../overlay-canvas/types";
import { findOverlayShapeElement } from "../page-canvas/comment-geometry";
import { figureArea, joinAreas } from "./figures";
import { isGraph, type GraphCrop } from "./graph-crop";
import { BarButton, SelectionBar } from "./SelectionBar";
import { SelectionChrome } from "./SelectionFrame";

/** So far around a handle of the frame a finger takes hold of it. */
const GRAB_PX = 22;
const NO_ASSETS = {};

/**
 * The frame which crops a graph in the editor of the material, over the graph on the paper, which stays marked as chosen.
 * The graph is seen in it as it was when the frame was opened, with all it can be cropped from. Each pull is written once
 * it is let go; all of them are one step of undo. A press beside the frame ends it.
 */
export function NotebookGraphCrop({ graph, canvas, scale, drawn, crop, close }: {
  graph: OverlayGraphShape; canvas: HTMLElement; scale: number;
  /** The graph and all that hangs on it, where they are drawn now. */
  drawn(): OverlayShape[];
  crop(change: GraphCrop & { group: string }): void; close(): void;
}) {
  const t = useT("editor"), common = useT("common");
  const { id, type, props: { spec } } = graph;
  const [start] = useState(drawn), group = useMemo(() => createId("graph_crop"), []);
  const from = useMemo(() => start.find(s => s.id === id), [start, id]);
  const [pulling, setPulling] = useState(false);
  /** What the graph was while the frame is open. Anything else came from elsewhere, and the frame does not fit it. */
  const known = useRef([spec]);
  useEffect(() => { if (!known.current.some(one => areStructurallyEqual(one, spec))) close(); });

  useLayoutEffect(() => {
    const paper = findOverlayShapeElement(canvas, id);
    paper?.setAttribute("data-notebook-editing", type);
    return () => paper?.removeAttribute("data-notebook-editing");
  }, [canvas, id, type]);

  const seen = useMemo(() => from && { ...from, id: "graph-crop" }, [from]);
  if (!isGraph(seen)) return null;
  const reach = GRAB_PX / scale, area = joinAreas([figureArea(seen), figureArea(graph)])!;
  const box = { left: area.left - reach, top: area.top - reach, width: area.width + reach * 2, height: area.height + reach * 2 };
  return <>
    <div className="notebook-graph-crop" data-notebook-control="" data-changing={pulling ? "" : undefined} style={box}
      onPointerDown={event => { if (event.target === event.currentTarget) close(); }}
      onPointerDownCapture={() => setPulling(true)} onPointerUpCapture={() => setPulling(false)} onPointerCancelCapture={() => setPulling(false)}>
      <div style={{ left: -box.left, top: -box.top }}>
        <OverlayShapeView shape={seen} assets={NO_ASSETS} externalRevision={0} selected={false} editing disableGraphCrop={false} hideGraphAxes={false}
          originPickPreview={null} dragTranslate={null} graphCropTouchRadius={reach} graphCropFrameScale={1 / scale}
          onPointerDown={noopShapePointerDown} onDoubleClick={noopShapeDoubleClick} onGraphCropEnd={close}
          onGraphSpecChange={(_, next, meta) => {
            if (!meta) return;
            known.current.push(next);
            crop({ id, start, spec: next, box: meta.cropBox, group });
          }}/>
      </div>
    </div>
    <SelectionChrome chosen={[graph]} area={figureArea(graph)} scale={scale} locked/>
    <SelectionBar bare canvas={canvas} area={box} scale={scale} label={t("notebook.crop")}>
      <BarButton label={common("actions.close")} icon={<X size={18}/>} act={close}/>
    </SelectionBar>
  </>;
}

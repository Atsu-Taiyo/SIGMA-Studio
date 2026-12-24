import { useImperativeHandle, useMemo, useState, type Ref } from "react";
import { Check } from "lucide-react";
import { boundsFromPoints } from "@/features/drawing";
import { useT } from "@/lib/i18n/react";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { CurveDrawingMarkers, InsertDragPreview, TablePlacementPreview } from "../overlay-canvas/insertion-preview";
import type { InsertTool } from "../overlay-canvas/interaction-mode";
import { getArcDragReadoutText } from "../overlay-canvas/shapes/arc-readout";
import { SnapGuides } from "../overlay-canvas/snap-guides";
import { shapesArea } from "./figures";
import { HandReadout } from "./HandReadout";
import { canvasSpace } from "./ink-geometry";
import { BarButton, SelectionBar } from "./SelectionBar";
import type { Sketch, SketchView } from "./use-figure-tool";
import { surfaceOf } from "./use-ink-gestures";

const NO_ASSETS = {}, NO_STYLE = {};
const NOTHING: Sketch = {}, NONE: never[] = [];
/** The table as a click would put it there, as the editor of the material shows it before the click. */
function HoveredTable({ tool, canvas }: { tool: InsertTool; canvas: HTMLElement }) {
  const { surface, point } = useMemo(() => ({ surface: { current: surfaceOf(canvas) as HTMLDivElement },
    point: (x: number, y: number) => canvasSpace(canvas).point(x, y) }), [canvas]);
  return <TablePlacementPreview tool={tool} surfaceRef={surface} pointFromClient={point} assets={NO_ASSETS} styleDefaults={NO_STYLE}/>;
}

/** The figure under the pencil. It keeps its own state, so that the page is not drawn again on each move. */
export function FigureSketch({ ref, canvas, scale, finish, table }: {
  ref: Ref<SketchView>; canvas: HTMLElement; scale: number; finish(): void;
  /** A table goes to the paper: where it would lie is seen under a pencil or a mouse which hovers. */
  table?: InsertTool;
}) {
  const t = useT("editor");
  const [{ shape, tip, points = NONE, next, closes = false, guides = NONE, area: pulled }, set] = useState(NOTHING);
  useImperativeHandle(ref, () => ({ show: (sketch = NOTHING) => set(sketch) }), []);
  const area = points.length && shape ? shapesArea([shape]) : undefined;
  return <>
    <div className="notebook-preview" aria-hidden="true">
      {shape && <OverlayShapeReadOnlyView shape={shape} assets={NO_ASSETS}/>}
      <CurveDrawingMarkers points={points} current={next} closeArmed={closes} scale={scale}/>
      <SnapGuides guides={guides}/>
      {shape?.type === "arc" && tip && <HandReadout canvas={canvas} scale={scale} text={getArcDragReadoutText(shape, "both")} at={tip}/>}
      {pulled ? <InsertDragPreview {...pulled} bounds={boundsFromPoints([pulled.start, pulled.current])} assets={NO_ASSETS} styleDefaults={NO_STYLE}/>
        : table && <HoveredTable tool={table} canvas={canvas}/>}
    </div>
    {area && <SelectionBar canvas={canvas} area={area} scale={scale} label={t("notebook.shape")}>
      <BarButton label={t("notebook.finish")} icon={<Check size={18}/>} act={finish}/>
    </SelectionBar>}
  </>;
}

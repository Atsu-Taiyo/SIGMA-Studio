import { useImperativeHandle, useState, type Ref } from "react";
import { Check } from "lucide-react";
import { useT } from "@/lib/i18n/react";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { CurveDrawingMarkers } from "../overlay-canvas/insertion-preview";
import { getArcDragReadoutText } from "../overlay-canvas/shapes/arc-readout";
import { SnapGuides } from "../overlay-canvas/snap-guides";
import { shapesArea } from "./figures";
import { HandReadout } from "./HandReadout";
import { BarButton, SelectionBar } from "./SelectionBar";
import type { Sketch, SketchView } from "./use-figure-tool";

const NO_ASSETS = {};
const NOTHING: Sketch = {}, NONE: never[] = [];
/** The figure under the pencil. It keeps its own state, so that the page is not drawn again on each move. */
export function FigureSketch({ ref, canvas, scale, finish }: { ref: Ref<SketchView>; canvas: HTMLElement; scale: number; finish(): void }) {
  const t = useT("editor");
  const [{ shape, tip, points = NONE, next, closes = false, guides = NONE }, set] = useState(NOTHING);
  useImperativeHandle(ref, () => ({ show: (sketch = NOTHING) => set(sketch) }), []);
  const area = points.length && shape ? shapesArea([shape]) : undefined;
  return <>
    <div className="notebook-preview" aria-hidden="true">
      {shape && <OverlayShapeReadOnlyView shape={shape} assets={NO_ASSETS}/>}
      <CurveDrawingMarkers points={points} current={next} closeArmed={closes} scale={scale}/>
      <SnapGuides guides={guides}/>
      {shape?.type === "arc" && tip && <HandReadout canvas={canvas} scale={scale} text={getArcDragReadoutText(shape, "both")} at={tip}/>}
    </div>
    {area && <SelectionBar canvas={canvas} area={area} scale={scale} label={t("notebook.shape")}>
      <BarButton label={t("notebook.finish")} icon={<Check size={18}/>} act={finish}/>
    </SelectionBar>}
  </>;
}

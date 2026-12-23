import { useImperativeHandle, useState, type Ref } from "react";
import { Check } from "lucide-react";
import type { OverlayPoint, OverlayShape } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { SnapGuides } from "../overlay-canvas/snap-guides";
import type { Guides } from "./snap";
import { shapesArea } from "./use-selection";
import { BarButton, SelectionBar } from "./SelectionBar";
import type { SketchView } from "./use-figure-tool";

const NO_ASSETS = {};
const NOTHING: { shape?: OverlayShape; points: readonly OverlayPoint[]; guides: Guides } = { points: [], guides: [] };
/** The figure under the pencil. It keeps its own state, so that the page is not drawn again on each move. */
export function FigureSketch({ ref, canvas, scale, finish }: { ref: Ref<SketchView>; canvas: HTMLElement; scale: number; finish(): void }) {
  const t = useT("editor");
  const [{ shape, points, guides }, set] = useState(NOTHING);
  useImperativeHandle(ref, () => ({ show: (shape, points = [], guides = []) => set(shape || points.length || guides.length ? { shape, points, guides } : NOTHING) }), []);
  const area = points.length > 1 && shape ? shapesArea([shape]) : undefined;
  return <>
    <div className="notebook-preview" aria-hidden="true">
      {shape && <OverlayShapeReadOnlyView shape={shape} assets={NO_ASSETS}/>}
      {points.map((p, i) => <span key={i} className="notebook-grip-point" data-kind="point" data-end={i === 0 || i === points.length - 1 || undefined}
        style={{ left: p.x, top: p.y, transform: `translate(-50%,-50%) scale(${1 / scale})` }}/>)}
      <SnapGuides guides={guides}/>
    </div>
    {area && <SelectionBar canvas={canvas} area={area} scale={scale} label={t("notebook.shape")}>
      <BarButton label={t("notebook.finish")} icon={<Check size={18}/>} act={finish}/>
    </SelectionBar>}
  </>;
}

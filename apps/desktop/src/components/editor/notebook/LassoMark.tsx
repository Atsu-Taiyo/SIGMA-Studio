import { useImperativeHandle, useRef, useState, type Ref } from "react";
import type { OverlayBounds, OverlayPoint } from "@/features/document";
import { boundsFromPoints } from "@/features/drawing";
import { MarqueeBox } from "../overlay-canvas/marquee-box";

/** What the lasso goes around, as long as the pencil draws it. A rectangle goes from the first point to the last one. */
export interface LassoView { show(points?: readonly OverlayPoint[], rectangle?: boolean): void }

/** The line of the lasso, or the rectangle which the editor of the material pulls as well. It keeps its own state, so that the page is not drawn again on each move. */
export function LassoMark({ ref, scale }: { ref: Ref<LassoView>; scale: number }) {
  const line = useRef<SVGPathElement>(null), [box, setBox] = useState<OverlayBounds>();
  useImperativeHandle(ref, () => ({ show(points, rectangle) {
    if (points && !rectangle) line.current?.setAttribute("d", "M" + points.map(p => p.x + "," + p.y).join(" L"));
    else line.current?.removeAttribute("d");
    setBox(points && rectangle ? boundsFromPoints([points[0], points[points.length - 1]]) : undefined);
  } }), []);
  return <div className="notebook-loop" aria-hidden="true">
    <svg><path ref={line}/></svg>
    {box && <MarqueeBox bounds={box} scale={scale}/>}
  </div>;
}

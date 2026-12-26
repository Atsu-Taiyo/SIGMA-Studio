import { useImperativeHandle, useRef, useState, type Ref } from "react";
import type { OverlayBounds, OverlayPoint } from "@/features/document";
import { boundsFromPoints } from "@/features/drawing";
import { MarqueeBox } from "../overlay-canvas/marquee-box";

/** What the lasso goes around, as long as the pencil draws it. A rectangle goes from the first point to the last one. */
export interface LassoView { show(points?: readonly OverlayPoint[], rectangle?: boolean): void }

/**
 * The line of the lasso, or the rectangle which the editor of the material pulls as well. It keeps its own state, so that the page is not drawn again on each move.
 * Its surface is as large as on the screen, and the zoom lies inside of it. The other way round only its picture would be zoomed.
 */
export function LassoMark({ ref, scale }: { ref: Ref<LassoView>; scale: number }) {
  const line = useRef<SVGPathElement>(null), [box, setBox] = useState<OverlayBounds>();
  useImperativeHandle(ref, () => ({ show(points, rectangle) {
    const path = line.current, start = points?.[0];
    if (path && start && !rectangle) {
      // From where it begins: the surface goes as far as the line, and not from the corner of the first page on.
      Object.assign(path.ownerSVGElement!.style, { left: start.x + "px", top: start.y + "px" });
      path.setAttribute("d", "M" + points.map(p => p.x - start.x + "," + (p.y - start.y)).join(" L"));
    } else path?.removeAttribute("d");
    setBox(points && rectangle ? boundsFromPoints([points[0], points[points.length - 1]]) : undefined);
  } }), []);
  return <div className="notebook-loop" aria-hidden="true" style={{ transform: `scale(${1 / scale})` }}><div style={{ transform: `scale(${scale})` }}>
    <svg><path ref={line}/></svg>
    {box && <MarqueeBox bounds={box} scale={scale}/>}
  </div></div>;
}

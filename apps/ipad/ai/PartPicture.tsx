import { useLayoutEffect, useRef, useState } from "react";
import type { OverlayShape } from "@/features/document";
import { getShapeBounds } from "@/features/drawing";
import { OverlayShapeReadOnlyView } from "@/components/editor/OverlayCanvasEditorClient";
import type { OverlayAsset } from "@/components/editor/overlay-canvas/types";

/**
 * Figures an answer made, drawn by the same view that draws them on the paper (the page's read-only figures), at
 * the panel's width: the preview looks like what is added.
 */
export function PartPicture({ shapes, assets, label }: { shapes: OverlayShape[]; assets: Record<string, unknown>; label: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);
  const boxes = shapes.map(shape => getShapeBounds(shape));
  const left = Math.min(...boxes.map(b => b.x)), top = Math.min(...boxes.map(b => b.y));
  const w = Math.max(1, Math.max(...boxes.map(b => b.x + b.w)) - left), h = Math.max(1, Math.max(...boxes.map(b => b.y + b.h)) - top);
  const scale = width ? Math.min(1, width / w, 280 / h) : 0;
  return <div ref={frame} role="img" aria-label={label} className="tablet-ask-part-picture" style={{ height: h * scale }}>
    <div className="tablet-ask-part-figures" style={{ width: w, height: h, transform: `scale(${scale})` }}>
      <div style={{ position: "absolute", left: -left, top: -top }}>
        {shapes.map(shape => <OverlayShapeReadOnlyView key={shape.id} shape={shape} assets={assets as Record<string, OverlayAsset>}/>)}
      </div>
    </div>
  </div>;
}

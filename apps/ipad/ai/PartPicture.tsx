import { useLayoutEffect, useRef, useState } from "react";
import type { OverlayShape } from "@/features/document";
import { getShapeBounds } from "@/features/drawing";
import { OverlayShapeReadOnlyView } from "@/components/editor/OverlayCanvasEditorClient";
import type { OverlayAsset } from "@/components/editor/overlay-canvas/types";

/** Room around the figures, so that a border drawn on a part's edge is not cut by the frame. */
const MARGIN = 4;
type Box = { x: number; y: number; w: number; h: number };
/** What puts ink on the paper: lines and fills of the figures, formulas and words, a table's cells. */
const DRAWN = "path, line, polyline, polygon, circle, ellipse, rect, text, .ML__latex, td, img";
const CLEAR = new Set(["none", "transparent", "rgba(0, 0, 0, 0)"]);
/** What of an element can be seen: a graph's curve goes on past its axes, but is cut at the graph's edge. */
function visibleRect(element: Element): DOMRect {
  const rect = element.getBoundingClientRect();
  const frame = element instanceof SVGElement ? element.ownerSVGElement?.getBoundingClientRect() : undefined;
  if (!frame) return rect;
  const left = Math.max(rect.left, frame.left), top = Math.max(rect.top, frame.top);
  return new DOMRect(left, top, Math.min(rect.right, frame.right) - left, Math.min(rect.bottom, frame.bottom) - top);
}
/** Not a figure's invisible area for the pointer, which can be much larger than what is drawn. */
function painted(element: Element): boolean {
  const style = getComputedStyle(element);
  if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") return false;
  // A graph's white plot area is as big as its box; the picture is cut to its axes and curves.
  if (element.classList.contains("graph2d-plot-bg")) return false;
  if (!(element instanceof SVGElement) || element.tagName === "text") return true;
  return !(CLEAR.has(style.stroke) || style.strokeWidth === "0px") || !(CLEAR.has(style.fill) || style.fillOpacity === "0");
}

/**
 * Figures an answer made, drawn by the same view that draws them on the paper (the page's read-only figures), at
 * the panel's width: the preview looks like what is added. The frame is as big as what is drawn, not the parts'
 * boxes: a table's rows grow with what is in them and its outer lines lie on its edges, and a graph's box is wider
 * than its axes.
 */
export function PartPicture({ shapes, assets, label }: { shapes: OverlayShape[]; assets: Record<string, unknown>; label: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const drawn = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const boxes = shapes.map(shape => getShapeBounds(shape));
  const left = Math.min(...boxes.map(b => b.x)), top = Math.min(...boxes.map(b => b.y));
  const bounds: Box = { x: left, y: top,
    w: Math.max(1, Math.max(...boxes.map(b => b.x + b.w)) - left), h: Math.max(1, Math.max(...boxes.map(b => b.y + b.h)) - top) };
  const [seen, setSeen] = useState<Box | null>(null);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);
  // What is drawn, in the parts' own coordinates (their boxes until it has been measured).
  const x0 = seen ? bounds.x + seen.x : bounds.x, y0 = seen ? bounds.y + seen.y : bounds.y;
  const x1 = seen ? x0 + seen.w : bounds.x + bounds.w, y1 = seen ? y0 + seen.h : bounds.y + bounds.h;
  const w = x1 - x0 + 2 * MARGIN, h = y1 - y0 + 2 * MARGIN;
  const scale = width ? Math.min(1, width / w, 280 / h) : 0;
  useLayoutEffect(() => {
    const root = drawn.current;
    if (!root || !scale) return;
    const origin = root.getBoundingClientRect();
    const rects = [...root.querySelectorAll(DRAWN)].filter(painted).map(visibleRect).filter(r => r.width > 0 || r.height > 0);
    if (!rects.length) return;
    const box: Box = {
      x: Math.min(...rects.map(r => r.left)) - origin.left, y: Math.min(...rects.map(r => r.top)) - origin.top,
      w: 0, h: 0,
    };
    box.w = Math.max(...rects.map(r => r.right)) - origin.left - box.x;
    box.h = Math.max(...rects.map(r => r.bottom)) - origin.top - box.y;
    const next = { x: box.x / scale, y: box.y / scale, w: box.w / scale, h: box.h / scale };
    setSeen(old => old && ["x", "y", "w", "h"].every(key => Math.abs(old[key as keyof Box] - next[key as keyof Box]) < 0.5) ? old : next);
  });
  return <div ref={frame} role="img" aria-label={label} className="tablet-ask-part-picture" style={{ height: h * scale }}>
    <div className="tablet-ask-part-figures" style={{ width: w, height: h, transform: `scale(${scale})` }}>
      <div ref={drawn} style={{ position: "absolute", left: bounds.x - x0 + MARGIN, top: bounds.y - y0 + MARGIN }}>
        <div style={{ position: "absolute", left: -bounds.x, top: -bounds.y }}>
          {shapes.map(shape => <OverlayShapeReadOnlyView key={shape.id} shape={shape} assets={assets as Record<string, OverlayAsset>}/>)}
        </div>
      </div>
    </div>
  </div>;
}

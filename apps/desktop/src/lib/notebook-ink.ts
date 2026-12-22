import type { InkPin, InkStyle, OverlayPoint, OverlayShape, SigmaDocument } from "@/features/document";
import { getDefaultPageLayout } from "@/features/document/application/page-layout";
import { clipInk, inkShapes, isTape, scratchOut, type InkPoint, type InkStroke, type ScratchOptions } from "@/features/drawing";
import { createId } from "@/lib/id";

export function eraseInk(shape: InkStroke, point: OverlayPoint, radius: number, whole: boolean) {
  return clipInk(shape, point, radius, whole, () => createId("stroke"));
}

/** What a scribble of the pen leaves of the strokes under it. Nothing comes back when it was handwriting. */
export function scratchInk(points: readonly InkPoint[], strokes: readonly InkStroke[], options: ScratchOptions) {
  return scratchOut(points, strokes, () => createId("stroke"), options);
}

/** One logical stroke is one editable freehand figure. No text marks or block metrics are changed. */
export function createInkStroke(
  points: readonly InkPoint[], brush: InkStyle["brush"], color: string, width: number, pin?: InkPin,
): InkStroke {
  if (!points.length || !points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))
    || !Number.isFinite(width) || width <= 0 || width > 256) throw new RangeError("Invalid ink geometry");
  const { x, y } = points[0];
  const variable = points.some(p => p.pressure !== undefined || p.time !== undefined);
  const samples = variable ? points.flatMap(p => [
    Math.min(1, Math.max(0, p.pressure ?? 0.5)), p.altitude ?? Math.PI / 2, p.azimuth ?? 0, p.time ?? 0,
  ]) : undefined;
  return {
    type: "line", id: createId(brush === "highlighter" ? "highlight" : brush === "tape" ? "tape" : "stroke"),
    x, y, stackLayer: "foreground",
    props: {
      kind: "freehand", closed: false, color, dash: "solid", size: "xl",
      strokeScale: width / 5,
      strokeOpacity: brush === "highlighter" ? 0.37 : brush === "pencil" ? 0.76 : 1,
      points: points.map(p => ({ x: p.x - x, y: p.y - y })),
      ink: { brush, width, ...(pin ? { pin } : {}), ...(samples ? { samples } : {}) },
    },
  };
}

export function withInkShapes(doc: SigmaDocument, shapes: OverlayShape[]): SigmaDocument {
  const layout = doc.pageLayout ?? getDefaultPageLayout();
  const overlay = layout.overlay;
  return {
    ...doc, version: "2.1",
    pageLayout: { ...layout, overlay: {
      ...overlay, overlaySnapshot: { version: 1, assets: {}, ...overlay?.overlaySnapshot, shapes },
    } },
  };
}

/** Reveal is transient study state. Never persist a learner's open tapes. */
export function forTapeExport(doc: SigmaDocument, mode: "cover" | "omit"): SigmaDocument {
  if (mode === "cover" || !inkShapes(doc).some(isTape)) return doc;
  return withInkShapes(doc, inkShapes(doc).filter(shape => !isTape(shape)));
}

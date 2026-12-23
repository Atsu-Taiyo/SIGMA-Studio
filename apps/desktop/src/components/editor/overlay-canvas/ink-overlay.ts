import type { OverlayPoint, PageOverlay, SigmaInk } from "@/features/document";
import { isInk, type InkLine } from "@/features/drawing";
import { expandInkOverlay } from "@/lib/notebook-ink";

/** The line last made for each stroke, by its points. As long as a stroke does not change, they are the same array. */
const made = new WeakMap<readonly OverlayPoint[], InkLine>();

/**
 * The figures of the body with the handwriting as lines, for the editing surface. A stroke which did not change is the
 * very line it was before. Whatever is done to a figure once (checking, placing, drawing) is then not done again to
 * every stroke of a full page each time one is written.
 */
export function openInkOverlay(overlay: PageOverlay, ink: SigmaInk | undefined): PageOverlay {
  const open = expandInkOverlay(overlay, ink), snapshot = open.overlaySnapshot;
  if (open === overlay || !snapshot) return open;
  return { ...open, overlaySnapshot: { ...snapshot, shapes: snapshot.shapes.map(shape => isInk(shape) ? unchanged(shape) : shape) } };
}

function unchanged(line: InkLine): InkLine {
  const { points } = line.props, before = made.get(points);
  if (before && sameLayer(before, line)) return before;
  made.set(points, line);
  return line;
}

/** The stroke itself says everything else about its line. */
const sameLayer = (a: InkLine, b: InkLine) => a.props.ink.layerId === b.props.ink.layerId && a.props.ink.chunkId === b.props.ink.chunkId
  && a.stackLayer === b.stackLayer && a.parentId === b.parentId && a.locked === b.locked && a.hidden === b.hidden && a.opacity === b.opacity;

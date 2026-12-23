import type { SigmaDocument, OverlayPoint, PageOverlay, SigmaInk } from "@/features/document";
import { isInk, type InkLine } from "@/features/drawing";
import { settleNotebookSections } from "@/lib/notebook";
import { addInkStrokes, allInkStrokes, expandInkOverlay, foldInkOverlay, inkShapes, withBodyShapes, withInkShapes } from "@/lib/notebook-ink";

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

/**
 * What the figure layer wrote over `before`, with the handwriting back in its chunks. The layer returns lines without
 * the layers they came from. Folded alone, every edit of a figure would cut all the ink into new chunks, and a shared
 * note would send each stroke again as a new one.
 */
export function foldFigureLayer(written: SigmaDocument, before: SigmaDocument): SigmaDocument {
  const shapesOf = (doc: SigmaDocument) => doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [], shapes = shapesOf(written);
  if (!written.ink || shapes.some(shape => shape.type === "inkLayer")) return foldInkOverlay(written);
  return withInkShapes(withBodyShapes(written, shapesOf(before)), shapes);
}

/**
 * A stroke on top of everything, where `withInkShapes` puts one that comes last. The strokes which are there are not
 * gone through: many written in a row on a full page would wait for that each time. A settled note stays settled.
 */
export function addStroke(doc: SigmaDocument, line: InkLine): SigmaDocument {
  const [start] = line.props.points;
  // One which does not begin at its own place, as a piece left by the eraser, has its pin moved there.
  if (!start || start.x || start.y) return settleNotebookSections(withInkShapes(doc, [...inkShapes(doc), line]));
  const alone = withInkShapes({ ...doc, ink: undefined, pageLayout: undefined }, [line]), layer = topShape(alone)!, top = topShape(doc);
  const goesOn = top?.type === "inkLayer" && layer.type === "inkLayer" && (top.stackLayer ?? "foreground") === (layer.stackLayer ?? "foreground")
    && top.parentId === layer.parentId && top.locked === layer.locked && top.hidden === layer.hidden && top.opacity === layer.opacity;
  return settleNotebookSections(addInkStrokes(doc, allInkStrokes(alone), goesOn ? { chunkId: top.props.chunkId } : { layer }));
}
const topShape = (doc: SigmaDocument) => doc.pageLayout?.overlay?.overlaySnapshot?.shapes?.at(-1);

import type { OverlayShape, SigmaDocument } from "@/features/document";
import { INK_CHUNK_MAX_BYTES, INK_CHUNK_MAX_STROKES, inkChunkBytes, inkLayerIdFor } from "@/features/document/model/notebook-validation";
import { isInk } from "@/features/drawing/ink";
import { createId } from "@/lib/id";
import { withBodyShapes, withInkShapes } from "@/lib/notebook-ink";

/**
 * `withInkShapes` for a note that gets all of its handwriting at once and has none yet, as one from another app.
 *
 * `withInkShapes` divides a chunk that is over its limit by weighing all of it again for each stroke, which takes seconds when there
 * are thousands, and lays what is over on top of everything. Here each stroke is weighed once and told its chunk beforehand, so that
 * no chunk is over its limit and every stroke stays where it was in the order.
 *
 * `names` are the ids of the chunks in their order, for a note that has to be the same each time it is read.
 */
export function withImportedInk(document: SigmaDocument, shapes: readonly OverlayShape[], names?: readonly string[]): SigmaDocument {
  if (document.ink || !shapes.some(isInk)) return withInkShapes(document, shapes, undefined, { reuse: names });
  const empty: SigmaDocument = { ...document, content: [], pageLayout: undefined };
  const frame = inkChunkBytes({ id: "", strokes: [] });
  const layers: OverlayShape[] = [];
  let look: string | undefined, chunkId = "", strokes = 0, bytes = 0;
  const lines = shapes.map(shape => {
    if (!isInk(shape)) { look = undefined; return shape; }
    const { stackLayer = "foreground", parentId, locked, hidden, opacity } = shape;
    const own = JSON.stringify([stackLayer, parentId, locked, hidden, opacity]);
    // The stroke as it is stored, and the comma before it.
    const size = inkChunkBytes({ ...withInkShapes(empty, [shape]).ink!.chunks[0], id: "" }) - frame + 1;
    if (own !== look || strokes === INK_CHUNK_MAX_STROKES || bytes + size > INK_CHUNK_MAX_BYTES) {
      look = own;
      chunkId = names?.[layers.length] ?? createId("ink_chunk");
      layers.push({ id: inkLayerIdFor(chunkId), type: "inkLayer", x: 0, y: 0, props: { chunkId } });
      strokes = 0;
      bytes = inkChunkBytes({ id: chunkId, strokes: [] }) - 1;
    }
    strokes++;
    bytes += size;
    return { ...shape, props: { ...shape.props, ink: { ...shape.props.ink, chunkId } } };
  });
  return withInkShapes(withBodyShapes({ ...document, ink: { chunks: [] } }, layers), lines);
}

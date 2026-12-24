import { calculateReserveSpaceGaps } from "../page-canvas/layout-measure";
import {
  measureBlockTops,
  resolveShapesPosition,
  type MeasuredBlock,
  type OverlayBlockGapMap
} from "./anchor";
import {
  areOverlayAnchorsEqual,
  reanchorShapesAgainstMeasuredBlocks,
  withAncestorGroupIds
} from "./reanchor-model";
import type {
  OverlayShape
} from "./types";

const ROUNDING_PX = 0.01;

export function reanchorShapesAgainstCanvas(
  shapes: OverlayShape[],
  canvasEl: HTMLDivElement | null,
  coordHeight: number,
  coordWidth: number,
  blockAnchorScope: ParentNode | null = null,
  /**
   * The last block measurement in overlay coordinates: the lines the shapes' x/y come from, and where a block now
   * folded away was drawn.
   */
  lastDrawn?: ReadonlyMap<string, MeasuredBlock> | null,
  /** Shapes this derived rewrite leaves as stored (`OverlayEditPolicy.preservedShapeIds`). */
  preservedShapeIds?: ReadonlySet<string>,
  { base, linesAreSettled = true }: {
    /** What this layer wrote last: only the shapes it changed since get their anchor worked out again. */
    base?: readonly OverlayShape[];
    /** Whether the lines of the body stay where they are drawn now (`usePageCanvasMeasurement`). */
    linesAreSettled?: boolean;
  } = {},
): OverlayShape[] {
  if (!canvasEl) {
    return shapes;
  }

  const scope = blockAnchorScope ?? canvasEl.closest(".page-canvas") ?? canvasEl.ownerDocument;
  const { rects, ordered } = measureBlockTops(canvasEl, scope, coordHeight, coordWidth, lastDrawn);
  if (ordered.length === 0) {
    return shapes;
  }

  const gaps = calculateReserveSpaceGaps(shapes);
  return reanchorShapesAgainstMeasuredBlocks(shapes, ordered, gaps, preservedShapeIds, {
    touchedShapeIds: base && getTouchedShapeIds(shapes, base, lastDrawn?.size ? lastDrawn : rects, gaps),
    linesAreSettled,
  });
}

/**
 * The shapes this layer changed since it last wrote them, and the groups they sit in. The x/y of a shape on a block is
 * only a copy of where its anchor put it, and follows the text, so it is compared with that place, not with the copy
 * written last. A group's own x/y comes from its members.
 */
function getTouchedShapeIds(
  shapes: OverlayShape[],
  base: readonly OverlayShape[],
  placedBy: ReadonlyMap<string, MeasuredBlock>,
  gaps: OverlayBlockGapMap,
): Set<string> {
  const written = new Map(base.map((shape) => [shape.id, shape]));
  const anchored = resolveShapesPosition(shapes, placedBy, gaps);
  const touched = shapes.filter((shape, index) => {
    const before = written.get(shape.id);
    if (!before || before.parentId !== shape.parentId || before.anchor?.type !== shape.anchor?.type ||
      !areOverlayAnchorsEqual(before.anchor, shape.anchor)) {
      return true;
    }
    const place = shape.anchor?.type === "block" ? anchored[index] : before;
    return shape.type !== "group" &&
      (Math.abs(shape.x - place.x) > ROUNDING_PX || Math.abs(shape.y - place.y) > ROUNDING_PX);
  });
  return withAncestorGroupIds(shapes, new Set(touched.map(({ id }) => id)));
}

export function anchorMeasurementKey(blocks: MeasuredBlock[]): string {
  return blocks
    .map((block) => [
      block.id,
      Math.round(block.top * 10) / 10,
      block.left === undefined ? "" : Math.round(block.left * 10) / 10,
      block.width === undefined ? "" : Math.round(block.width * 10) / 10,
      block.height === undefined ? "" : Math.round(block.height * 10) / 10,
      block.lines?.map((line) => [
        line.index,
        Math.round(line.top * 10) / 10,
        Math.round(line.height * 10) / 10,
      ].join("/")).join(",") ?? "",
      // 畳んだブロックは最後に描かれていた幾何のまま残るので、印の差も鍵に入れる (`undrawn-blocks.ts`)。
      block.undrawn ? "undrawn" : "",
    ].join(":"))
    .join("|");
}
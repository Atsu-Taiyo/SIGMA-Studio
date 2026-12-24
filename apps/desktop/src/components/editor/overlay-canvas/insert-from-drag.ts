import {
  isConnector,
  type DrawingPoint,
  type OverlayShapeStyleDefaults,
} from "@/features/drawing";
import { createOverlayShapeId } from "./ids";
import type { InsertTool } from "./interaction-mode";
import { buildInsertShape } from "./shapes/create-shape";
import {
  createGraphAnnotationLabelShapeEntries,
  createGraphFormulaLabelShapeEntries,
  createGraphPointLabelShapeEntries
} from "./shapes/graph";
import {
  clearMaterializedGraphLabelTexts,
  withGraphAnnotationLabelTextShapeIds,
  withGraphLabelTextShapeIds,
  withGraphPointLabelTextShapeIds
} from "./shapes/graph-labels";
import type { OverlayPoint, OverlayShape, OverlayShapeId } from "./types";

/** A drag shorter than this on the page was a click. */
const INSERT_DRAG_MIN_PX = 4;

/** Whether a drag of the tool was too short to place anything. A click places a table. */
export function isInsertDragTooShort(tool: InsertTool, start: OverlayPoint, end: OverlayPoint): boolean {
  return tool.command !== "table" && Math.hypot(end.x - start.x, end.y - start.y) < INSERT_DRAG_MIN_PX;
}

export interface InsertFromDragOptions {
  points?: OverlayPoint[];
  closed?: boolean;
  /** The remembered style, already filtered for this tool (`pickStyleDefaultsForInsert`). */
  styleDefaults?: Partial<OverlayShapeStyleDefaults>;
  /** The size of the page canvas, which the labels of a graph stay inside. */
  canvas: { width: number; height: number };
  /** The group which is being edited, and which the new shape belongs to. */
  parentId?: OverlayShapeId;
}

/**
 * What a drag of an insertion tool puts on the page: the shape itself, and after it the labels a graph owns. The
 * canvas of the editor of the material and the notebook of the iPad (`notebook/use-placement.ts`) both make it here.
 */
export function shapesFromInsertDrag(
  tool: InsertTool,
  start: DrawingPoint,
  end: DrawingPoint,
  { points, closed = false, styleDefaults, canvas, parentId }: InsertFromDragOptions,
): [OverlayShape, ...OverlayShape[]] | null {
  const baseShape = buildInsertShape(tool, start, end, tool.draftShapeId ?? createOverlayShapeId(), points, closed, styleDefaults);
  if (!baseShape) {
    return null;
  }
  if (isConnector(baseShape)) {
    if (start.connection) baseShape.props.startConnection = start.connection;
    if (end.connection) baseShape.props.endConnection = end.connection;
  }
  const withActiveParent = <T extends OverlayShape>(nextShape: T): T => (
    parentId ? { ...nextShape, parentId } as T : nextShape
  );
  const shape = withActiveParent(baseShape);
  if (shape.type !== "graph2dShape") {
    return [shape];
  }

  const labelShapeEntries = createGraphFormulaLabelShapeEntries(shape, createOverlayShapeId, canvas);
  const pointLabelShapeEntries = createGraphPointLabelShapeEntries(shape, createOverlayShapeId);
  const annotationLabelShapeEntries = createGraphAnnotationLabelShapeEntries(shape, createOverlayShapeId);
  let insertedShape = shape;
  if (labelShapeEntries.length > 0) {
    insertedShape = withGraphLabelTextShapeIds(insertedShape, Object.fromEntries(
      labelShapeEntries.map((entry) => [entry.curveId, entry.shape.id]),
    ));
  }
  if (pointLabelShapeEntries.length > 0) {
    insertedShape = withGraphPointLabelTextShapeIds(insertedShape, Object.fromEntries(
      pointLabelShapeEntries.map((entry) => [entry.pointId, entry.shape.id]),
    ));
  }
  if (annotationLabelShapeEntries.length > 0) {
    insertedShape = withGraphAnnotationLabelTextShapeIds(insertedShape, Object.fromEntries(
      annotationLabelShapeEntries.map((entry) => [entry.annotationId, entry.shape.id]),
    ));
  }
  return [
    clearMaterializedGraphLabelTexts(insertedShape),
    ...[...labelShapeEntries, ...pointLabelShapeEntries, ...annotationLabelShapeEntries]
      .map((entry) => withActiveParent(entry.shape)),
  ];
}

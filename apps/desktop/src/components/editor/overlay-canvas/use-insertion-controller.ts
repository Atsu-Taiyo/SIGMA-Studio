"use client";
import {
  upsertShape
} from "@/features/document";
import {
  type DrawingPoint,
  isOverlayRichTextShape,
  pickStyleDefaultsForInsert,
  removeNearDuplicateDrawingPoints
} from "@/features/drawing";
import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  useCallback
} from "react";
import {
  type OverlayChangeOptions
} from "../page-overlay-types";
import { chartInsertForTable } from "./chart-shape-edits";
import {
  getGroupShape,
  normalizeOverlayGroups
} from "./grouping";
import { shapesFromInsertDrag } from "./insert-from-drag";
import {
  type InsertTool,
  type OverlayInteractionAction
} from "./interaction-mode";
import { rememberCalloutCornerRadius } from "./remembered-callout-radius";
import { readRememberedShapeStyle } from "./remembered-shape-style";
import {
  TABLE_SHAPE_TYPE
} from "./shapes/table";
import type {
  OverlayPoint,
  OverlayShape,
  OverlayShapeId
} from "./types";

export interface Dependencies {
  lastCalloutCornerRadiusRef: RefObject<number>;
  focusedGroupIdRef: RefObject<string | null>;
  shapesRef: RefObject<OverlayShape[]>;
  canvasWidthRef: RefObject<number>;
  canvasHeightRef: RefObject<number>;
  explicitlySavedShapeStatesRef: RefObject<WeakSet<OverlayShape[]>>;
  insertedTableFocusRef: RefObject<string | null>;
  /** A text box was placed, and nothing is written in it yet (`useNewTextBoxes`). */
  onTextBoxPlaced: (id: OverlayShapeId) => void;
  setShapes: Dispatch<SetStateAction<OverlayShape[]>>;
  selectKnownShape: (shape: OverlayShape, options?: { editing?: boolean; }) => void;
  commitOverlayChangeNow: (options?: OverlayChangeOptions) => void;
  queueOverlaySave: (options?: OverlayChangeOptions) => void;
  setSelectedShapeIds: (ids: OverlayShapeId[]) => void;
  transitionMode: (action: OverlayInteractionAction) => void;
  clearSnapGuides: () => void;
}

export function useOverlayInsertionController({
  lastCalloutCornerRadiusRef,
  focusedGroupIdRef,
  shapesRef,
  canvasWidthRef,
  canvasHeightRef,
  explicitlySavedShapeStatesRef,
  insertedTableFocusRef,
  onTextBoxPlaced,
  setShapes,
  selectKnownShape,
  commitOverlayChangeNow,
  queueOverlaySave,
  setSelectedShapeIds,
  transitionMode,
  clearSnapGuides,
}: Dependencies) {

  const createShapeFromInsertDrag = useCallback((
    tool: InsertTool,
    start: DrawingPoint,
    end: DrawingPoint,
    points?: OverlayPoint[],
    closed = false,
  ): OverlayShapeId | null => {
    const resolvedTool = tool.command === "callout" && tool.calloutRadius === undefined
      ? { ...tool, calloutRadius: lastCalloutCornerRadiusRef.current }
      : tool;
    const activeGroupId = focusedGroupIdRef.current && getGroupShape(shapesRef.current, focusedGroupIdRef.current)
      ? focusedGroupIdRef.current
      : undefined;
    const inserted = shapesFromInsertDrag(resolvedTool, start, end, {
      points,
      closed,
      styleDefaults: pickStyleDefaultsForInsert(resolvedTool.command, readRememberedShapeStyle()),
      canvas: { width: canvasWidthRef.current, height: canvasHeightRef.current },
      parentId: activeGroupId,
    });
    if (!inserted) {
      return null;
    }
    const [insertedShape] = inserted;
    // Nothing is learned here on purpose. The shape that comes back also carries the builder's own
    // fallbacks (a sector's shading, an arrow's head), and storing those would turn one shape's
    // design into every later shape's default. Only a toolbar change is a choice.
    if (insertedShape.type === "callout") {
      lastCalloutCornerRadiusRef.current = insertedShape.props.radius;
      rememberCalloutCornerRadius(insertedShape.props.radius);
    }

    let nextShapes = shapesRef.current;
    for (const shape of inserted) {
      nextShapes = upsertShape(nextShapes, shape);
    }
    nextShapes = normalizeOverlayGroups(nextShapes);
    shapesRef.current = nextShapes;
    if (isOverlayRichTextShape(insertedShape)) {
      explicitlySavedShapeStatesRef.current.add(nextShapes);
    }
    if (insertedShape.type === TABLE_SHAPE_TYPE) insertedTableFocusRef.current = insertedShape.id;
    if (insertedShape.type === "text") onTextBoxPlaced(insertedShape.id);
    setShapes(nextShapes);
    selectKnownShape(insertedShape, { editing: isOverlayRichTextShape(insertedShape) });
    if (isOverlayRichTextShape(insertedShape)) {
      commitOverlayChangeNow();
    } else {
      queueOverlaySave();
    }
    return insertedShape.id;
  }, [canvasHeightRef, canvasWidthRef, commitOverlayChangeNow, explicitlySavedShapeStatesRef, focusedGroupIdRef, insertedTableFocusRef, lastCalloutCornerRadiusRef, onTextBoxPlaced, queueOverlaySave, selectKnownShape, setShapes, shapesRef]);

  /**
   * Creates a chart from an existing table and selects it.
   *
   * The chart is placed directly beneath the table and clamped into the canvas. It carries **no
   * anchor of its own** — only x/y — because `emitOverlayChange` re-anchors against the canvas on
   * the way out. Writing an anchor here as well is the "x/y and anchor offset held twice" trap:
   * one of the two silently wins on the next save and the shape jumps back.
   */
  const createChartFromTable = useCallback((tableShapeId: OverlayShapeId) => {
    const tableShape = shapesRef.current.find((shape) => shape.id === tableShapeId);
    if (tableShape?.type !== "tableShape") {
      return;
    }
    const { tool, start, end } = chartInsertForTable(tableShape, { width: canvasWidthRef.current, height: canvasHeightRef.current });
    const shapeId = createShapeFromInsertDrag(tool, start, end);
    if (shapeId) {
      // Selected, not opened for editing: a chart is configured from its floating panel, and the
      // author's next move is normally to place it rather than to change its settings.
      setSelectedShapeIds([shapeId]);
    }
  }, [canvasHeightRef, canvasWidthRef, createShapeFromInsertDrag, setSelectedShapeIds, shapesRef]);

  const finishCurveDrawing = useCallback((tool: InsertTool, points: OverlayPoint[], closed = false) => {
    const finalPoints = removeNearDuplicateDrawingPoints(points, 2);
    if (finalPoints.length < (tool.command === "threePointArc" ? 3 : 2)) {
      return false;
    }

    const start = finalPoints[0];
    const end = finalPoints[finalPoints.length - 1];
    const shapeId = createShapeFromInsertDrag(tool, start, end, finalPoints, closed);
    if (!shapeId) {
      return false;
    }
    transitionMode({ type: "setTool", tool: { kind: "select" } });
    clearSnapGuides();
    return true;
  }, [clearSnapGuides, createShapeFromInsertDrag, transitionMode]);
  return { createShapeFromInsertDrag, finishCurveDrawing, createChartFromTable };
}

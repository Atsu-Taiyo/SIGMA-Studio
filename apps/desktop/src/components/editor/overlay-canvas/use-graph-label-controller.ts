"use client";
import {
  SELECT_OVERLAY_CHART_EVENT,
  type SelectedOverlayChart
} from "@/components/editor/EditorSettings";
import {
  resolveChartData,
  type SigmaChartSpec
} from "@/features/document";
import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  useCallback,
  useEffect
} from "react";
import {
  type OverlayChangeOptions
} from "../page-overlay-types";
import {
  type OverlayInteractionAction
} from "./interaction-mode";
import { setGraphAxisLabel, setGraphAxisLabelVisible, setGraphFormulaLabelVisible } from "./graph-shape-edits";
import type {
  OverlayGraphAxisLabelKey,
  OverlayShape,
  OverlayShapeId
} from "./types";
import { useOverlayGraph2DController } from "./use-graph2d-controller";

export interface Dependencies {
  setShapes: Dispatch<SetStateAction<OverlayShape[]>>;
  canvasWidthRef: RefObject<number>;
  canvasHeightRef: RefObject<number>;
  shapesRef: RefObject<OverlayShape[]>;
  queueOverlaySave: (options?: OverlayChangeOptions) => void;
  selectedIds: string[];
  shapes: OverlayShape[];
  originPickShapeId: string | null;
  graphFillPickShapeId: string | null;
  setSelectedShapeIds: (ids: OverlayShapeId[]) => void;
  transitionMode: (action: OverlayInteractionAction) => void;
}

export function useOverlayGraphLabelController({
  setShapes,
  canvasWidthRef,
  canvasHeightRef,
  shapesRef,
  queueOverlaySave,
  selectedIds,
  shapes,
  originPickShapeId,
  graphFillPickShapeId,
  setSelectedShapeIds,
  transitionMode,
}: Dependencies) {

  const setGraphCurveFormulaLabelTextVisible = useCallback((shapeId: OverlayShapeId, curveId: string, visible: boolean) => {
    setShapes((current) => {
      const next = setGraphFormulaLabelVisible(current, shapeId, curveId, visible, { width: canvasWidthRef.current, height: canvasHeightRef.current });
      if (next !== current) shapesRef.current = next;
      return next;
    });
    queueOverlaySave();
  }, [canvasHeightRef, canvasWidthRef, queueOverlaySave, setShapes, shapesRef]);

  const setGraphAxisLabelTextVisible = useCallback((shapeId: OverlayShapeId, key: OverlayGraphAxisLabelKey, visible: boolean) => {
    setShapes((current) => {
      const next = setGraphAxisLabelVisible(current, shapeId, key, visible);
      if (next !== current) shapesRef.current = next;
      return next;
    });
    queueOverlaySave();
  }, [queueOverlaySave, setShapes, shapesRef]);

  const setGraphAxisLabelText = useCallback((shapeId: OverlayShapeId, key: OverlayGraphAxisLabelKey, text: string) => {
    setShapes((current) => {
      const next = setGraphAxisLabel(current, shapeId, key, text);
      if (next !== current) shapesRef.current = next;
      return next;
    });
    queueOverlaySave();
  }, [queueOverlaySave, setShapes, shapesRef]);

  /**
   * Announces the selected chart to the shell, which owns the floating settings panel.
   *
   * The shell bails on an equal payload (`areSelectedOverlayChartsEqual`). Without that guard this
   * effect — which depends on `shapes` — dispatches on every commit, the shell calls `setState`, and
   * the two re-render each other indefinitely.
   */
  const handleChartSpecChange = useCallback((shapeId: OverlayShapeId, spec: SigmaChartSpec) => {
    setShapes((current) => {
      const next = current.map((shape) => (
        shape.id === shapeId && shape.type === "chartShape"
          ? { ...shape, props: { ...shape.props, spec } }
          : shape
      ));
      shapesRef.current = next;
      return next;
    });
    queueOverlaySave();
  }, [queueOverlaySave, setShapes, shapesRef]);

  useEffect(() => {
    const selected = selectedIds.length === 1
      ? shapes.find((shape) => shape.id === selectedIds[0])
      : undefined;
    if (selected?.type !== "chartShape") {
      window.dispatchEvent(new CustomEvent<SelectedOverlayChart | null>(SELECT_OVERLAY_CHART_EVENT, { detail: null }));
      return;
    }
    const sourceTable = selected.props.sourceTableShapeId
      ? shapes.find((shape) => shape.id === selected.props.sourceTableShapeId)
      : undefined;
    const table = sourceTable?.type === "tableShape" ? sourceTable.props.table : null;
    window.dispatchEvent(new CustomEvent<SelectedOverlayChart | null>(SELECT_OVERLAY_CHART_EVENT, {
      detail: {
        shapeId: selected.id,
        spec: selected.props.spec,
        data: resolveChartData(selected.props, table),
        linked: table !== null,
        onSpecChange: (spec) => handleChartSpecChange(selected.id, spec),
      },
    }));
  }, [handleChartSpecChange, selectedIds, shapes]);

  useOverlayGraph2DController({
    shapes, selectedIds, shapesRef, setShapes, originPickShapeId, graphFillPickShapeId,
    setSelectedShapeIds, transitionMode, setGraphAxisLabelText,
    setGraphAxisLabelTextVisible, setGraphCurveFormulaLabelTextVisible,
  });
}

"use client";

import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import { SELECT_OVERLAY_GRAPH_EVENT, type SelectedOverlayGraph } from "../EditorSettings";
import type { OverlayGraphAxisLabelKey, OverlayShape, OverlayShapeId } from "./types";
import type { OverlayInteractionAction } from "./interaction-mode";
import { getSelectedGraphShapeForSettings } from "./shapes/graph-labels";
import { changeGraphSpec, graphSettingsView } from "./graph-shape-edits";

interface Graph2DControllerDependencies {
  shapes: OverlayShape[];
  selectedIds: OverlayShapeId[];
  shapesRef: RefObject<OverlayShape[]>;
  setShapes: Dispatch<SetStateAction<OverlayShape[]>>;
  originPickShapeId: OverlayShapeId | null;
  graphFillPickShapeId: OverlayShapeId | null;
  setSelectedShapeIds: (ids: OverlayShapeId[]) => void;
  transitionMode: (action: OverlayInteractionAction) => void;
  setGraphAxisLabelText: (id: OverlayShapeId, key: OverlayGraphAxisLabelKey, text: string) => void;
  setGraphAxisLabelTextVisible: (id: OverlayShapeId, key: OverlayGraphAxisLabelKey, visible: boolean) => void;
  setGraphCurveFormulaLabelTextVisible: (id: OverlayShapeId, curveId: string, visible: boolean) => void;
}

/** Owns settings-panel selection, graph edits and synchronization of canonical graph-owned labels. */
export function useOverlayGraph2DController({
  shapes, selectedIds, shapesRef, setShapes, originPickShapeId, graphFillPickShapeId,
  setSelectedShapeIds, transitionMode, setGraphAxisLabelText,
  setGraphAxisLabelTextVisible, setGraphCurveFormulaLabelTextVisible,
}: Graph2DControllerDependencies): void {
  useEffect(() => {
    const selectedShape = getSelectedGraphShapeForSettings(shapes, selectedIds);
    if (!selectedShape) {
      window.dispatchEvent(new CustomEvent<SelectedOverlayGraph | null>(SELECT_OVERLAY_GRAPH_EVENT, { detail: null }));
      return;
    }

    const shapeId = selectedShape.id;
    const detail: SelectedOverlayGraph = {
      ...graphSettingsView(selectedShape, shapes),
      pickingOrigin: originPickShapeId === shapeId,
      pickingFill: graphFillPickShapeId === shapeId,
      onSpecChange: (nextSpec) => {
        setShapes((current) => {
          const next = changeGraphSpec(current, shapeId, nextSpec);
          if (next !== current) shapesRef.current = next;
          return next;
        });
      },
      onStartOriginPick: () => {
        setSelectedShapeIds([shapeId]);
        transitionMode({ type: "pickOrigin", shapeId });
      },
      onStartFillPick: () => {
        setSelectedShapeIds([shapeId]);
        transitionMode(graphFillPickShapeId === shapeId ? { type: "select" } : { type: "pickGraphFill", shapeId });
      },
      onAxisLabelChange: (key, visible) => setGraphAxisLabelTextVisible(shapeId, key, visible),
      onAxisLabelTextChange: (key, text) => setGraphAxisLabelText(shapeId, key, text),
      onFormulaLabelChange: (curveId, visible) => setGraphCurveFormulaLabelTextVisible(shapeId, curveId, visible),
      onStartCrop: () => {
        setSelectedShapeIds([shapeId]);
        transitionMode({ type: "editGraph", shapeId });
      },
      onClose: () => setSelectedShapeIds([]),
    };

    window.dispatchEvent(new CustomEvent<SelectedOverlayGraph | null>(SELECT_OVERLAY_GRAPH_EVENT, { detail }));
  }, [
    graphFillPickShapeId,
    originPickShapeId,
    selectedIds,
    setGraphAxisLabelText,
    setGraphAxisLabelTextVisible,
    setGraphCurveFormulaLabelTextVisible,
    setSelectedShapeIds,
    shapes,
    setShapes,
    shapesRef,
    transitionMode,
  ]);

  useEffect(() => {
    return () => {
      window.dispatchEvent(new CustomEvent<SelectedOverlayGraph | null>(SELECT_OVERLAY_GRAPH_EVENT, { detail: null }));
    };
  }, []);

}

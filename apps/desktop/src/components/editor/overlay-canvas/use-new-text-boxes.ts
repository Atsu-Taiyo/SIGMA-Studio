"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";

import { removeShapes } from "@/features/document";
import { isBlankTextBox } from "@/features/drawing";

import { OwnSurfacesContext } from "../editor-input-context";
import { LEAVE_OVERLAY_EVENT, type OverlayChangeOptions } from "../page-overlay-types";
import { getIdsWithDescendants, isShapeEditPolicyLockedInTree, isShapeLockedInTree, normalizeOverlayGroups } from "./grouping";
import { getEditingShapeId, type OverlayInteractionAction, type OverlayInteractionMode } from "./interaction-mode";
import type { OverlayShape, OverlayShapeId } from "./types";

interface Dependencies {
  canvasRef: RefObject<HTMLElement | null>;
  selectedIds: OverlayShapeId[];
  selectedIdsRef: RefObject<OverlayShapeId[]>;
  setSelectedShapeIds: (ids: OverlayShapeId[]) => void;
  modeRef: RefObject<OverlayInteractionMode>;
  transitionMode: (action: OverlayInteractionAction) => void;
  shapesRef: RefObject<OverlayShape[]>;
  setShapes: Dispatch<SetStateAction<OverlayShape[]>>;
  explicitlySavedShapeStatesRef: RefObject<WeakSet<OverlayShape[]>>;
  editPolicyLockedShapeIdsRef: RefObject<ReadonlySet<string>>;
  commitOverlayChangeNow: (options?: OverlayChangeOptions) => void;
}

/**
 * A text box which was just placed goes away again when it is left with nothing in it. Nobody would see it on the page, and
 * a press on what looks like empty paper would choose it. It is left when it is not chosen any more, and with the canvas or
 * the document. A box which was left with something in it is not new any more: emptied later, it stays.
 *
 * Returns what the insertion tells of a box which it placed.
 */
export function useNewTextBoxes({
  canvasRef,
  selectedIds,
  selectedIdsRef,
  setSelectedShapeIds,
  modeRef,
  transitionMode,
  shapesRef,
  setShapes,
  explicitlySavedShapeStatesRef,
  editPolicyLockedShapeIdsRef,
  commitOverlayChangeNow,
}: Dependencies): (id: OverlayShapeId) => void {
  const ownSurfaces = useContext(OwnSurfacesContext);
  const newIdsRef = useRef(new Set<OverlayShapeId>());
  const chosenIdsRef = useRef<OverlayShapeId[]>([]);

  const leave = useCallback((ids: Iterable<OverlayShapeId>) => {
    const leftIds = new Set([...ids].filter((id) => newIdsRef.current.has(id)));
    for (const id of leftIds) newIdsRef.current.delete(id);
    const shapes = shapesRef.current;
    const blankIds = shapes.filter((shape) => (
      leftIds.has(shape.id)
      && isBlankTextBox(shape)
      && !isShapeLockedInTree(shapes, shape)
      && !isShapeEditPolicyLockedInTree(shapes, shape, editPolicyLockedShapeIdsRef.current)
    )).map(({ id }) => id);
    if (blankIds.length === 0) {
      return;
    }

    const next = normalizeOverlayGroups(removeShapes(shapes, blankIds));
    shapesRef.current = next;
    explicitlySavedShapeStatesRef.current.add(next);
    setShapes(next);
    // It belongs to the step which placed the box or changed it last: that nothing was written is no step of its own.
    commitOverlayChangeNow({ history: "coalesce" });
    const remainingIds = new Set(next.map(({ id }) => id));
    if (selectedIdsRef.current.some((id) => !remainingIds.has(id))) {
      setSelectedShapeIds(selectedIdsRef.current.filter((id) => remainingIds.has(id)));
    }
    if (blankIds.includes(getEditingShapeId(modeRef.current) ?? "")) {
      transitionMode({ type: "select" });
    }
  }, [commitOverlayChangeNow, editPolicyLockedShapeIdsRef, explicitlySavedShapeStatesRef, modeRef, selectedIdsRef, setSelectedShapeIds, setShapes, shapesRef, transitionMode]);

  // Compared with what was chosen before, and not with the new boxes: one may be placed after the choice which is seen here.
  useEffect(() => {
    const chosenBefore = chosenIdsRef.current;
    const chosenIds = getIdsWithDescendants(shapesRef.current, selectedIds);
    chosenIdsRef.current = chosenIds;
    leave(chosenBefore.filter((id) => !chosenIds.includes(id)));
  }, [leave, selectedIds, shapesRef]);

  useEffect(() => {
    const leaveAll = () => leave(newIdsRef.current);
    ownSurfaces?.addEventListener(LEAVE_OVERLAY_EVENT, leaveAll);
    return () => ownSurfaces?.removeEventListener(LEAVE_OVERLAY_EVENT, leaveAll);
  }, [leave, ownSurfaces]);

  // Only when the canvas is gone: effects are also cleaned up for a function which is a new one, and in Strict Mode for
  // nothing at all, while a box waits for its first letter.
  const leaveRef = useRef(leave);
  useLayoutEffect(() => {
    leaveRef.current = leave;
  }, [leave]);
  useEffect(() => {
    const canvas = canvasRef.current;
    const newIds = newIdsRef.current;
    return () => {
      if (!canvas?.isConnected) leaveRef.current(newIds);
    };
  }, [canvasRef]);

  return useCallback((id) => {
    newIdsRef.current.add(id);
  }, []);
}

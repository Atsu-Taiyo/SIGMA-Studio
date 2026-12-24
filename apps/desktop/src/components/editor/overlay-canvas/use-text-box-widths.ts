"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from "react";

import type { OverlayTextBlock, PageMetrics } from "@/features/document";
import { createTextBoxFollower, textBoxSpan } from "@/features/drawing";

import { findOverlayShapeElement } from "../page-canvas/comment-geometry";
import type { OverlayChangeHistory } from "../page-overlay-types";
import { onceFontsAreLoaded } from "../text-flow/measured-fonts";
import { placementArea } from "./figure-placement";
import { measureOverlayTextNaturalWidth } from "./text-shape-measure";
import type { OverlayShape, OverlayShapeId, OverlayShapePatch } from "./types";
import { areOverlayTextBlocksEqual } from "./use-shape-editor-controller";

type UpdateShape = (patch: OverlayShapePatch, options?: { commit?: boolean; history?: OverlayChangeHistory }) => void;

/**
 * Text boxes on the canvas which follow their text (`createTextBoxFollower`). The editor of the one which is written in
 * asks for its span here. One which is chosen and not opened follows what the toolbar does to its letters, when that is
 * done through `updateChosenText`.
 */
export function useTextBoxWidths({ shapes, shapesRef, canvasRef, backgroundLayer, metrics, sheetX = 0, updateShape }: {
  /** As they are drawn. */
  shapes: OverlayShape[];
  shapesRef: RefObject<OverlayShape[]>;
  canvasRef: RefObject<HTMLElement | null>;
  /** Boxes behind the text are drawn there instead. */
  backgroundLayer?: HTMLElement | null;
  /** Left out on a board, which has no edge. */
  metrics?: PageMetrics;
  /** Where the sheet begins, when that is not where the canvas does. */
  sheetX?: number;
  updateShape: UpdateShape;
}) {
  const paper = useMemo(() => metrics && placementArea(metrics, { x: sheetX, y: 0 }), [metrics, sheetX]);
  const findShape = useCallback((id: OverlayShapeId) => shapesRef.current.find((shape) => shape.id === id), [shapesRef]);
  const getTextBoxSpan = useCallback((id: OverlayShapeId) => textBoxSpan(findShape(id), paper), [findShape, paper]);
  const findText = useCallback((id: OverlayShapeId): HTMLElement | undefined => {
    for (const layer of [canvasRef.current, backgroundLayer]) {
      const text = layer && findOverlayShapeElement(layer, id)?.querySelector<HTMLElement>(".overlay-text-shape-content");
      if (text) {
        return text;
      }
    }
    return undefined;
  }, [backgroundLayer, canvasRef]);

  const chosenRef = useRef({ id: "", follower: createTextBoxFollower() });
  /** What the letters of the chosen box have become. Kept until they are drawn. */
  const changedRef = useRef<OverlayTextBlock[] | null>(null);

  const updateChosenText = useCallback<UpdateShape>((patch, options) => {
    const text = findText(patch.id);
    if (text) {
      if (chosenRef.current.id !== patch.id) {
        chosenRef.current = { id: patch.id, follower: createTextBoxFollower() };
      }
      chosenRef.current.follower.saw(measureOverlayTextNaturalWidth(text));
    }
    updateShape(patch, options);
    const changed = findShape(patch.id);
    changedRef.current = text && changed?.type === "text" ? changed.props.blocks : null;
  }, [findShape, findText, updateShape]);

  const followChosenText = useCallback((blocks: OverlayTextBlock[]) => {
    const { id, follower } = chosenRef.current;
    const shape = findShape(id), span = getTextBoxSpan(id), text = findText(id);
    // It may be undone, or gone, before the font for it has come.
    if (shape?.type !== "text" || !span || !text || !areOverlayTextBlocksEqual(shape.props.blocks, blocks)) {
      return false;
    }
    const w = follower.follow(span, () => measureOverlayTextNaturalWidth(text));
    if (w !== undefined && w !== span.w) {
      // Into the step of the change, and at once: the next press of the same button is a step of its own.
      updateShape({ id, type: "text", props: { w } }, { commit: true, history: "coalesce" });
    }
    return w !== undefined;
  }, [findShape, findText, getTextBoxSpan, updateShape]);

  // Before anything is seen of the change: the last letter does not go to a new line for a moment.
  useLayoutEffect(() => {
    const blocks = changedRef.current;
    changedRef.current = null;
    if (blocks && followChosenText(blocks)) {
      onceFontsAreLoaded(() => void followChosenText(blocks));
    }
  }, [followChosenText, shapes]);

  return { getTextBoxSpan, updateChosenText };
}

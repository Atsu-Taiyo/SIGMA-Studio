"use client";
import type { OverlayAlignAction, OverlayDistributeAxis } from "@/features/drawing";
import {
  isOverlayRichTextShape,
  mergeShapesById,
  mergeStyleDefaults,
  moveShapes,
  type OverlayShapeStyleDefaults
} from "@/features/drawing";
import type { EditorClipboardPayload } from "@/lib/editor-clipboard";
import { OPEN_TIKZ_EDITOR_EVENT } from "@/lib/tikz-contract";
import type { Editor as TiptapEditor } from "@tiptap/core";
import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  useCallback,
  useEffect,
  useRef
} from "react";
import {
  type OverlayActionRequest,
  type OverlayActionRequestInput,
  type OverlayChangeOptions,
  type OverlaySelectPointRequest,
  type OverlaySelectionStylePatch,
  type OverlaySolidEdgeSelection
} from "../page-overlay-types";
import { getAllSelectableShapeIds, getShapeIdsAnchoredToBlocks } from "./anchored-shape-selection";
import { resolveDoubleClickTarget } from "./double-click-target";
import { filterSelectableShapeIds, isOverlayShapeUnselectable } from "./edit-policy";
import { focusTextShapeEnd } from "./focus-text-shape";
import {
  getSelectedShapesInStackOrder,
  getShapeSelectionIds,
  getUnlockedTransformShapes,
  isOverlayGroupShape,
  isShapeHiddenInTree,
  isShapeLockedInTree,
  normalizeOverlayGroups
} from "./grouping";
import type { InsertTool } from "./interaction-mode";
import {
  type OverlayInteractionAction
} from "./interaction-mode";
import {
  reanchorShapesByPosition
} from "./reanchor-model";
import type { ApplyPastedOverlayShapesOptions } from "./paste-shapes";
import { readRememberedShapeStyle } from "./remembered-shape-style";
import { getMarqueeSelectionIds } from "./marquee-selection";
import { type OverlayArrangeAction } from "./reorder-shapes";
import { getStyleTargetIds } from "./selection-command-model";
import {
  AnchorMeasurements
} from "./selection-handles";
import type {
  OverlayPoint,
  OverlayShape,
  OverlayShapeId
} from "./types";
import type { OverlayPointerSession } from "./use-pointer-session";

interface Dependencies {
  handledActionRequestIdRef: RefObject<number | null>;
  duplicateSelectedShapes: (offset?: OverlayPoint) => OverlayShape[];
  deleteSelectedShapes: () => void;
  arrangeSelectedShapes: (action: OverlayArrangeAction) => void;
  alignSelectedShapes: (action: OverlayAlignAction) => void;
  distributeSelectedShapes: (axis: OverlayDistributeAxis) => void;
  groupSelectedShapes: () => void;
  ungroupSelectedShapes: () => void;
  shapesRef: RefObject<OverlayShape[]>;
  selectedIdsRef: RefObject<string[]>;
  setSelectedShapesLocked: (locked: boolean) => void;
  setSelectedShapesHidden: (hidden: boolean) => void;
  setPreview: Dispatch<SetStateAction<{ style: OverlaySelectionStylePatch; targetIds: Set<string>; } | null>>;
  editPolicyLockedShapeIdsRef: RefObject<ReadonlySet<string>>;
  /** 選べない図形 (`OverlayEditPolicy.unselectableShapeIds`)。指名された図形でも選ばない。 */
  editPolicyUnselectableShapeIdsRef?: RefObject<ReadonlySet<string> | undefined>;
  solidEdgeRef: RefObject<OverlaySolidEdgeSelection | null>;
  learnShapeStyleDefaults: (next: OverlayShapeStyleDefaults) => void;
  applyStyleToSelectedShapes: (style: OverlaySelectionStylePatch) => void;
  applyPastedOverlayShapes: (payload: Extract<EditorClipboardPayload, { kind: "overlayShapes"; }>, options?: ApplyPastedOverlayShapesOptions) => boolean;
  setFocusedGroupId: Dispatch<SetStateAction<string | null>>;
  setSelectedShapeIds: (ids: OverlayShapeId[]) => void;
  refreshAnchorMeasurements: () => AnchorMeasurements;
  transitionMode: (action: OverlayInteractionAction) => void;
  extendedActionRunnerRef: RefObject<((request: OverlayActionRequestInput) => void) | null>;
  activeTextEditorRef: RefObject<TiptapEditor | null>;
  createShapeFromInsertDrag: (tool: InsertTool, start: OverlayPoint, end: OverlayPoint, points?: OverlayPoint[], closed?: boolean) => OverlayShapeId | null;
  onActionHandled: (requestId: number) => void;
  onRequestTextMode: () => void;
  actionRequest: OverlayActionRequest | null;
  handledSelectPointRequestIdRef: RefObject<number | null>;
  focusOverlayCanvas: () => void;
  onSelectPointHandled: (requestId: number, hitShape: boolean) => void;
  getShapeAtPoint: (point: OverlayPoint, pointerType?: string) => OverlayShape | undefined;
  /** 点の下にある、編集に入れる文章の図形のうち一番手前のもの (一番手前が別の図形でも拾う)。 */
  getEditableTextShapeAtPoint: (point: OverlayPoint) => OverlayShape | undefined;
  focusedGroupIdRef: RefObject<string | null>;
  setShapes: Dispatch<SetStateAction<OverlayShape[]>>;
  queueOverlaySave: (options?: OverlayChangeOptions) => void;
  selectShape: (id: OverlayShapeId) => void;
  documentId: string | undefined;
  selectPointRequest: OverlaySelectPointRequest | null;
  openShapeContextMenu?: (point: OverlayPoint, shapeId: string, options?: { fromButton?: boolean }) => void;
  closeButtonShapeContextMenu?: () => void;
  capturePointer: OverlayPointerSession["capturePointer"];
}

export function useOverlayExternalRequests({
  handledActionRequestIdRef,
  duplicateSelectedShapes,
  deleteSelectedShapes,
  arrangeSelectedShapes,
  alignSelectedShapes,
  distributeSelectedShapes,
  groupSelectedShapes,
  ungroupSelectedShapes,
  shapesRef,
  selectedIdsRef,
  setSelectedShapesLocked,
  setSelectedShapesHidden,
  setPreview,
  editPolicyLockedShapeIdsRef,
  editPolicyUnselectableShapeIdsRef,
  solidEdgeRef,
  learnShapeStyleDefaults,
  applyStyleToSelectedShapes,
  applyPastedOverlayShapes,
  setFocusedGroupId,
  setSelectedShapeIds,
  refreshAnchorMeasurements,
  transitionMode,
  extendedActionRunnerRef,
  activeTextEditorRef,
  createShapeFromInsertDrag,
  onActionHandled,
  onRequestTextMode,
  actionRequest,
  handledSelectPointRequestIdRef,
  focusOverlayCanvas,
  onSelectPointHandled,
  getShapeAtPoint,
  getEditableTextShapeAtPoint,
  focusedGroupIdRef,
  setShapes,
  queueOverlaySave,
  selectShape,
  documentId,
  selectPointRequest,
  openShapeContextMenu,
  closeButtonShapeContextMenu,
  capturePointer,
}: Dependencies) {

  const handleActionRequest = useCallback((request: OverlayActionRequest) => {
    if (handledActionRequestIdRef.current === request.id) {
      return;
    }

    handledActionRequestIdRef.current = request.id;
    if (request.type === "duplicate") {
      duplicateSelectedShapes();
    } else if (request.type === "delete") {
      deleteSelectedShapes();
    } else if (request.type === "arrange") {
      arrangeSelectedShapes(request.action);
    } else if (request.type === "align") {
      alignSelectedShapes(request.action);
    } else if (request.type === "distribute") {
      distributeSelectedShapes(request.axis);
    } else if (request.type === "group") {
      groupSelectedShapes();
    } else if (request.type === "ungroup") {
      ungroupSelectedShapes();
    } else if (request.type === "toggleLock") {
      const selectedShapes = getSelectedShapesInStackOrder(shapesRef.current, selectedIdsRef.current);
      const locked = selectedShapes.length > 0 && selectedShapes.every((shape) => isShapeLockedInTree(shapesRef.current, shape));
      setSelectedShapesLocked(!locked);
    } else if (request.type === "toggleHidden") {
      const selectedShapes = getSelectedShapesInStackOrder(shapesRef.current, selectedIdsRef.current);
      const hidden = selectedShapes.length > 0 && selectedShapes.every((shape) => isShapeHiddenInTree(shapesRef.current, shape));
      setSelectedShapesHidden(!hidden);
    } else if (request.type === "style") {
      setPreview(null);
      // Only when the change actually lands: with a locked selection the patch is dropped, and
      // reprogramming the next insertion from a click that visibly did nothing would be a surprise.
      if (getStyleTargetIds(shapesRef.current, selectedIdsRef.current, editPolicyLockedShapeIdsRef.current).size > 0) {
        // 辺だけの線種・太さは「次に描く図形の線種・太さ」にはしない。
        const learnedStyle = solidEdgeRef.current
          ? { ...request.style, dash: undefined, size: undefined }
          : request.style;
        learnShapeStyleDefaults(mergeStyleDefaults(readRememberedShapeStyle(), learnedStyle));
      }
      applyStyleToSelectedShapes(request.style);
    } else if (request.type === "pasteShapes") {
      applyPastedOverlayShapes(request.payload, {
        anchorBlockIdMap: request.anchorBlockIdMap,
        historyGroup: request.historyGroup,
        centerAt: request.centerAt,
        unbounded: request.unbounded,
        pointerClient: request.pointerClient,
      });
    } else if (request.type === "selectShapes") {
      const ids = new Set(request.ids);
      setFocusedGroupId(null);
      setSelectedShapeIds(shapesRef.current.filter((shape) => ids.has(shape.id)).map((shape) => shape.id));
      transitionMode({ type: "select" });
    } else if (request.type === "selectShapesForBlocks") {
      // フォーカスは本文に残したまま選択だけ立てる。`focusOverlayCanvas` を呼ぶと本文の
      // DOM 選択が消えて、混在選択が「図形だけ」に痩せる。
      setFocusedGroupId(null);
      // 矩形は「見た目が本文の選択に重なっている図形」を拾うため。計測が無い面
      // (running region など) では渡らず、アンカーだけの判定に落ちる。
      // 本文の全選択から来た要求だけは、アンカーも重なりも持たない図形 (余白の注記など) まで
      // 含めて「全部」にする。
      setSelectedShapeIds(request.allShapes
        ? getAllSelectableShapeIds(shapesRef.current)
        : getShapeIdsAnchoredToBlocks(
          shapesRef.current,
          request.blockIds,
          refreshAnchorMeasurements().rects,
        ));
      transitionMode({ type: "select" });
    } else if (request.type === "backToBody") {
      setSelectedShapeIds([]);
      onRequestTextMode();
    } else if (
      request.type === "transform"
      || request.type === "changeShapeType"
      || request.type === "shapeCommand"
    ) {
      extendedActionRunnerRef.current?.(request);
    } else if (request.type === "openShapeMenu") {
      // 焦点は「…」ボタンに残す。メニューを Esc で閉じるとボタンへ戻る (ContextMenu が開く前の焦点へ戻す)。
      const [shape] = getSelectedShapesInStackOrder(shapesRef.current, selectedIdsRef.current);
      if (shape) openShapeContextMenu?.(request.point, shape.id, { fromButton: true });
    } else if (request.type === "closeShapeMenu") {
      closeButtonShapeContextMenu?.();
    } else if (request.type === "writeTextAtPoint") {
      // The text there is written in where it is. Only on free paper a new box begins.
      const there = getEditableTextShapeAtPoint(request.point);
      // The editor of a box written in before may be gone already.
      const previous = activeTextEditorRef.current, written = previous && !previous.isDestroyed ? previous : null;
      // Or it is that of the box there, which had not closed yet when the caret went somewhere else. Nothing opens it anew,
      // so the caret is given back here.
      const open = there && written?.view.dom.closest("[data-overlay-shape-id]")?.getAttribute("data-overlay-shape-id") === there.id;
      if (!open) written?.commands.blur();
      if (there && !isShapeLockedInTree(shapesRef.current, there)) {
        selectShape(there.id);
        transitionMode({ type: "editText", shapeId: there.id });
        if (open && written) focusTextShapeEnd(written);
      } else if (!there) {
        const { x, y } = request.point;
        createShapeFromInsertDrag({ kind: "insert", command: "text" }, { x, y }, { x: x + (request.width ?? 0), y });
      }
    } else if (request.type === "insertTextAtPoint") {
      activeTextEditorRef.current?.commands.blur();
      // No drag, so no width was asked for: an empty rect at the point lets the builder apply the
      // one default width. A box made this way and a box made by a click have to come out the same
      // size — a second size spelled out here would be a different answer to the same question.
      createShapeFromInsertDrag(
        { kind: "insert", command: "text" },
        request.point,
        request.point,
      );
    }

    onActionHandled(request.id);
  }, [handledActionRequestIdRef, onActionHandled, onRequestTextMode, duplicateSelectedShapes, deleteSelectedShapes, arrangeSelectedShapes, alignSelectedShapes, distributeSelectedShapes, groupSelectedShapes, ungroupSelectedShapes, shapesRef, selectedIdsRef, setSelectedShapesLocked, setSelectedShapesHidden, setPreview, editPolicyLockedShapeIdsRef, applyStyleToSelectedShapes, solidEdgeRef, learnShapeStyleDefaults, applyPastedOverlayShapes, setFocusedGroupId, setSelectedShapeIds, refreshAnchorMeasurements, transitionMode, extendedActionRunnerRef, activeTextEditorRef, createShapeFromInsertDrag, openShapeContextMenu, closeButtonShapeContextMenu, getEditableTextShapeAtPoint, selectShape]);

  const waitingActionRef = useRef<OverlayActionRequest | null>(null);
  useEffect(() => {
    const earlier = waitingActionRef.current;
    waitingActionRef.current = actionRequest;
    if (!actionRequest) return;
    // 依頼は1件ずつ届く。前の依頼をまだ実行していないうちに次が来たら、捨てずに先に実行する
    // (線の太さを選んですぐ線種を選ぶと、太さが消えることがあった)。
    if (earlier && earlier.id !== actionRequest.id) handleActionRequest(earlier);
    const timeoutId = window.setTimeout(() => {
      waitingActionRef.current = null;
      handleActionRequest(actionRequest);
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, [actionRequest, handleActionRequest]);

  const handleSelectPointRequest = useCallback((request: OverlaySelectPointRequest) => {
    if (handledSelectPointRequestIdRef.current === request.id) {
      return;
    }

    handledSelectPointRequestIdRef.current = request.id;

    if (request.startMarquee) {
      focusOverlayCanvas();
      if (request.dragEndPoint) {
        const end = request.dragEndPoint;
        if (Math.hypot(end.x - request.point.x, end.y - request.point.y) >= 3) {
          setSelectedShapeIds(filterSelectableShapeIds(getMarqueeSelectionIds({
            shapes: shapesRef.current,
            marquee: {
              x: Math.min(request.point.x, end.x), y: Math.min(request.point.y, end.y),
              w: Math.abs(end.x - request.point.x), h: Math.abs(end.y - request.point.y),
            },
            focusedGroupId: focusedGroupIdRef.current,
            currentIds: selectedIdsRef.current,
            additive: true,
          }), editPolicyUnselectableShapeIdsRef?.current));
        } else {
          const hit = getShapeAtPoint(end);
          if (hit) selectShape(hit.id);
          else setSelectedShapeIds([]);
        }
        transitionMode({ type: "select" });
        onSelectPointHandled(request.id, true);
        return;
      }
      transitionMode({
        type: "startMarquee",
        start: request.point,
        additive: true,
        selectOnClick: true,
      });
      // The press landed on the page before this canvas existed. Without its capture the drag
      // neither scrolls at the viewport edge nor ends when released outside the paper.
      if (request.pointerId !== undefined && request.screenPoint) {
        capturePointer({
          pointerId: request.pointerId,
          clientX: request.screenPoint.x,
          clientY: request.screenPoint.y,
        });
      }
      onSelectPointHandled(request.id, true);
      return;
    }

    const requestedShape = request.targetShapeId
      ? shapesRef.current.find((item) => (
        item.id === request.targetShapeId &&
        !isOverlayGroupShape(item) &&
        !isShapeHiddenInTree(shapesRef.current, item) &&
        !isOverlayShapeUnselectable(item.id, editPolicyUnselectableShapeIdsRef?.current)
      ))
      : undefined;
    const hitShape = requestedShape ?? getShapeAtPoint(request.point);
    // 本文の編集中に図形をダブルクリックしたとき (`startCrop`)。一番手前が文字を直さない図形
    // (画像・図・四角形など) でも、その下に隠れた文章の図形があればそちらの編集に入る。
    // 押下の選択 (`targetShapeId` つき) は一番手前が勝つままで、抜けるのはダブルクリックだけ。
    const shape = hitShape && request.startCrop && !requestedShape
      ? resolveDoubleClickTarget(hitShape, () => getEditableTextShapeAtPoint(request.point))
      : hitShape;

    if (shape) {
      activeTextEditorRef.current?.commands.blur();
      activeTextEditorRef.current = null;
      focusOverlayCanvas();

      if (request.dragEndPoint) {
        const dx = request.dragEndPoint.x - request.point.x;
        const dy = request.dragEndPoint.y - request.point.y;
        if (Math.hypot(dx, dy) >= 3) {
          const selectionIds = getShapeSelectionIds(shapesRef.current, shape.id, focusedGroupIdRef.current);
          const movingShapes = getUnlockedTransformShapes(shapesRef.current, selectionIds, editPolicyLockedShapeIdsRef.current);
          if (movingShapes.length > 0) {
            const movedIdSet = new Set(movingShapes.map((movingShape) => movingShape.id));
            const movedShapes = moveShapes(movingShapes, dx, dy);
            const { ordered } = refreshAnchorMeasurements();
            setSelectedShapeIds(selectionIds);
            setShapes((current) => {
              const next = normalizeOverlayGroups(reanchorShapesByPosition(mergeShapesById(current, movedShapes), movedIdSet, ordered));
              shapesRef.current = next;
              return next;
            });
            transitionMode({ type: "select" });
            onSelectPointHandled(request.id, true);
            queueOverlaySave();
            return;
          }
        }
      }

      transitionMode({ type: "select" });
      selectShape(shape.id);
      if (request.openContextMenu && request.screenPoint) openShapeContextMenu?.(request.screenPoint, shape.id);
      if (shape.type === "image" && shape.props.tikz && !shape.locked &&
        !editPolicyLockedShapeIdsRef.current.has(shape.id) && request.dragEndPoint &&
        Math.hypot(request.dragEndPoint.x - request.point.x, request.dragEndPoint.y - request.point.y) < 3) {
        window.dispatchEvent(new CustomEvent(OPEN_TIKZ_EDITOR_EVENT, { detail: { documentId, shapeId: shape.id } }));
      }
      if (request.startCrop && shape.type === "graph2dShape") {
        transitionMode({ type: "editGraph", shapeId: shape.id });
      } else if (request.startCrop && isOverlayRichTextShape(shape)) {
        transitionMode({ type: "editText", shapeId: shape.id });
      } else if (request.startCrop && shape.type === "tableShape") {
        transitionMode({ type: "editTable", shapeId: shape.id });
      }
      onSelectPointHandled(request.id, true);
    } else {
      setSelectedShapeIds([]);
      transitionMode({ type: "select" });
      onSelectPointHandled(request.id, false);
    }
  }, [handledSelectPointRequestIdRef, shapesRef, getShapeAtPoint, getEditableTextShapeAtPoint, focusOverlayCanvas, transitionMode, onSelectPointHandled, activeTextEditorRef, selectShape, editPolicyLockedShapeIdsRef, editPolicyUnselectableShapeIdsRef, focusedGroupIdRef, refreshAnchorMeasurements, setSelectedShapeIds, setShapes, queueOverlaySave, documentId, openShapeContextMenu, selectedIdsRef, capturePointer]);

  useEffect(() => {
    if (selectPointRequest) {
      const timeoutId = window.setTimeout(() => handleSelectPointRequest(selectPointRequest), 0);
      return () => window.clearTimeout(timeoutId);
    }
  }, [handleSelectPointRequest, selectPointRequest]);

  /**
   * Carries out a selection this canvas has been asked for and not got to yet. It moves the focus to the
   * canvas, so whatever the author does next with a focus of its own has to come after it, as it did for them.
   */
  const settleSelectPointRequest = useCallback(() => {
    if (selectPointRequest) handleSelectPointRequest(selectPointRequest);
  }, [handleSelectPointRequest, selectPointRequest]);

  return { settleSelectPointRequest };
}

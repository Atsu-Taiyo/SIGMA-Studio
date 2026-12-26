"use client";
import {
  type Graph2DSpec,
  type OverlayTextBlock
} from "@/features/document";
import {
  isOverlayRichTextShape
} from "@/features/drawing";
import {
  type GraphSpecChangeMeta
} from "@/lib/graph2d";
import type { Editor as TiptapEditor } from "@tiptap/core";
import type { RefObject } from "react";
import {
  useCallback
} from "react";
import {
  type OverlayChangeHistory
} from "../page-overlay-types";
import {
  type OverlayInteractionAction
} from "./interaction-mode";
import type { TableShapeResizePatch } from "./shape-editors";
import {
  GRAPH_SHAPE_TYPE,
  getGraphCropPositionPatch
} from "./shapes/graph";
import {
  TABLE_SHAPE_TYPE
} from "./shapes/table";
import { measuredShapeHeight } from "./text-shape-measure";
import { finishTablePlacementFeedback } from "./table-placement-feedback";
import type {
  OverlayGraphShape,
  OverlayShape,
  OverlayShapeId,
  OverlayShapePatch,
  SigmaTableSpec
} from "./types";

export interface Dependencies {
  activeTextEditorRef: RefObject<TiptapEditor | null>;
  selectShape: (id: OverlayShapeId) => void;
  transitionMode: (action: OverlayInteractionAction) => void;
  shapesRef: RefObject<OverlayShape[]>;
  updateShape: (patch: OverlayShapePatch, options?: { commit?: boolean; history?: OverlayChangeHistory; preview?: boolean; }) => void;
  updateGraphShapeSpec: (shapeId: OverlayShapeId, spec: Graph2DSpec, patch?: Partial<Pick<OverlayGraphShape, "x" | "y">>, options?: { preserveGraphOwnedLabelPositions?: boolean; commit?: boolean; }) => void;
  insertedTableFocusRef: RefObject<string | null>;
}

export function useOverlayShapeEditorController({ activeTextEditorRef, selectShape, transitionMode, shapesRef, updateShape, updateGraphShapeSpec, insertedTableFocusRef }: Dependencies) {

  /**
   * Keeps the editor which has the caret, until it is closed: a closed one throws at every command, and what blurs it first
   * (a press with Shift, ⌘A, a text placed at the pointer) would end there.
   */
  const keepActiveTextEditor = useCallback((editor: TiptapEditor) => {
    if (activeTextEditorRef.current === editor) return;
    activeTextEditorRef.current = editor;
    editor.on("destroy", () => {
      if (activeTextEditorRef.current === editor) activeTextEditorRef.current = null;
    });
  }, [activeTextEditorRef]);

  const handleTextEditorFocus = useCallback((editor: TiptapEditor, shapeId: OverlayShapeId) => {
    keepActiveTextEditor(editor);
    selectShape(shapeId);
    transitionMode({ type: "editText", shapeId });
  }, [keepActiveTextEditor, selectShape, transitionMode]);

  const handleTextEditorCancel = useCallback((shapeId: OverlayShapeId) => {
    activeTextEditorRef.current?.commands.blur();
    activeTextEditorRef.current = null;
    selectShape(shapeId);
  }, [activeTextEditorRef, selectShape]);

  /**
   * The box height a shape's text turned out to need, reported by whichever surface drew it (the
   * static view on this canvas, or the Tiptap editor while the shape is focused).
   *
   * Height is a derived value now, so a text shape takes the measurement as-is — deleting a line
   * has to make the box shorter, or the selection outline keeps the old size. A callout still only
   * grows: its height is also the bubble the user can drag, and silently shrinking that would undo
   * a deliberate size. Coalesced into one history entry so a re-measure never costs an undo step.
   */
  const handleTextMeasuredHeight = useCallback((
    shapeId: OverlayShapeId,
    height: number,
    options?: { preview?: boolean },
  ) => {
    const shape = shapesRef.current.find((item) => item.id === shapeId);
    if (!shape || !isOverlayRichTextShape(shape)) {
      return;
    }

    const nextHeight = measuredShapeHeight(shape, height);
    if (shape.props.h === nextHeight) {
      return;
    }

    // 仮の高さ (段落の下余白のドラッグ中) は画面の状態だけを動かす。途中で手を止めても保存も履歴も
    // 積まないので、離した時の確定 (`handleTextChange`) が、この高さを含めて 1 手で書く。
    updateShape({
      id: shapeId,
      type: shape.type,
      props: { h: nextHeight },
    }, options?.preview ? { preview: true } : { history: "coalesce" });
  }, [shapesRef, updateShape]);

  /**
   * The width of a box which follows its text, where that comes after the change (`OverlayTextShapeEditor`). Written into
   * the step of the change, and at once: another change before the save of the height comes due is a step of its own.
   */
  const handleTextMeasuredWidth = useCallback((shapeId: OverlayShapeId, width: number, options?: { preview?: boolean }) => {
    updateShape({ id: shapeId, type: "text", props: { w: width } }, options?.preview ? { preview: true } : { commit: true, history: "coalesce" });
  }, [updateShape]);

  const handleTextChange = useCallback((shapeId: OverlayShapeId, blocks: OverlayTextBlock[], width?: number) => {
    const shape = shapesRef.current.find((item) => item.id === shapeId);
    // onTextChange fires from both text and callout OverlayTextShapeEditor instances
    // (shape-renderer.tsx), so this must accept callout too or its edits are silently dropped.
    if (!shape || !isOverlayRichTextShape(shape) || areOverlayTextBlocksEqual(shape.props.blocks, blocks)) {
      return;
    }

    // ここは打鍵ごとに同期で確定させる (`commit: true`)。
    //
    // デバウンス保存 (`queueOverlaySave`) へ移すと打鍵が 1 エントリにまとまってしまい、
    // 「図形テキストの undo は 1 文字ずつ」「その都度、保存済みの教材も同じ内容になる」という
    // 契約が壊れる (overlay-canvas.spec.ts「undoes text shape edits one step at a time with ctrl z」)。
    // 速くするなら履歴の粒度と書き込みの頻度を分離する必要があり、それは host 側
    // (`commitDocumentChange`) まで含めた設計変更になるので、ここでの付け替えでは扱わない。
    // 箱が字に合わせて広がるときは、幅も同じ1手に入れる。取り消し1回で字と幅が戻る。
    updateShape({
      id: shapeId,
      type: shape.type,
      props: { blocks, ...(width === undefined ? {} : { w: width }) },
    }, { commit: true });
  }, [shapesRef, updateShape]);

  const handleGraphSpecChange = useCallback((shapeId: OverlayShapeId, spec: Graph2DSpec, meta?: GraphSpecChangeMeta) => {
    const cropPatch = meta?.source === "crop" && meta.resizeToCrop ? meta.cropBox : undefined;
    const graphShape = cropPatch
      ? shapesRef.current.find((item): item is OverlayGraphShape => item.id === shapeId && item.type === GRAPH_SHAPE_TYPE)
      : null;
    const positionPatch = graphShape && cropPatch
      ? getGraphCropPositionPatch(graphShape, cropPatch)
      : {};
    updateGraphShapeSpec(
      shapeId,
      spec,
      positionPatch,
      // 切り取りは確定の 1 回だけが来る。続けて編集面が外れることがあるので同期で文書へ書く。
      { preserveGraphOwnedLabelPositions: meta?.source === "crop", commit: meta?.source === "crop" },
    );
  }, [shapesRef, updateGraphShapeSpec]);

  const handleTableFirstCellReady = useCallback((editor: TiptapEditor, shapeId: OverlayShapeId) => {
    if (insertedTableFocusRef.current !== shapeId) return;
    insertedTableFocusRef.current = null;
    finishTablePlacementFeedback();
    editor.commands.focus("start", { scrollIntoView: false });
  }, [insertedTableFocusRef]);

  const handleTableEditorFocus = useCallback((editor: TiptapEditor, shapeId: OverlayShapeId) => {
    keepActiveTextEditor(editor);
    selectShape(shapeId);
    transitionMode({ type: "editTable", shapeId });
  }, [keepActiveTextEditor, selectShape, transitionMode]);

  const handleTableChange = useCallback((shapeId: OverlayShapeId, table: SigmaTableSpec) => {
    updateShape({
      id: shapeId,
      type: TABLE_SHAPE_TYPE,
      props: { table },
    });
  }, [updateShape]);

  const handleTableResize = useCallback((shapeId: OverlayShapeId, patch: TableShapeResizePatch) => {
    updateShape({
      id: shapeId,
      type: TABLE_SHAPE_TYPE,
      ...(patch.x === undefined ? {} : { x: patch.x }),
      ...(patch.y === undefined ? {} : { y: patch.y }),
      props: {
        w: patch.w,
        h: patch.h,
        table: patch.table,
      },
    });
  }, [updateShape]);

  const handleGraphCropEnd = useCallback(() => {
    transitionMode({ type: "select" });
  }, [transitionMode]);
  return {
    handleTableChange,
    handleTableEditorFocus,
    handleTableFirstCellReady,
    handleTableResize,
    handleTextMeasuredHeight,
    handleTextMeasuredWidth,
    handleTextChange,
    handleTextEditorCancel,
    handleTextEditorFocus,
    handleGraphSpecChange,
    handleGraphCropEnd,
  };
}

export function areOverlayTextBlocksEqual(
  left: readonly OverlayTextBlock[],
  right: readonly OverlayTextBlock[],
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
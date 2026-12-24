import { useEffect, useMemo, useState } from "react";
import type { Editor as TiptapEditor } from "@tiptap/core";

import type {
  Graph3DCamera,
  Graph3DExpressionVector3,
  Graph3DObject,
  OverlayGraph3DShape,
  OverlayTextBlock,
  SigmaTableSpec,
} from "@/features/document";
import type { TextBoxSpan } from "@/features/drawing";
import { Graph3DPreview } from "@/features/rendering/adapters/react";
import {
  GRAPH3D_ANIMATION_PREVIEW_EVENT,
  GRAPH3D_SETTINGS_OPEN_EVENT,
  type Graph3DAnimationPreviewDetail,
  type Graph3DSettingsOpenDetail,
} from "../graph3d-animation-preview";

import {
  OverlayTableShapeEditor,
  OverlayTextShapeEditor,
  type TableShapeResizePatch,
} from "./shape-editors";
import type { OverlayShapeEditorRenderers } from "./shape-renderer";
import type { OverlayShapeId } from "./types";

interface OverlayShapeEditorHandlers {
  onGraph3DCameraChange: (shapeId: OverlayShapeId, camera: Graph3DCamera) => void;
  onGraph3DObjectRotationChange: (
    shapeId: OverlayShapeId,
    objectId: string,
    rotation: Graph3DExpressionVector3,
  ) => void;
  onGraph3DObjectTransformChange: (
    shapeId: OverlayShapeId,
    objectId: string,
    transform: Pick<Graph3DObject, "rotation" | "translation" | "scale">,
  ) => void;
  onGraph3DPreviewReady: (
    shapeId: OverlayShapeId,
    dataUrl: string,
    size: { width: number; height: number },
    sourceHash: string,
    options: { animated: boolean; complete: boolean },
  ) => void;
  isGraph3DPictureWanted: (shapeId: OverlayShapeId) => boolean;
  onCreateChartFromTable: (shapeId: OverlayShapeId) => void;
  onTableChange: (shapeId: OverlayShapeId, table: SigmaTableSpec) => void;
  onTableFirstCellReady?: (editor: TiptapEditor, shapeId: OverlayShapeId) => void;
  onTableEditorFocus: (editor: TiptapEditor, shapeId: OverlayShapeId) => void;
  onTableResize: (shapeId: OverlayShapeId, patch: TableShapeResizePatch) => void;
  getTextBoxSpan: (shapeId: OverlayShapeId) => TextBoxSpan | undefined;
  onTextMeasuredHeight: (shapeId: OverlayShapeId, height: number, options?: { preview?: boolean }) => void;
  onTextMeasuredWidth: (shapeId: OverlayShapeId, width: number, options?: { preview?: boolean }) => void;
  onTextChange: (shapeId: OverlayShapeId, blocks: OverlayTextBlock[], width?: number) => void;
  onTextEditorCancel: (shapeId: OverlayShapeId) => void;
  onTextEditorFocus: (editor: TiptapEditor, shapeId: OverlayShapeId) => void;
}

export function Graph3DInteractivePreview({
  shape,
  interactive,
  onCameraChange,
  onObjectRotationChange,
  onObjectTransformChange,
  onPreviewReady,
  isPictureWanted,
  touch,
}: {
  shape: OverlayGraph3DShape;
  interactive: boolean;
  /** Turned with fingers (`Graph3DPreview`). */
  touch?: boolean;
  onCameraChange: OverlayShapeEditorHandlers["onGraph3DCameraChange"];
  onObjectRotationChange: OverlayShapeEditorHandlers["onGraph3DObjectRotationChange"];
  onObjectTransformChange: OverlayShapeEditorHandlers["onGraph3DObjectTransformChange"];
  onPreviewReady: OverlayShapeEditorHandlers["onGraph3DPreviewReady"];
  isPictureWanted: OverlayShapeEditorHandlers["isGraph3DPictureWanted"];
}) {
  const [animationPreview, setAnimationPreview] = useState<Graph3DAnimationPreviewDetail | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    const handlePreview = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const detail = event.detail as Graph3DAnimationPreviewDetail;
      if (detail.shapeId === shape.id) setAnimationPreview(detail);
    };
    window.addEventListener(GRAPH3D_ANIMATION_PREVIEW_EVENT, handlePreview);
    return () => window.removeEventListener(GRAPH3D_ANIMATION_PREVIEW_EVENT, handlePreview);
  }, [shape.id]);

  useEffect(() => {
    const handleSettingsOpen = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const detail = event.detail as Graph3DSettingsOpenDetail;
      setSettingsOpen(detail.shapeId === shape.id);
    };
    window.addEventListener(GRAPH3D_SETTINGS_OPEN_EVENT, handleSettingsOpen);
    return () => window.removeEventListener(GRAPH3D_SETTINGS_OPEN_EVENT, handleSettingsOpen);
  }, [shape.id]);

  const animationCaughtUp = animationPreview?.playing === false
    && Object.entries(animationPreview.overrides).every(([name, value]) => (
      shape.props.spec.parameters.some((parameter) => parameter.name === name && parameter.value === value)
    ));
  const activeAnimationPreview = animationCaughtUp ? null : animationPreview;

  return (
    <Graph3DPreview
      spec={shape.props.spec}
      interactive={interactive}
      touch={touch}
      parameterOverrides={activeAnimationPreview?.overrides}
      animationPlaying={activeAnimationPreview?.playing === true}
      deferAnimationCapture={settingsOpen}
      isPictureWanted={() => isPictureWanted(shape.id)}
      onCameraChange={(camera) => onCameraChange(shape.id, camera)}
      onObjectRotationChange={(objectId, rotation) => onObjectRotationChange(shape.id, objectId, rotation)}
      onObjectTransformChange={(objectId, transform) => onObjectTransformChange(shape.id, objectId, transform)}
      onPreviewReady={(dataUrl, size, sourceHash, options) => onPreviewReady(shape.id, dataUrl, size, sourceHash, options)}
    />
  );
}

/**
 * The interactive half of the shape renderer: the only place that pulls the Tiptap-backed shape
 * editors into a rendering path.
 *
 * `shape-renderer.tsx` asks for these through `OverlayShapeEditorRenderers` and falls back to the
 * static views when they are absent, which is what keeps every read-only surface — including the
 * print surface that `packages/viewer` bundles — free of the editing runtime
 * (`packages/viewer/src/package-boundary.test.ts`).
 */
export function useOverlayShapeEditorRenderers(
  handlers: OverlayShapeEditorHandlers,
): OverlayShapeEditorRenderers {
  const {
    onGraph3DCameraChange,
    onGraph3DObjectRotationChange,
    onGraph3DObjectTransformChange,
    onGraph3DPreviewReady,
    isGraph3DPictureWanted,
    onCreateChartFromTable,
    onTableChange,
    onTableEditorFocus,
    onTableFirstCellReady,
    onTableResize,
    getTextBoxSpan,
    onTextMeasuredHeight,
    onTextMeasuredWidth,
    onTextChange,
    onTextEditorCancel,
    onTextEditorFocus,
  } = handlers;

  // Memoized on the handler identities: a fresh object here would re-render every shape — and with
  // it every formula — on each keystroke.
  return useMemo(() => ({
    isGraph3DPictureWanted,
    renderGraph3DEditor: ({ interactive, shape }) => (
      <div
        className="overlay-graph3d-live-window"
        data-testid="overlay-graph3d-live-window"
        onPointerDown={interactive ? (event) => event.stopPropagation() : undefined}
        onDoubleClick={interactive ? (event) => event.stopPropagation() : undefined}
        onWheel={interactive ? (event) => event.stopPropagation() : undefined}
      >
        <Graph3DInteractivePreview
          shape={shape}
          interactive={interactive}
          onCameraChange={onGraph3DCameraChange}
          onObjectRotationChange={onGraph3DObjectRotationChange}
          onObjectTransformChange={onGraph3DObjectTransformChange}
          onPreviewReady={onGraph3DPreviewReady}
          isPictureWanted={isGraph3DPictureWanted}
        />
      </div>
    ),
    renderTableEditor: ({ editing, shape }) => (
      <OverlayTableShapeEditor
        shape={shape}
        editing={editing}
        onFocus={onTableEditorFocus}
        onFirstCellReady={onTableFirstCellReady}
        onChange={onTableChange}
        onResize={onTableResize}
        onCreateChart={onCreateChartFromTable}
      />
    ),
    renderTextEditor: ({ editing, externalRevision, shape }) => (
      <OverlayTextShapeEditor
        shape={shape}
        externalRevision={externalRevision}
        editing={editing}
        onFocus={onTextEditorFocus}
        onCancel={onTextEditorCancel}
        getTextBoxSpan={getTextBoxSpan}
        onMeasuredHeight={onTextMeasuredHeight}
        onMeasuredWidth={onTextMeasuredWidth}
        onChange={onTextChange}
      />
    ),
  }), [
    onCreateChartFromTable,
    onGraph3DCameraChange,
    onGraph3DObjectRotationChange,
    onGraph3DObjectTransformChange,
    onGraph3DPreviewReady,
    isGraph3DPictureWanted,
    onTableChange,
    onTableEditorFocus,
    onTableFirstCellReady,
    onTableResize,
    getTextBoxSpan,
    onTextMeasuredHeight,
    onTextMeasuredWidth,
    onTextChange,
    onTextEditorCancel,
    onTextEditorFocus,
  ]);
}

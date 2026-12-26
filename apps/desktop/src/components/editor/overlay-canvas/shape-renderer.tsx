import { memo, useCallback, useContext, useMemo, useState } from "react";
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";

import { OverlayTextBlocksView } from "@/components/editor/text-flow/OverlayTextBlocksView";
import { getTextBoxDecoration, overlayTextScale } from "@/features/rendering/core";
import {
  ChemicalStructureView,
  Graph2DPreview,
  inkCorner,
  inkMarkup,
  OverlayChartStaticView,
  OverlayTableStaticView,
  sketchArrowhead,
  sketchLine,
  styledGeoPath,
} from "@/features/rendering/adapters/react";
import {
  arrowheadOrient,
  arrowheadPathData,
  getArrowheadMarkerRequests,
  overlayLabelFontSize,
  overlayStrokeWidth,
  type ArrowheadEndpointPlan,
} from "@/features/rendering/core";
import type {
  Graph2DSpec,
  InkStyle,
  OverlayChartShape,
  SigmaTableSpec,
} from "@/features/document";
import { resolveChartData } from "@/features/document";
import {
  getArrowheadPathTrim,
  getShapeArrowheadPlan,
  getShapeBounds,
  getCalloutGeometry,
  getCalloutTextRect,
  getShapeDimensionBounds,
  getShapeLabelPlacement,
  getShapeRotation,
  getShapeRotationPivot,
  getSolidFillPolygon,
  getSolidStrokes,
  getStrokeInflation,
  getTextShapeFontSizePt,
  getTextShapeRenderedLineHeightPx,
  graphOwnsOriginLabel,
  isPlainInk,
  type InkLine,
  isSolidShape,
  MIN_TEXT_SHAPE_WIDTH,
  trimPolylinePoints,
} from "@/features/drawing";
import type { GraphSpecChangeMeta } from "@/lib/graph2d";
import { countPerformanceEvent } from "@/lib/performance";
import { useAssetSource } from "../document-session-context";

import type { OriginPickPreview } from "./shape-editors";
import { getImageCropCss } from "./image-crop";
import { OverlayImagePreviewContext } from "./image-preview-context";
import type { OverlayShapeDecoration } from "./editor-extension";
import { isGraph3DPictureDue, readGraph3DPictureState } from "./graph3d-picture";
import { Graph3DStill } from "./graph3d-still";
import { getAxisAlignedRotatedBounds } from "./math";
import {
  dashToStrokeDasharray,
  getArcFill,
  getArcPath,
  getGeoPolygonPoints,
  markerUrl,
} from "./render-attrs";
import { getCalloutPath } from "./shapes/callout";
import {
  overlayTextBoxHeightForContent,
  useOverlayTextContentHeight,
} from "./text-shape-measure";
import { getGraphRenderLayout } from "./shapes/graph";
import {
  getLinePolylinePoints,
  getLineSvgPath,
  isClosedPolyline,
  normalizeLineKind,
} from "./shapes/line";
import type {
  OverlayAsset,
  OverlayBounds,
  OverlayPoint,
  OverlayShape,
  OverlayShapeId,
} from "./types";

/** Reports the box height a shape's drawn text needs, so the derived cache can be kept honest. */
/**
 * `preview` は文書へ保存しない仮の高さ。段落の下余白をドラッグしている間、箱を中身に追従させる
 * ための値で、履歴にも保存にも積まない (確定する 1 手に混ぜる)。
 */
export type OverlayTextMeasuredHeightHandler = (
  shapeId: OverlayShapeId,
  height: number,
  options?: { preview?: boolean },
) => void;

const ORIGIN_PICK_MARKER_RADIUS = 14;

/**
 * The `transform-origin` for a div laid out on the reference box.
 *
 * `"center"` for a shape which is neither turned nor mirrored: nothing about its layout changes.
 * Every other one turns and is mirrored about the middle of what it draws — for an arc that is 25px
 * away from the middle of the box this div occupies. See `getShapeRotationPivot`.
 */
function shapeTransformOrigin(shape: OverlayShape, bounds: OverlayBounds): string {
  if (!getShapeRotation(shape) && !shape.flipX && !shape.flipY) {
    return "center";
  }

  const pivot = getShapeRotationPivot(shape);
  return `${pivot.x - bounds.x}px ${pivot.y - bounds.y}px`;
}

/**
 * The caption's anchor inside this shape's own `<svg>`, which spans the reference box.
 *
 * The position itself comes from `getShapeLabelPlacement`, the one definition the exported SVG and
 * the visible box read as well; only the page-to-local shift belongs here.
 */
function toLocalLabelPoint(shape: OverlayShape, bounds: OverlayBounds): OverlayPoint | null {
  const placement = getShapeLabelPlacement(shape);
  return placement
    ? { x: placement.anchor.x - bounds.x, y: placement.anchor.y - bounds.y }
    : null;
}

/**
 * Seam that keeps the editing runtime out of the static rendering path.
 *
 * Text and table shapes are edited through Tiptap, which must not reach `packages/viewer`
 * (`package-boundary.test.ts`) — and the viewer mounts this renderer through
 * `components/print/PrintPreview.tsx`. The interactive surface injects its editors here
 * (`shape-interactive-body.tsx`); every read-only surface omits them and gets the static views, so
 * a missing renderer is the read-only case rather than a mistake.
 */
export interface OverlayShapeEditorRenderers {
  isGraph3DPictureWanted: (shapeId: OverlayShapeId) => boolean;
  renderGraph3DEditor: (props: {
    interactive: boolean;
    shape: Extract<OverlayShape, { type: "graph3dShape" }>;
  }) => ReactNode;
  renderTableEditor: (props: { editing: boolean; shape: Extract<OverlayShape, { type: "tableShape" }> }) => ReactNode;
  renderTextEditor: (props: {
    editing: boolean;
    externalRevision: number;
    shape: Extract<OverlayShape, { type: "callout" | "text" }>;
  }) => ReactNode;
}

export const noopFocus = () => {};
export const noopTextEditorCancel = () => {};
export const noopTextMeasuredHeight = () => {};
export const noopTextChange = () => {};
export const noopGraphSpecChange = () => {};
export const noopGraphCropEnd = () => {};
export const noopTableEditorFocus = () => {};
export const noopTableChange = () => {};
export const noopTableResize = () => {};
export const noopShapePointerDown = () => {};
export const noopShapeDoubleClick = () => {};

export function OverlayShapeReadOnlyView({
  shape,
  assets,
  externalRevision = 0,
  diffClassName,
  decoration,
  chartSourceTable,
}: {
  shape: OverlayShape;
  assets: Record<string, OverlayAsset>;
  externalRevision?: number;
  /** See {@link OverlayShapeView}; read-only surfaces resolve it the same way. */
  chartSourceTable?: SigmaTableSpec | null;
  /** Extra host-owned diff/apply class names; the renderer treats them opaquely. */
  diffClassName?: string;
  /** Optional feature-owned visual rendered without changing shape geometry. */
  decoration?: OverlayShapeDecoration | null;
}) {
  const [textMeasurement, setTextMeasurement] = useState<{
    key: string;
    height: number;
  } | null>(null);
  const richTextShape = shape.type === "text" || shape.type === "callout" ? shape : null;
  const textMeasurementKey = richTextShape
    ? JSON.stringify([
        richTextShape.id,
        richTextShape.type,
        richTextShape.props.w,
        richTextShape.props.fontSize,
        richTextShape.props.size,
        richTextShape.props.blocks,
      ])
    : null;
  const handleTextMeasuredHeight = useCallback((_shapeId: OverlayShapeId, height: number) => {
    if (!textMeasurementKey) {
      return;
    }
    setTextMeasurement((current) => (
      current?.key === textMeasurementKey && Math.abs(current.height - height) < 1
        ? current
        : { key: textMeasurementKey, height }
    ));
  }, [textMeasurementKey]);
  let renderedShape: OverlayShape = shape;
  if (richTextShape?.type === "callout" && textMeasurement?.key === textMeasurementKey) {
    renderedShape = {
      ...richTextShape,
      props: {
        ...richTextShape.props,
        h: Math.max(richTextShape.props.h, textMeasurement.height),
      },
    };
  } else if (richTextShape?.type === "text" && textMeasurement?.key === textMeasurementKey) {
    renderedShape = {
      ...richTextShape,
      props: { ...richTextShape.props, h: textMeasurement.height },
    };
  }

  return (
    <OverlayShapeView
      shape={renderedShape}
      assets={assets}
      chartSourceTable={chartSourceTable}
      externalRevision={externalRevision}
      selected={false}
      editing={false}
      disableGraphCrop
      hideGraphAxes={false}
      originPickPreview={null}
      dragTranslate={null}
      diffClassName={diffClassName}
      decoration={decoration}
      onPointerDown={noopShapePointerDown}
      onDoubleClick={noopShapeDoubleClick}
      onGraphSpecChange={noopGraphSpecChange}
      onGraphCropEnd={noopGraphCropEnd}
      onTextMeasuredHeight={richTextShape ? handleTextMeasuredHeight : undefined}
    />
  );
}

const drawingKeys = new WeakMap<object, number>();
let drawings = 0;
/**
 * Another drawing of a stroke is another element. When a path changes inside one, WebKit clears only to its bare edge and a row
 * of the old line stays on the paper. When the element goes, its box is cleared with the outline round it (tablet.css).
 */
function drawingKey(shape: InkLine): number {
  const known = drawingKeys.get(shape.props);
  if (known) return known;
  drawingKeys.set(shape.props, ++drawings);
  return drawings;
}

export function composeShapeTransform(
  rotation: number,
  dragTranslate: OverlayPoint | null,
  flipX = false,
  flipY = false,
): string | undefined {
  const parts: string[] = [];
  if (dragTranslate && (dragTranslate.x !== 0 || dragTranslate.y !== 0)) {
    parts.push(`translate(${dragTranslate.x}px, ${dragTranslate.y}px)`);
  }
  if (rotation) {
    parts.push(`rotate(${rotation}rad)`);
  }
  if (flipX || flipY) {
    parts.push(`scale(${flipX ? -1 : 1}, ${flipY ? -1 : 1})`);
  }
  return parts.length > 0 ? parts.join(" ") : undefined;
}

export const OverlayShapeView = memo(function OverlayShapeView({
  shape,
  assets,
  chartSourceTable,
  externalRevision,
  selected,
  editing,
  resizing = false,
  disableGraphCrop,
  hideGraphAxes,
  originPickPreview,
  dragTranslate,
  onPointerDown,
  onDoubleClick,
  onGraphSpecChange,
  onGraphCropEnd,
  graphCropTouchRadius,
  graphCropFrameScale,
  diffClassName,
  decoration,
  editorRenderers,
  onTextMeasuredHeight,
  textPaintRevision,
}: {
  shape: OverlayShape;
  assets: Record<string, OverlayAsset>;
  /**
   * The live table a `chartShape` reads, resolved against the whole snapshot by the host.
   *
   * Pass the `SigmaTableSpec` **by reference** — a fresh object here defeats this component's `memo`
   * and re-renders every shape on every keystroke. Deriving the chart's data before passing it is
   * the opposite failure: the memo then bails and the chart stops following the table.
   */
  chartSourceTable?: SigmaTableSpec | null;
  externalRevision: number;
  selected: boolean;
  editing: boolean;
  /** A drag of its handles is still under way. */
  resizing?: boolean;
  /** Omitted by every read-only surface; see `OverlayShapeEditorRenderers`. */
  editorRenderers?: OverlayShapeEditorRenderers;
  /** Height report for persisted write-back or read-only local derived geometry. */
  onTextMeasuredHeight?: OverlayTextMeasuredHeightHandler;
  /** Changes only when a visible static text body must be rasterized again. */
  textPaintRevision?: number;
  disableGraphCrop: boolean;
  hideGraphAxes: boolean;
  originPickPreview: OriginPickPreview | null;
  dragTranslate: OverlayPoint | null;
  /** Host-owned diff/apply classes shared by read-only and interactive views. */
  diffClassName?: string;
  /** Optional feature-owned class and in-bounds overlay. */
  decoration?: OverlayShapeDecoration | null;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>, shape: OverlayShape) => void;
  onDoubleClick: (event: ReactMouseEvent<HTMLDivElement>, shape: OverlayShape) => void;
  onGraphSpecChange: (shapeId: OverlayShapeId, spec: Graph2DSpec, meta?: GraphSpecChangeMeta) => void;
  onGraphCropEnd: () => void;
  /** A graph is cropped with the finger and the pencil (`cropTouchRadius` of `Graph2DPreview`): so far around a handle it is taken hold of. */
  graphCropTouchRadius?: number;
  /** `cropFrameScale` of `Graph2DPreview`. */
  graphCropFrameScale?: number;
}) {
  countPerformanceEvent("OverlayShapeView.render");
  const imagePreview = useContext(OverlayImagePreviewContext);
  const preview = shape.type === "image" && imagePreview?.shapeId === shape.id ? imagePreview : null;
  // Only the painted image changes. Pointer handlers still receive the canonical shape,
  // so moving another object or saving the document cannot persist the draft.
  const displayedShape = preview && shape.type === "image"
    ? { ...shape, props: { ...shape.props, h: shape.props.w * preview.height / preview.width, crop: undefined } }
    : shape;
  const asset = shape.type === "image" ? assets[shape.props.assetId] : undefined;
  const displayedAssets = preview && asset ? { ...assets, [asset.id]: {
    ...asset, props: { ...asset.props, src: preview.src, w: preview.width, h: preview.height },
  } } : assets;
  const bounds = getShapeBounds(displayedShape);
  const textBoxDecoration = shape.type === "text" ? getTextBoxDecoration(shape) : null;
  const rotation = getShapeRotation(shape);
  const className = `overlay-shape overlay-shape-${shape.type} ${selected ? "selected" : ""} ${shape.locked ? "locked" : ""} ${decoration?.className ?? ""} ${diffClassName ?? ""}`;

  return (
    <div
      key={isPlainInk(shape) ? drawingKey(shape) : undefined}
      data-overlay-shape-id={shape.id}
      data-ink-brush={shape.type === "line" ? shape.props.ink?.brush : undefined}
      className={className}
      style={{
        left: bounds.x,
        top: bounds.y,
        width: bounds.w,
        height: bounds.h,
        transform: composeShapeTransform(rotation, dragTranslate, shape.flipX, shape.flipY),
        transformOrigin: shapeTransformOrigin(displayedShape, bounds),
        opacity: shape.opacity,
        isolation: textBoxDecoration ? "isolate" : undefined,
        // Pointer routing for outline-only frames uses the canvas geometry
        // hit test; their rectangular DIV must not cover enclosed text/math.
        ...((shape.type === "geo" || shape.type === "line") && shape.props.hitTestMode === "stroke"
          ? { pointerEvents: "none" as const } : {}),
        ...(isPlainInk(shape) && { "--ink-spread": `${Math.ceil(getStrokeInflation(shape))}px` }),
      }}
      onPointerDown={(event) => onPointerDown(event, shape)}
      onDoubleClickCapture={(event) => {
        if (shape.type !== "graph2dShape" && shape.type !== "graph3dShape") {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        onDoubleClick(event, shape);
      }}
      onDoubleClick={(event) => {
        if (shape.type === "graph2dShape" || shape.type === "graph3dShape") {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        onDoubleClick(event, shape);
      }}
    >
      {textBoxDecoration && <svg
        className="overlay-text-box-decoration"
        aria-hidden="true"
        width={bounds.w} height={bounds.h}
        style={{ position: "absolute", inset: 0, overflow: "visible", pointerEvents: "none", zIndex: -1 }}
      >
        <rect width={bounds.w} height={bounds.h} {...textBoxDecoration} />
      </svg>}
      <ShapeBody
        key={!editing && (shape.type === "text" || shape.type === "callout") ? textPaintRevision : undefined}
        shape={displayedShape}
        assets={displayedAssets}
        bounds={bounds}
        chartSourceTable={chartSourceTable}
        externalRevision={externalRevision}
        editing={editing}
        resizing={resizing}
        disableGraphCrop={disableGraphCrop}
        hideGraphAxes={hideGraphAxes}
        originPickPreview={originPickPreview}
        onGraphSpecChange={onGraphSpecChange}
        onGraphCropEnd={onGraphCropEnd}
        graphCropTouchRadius={graphCropTouchRadius}
        graphCropFrameScale={graphCropFrameScale}
        editorRenderers={editorRenderers}
        onTextMeasuredHeight={onTextMeasuredHeight}
      />
      {decoration?.content}
    </div>
  );
});

export const OverlayShapeDimensionLabels = memo(function OverlayShapeDimensionLabels({
  shapes,
  scale = 1,
  dragTranslate,
  movingShapeIds,
}: {
  shapes: OverlayShape[];
  /** As in `SelectionBox`. */
  scale?: number;
  dragTranslate: OverlayPoint | null;
  movingShapeIds: ReadonlySet<OverlayShapeId> | null;
}) {
  return (
    <>
      {shapes.map((shape) => (
        <OverlayShapeDimensionLabel
          key={`dimension-${shape.id}`}
          shape={shape}
          scale={scale}
          dragTranslate={movingShapeIds?.has(shape.id) ? dragTranslate : null}
        />
      ))}
    </>
  );
});

const OverlayShapeDimensionLabel = memo(function OverlayShapeDimensionLabel({
  shape,
  scale,
  dragTranslate,
}: {
  shape: OverlayShape;
  scale: number;
  dragTranslate: OverlayPoint | null;
}) {
  const bounds = getShapeDimensionBounds(shape);
  const rotatedBounds = getAxisAlignedRotatedBounds(bounds, getShapeRotation(shape));
  const labelCenterX = bounds.x + bounds.w / 2;
  const offsetX = dragTranslate?.x ?? 0;
  const offsetY = dragTranslate?.y ?? 0;

  return (
    <div
      className="overlay-shape-dimension-label"
      style={{
        left: labelCenterX * scale + offsetX,
        top: (rotatedBounds.y + rotatedBounds.h) * scale + 2 + offsetY,
      }}
      aria-hidden="true"
    >
      {formatShapeDimensionLabel(bounds)}
    </div>
  );
});

export const OverlayShapeHitTarget = memo(function OverlayShapeHitTarget({
  shape,
  selected,
  dragTranslate,
  onPointerDown,
  onDoubleClick,
}: {
  shape: OverlayShape;
  selected: boolean;
  dragTranslate: OverlayPoint | null;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>, shape: OverlayShape) => void;
  onDoubleClick: (event: ReactMouseEvent<HTMLDivElement>, shape: OverlayShape) => void;
}) {
  const bounds = getShapeBounds(shape);
  const rotation = getShapeRotation(shape);

  return (
    <div
      data-overlay-shape-id={shape.id}
      data-ink-brush={shape.type === "line" ? shape.props.ink?.brush : undefined}
      className={`overlay-shape overlay-shape-hit-target ${selected ? "selected" : ""}`}
      style={{
        left: bounds.x,
        top: bounds.y,
        width: bounds.w,
        height: bounds.h,
        transform: composeShapeTransform(rotation, dragTranslate, shape.flipX, shape.flipY),
        transformOrigin: shapeTransformOrigin(shape, bounds),
        ...((shape.type === "geo" || shape.type === "line") && shape.props.hitTestMode === "stroke"
          ? { pointerEvents: "none" as const } : {}),
      }}
      onPointerDown={(event) => onPointerDown(event, shape)}
      onDoubleClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onDoubleClick(event, shape);
      }}
    />
  );
});

export function ShapeBody({
  shape,
  assets,
  bounds,
  chartSourceTable,
  externalRevision,
  editing,
  resizing = false,
  disableGraphCrop,
  hideGraphAxes,
  originPickPreview,
  onGraphSpecChange,
  onGraphCropEnd,
  graphCropTouchRadius,
  graphCropFrameScale,
  editorRenderers,
  onTextMeasuredHeight: measureTextHeight,
}: {
  shape: OverlayShape;
  assets: Record<string, OverlayAsset>;
  bounds: OverlayBounds;
  /** The live table a `chartShape` reads; see {@link OverlayShapeView}. */
  chartSourceTable?: SigmaTableSpec | null;
  externalRevision: number;
  editing: boolean;
  /** See {@link OverlayShapeView}. */
  resizing?: boolean;
  /** Omitted by every read-only surface; see `OverlayShapeEditorRenderers`. */
  editorRenderers?: OverlayShapeEditorRenderers;
  /** Height report for persisted write-back or read-only local derived geometry. */
  onTextMeasuredHeight?: OverlayTextMeasuredHeightHandler;
  disableGraphCrop: boolean;
  hideGraphAxes: boolean;
  originPickPreview: OriginPickPreview | null;
  onGraphSpecChange: (shapeId: OverlayShapeId, spec: Graph2DSpec, meta?: GraphSpecChangeMeta) => void;
  onGraphCropEnd: () => void;
  graphCropTouchRadius?: number;
  graphCropFrameScale?: number;
}) {
  if (shape.type === "geo") {
    const strokeWidth = overlayStrokeWidth(shape.props.size, shape.props.strokeScale);
    const labelPoint = { x: shape.props.w / 2, y: shape.props.h / 2 };
    return (
      <svg
        className="overlay-vector-svg"
        viewBox={`0 0 ${shape.props.w} ${shape.props.h}`}
        aria-hidden="true"
        style={{
          color: shape.props.color,
          strokeWidth,
          strokeDasharray: dashToStrokeDasharray(shape.props.dash, shape.props.dashPattern),
        }}
      >
        <GeoSvgBody shape={shape} />
        {shape.props.label && (
          <text
            x={labelPoint.x}
            y={labelPoint.y}
            fill={shape.props.labelColor}
            stroke="none"
            textAnchor="middle"
            dominantBaseline="middle"
            fontSize={overlayLabelFontSize(shape.props.size)}
          >
            {shape.props.label}
          </text>
        )}
      </svg>
    );
  }

  if (shape.type === "arrow") {
    const start = { x: shape.x + shape.props.start.x - bounds.x, y: shape.y + shape.props.start.y - bounds.y };
    const end = { x: shape.x + shape.props.end.x - bounds.x, y: shape.y + shape.props.end.y - bounds.y };
    const labelPoint = toLocalLabelPoint(shape, bounds);
    const strokeWidth = overlayStrokeWidth(shape.props.size, shape.props.strokeScale);
    const plan = getShapeArrowheadPlan(shape);
    const [drawnStart, drawnEnd] = trimPolylinePoints([start, end], plan.start.trimPx, plan.end.trimPx);
    const sketch = sketchLine(shape, [drawnStart, drawnEnd]);
    return (
      <svg
        className="overlay-vector-svg"
        viewBox={`0 0 ${bounds.w} ${bounds.h}`}
        aria-hidden="true"
        style={{
          color: shape.props.color,
          strokeWidth,
          strokeDasharray: dashToStrokeDasharray(shape.props.dash, shape.props.dashPattern),
        }}
      >
        <defs>
          <ArrowMarkerDefs
            sketchShape={sketch ? shape : undefined}
            shapeId={shape.id}
            color={shape.props.color}
            opacity={shape.props.strokeOpacity}
            plan={plan}
          />
        </defs>
        {sketch ? <path d={sketch} fill="none" strokeOpacity={shape.props.strokeOpacity}
          markerStart={markerUrl(shape.id, "start", plan.start.spec?.kind)}
          markerEnd={markerUrl(shape.id, "end", plan.end.spec?.kind)} /> : (
        <line
          x1={drawnStart.x}
          y1={drawnStart.y}
          x2={drawnEnd.x}
          y2={drawnEnd.y}
          strokeOpacity={shape.props.strokeOpacity}
          markerStart={markerUrl(shape.id, "start", plan.start.spec?.kind)}
          markerEnd={markerUrl(shape.id, "end", plan.end.spec?.kind)}
        />
        )}
        {labelPoint && (
          <text
            x={labelPoint.x}
            y={labelPoint.y}
            fill={shape.props.labelColor}
            stroke="none"
            textAnchor="middle"
            fontSize={overlayLabelFontSize(shape.props.size)}
          >
            {shape.props.label}
          </text>
        )}
      </svg>
    );
  }

  if (shape.type === "line") {
    const kind = normalizeLineKind(shape.props.kind);
    const points = shape.props.points.map((point) => ({ x: shape.x + point.x - bounds.x, y: shape.y + point.y - bounds.y }));
    const closed = isClosedPolyline(kind, points, shape.props.closed);
    const labelPoint = toLocalLabelPoint(shape, bounds);
    const strokeWidth = overlayStrokeWidth(shape.props.size, shape.props.strokeScale);
    // One source for both "does this end draw a head" and "how much does it give up", so a closed
    // polyline can never end up shortened at an end that declares no marker.
    const plan = getShapeArrowheadPlan(shape);
    const drawnPoints = trimPolylinePoints(points, plan.start.trimPx, plan.end.trimPx);
    const sketch = sketchLine(shape, closed ? points : drawnPoints, closed);
    const ink = isPlainInk(shape) && inkCorner(bounds);
    const markerStart = markerUrl(shape.id, "start", plan.start.spec?.kind);
    const markerEnd = markerUrl(shape.id, "end", plan.end.spec?.kind);
    const patternId = `fill-${shape.id}`;
    const fill = closed && shape.props.fill === "solid"
      ? shape.props.fillPattern === "diagonalHatch" || shape.props.fillPattern === "dots"
        ? `url(#${patternId})`
        : shape.props.fillColor ?? shape.props.color
      : "none";
    return (
      <svg
        className="overlay-vector-svg"
        viewBox={ink ? `${ink.x} ${ink.y} 1 1` : `0 0 ${bounds.w} ${bounds.h}`}
        aria-hidden="true"
        style={{
          color: shape.props.color,
          strokeWidth,
          strokeDasharray: dashToStrokeDasharray(shape.props.dash, shape.props.dashPattern),
          // Drawn in the coordinates of the page like the stroke under the pencil (`LiveInk`), handwriting stays exactly where it was written.
          // The box stays small: a large one would take clicks and, turned with its stroke, make the page scroll.
          ...(ink && { position: "absolute", left: ink.x - bounds.x, top: ink.y - bounds.y, width: 1, height: 1 }),
        }}
      >
        <defs>
          <ArrowMarkerDefs
            sketchShape={sketch ? shape : undefined}
            shapeId={shape.id}
            color={shape.props.color}
            opacity={shape.props.strokeOpacity}
            plan={plan}
          />
          {shape.props.fillPattern === "diagonalHatch" && (
            <pattern id={patternId} patternUnits="userSpaceOnUse" width="6" height="6">
              <rect width="6" height="6" fill={shape.props.fillColor ?? "#ffffff"} stroke="none" />
              <path d="M -1 7 L 7 -1" stroke={shape.props.color} strokeWidth="1" />
            </pattern>
          )}
          {shape.props.fillPattern === "dots" && (
            <pattern id={patternId} patternUnits="userSpaceOnUse" width="4" height="4">
              <rect width="4" height="4" fill={shape.props.fillColor ?? "#ffffff"} stroke="none" />
              <circle cx="2" cy="2" r="0.4" fill={shape.props.color} stroke="none" />
            </pattern>
          )}
        </defs>
        {ink ? <InkStroke shape={shape} /> : sketch ? <path d={sketch} fill={fill} fillOpacity={shape.props.fillOpacity} strokeOpacity={shape.props.strokeOpacity}
          markerStart={markerStart} markerEnd={markerEnd} /> : closed ? (
          <polygon
            points={getLinePolylinePoints(points)}
            fill={fill}
            fillOpacity={shape.props.fillOpacity}
            strokeOpacity={shape.props.strokeOpacity}
          />
        ) : kind === "polyline" ? (
          <polyline
            points={getLinePolylinePoints(drawnPoints)}
            strokeOpacity={shape.props.strokeOpacity}
            markerStart={markerStart}
            markerEnd={markerEnd}
          />
        ) : (
          <path
            d={getLineSvgPath(points, kind, getArrowheadPathTrim(plan))}
            strokeOpacity={shape.props.strokeOpacity}
            markerStart={markerStart}
            markerEnd={markerEnd}
          />
        )}
        {labelPoint && (
          <text
            x={labelPoint.x}
            y={labelPoint.y}
            fill={shape.props.labelColor ?? shape.props.color}
            stroke="none"
            textAnchor="middle"
            fontSize={overlayLabelFontSize(shape.props.size)}
          >
            {shape.props.label}
          </text>
        )}
      </svg>
    );
  }

  if (shape.type === "arc") {
    const strokeWidth = overlayStrokeWidth(shape.props.size, shape.props.strokeScale);
    const plan = getShapeArrowheadPlan(shape);
    const markerStart = markerUrl(shape.id, "start", plan.start.spec?.kind);
    const markerEnd = markerUrl(shape.id, "end", plan.end.spec?.kind);
    return (
      <svg
        className="overlay-vector-svg"
        viewBox={`0 0 ${bounds.w} ${bounds.h}`}
        aria-hidden="true"
        style={{
          color: shape.props.color,
          strokeWidth,
          strokeDasharray: dashToStrokeDasharray(shape.props.dash, shape.props.dashPattern),
        }}
      >
        <defs>
          <ArrowMarkerDefs
            shapeId={shape.id}
            color={shape.props.color}
            opacity={shape.props.strokeOpacity}
            plan={plan}
          />
        </defs>
        <path
          d={getArcPath(shape)}
          fill={getArcFill(shape)}
          fillOpacity={shape.props.kind === "sector" ? shape.props.fillOpacity : undefined}
          stroke="currentColor"
          strokeOpacity={shape.props.strokeOpacity}
          markerStart={markerStart}
          markerEnd={markerEnd}
        />
      </svg>
    );
  }

  if (shape.type === "image") {
    const asset = assets[shape.props.assetId];
    return asset ? <OverlayImageBody shape={shape} asset={asset} editing={editing} /> : null;
  }

  if (shape.type === "callout") {
    const geometry = getCalloutGeometry(shape);
    const textRect = getCalloutTextRect(shape);
    const bodyOffsetX = shape.x - bounds.x;
    const bodyOffsetY = shape.y - bounds.y;
    return (
      <div className="callout-shape overlay-callout-shape">
        <svg
          className="callout-shape-svg"
          viewBox={`${geometry.bounds.x} ${geometry.bounds.y} ${geometry.bounds.w} ${geometry.bounds.h}`}
          aria-hidden="true"
          style={{
            strokeWidth: overlayStrokeWidth(shape.props.strokeWidth),
            strokeDasharray: dashToStrokeDasharray(shape.props.dash),
          }}
        >
          <path d={getCalloutPath(shape)} />
        </svg>
        <div
          className="overlay-callout-text-frame"
          style={{
            left: bodyOffsetX + textRect.x,
            top: bodyOffsetY + textRect.y,
            width: textRect.w,
            height: textRect.h,
          }}
        >
          {editing && editorRenderers
            ? editorRenderers.renderTextEditor({ editing, externalRevision, shape })
            : <OverlayTextShapeStaticView shape={shape} onMeasuredHeight={measureTextHeight} />}
        </div>
      </div>
    );
  }

  if (shape.type === "graph2dShape") {
    const layout = getGraphRenderLayout(shape);
    const displaySpec = layout.spec;
    const graphDisplaySpec = hideGraphAxes ? hideGraphAxesInSpec(displaySpec) : displaySpec;
    const graphInteractionActive = editing || disableGraphCrop || hideGraphAxes || originPickPreview !== null;
    return (
      <div
        id={shape.id}
        className="graph-shape overlay-graph-shape"
        data-testid="overlay-graph2d"
        style={{
          position: "absolute",
          left: layout.renderBounds.x - shape.x,
          top: layout.renderBounds.y - shape.y,
          width: layout.renderBounds.w,
          height: layout.renderBounds.h,
          pointerEvents: graphInteractionActive ? "auto" : "none",
        }}
      >
        <Graph2DPreview
          shapeId={shape.id}
          spec={graphDisplaySpec}
          originLabeled={graphOwnsOriginLabel(shape)}
          autoStartCrop={editing}
          disableCropInteraction={disableGraphCrop}
          onSpecChange={(nextSpec, meta) => onGraphSpecChange(shape.id, nextSpec, meta)}
          onCropEnd={onGraphCropEnd}
          cropTouchRadius={graphCropTouchRadius && graphCropTouchRadius / Math.min(layout.scaleX, layout.scaleY)}
          cropFrameScale={graphCropFrameScale}
        />
        {originPickPreview && (
          <div
            className="graph-origin-preview"
            data-testid="overlay-graph-origin-preview"
            aria-hidden="true"
          >
            <Graph2DPreview
              spec={getOriginPickPreviewSpec(originPickPreview.spec)}
              className="graph-origin-preview-graph"
              staticMode
              disableCropInteraction
            />
            <svg
              className="graph-origin-preview-marker"
              data-testid="overlay-graph-origin-preview-target"
              viewBox={`0 0 ${originPickPreview.spec.width} ${originPickPreview.spec.height}`}
              aria-hidden="true"
            >
              <line
                x1={Math.max(0, originPickPreview.point.x - ORIGIN_PICK_MARKER_RADIUS)}
                x2={Math.min(originPickPreview.spec.width, originPickPreview.point.x + ORIGIN_PICK_MARKER_RADIUS)}
                y1={originPickPreview.point.y}
                y2={originPickPreview.point.y}
              />
              <line
                x1={originPickPreview.point.x}
                x2={originPickPreview.point.x}
                y1={Math.max(0, originPickPreview.point.y - ORIGIN_PICK_MARKER_RADIUS)}
                y2={Math.min(originPickPreview.spec.height, originPickPreview.point.y + ORIGIN_PICK_MARKER_RADIUS)}
              />
              <circle cx={originPickPreview.point.x} cy={originPickPreview.point.y} r="6" />
            </svg>
          </div>
        )}
      </div>
    );
  }

  if (shape.type === "graph3dShape") {
    const previewAsset = shape.props.previewAssetId
      ? assets[shape.props.previewAssetId]
      : undefined;
    const pictureState = readGraph3DPictureState(shape, previewAsset);
    // Starting to draw the figure can stall a drag for longer than the canvas waits before it saves, and
    // the drag was then two undo steps.
    const awaitsBox = resizing && pictureState === "reshaped";
    // An older picture still belongs to this page. Selecting a shape must not replace
    // it with a blank WebGL viewport. Open that viewport for editing or an actual capture.
    const drawPicture = !awaitsBox && isGraph3DPictureDue(pictureState, shape.props.spec)
      && (pictureState === "none" || editorRenderers?.isGraph3DPictureWanted(shape.id));
    return (
      <div
        className="graph3d-shape overlay-graph3d-shape"
        data-testid="overlay-graph3d"
        style={{ width: shape.props.w, height: shape.props.h }}
      >
        {editorRenderers && (editing || drawPicture) ? (
          editorRenderers.renderGraph3DEditor({ interactive: editing, shape })
        ) : (
          <Graph3DStill shape={shape} picture={previewAsset} />
        )}
      </div>
    );
  }

  if (shape.type === "tableShape") {
    if (editorRenderers) {
      return editorRenderers.renderTableEditor({ editing, shape });
    }
    return (
      <OverlayTableStaticView
        height={shape.props.h}
        table={shape.props.table}
        width={shape.props.w}
      />
    );
  }

  if (shape.type === "chartShape") {
    return <OverlayChartShapeBody shape={shape} sourceTable={chartSourceTable ?? null} />;
  }

  if (shape.type === "chemicalStructureShape") {
    return <ChemicalStructureView spec={shape.props.spec} width={shape.props.w} height={shape.props.h} />;
  }

  if (shape.type === "group" || shape.type === "inkLayer") {
    return null;
  }

  if (!editing || !editorRenderers) {
    return <OverlayTextShapeStaticView shape={shape} onMeasuredHeight={measureTextHeight} />;
  }

  return editorRenderers.renderTextEditor({ editing, externalRevision, shape });
}

/**
 * A chart's own body, split out so the live/snapshot derivation can be memoized.
 *
 * `ShapeBody` is one long branch chain, so a `useMemo` there would be a conditional hook. Keeping
 * the derivation here also puts it on the child side of `OverlayShapeView`'s `memo`, which is what
 * lets the host pass the table by reference and still have the chart follow an edit to it.
 */
function OverlayChartShapeBody({
  shape,
  sourceTable,
}: {
  shape: OverlayChartShape;
  sourceTable: SigmaTableSpec | null;
}) {
  const data = useMemo(
    () => resolveChartData(shape.props, sourceTable),
    [shape.props, sourceTable],
  );
  return (
    <div className="chart-shape" data-testid="overlay-chart">
      <OverlayChartStaticView
        data={data}
        height={shape.props.h}
        spec={shape.props.spec}
        width={shape.props.w}
      />
    </div>
  );
}

/**
 * The line of a stroke, the same on the paper and on the small picture of its page. The grain of a pencil is looked up by `name`,
 * which has to be the only one on the screen. `brush` is told where the line has no box of its own to tell it.
 */
export function InkStroke({ shape: { id, x, y, props }, name = id, brush }: { shape: InkLine; name?: string; brush?: InkStyle["brush"] }) {
  const ink = { ...props.ink, width: overlayStrokeWidth(props.size, props.strokeScale) };
  return <g data-ink="" data-ink-brush={brush} dangerouslySetInnerHTML={{ __html: inkMarkup(ink, props.points,
    { id: name, color: props.color, opacity: props.strokeOpacity, x, y }) }} />;
}

export function GeoSvgBody({ shape }: { shape: Extract<OverlayShape, { type: "geo" }> }) {
  const fill = shape.props.fill === "solid" ? shape.props.fillColor ?? shape.props.color : "transparent";
  const commonProps = {
    fill,
    stroke: shape.props.color,
    fillOpacity: shape.props.fillOpacity,
    strokeOpacity: shape.props.strokeOpacity,
  };

  if (isSolidShape(shape)) {
    return <SolidSvgBody shape={shape} fill={fill} />;
  }

  const path = styledGeoPath(shape);
  if (path) return <path d={path} {...commonProps} />;

  if (shape.props.geo === "ellipse") {
    return (
      <ellipse
        cx={shape.props.w / 2}
        cy={shape.props.h / 2}
        rx={shape.props.w / 2}
        ry={shape.props.h / 2}
        {...commonProps}
      />
    );
  }

  if (shape.props.geo === "triangle" || shape.props.geo === "diamond" || shape.props.geo === "pentagon" || shape.props.geo === "regularPolygon" || shape.props.geo === "blockArrow") {
    return <polygon points={getGeoPolygonPoints(
      shape.props.geo,
      shape.props.w,
      shape.props.h,
      shape.props.apexX,
      shape.props.headLengthRatio,
      shape.props.shaftRatio,
      shape.props.polygonSides,
    )} {...commonProps} />;
  }

  const cornerRadius = typeof shape.props.radius === "number" && shape.props.radius > 0
    ? Math.max(0, Math.min(shape.props.radius, shape.props.w / 2 - 1, shape.props.h / 2 - 1))
    : undefined;
  return (
    <rect
      x={1}
      y={1}
      width={Math.max(1, shape.props.w - 2)}
      height={Math.max(1, shape.props.h - 2)}
      rx={cornerRadius}
      ry={cornerRadius}
      {...commonProps}
    />
  );
}

/**
 * 立体図形。塗りは外周だけに敷き、線は辺ごとに自分の線種・太さで引く。
 *
 * 線種と太さは辺ごとに違うので、外側の `<svg>` が持つ値を継承させず、辺ごとに必ず指定する。
 * 実線は `none` と書かないと、図形全体の `dash` (破線など) を継承してしまう。
 */
function SolidSvgBody({ shape, fill }: { shape: Extract<OverlayShape, { type: "geo" }>; fill: string }) {
  const strokes = getSolidStrokes(shape);
  return (
    <>
      {shape.props.fill === "solid" && (
        shape.props.geo === "sphere" ? (
          <ellipse
            cx={shape.props.w / 2}
            cy={shape.props.h / 2}
            rx={shape.props.w / 2}
            ry={shape.props.h / 2}
            fill={fill}
            fillOpacity={shape.props.fillOpacity}
            stroke="none"
          />
        ) : (
          <polygon
            points={getSolidFillPolygon(shape).map((point) => `${point.x},${point.y}`).join(" ")}
            fill={fill}
            fillOpacity={shape.props.fillOpacity}
            stroke="none"
          />
        )
      )}
      {strokes.map((stroke) => (
        <path
          key={stroke.index}
          d={stroke.d}
          fill="none"
          stroke={shape.props.color}
          strokeOpacity={shape.props.strokeOpacity}
          strokeWidth={overlayStrokeWidth(stroke.size)}
          strokeDasharray={dashToStrokeDasharray(stroke.dash) ?? "none"}
          strokeLinecap={stroke.dash === "solid" ? "round" : "butt"}
          data-solid-edge={stroke.index}
        />
      ))}
    </>
  );
}

/**
 * The `<marker>` declarations for one shape's endpoints.
 *
 * Geometry comes from `ARROWHEAD_MARKER_SPECS`, the same table the SVG string exporter and the
 * toolbar preview read, so a head cannot look different here than it does on export. The reference
 * point comes from the endpoint plan rather than the table: it moves back by exactly what the line
 * gave up at this end, which is what puts the head's point on the stored endpoint.
 */
export function ArrowMarkerDefs({
  sketchShape,
  shapeId,
  color,
  opacity,
  plan,
}: {
  sketchShape?: Parameters<typeof sketchArrowhead>[0];
  shapeId: OverlayShapeId;
  color: string;
  opacity?: number;
  plan: ArrowheadEndpointPlan;
}) {
  return (
    <>
      {getArrowheadMarkerRequests(shapeId, plan).map(({ spec, endpoint, id, refX }) => (
        <marker
          key={id}
          id={id}
          markerWidth={spec.markerWidth}
          markerHeight={spec.markerHeight}
          refX={refX}
          refY={spec.refY}
          orient={arrowheadOrient(spec, endpoint)}
          markerUnits="strokeWidth"
        >
          {spec.geometry.kind === "circle" ? (
            <circle
              cx={spec.geometry.cx}
              cy={spec.geometry.cy}
              r={spec.geometry.r}
              fill={spec.geometry.filled ? color : "none"}
              opacity={opacity}
              stroke="none"
            />
          ) : (
            <path
              d={(spec.kind === "arrow" ? sketchArrowhead(sketchShape, endpoint, spec.geometry.points) : undefined) ?? arrowheadPathData(spec.geometry)}
              fill={spec.geometry.filled ? color : "none"}
              opacity={opacity}
              stroke={spec.geometry.filled ? "none" : color}
              strokeWidth={spec.geometry.filled ? undefined : spec.geometry.strokeWidth}
              strokeLinecap="butt"
              strokeLinejoin="miter"
            />
          )}
        </marker>
      ))}
    </>
  );
}

/**
 * A shape's text when it is not being edited — which is every surface except the focused shape on
 * the interactive canvas, so this is what the reader, the printer and the PDF actually see.
 *
 * It draws through the body's own static block renderer, so a shape gets the body's typesetting
 * (inline math, underlines, boxed runs, lists) instead of the paragraph-only renderer it used to
 * have. What stays shape-specific is the box: the width is the user's, and the height is the
 * derived cache — which `onMeasuredHeight` keeps honest on surfaces that can write back.
 */
export function OverlayTextShapeStaticView({
  shape,
  onMeasuredHeight,
}: {
  shape: Extract<OverlayShape, { type: "text" | "callout" }>;
  /**
   * Reports the height the drawn text needs. Interactive surfaces write it back to SigmaDoc;
   * read-only surfaces may use it as local derived geometry without mutating the document.
   */
  onMeasuredHeight?: OverlayTextMeasuredHeightHandler;
}) {
  const lineHeightPx = getTextShapeRenderedLineHeightPx(shape);
  const isCallout = shape.type === "callout";
  const reportHeight = useCallback((contentHeight: number) => {
    onMeasuredHeight?.(shape.id, overlayTextBoxHeightForContent(shape, contentHeight));
  }, [onMeasuredHeight, shape]);
  const measureRef = useOverlayTextContentHeight(
    onMeasuredHeight ? reportHeight : undefined,
    { rotated: getShapeRotation(shape) !== 0, remeasureKey: shape.props.w },
  );

  return (
    <div
      className={`overlay-text-shape ${isCallout ? "embedded-callout" : ""} ${shape.type === "text" && shape.props.textWrap === "none" ? "no-auto-wrap" : ""}`}
      data-boxed-run-frames={!isCallout && getShapeRotation(shape) === 0 ? "true" : undefined}
      style={{
        // A callout fills the text rect its geometry already carved out; a text shape is exactly
        // as wide as the user made it, and the content wraps inside that.
        width: isCallout ? "100%" : shape.props.w,
        ...(shape.type === "text" ? overlayTextScale(shape) : {}),
        minWidth: isCallout ? 0 : MIN_TEXT_SHAPE_WIDTH,
        minHeight: isCallout ? lineHeightPx : Math.max(shape.props.h, lineHeightPx),
        color: shape.props.color,
        fontSize: `${getTextShapeFontSizePt(shape)}pt`,
        pointerEvents: "none",
      }}
    >
      <OverlayTextBlocksView blocks={shape.props.blocks} contentRef={measureRef}
        noWrap={shape.type === "text" && shape.props.textWrap === "none"} />
    </div>
  );
}

export function OverlayImageBody({
  shape,
  asset,
  editing,
}: {
  shape: Extract<OverlayShape, { type: "image" }>;
  asset: OverlayAsset;
  editing: boolean;
}) {
  const source = useAssetSource(asset.props.src);
  const cropStyle = getImageCropCss(shape, asset);
  return (
    <div className={`overlay-image-frame ${editing ? "cropping" : ""}`}>
      {editing && (
        <div
          className="overlay-image-crop-ghost"
          style={{
            width: cropStyle.width,
            height: cropStyle.height,
            transform: cropStyle.transform,
          }}
          aria-hidden="true"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={source} alt="" draggable={false} />
        </div>
      )}
      <div className="overlay-image-crop-viewport">
        <div
          className="overlay-image-crop-inner"
          style={{
            width: cropStyle.width,
            height: cropStyle.height,
            transform: cropStyle.transform,
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="overlay-image-shape" src={source} alt={asset.props.name} draggable={false} />
        </div>
      </div>
    </div>
  );
}

function formatShapeDimensionLabel(bounds: OverlayBounds): string {
  return `${Math.max(1, Math.round(bounds.w))} x ${Math.max(1, Math.round(bounds.h))}`;
}

function hideGraphAxesInSpec(spec: Graph2DSpec): Graph2DSpec {
  return {
    ...spec,
    axes: {
      ...spec.axes,
      grid: false,
      showX: false,
      showY: false,
      showTicks: false,
    },
  };
}

function getOriginPickPreviewSpec(spec: Graph2DSpec): Graph2DSpec {
  return {
    ...spec,
    title: "",
    axes: {
      ...spec.axes,
      grid: false,
      showX: true,
      showY: spec.kind === "cartesian",
      showTicks: false,
    },
    points: undefined,
    annotations: undefined,
    fills: undefined,
    showFormulaLabels: false,
  };
}

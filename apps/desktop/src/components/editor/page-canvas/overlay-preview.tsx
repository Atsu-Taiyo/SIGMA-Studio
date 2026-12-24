"use client";
import { createOverlayReferenceScope,type SigmaCommentThread,type SigmaTableSpec } from "@/features/document";
import { getShapeBounds } from "@/features/drawing";
import { getVisibleOverlayShapes,type OverlayPreviewStackLayer,type PageArrangement } from "@/features/rendering/core";
import { getCommentThreadsForOverlayShape } from "@/lib/comments";
import { countPerformanceEvent } from "@/lib/performance";
import type { MouseEvent as ReactMouseEvent,PointerEvent as ReactPointerEvent } from "react";
import { memo, useMemo, useSyncExternalStore } from "react";
import type { OverlayShapeDecoration } from "../overlay-canvas/editor-extension";
import { OverlayPageShift } from "../overlay-canvas/page-shift";
import type { OverlayAsset,OverlayShape } from "../overlay-canvas/types";
import { type ResolvedOverlayView } from "../overlay-canvas/view-cache";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import type { InkAfterPaper } from "./ink-after-paper";
import { useOverlayReferenceScope } from "./overlay-reference-scope-context";
import { type VisiblePageRange } from "./virtualization";

const nothingHeld = { current: (): ReadonlySet<string> | null => null, subscribe: () => () => {} };

export function OverlayPreview({
  resolvedView,
  visiblePageRange,
  stackLayer = "foreground",
  renderShapes = true,
  pinnedShapeIds = [],
  commentThreads = [],
  highlightedCommentThreadId = null,
  diffShapeClassNames,
  shapeDecorations,
  ghostShapes,
  onPointerDown,
  onDoubleClick,
  arrangement,
  inkAfterPaper,
}: {
  resolvedView: ResolvedOverlayView;
  visiblePageRange: VisiblePageRange;
  stackLayer?: OverlayPreviewStackLayer;
  renderShapes?: boolean;
  pinnedShapeIds?: readonly string[];
  commentThreads?: SigmaCommentThread[];
  highlightedCommentThreadId?: string | null;
  /** shapeId -> feature-owned presentation class for an existing shape. */
  diffShapeClassNames?: ReadonlyMap<string, string>;
  /** Feature-owned visual decorations shared with the interactive canvas. */
  shapeDecorations?: ReadonlyMap<string, OverlayShapeDecoration>;
  /** Feature-owned read-only shape states, never part of `resolvedView`. */
  ghostShapes?: readonly { key: string; shape: OverlayShape; assets: Record<string, OverlayAsset>; className: string }[];
  onPointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onDoubleClick?: (event: ReactMouseEvent<HTMLDivElement>) => void;
  /** ページの並び。図形はモデル座標のまま持ち、載るページのずらしで描く。 */
  arrangement?: PageArrangement | null;
  /** Strokes which come after the paper while a full note opens. */
  inkAfterPaper?: InkAfterPaper;
}) {
  countPerformanceEvent("OverlayPreview.render");
  const pinnedKey = pinnedShapeIds.join("\u0000");
  const heldInk = useSyncExternalStore(inkAfterPaper?.subscribe ?? nothingHeld.subscribe, inkAfterPaper?.current ?? nothingHeld.current, nothingHeld.current);
  const visibleShapes = useMemo(
    () => {
      const shapes = getVisibleOverlayShapes(resolvedView, stackLayer, visiblePageRange, pinnedShapeIds);
      return heldInk ? shapes.filter((shape) => !heldInk.has(shape.id) || pinnedShapeIds.includes(shape.id)) : shapes;
    },
    // `pinnedKey` intentionally collapses the selection array to primitive deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [heldInk, pinnedKey, resolvedView, stackLayer, visiblePageRange],
  );
  /**
   * The table each chart reads. Looked up in the reference scope — every shape of the document before
   * any output profile narrowed it (the PDF surface provides it), else every shape of `resolvedView`,
   * not the visible window — because a chart on one page routinely references a table on another, or
   * one the student copy hides.
   *
   * This is the ordinary reading view (it mounts whenever overlay editing is off), so omitting it
   * would leave the on-screen chart frozen on its snapshot while print, PDF and the SVG export drew
   * the live table: exactly the screen-vs-print divergence this feature exists to avoid.
   */
  const providedReferenceScope = useOverlayReferenceScope();
  const chartSourceTables = useMemo(() => {
    const { tablesById } = providedReferenceScope ?? createOverlayReferenceScope(resolvedView.shapes);
    const byChart = new Map<string, SigmaTableSpec>();
    for (const shape of resolvedView.shapes) {
      if (shape.type !== "chartShape" || !shape.props.sourceTableShapeId) {
        continue;
      }
      const table = tablesById.get(shape.props.sourceTableShapeId);
      if (table) {
        byChart.set(shape.id, table);
      }
    }
    return byChart;
  }, [providedReferenceScope, resolvedView]);

  // Ghosts are a separate, non-interactive presentation layer and remain
  // visible while the interactive canvas owns the persisted shapes.
  const visibleGhostShapes = ghostShapes ?? [];

  const regionThreads = stackLayer !== "background"
    ? commentThreads.filter((thread) => thread.anchor.type === "canvasRegion") : [];
  if (resolvedView.shapes.length === 0 && visibleGhostShapes.length === 0 && regionThreads.length === 0) {
    return null;
  }

  return (
    <div
      className="page-overlay-preview"
      aria-hidden="true"
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
    >
      {regionThreads.map((thread) => thread.anchor.type === "canvasRegion" && (
        <OverlayPageShift key={thread.id} arrangement={arrangement} y={thread.anchor.bounds.y}>
          <div
            className={`overlay-comment-marker ${thread.id === highlightedCommentThreadId ? "active" : ""}`}
            data-comment-thread-id={thread.id}
            data-comment-count={1}
            style={{ left: thread.anchor.bounds.x, top: thread.anchor.bounds.y,
              width: thread.anchor.bounds.w, height: thread.anchor.bounds.h }}
          />
        </OverlayPageShift>
      ))}
      {renderShapes && visibleShapes.map((shape) => (
        <PreviewShape
          key={shape.id}
          shape={shape}
          arrangement={arrangement}
          assets={resolvedView.assets}
          chartSourceTable={chartSourceTables.get(shape.id) ?? null}
          diffClassName={diffShapeClassNames?.get(shape.id)}
          decoration={shapeDecorations?.get(shape.id) ?? null}
        />
      ))}
      {commentThreads.length > 0 && visibleShapes.map((shape) => {
        const threads = getCommentThreadsForOverlayShape(commentThreads, shape.id);
        return threads.length > 0 && (
          <OverlayPageShift key={`comment-${shape.id}`} arrangement={arrangement} y={getShapeBounds(shape).y}>
            <OverlayCommentMarker shape={shape} threads={threads} activeThreadId={highlightedCommentThreadId}/>
          </OverlayPageShift>
        );
      })}
      {visibleGhostShapes.map(({ key, shape, assets, className }) => (
        <OverlayPageShift key={key} arrangement={arrangement} y={getShapeBounds(shape).y}>
          <OverlayShapeReadOnlyView
            shape={shape}
            assets={assets}
            chartSourceTable={chartSourceTables.get(shape.id) ?? null}
            diffClassName={className}
          />
        </OverlayPageShift>
      ))}
    </div>
  );
}

/**
 * One shape of the reading view. A page full of handwriting changes one stroke at a time: the others keep their
 * props (the view cache keeps unchanged shapes as they were) and are neither measured nor drawn again.
 */
const PreviewShape = memo(function PreviewShape({ shape, arrangement, assets, chartSourceTable, diffClassName, decoration }: {
  shape: OverlayShape;
  arrangement: PageArrangement | null | undefined;
  assets: Record<string, OverlayAsset>;
  chartSourceTable: SigmaTableSpec | null;
  diffClassName: string | undefined;
  decoration: OverlayShapeDecoration | null;
}) {
  return (
    <OverlayPageShift arrangement={arrangement} y={arrangement && arrangement.columns !== 1 ? getShapeBounds(shape).y : 0}>
      <OverlayShapeReadOnlyView
        shape={shape}
        assets={assets}
        chartSourceTable={chartSourceTable}
        diffClassName={diffClassName}
        decoration={decoration}
      />
    </OverlayPageShift>
  );
});

export function OverlayCommentMarker({
  shape,
  threads,
  activeThreadId,
}: {
  shape: OverlayShape;
  threads: SigmaCommentThread[];
  activeThreadId: string | null;
}) {
  if (threads.length === 0) {
    return null;
  }

  const bounds = getShapeBounds(shape);
  const active = activeThreadId ? threads.some((thread) => thread.id === activeThreadId) : false;
  return (
    <div
      className={`overlay-comment-marker ${active ? "active" : ""}`}
      style={{
        left: `${bounds.x}px`,
        top: `${bounds.y}px`,
        width: `${Math.max(1, bounds.w)}px`,
        height: `${Math.max(1, bounds.h)}px`,
      }}
      data-comment-thread-id={active && activeThreadId ? activeThreadId : threads[0].id}
      data-comment-count={threads.length}
    />
  );
}

export function BlockCommentBackground({
  threads,
  activeThreadId,
}: {
  threads: SigmaCommentThread[];
  activeThreadId: string | null;
}) {
  if (threads.length === 0) {
    return null;
  }

  const active = activeThreadId ? threads.some((thread) => thread.id === activeThreadId) : false;
  const threadId = active && activeThreadId ? activeThreadId : threads[0].id;
  return (
    <div
      className={`block-comment-marker ${active ? "active" : ""}`}
      data-comment-thread-id={threadId}
      data-comment-count={threads.length}
    />
  );
}

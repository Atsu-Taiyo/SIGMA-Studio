"use client";
import type { OverlayExtensions } from "@/features/document";
import {
  syncChartDataSnapshots,
  type PageOverlay
} from "@/features/document";
import { areStructurallyEqual } from "@/lib/structural-equality";
import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  useCallback,
  useLayoutEffect,
  useRef
} from "react";
import { useDocumentWriteReport } from "../document-session-context";
import {
  type OverlayChangeOptions
} from "../page-overlay-types";
import {
  normalizeOverlayGroups
} from "./grouping";
import { createOverlayDragHistoryGroup } from "./drag-history-group";
import { getShapeDragStart, type OverlayInteractionMode } from "./interaction-mode";
import type { PendingOverlaySave } from "./pending-save";
import { mergePendingOverlaySave } from "./pending-save";
import type { MeasuredBlock } from "./anchor";
import { requestGraph3DPictures, type Graph3DPictureRequests } from "./graph3d-picture";
import { keepPreservedShapes } from "./reanchor-model";
import { reanchorShapesAgainstCanvas } from "./snapshot-anchors";
import type { OverlayPointerSession } from "./use-pointer-session";
import type {
  OverlayAsset,
  OverlayShape,
  OverlaySnapshot
} from "./types";

export interface Dependencies {
  syncBlockAnchors: boolean;
  shapesRef: RefObject<OverlayShape[]>;
  canvasRef: RefObject<HTMLDivElement | null>;
  canvasHeightRef: RefObject<number>;
  canvasWidthRef: RefObject<number>;
  getBlockAnchorScope: () => ParentNode | null;
  /** The last block measurement in overlay coordinates (the shapes' x/y come from it). */
  getLastDrawnBlockRects: () => ReadonlyMap<string, MeasuredBlock> | null;
  /** Whether the lines of the body stay where they are drawn now (`usePageCanvasMeasurement`). */
  bodyLinesAreSettled: () => boolean;
  /** Shapes the save's re-anchor leaves as stored (`OverlayEditPolicy.preservedShapeIds`). */
  getPreservedShapeIds: () => ReadonlySet<string> | undefined;
  explicitlySavedShapeStatesRef: RefObject<WeakSet<OverlayShape[]>>;
  savedOrQueuedRef: RefObject<{ shapes: OverlayShape[]; assets: Record<string, OverlayAsset> }>;
  setShapes: Dispatch<SetStateAction<OverlayShape[]>>;
  assetsRef: RefObject<Record<string, OverlayAsset>>;
  extensionsRef: RefObject<OverlayExtensions | undefined>;
  lastEmittedSnapshotRef: RefObject<OverlaySnapshot | null>;
  overlayBaseRef: RefObject<OverlaySnapshot>;
  aheadOfDocumentRef: RefObject<boolean>;
  setFailedWrites: Dispatch<SetStateAction<number>>;
  onChangeRef: RefObject<(overlay: PageOverlay, options?: OverlayChangeOptions) => void>;
  imageCropDirtyRef: RefObject<boolean>;
  saveTimeoutRef: RefObject<number | undefined>;
  pendingOverlayHistoryRef: RefObject<PendingOverlaySave | null>;
  pendingOverlaySaveHistoryGroupRef: RefObject<string | null>;
  graph3DPictureRequests: Graph3DPictureRequests;
  /** The mode now (a drag is saved as one step of undo), and the mode of the last render. */
  modeRef: RefObject<OverlayInteractionMode>;
  mode: OverlayInteractionMode;
  /** What drags. Nothing of the drag of a finger is saved before it has left. */
  dragPointerRef: OverlayPointerSession["dragPointerRef"];
}

export function useOverlaySaveController({
  syncBlockAnchors,
  shapesRef,
  canvasRef,
  canvasHeightRef,
  canvasWidthRef,
  getBlockAnchorScope,
  getLastDrawnBlockRects,
  bodyLinesAreSettled,
  getPreservedShapeIds,
  explicitlySavedShapeStatesRef,
  savedOrQueuedRef,
  setShapes,
  assetsRef,
  extensionsRef,
  lastEmittedSnapshotRef,
  overlayBaseRef,
  aheadOfDocumentRef,
  setFailedWrites,
  onChangeRef,
  imageCropDirtyRef,
  saveTimeoutRef,
  pendingOverlayHistoryRef,
  pendingOverlaySaveHistoryGroupRef,
  graph3DPictureRequests,
  modeRef,
  mode,
  dragPointerRef,
}: Dependencies) {
  const documentWriteReport = useDocumentWriteReport();
  const getShapeDrag = useCallback(() => getShapeDragStart(modeRef.current), [modeRef]);
  // A drag of the pencil or a mouse saves on its way whenever it rests (the 250ms below). Every save of one drag carries the same
  // history group, so undo takes back the whole drag at once. The group stays for what the drag changed last, which
  // can be queued after it ended, until the next save is written.
  const dragHistoryRef = useRef<{ drag: object; group: string } | null>(null);
  const dragHistoryGroup = useCallback((): string | undefined => {
    const drag = getShapeDrag();
    if (drag && dragHistoryRef.current?.drag !== drag) {
      dragHistoryRef.current = { drag, group: createOverlayDragHistoryGroup() };
    }
    return dragHistoryRef.current?.group;
  }, [getShapeDrag]);

  const emitOverlayChange = useCallback((options: OverlayChangeOptions = {}) => {
    if (!getShapeDrag()) {
      dragHistoryRef.current = null;
    }
    const reanchored = syncBlockAnchors
      ? normalizeOverlayGroups(reanchorShapesAgainstCanvas(
        shapesRef.current,
        canvasRef.current,
        canvasHeightRef.current,
        canvasWidthRef.current,
        getBlockAnchorScope(),
        getLastDrawnBlockRects(),
        getPreservedShapeIds(),
        { base: overlayBaseRef.current.shapes, linesAreSettled: bodyLinesAreSettled() },
      ))
      : normalizeOverlayGroups(shapesRef.current);
    // Refresh chart snapshots at the single point every edit funnels through, rather than hooking
    // each path that can change or delete a table. Copy-on-write: an unchanged document keeps its
    // array identity and no save is queued. A preserved shape keeps its saved chart data like its
    // anchor (a derived rewrite of a hidden shape gets the whole save refused).
    const charted = keepPreservedShapes(reanchored, syncChartDataSnapshots(reanchored), getPreservedShapeIds());
    const synced = requestGraph3DPictures(overlayBaseRef.current, charted, assetsRef.current, graph3DPictureRequests);
    if (synced !== shapesRef.current) {
      shapesRef.current = synced;
      explicitlySavedShapeStatesRef.current.add(synced);
      setShapes(synced);
    }
    savedOrQueuedRef.current = { shapes: shapesRef.current, assets: assetsRef.current };

    const snapshot: OverlaySnapshot = {
      version: 1,
      shapes: shapesRef.current,
      assets: assetsRef.current,
      ...(extensionsRef.current ? { extensions: extensionsRef.current } : {}),
    };
    // A save can come due with nothing in it: a shared document gives an image back under another address,
    // and taking that in may queue one. Written, it would be a step of undo that changes nothing.
    if (areStructurallyEqual(overlayBaseRef.current, snapshot)) {
      imageCropDirtyRef.current = false;
      return;
    }
    const emitted = lastEmittedSnapshotRef.current;
    const { failed } = documentWriteReport;
    lastEmittedSnapshotRef.current = snapshot;
    // The writer applies only what this layer changed from `base` (MISS.md R33). From now on the
    // layer's copy is this write, so its next write carries only what changes after it.
    const base = overlayBaseRef.current;
    overlayBaseRef.current = snapshot;
    onChangeRef.current(
      {
        overlaySnapshot: snapshot,
        // Preview/print SVG is derived from the snapshot on demand. Generating it
        // during every canvas edit makes shape insertion feel sticky on larger docs.
        updatedAt: new Date().toISOString(),
      },
      {
        history: options.history ?? "record",
        ...(options.historyGroup ? { historyGroup: options.historyGroup } : {}),
        base,
      },
    );
    if (documentWriteReport.failed === failed) {
      aheadOfDocumentRef.current = false;
    } else {
      // Nothing of it is in the document (MISS.md R39): the next write carries it again.
      overlayBaseRef.current = base;
      lastEmittedSnapshotRef.current = emitted;
      // An edit is taken back once no shape is being edited (`reconcileWithDocument`). What the layer derived by
      // itself (an anchor, a height) stays: the document would make it derive the same again, without end.
      if (options.history !== "coalesce") {
        aheadOfDocumentRef.current = true;
        setFailedWrites((count) => count + 1);
      }
    }
    imageCropDirtyRef.current = false;
  }, [aheadOfDocumentRef, assetsRef, bodyLinesAreSettled, canvasHeightRef, canvasRef, canvasWidthRef, documentWriteReport, explicitlySavedShapeStatesRef, extensionsRef, getBlockAnchorScope, getLastDrawnBlockRects, getPreservedShapeIds, graph3DPictureRequests, getShapeDrag, imageCropDirtyRef, lastEmittedSnapshotRef, onChangeRef, overlayBaseRef, savedOrQueuedRef, setFailedWrites, setShapes, shapesRef, syncBlockAnchors]);

  const clearQueuedOverlaySave = useCallback(() => {
    if (saveTimeoutRef.current) {
      window.clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = undefined;
    }
    pendingOverlayHistoryRef.current = null;
    pendingOverlaySaveHistoryGroupRef.current = null;
    if (!getShapeDrag()) {
      dragHistoryRef.current = null;
    }
  }, [getShapeDrag, pendingOverlayHistoryRef, pendingOverlaySaveHistoryGroupRef, saveTimeoutRef]);

  const hasUnsavedOverlayChange = useCallback(
    () => saveTimeoutRef.current !== undefined || imageCropDirtyRef.current,
    [imageCropDirtyRef, saveTimeoutRef],
  );

  const flushOverlayChange = useCallback(() => {
    // Nothing queued means the document already holds this overlay. Emitting anyway would stamp a
    // fresh `updatedAt` onto an unchanged snapshot, which the shell cannot tell from a real edit:
    // it would record an undo step and mark the document dirty for a flush that changed nothing.
    if (!hasUnsavedOverlayChange()) {
      return;
    }
    const pending = pendingOverlayHistoryRef.current;
    clearQueuedOverlaySave();
    emitOverlayChange({
      history: pending?.history ?? "record",
      ...(pending?.historyGroup ? { historyGroup: pending.historyGroup } : {}),
    });
  }, [clearQueuedOverlaySave, emitOverlayChange, hasUnsavedOverlayChange, pendingOverlayHistoryRef]);

  const commitOverlayChangeNow = useCallback((options: OverlayChangeOptions = {}) => {
    const merged = mergePendingOverlaySave(pendingOverlayHistoryRef.current, options);
    clearQueuedOverlaySave();
    emitOverlayChange({
      history: merged.history,
      ...(merged.historyGroup ? { historyGroup: merged.historyGroup } : {}),
    });
  }, [clearQueuedOverlaySave, emitOverlayChange, pendingOverlayHistoryRef]);

  const queueOverlaySave = useCallback((options: OverlayChangeOptions = {}) => {
    const historyGroup = options.historyGroup ?? dragHistoryGroup();
    pendingOverlayHistoryRef.current = mergePendingOverlaySave(
      pendingOverlayHistoryRef.current,
      historyGroup ? { ...options, historyGroup } : options,
    );
    if (saveTimeoutRef.current) {
      window.clearTimeout(saveTimeoutRef.current);
    }

    const save = () => {
      // Another finger can still make it one of two which zoom the page. The shapes go back then, and leave nothing to undo.
      if (getShapeDrag() && dragPointerRef.current?.finger) {
        saveTimeoutRef.current = window.setTimeout(save, 250);
        return;
      }
      saveTimeoutRef.current = undefined;
      const pending = pendingOverlayHistoryRef.current;
      pendingOverlayHistoryRef.current = null;
      emitOverlayChange({
        history: pending?.history ?? "record",
        ...(pending?.historyGroup ? { historyGroup: pending.historyGroup } : {}),
      });
    };
    saveTimeoutRef.current = window.setTimeout(save, 250);
  }, [dragHistoryGroup, dragPointerRef, emitOverlayChange, getShapeDrag, pendingOverlayHistoryRef, saveTimeoutRef]);

  /**
   * After a drag, the save that writes its end. Without it, the group of a drag that ended
   * where it was last saved would go on to the next edit, which then could not be undone by itself.
   */
  const renderedShapeDrag = getShapeDragStart(mode);
  useLayoutEffect(() => {
    if (!renderedShapeDrag && dragHistoryRef.current && !getShapeDrag()) {
      queueOverlaySave();
    }
  }, [getShapeDrag, queueOverlaySave, renderedShapeDrag]);

  /**
   * As a drag starts, what is still queued from before it (a move, the end of the last drag) is written as it is,
   * before the drag changes anything. Queued with the drag, it would take the drag's group and be undone with it.
   */
  useLayoutEffect(() => {
    if (renderedShapeDrag && dragHistoryRef.current?.drag !== renderedShapeDrag) {
      flushOverlayChange();
    }
  }, [flushOverlayChange, renderedShapeDrag]);

  const queueDirtyImageCropSave = useCallback(() => {
    if (imageCropDirtyRef.current) {
      queueOverlaySave();
    }
  }, [imageCropDirtyRef, queueOverlaySave]);
  return { queueOverlaySave, clearQueuedOverlaySave, commitOverlayChangeNow, hasUnsavedOverlayChange, flushOverlayChange, queueDirtyImageCropSave };
}

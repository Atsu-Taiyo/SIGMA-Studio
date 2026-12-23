"use client";
import { mergeOverlaySnapshot, normalizeOverlaySnapshot, type OverlayExtensions, type PageOverlay } from "@/features/document";
import { isOverlayRichTextShape, resolveShapesPosition } from "@/features/drawing";
import { areStructurallyEqual } from "@/lib/structural-equality";
import type { Editor as TiptapEditor } from "@tiptap/core";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { type OverlaySelectionStylePatch } from "../page-overlay-types";
import { calculateReserveSpaceGaps } from "../page-canvas/layout-measure";
import type { AnchorMeasurements } from "./selection-handles";
import { normalizeOverlayGroups } from "./grouping";
import { type OverlayInteractionAction, type OverlayInteractionMode } from "./interaction-mode";
import type { PendingOverlaySave } from "./pending-save";
import type { OverlayAsset, OverlayShape, OverlaySnapshot } from "./types";

/**
 * Modes that stay on one shape until the user leaves them (3D direct edit, typing in a text box or a
 * table, a graph's editor). Other modes are a drag or a pick that returns to select by itself.
 */
const EDITING_MODE_IDS: ReadonlySet<OverlayInteractionMode["id"]> = new Set([
  "overlay.textEditing", "overlay.tableEditing", "overlay.graphEditing", "overlay.graph3dEditing",
]);
const editedShapeId = (mode: OverlayInteractionMode) => EDITING_MODE_IDS.has(mode.id) && "shapeId" in mode ? mode.shapeId : undefined;
const hasShape = (snapshot: OverlaySnapshot | undefined, shapeId: string) => !!snapshot?.shapes.some((shape) => shape.id === shapeId);

interface Dependencies {
  setPreview: Dispatch<SetStateAction<{ style: OverlaySelectionStylePatch; targetIds: Set<string>; } | null>>;
  clearQueuedOverlaySave: () => void;
  imageCropDirtyRef: RefObject<boolean>;
  explicitlySavedShapeStatesRef: RefObject<WeakSet<OverlayShape[]>>;
  modeRef: RefObject<OverlayInteractionMode>;
  selectedIdsRef: RefObject<string[]>;
  shapesRef: RefObject<OverlayShape[]>;
  assetsRef: RefObject<Record<string, OverlayAsset>>;
  extensionsRef: RefObject<OverlayExtensions | undefined>;
  setShapes: Dispatch<SetStateAction<OverlayShape[]>>;
  setAssets: Dispatch<SetStateAction<Record<string, OverlayAsset>>>;
  setSelectedIds: Dispatch<SetStateAction<string[]>>;
  setAppliedSnapshotRevision: Dispatch<SetStateAction<number>>;
  transitionMode: (action: OverlayInteractionAction) => void;
  activeTextEditorRef: RefObject<TiptapEditor | null>;
  anchorMeasurementsRef: RefObject<AnchorMeasurements>;
  overlay: PageOverlay;
  reconciledDocumentSnapshotRef: RefObject<OverlaySnapshot | undefined>;
  overlayBaseRef: RefObject<OverlaySnapshot>;
  aheadOfDocumentRef: RefObject<boolean>;
  failedWrites: number;
  lastEmittedSnapshotRef: RefObject<OverlaySnapshot | null>;
  saveTimeoutRef: RefObject<number | undefined>;
  pendingOverlayHistoryRef: RefObject<PendingOverlaySave | null>;
  externalRevisionRef: RefObject<number>;
  externalRevision: number;
  seenDocumentSnapshotRef: RefObject<OverlaySnapshot | undefined>;
  mode: OverlayInteractionMode;
}

export function useDocumentSnapshotSync({
  setPreview,
  clearQueuedOverlaySave,
  imageCropDirtyRef,
  explicitlySavedShapeStatesRef,
  modeRef,
  selectedIdsRef,
  shapesRef,
  assetsRef,
  extensionsRef,
  setShapes,
  setAssets,
  setSelectedIds,
  setAppliedSnapshotRevision,
  transitionMode,
  activeTextEditorRef,
  anchorMeasurementsRef,
  overlay,
  reconciledDocumentSnapshotRef,
  overlayBaseRef,
  aheadOfDocumentRef,
  failedWrites,
  lastEmittedSnapshotRef,
  saveTimeoutRef,
  pendingOverlayHistoryRef,
  externalRevisionRef,
  externalRevision,
  seenDocumentSnapshotRef,
  mode,
}: Dependencies) {
  /** The shape being edited, once a document which was shown here had it. */
  const editedInDocumentRef = useRef<string>(undefined);

  const applyExternalSnapshot = useCallback((snapshot: OverlaySnapshot) => {
    // The incoming shapes are authoritative; a half-dragged preview over them would be showing a
    // value that no longer has anything to do with the document.
    (globalThis as any).note?.("adopt " + snapshot.shapes.map((s) => s.type[0] + s.id.slice(-4)).join());
    setPreview(null);
    clearQueuedOverlaySave();
    aheadOfDocumentRef.current = false;
    imageCropDirtyRef.current = false;

    const currentMode = modeRef.current;
    const textEditingShapeId = currentMode.id === "overlay.textEditing" ? currentMode.shapeId : null;
    // Body geometry can stay identical while AI replaces the snapshot. Resolve the new shapes
    // here too: a measurement-only effect would leave the editor at cached save coordinates.
    const nextShapes = normalizeOverlayGroups(resolveShapesPosition(
      snapshot.shapes,
      anchorMeasurementsRef.current.rects,
      calculateReserveSpaceGaps(snapshot.shapes),
    ));
    const nextShapeIds = new Set(nextShapes.map((shape) => shape.id));
    const nextTextEditingShape = textEditingShapeId
      ? nextShapes.find((shape) => shape.id === textEditingShapeId && isOverlayRichTextShape(shape))
      : null;
    // An undo/redo swaps the whole snapshot in, but it is still the same shape on screen: keeping
    // it selected is what lets ⌘Z after ⌘Z keep walking back through its edits. A 3D material also
    // stays in its direct-edit mode, so its live window is never torn down and rebuilt (a rebuild
    // costs a WebGL context and blanks the preview for a moment).
    const survivingSelection = selectedIdsRef.current.filter((id) => nextShapeIds.has(id));
    const graph3DEditingShape = currentMode.id === "overlay.graph3dEditing"
      && nextShapes.some((shape) => shape.id === currentMode.shapeId && shape.type === "graph3dShape")
      ? currentMode.shapeId
      : null;
    explicitlySavedShapeStatesRef.current.add(nextShapes);
    shapesRef.current = nextShapes;
    overlayBaseRef.current = snapshot;
    assetsRef.current = snapshot.assets;
    extensionsRef.current = snapshot.extensions;
    selectedIdsRef.current = nextTextEditingShape ? [nextTextEditingShape.id] : survivingSelection;
    setShapes(nextShapes);
    setAssets(snapshot.assets);
    setSelectedIds(selectedIdsRef.current);
    setAppliedSnapshotRevision((current) => current + 1);
    if (nextTextEditingShape) {
      transitionMode({ type: "editText", shapeId: nextTextEditingShape.id });
    } else {
      // 破棄済みの tiptap editor が残っていることがある (`commands` getter が view 無しで throw する)。
      const activeTextEditor = activeTextEditorRef.current;
      if (activeTextEditor && !activeTextEditor.isDestroyed) {
        activeTextEditor.commands.blur();
      }
      activeTextEditorRef.current = null;
      transitionMode({ type: "select" });
      if (graph3DEditingShape) {
        transitionMode({ type: "editGraph3D", shapeId: graph3DEditingShape });
      }
    }
  }, [activeTextEditorRef, aheadOfDocumentRef, anchorMeasurementsRef, assetsRef, clearQueuedOverlaySave, explicitlySavedShapeStatesRef, extensionsRef, imageCropDirtyRef, modeRef, overlayBaseRef, selectedIdsRef, setAppliedSnapshotRevision, setAssets, setPreview, setSelectedIds, setShapes, shapesRef, transitionMode]);


  /**
   * 編集中 (`EDITING_MODE_IDS`) に届いた外の変更のうち、編集中の図形以外を画面へ取り込む
   * (共有相手が足した・動かした図形が、編集を終えるまで見えないままにならないように。MISS.md R33)。
   * 手元の写しからは `overlayBaseRef` 以降の自分の変更だけを残し、編集中の図形はそのまま触らない。
   * 編集中の図形を外が変えていても (相手の編集、入れたばかりの立体の部品の ID を共有文書が付け直した
   * もの。R32)、その図形だけは取り込まず、基準もその図形だけ前のままにする。次の書き込みで、外の変更と
   * 自分の変更が項目ごとに合わさる。
   * 教材にあった編集中の図形が消えていたら、消したほうが勝つので (MISS.md R33) 編集を終えて丸ごと採用する。
   * 編集中のまま待つと、消えた図形も、その後の変更も、select に戻るまで画面に反映されない。まだ一度も教材に
   * 入っていない図形 (書き始めたところ、書き込みの失敗。R39) では何もしない。
   */
  const takeInBesideEdit = useCallback((documentSnapshot: OverlaySnapshot, editingShapeId: string) => {
    const normalized = normalizeOverlaySnapshot(documentSnapshot);
    const base = overlayBaseRef.current;
    const editedThere = normalized.shapes.find((shape) => shape.id === editingShapeId);
    if (!editedThere) {
      if (editedInDocumentRef.current === editingShapeId) {
        reconciledDocumentSnapshotRef.current = documentSnapshot;
        applyExternalSnapshot(normalized);
      }
      return;
    }
    const editedInBase = base.shapes.find((shape) => shape.id === editingShapeId);
    const editedChangedThere = editedInBase !== undefined && !areStructurallyEqual(editedThere, editedInBase);
    // Only when nothing is left out: otherwise going back to select adopts the edited shape too.
    if (!editedChangedThere) reconciledDocumentSnapshotRef.current = documentSnapshot;
    const merged = mergeOverlaySnapshot(base, {
      version: 1,
      shapes: shapesRef.current,
      assets: assetsRef.current,
      ...(extensionsRef.current ? { extensions: extensionsRef.current } : {}),
    }, normalized);
    overlayBaseRef.current = editedChangedThere
      ? { ...normalized, shapes: normalized.shapes.map((shape) => shape.id === editingShapeId ? editedInBase : shape) }
      : normalized;
    const previous = new Map(shapesRef.current.map((shape) => [shape.id, shape]));
    const nextShapes = normalizeOverlayGroups(resolveShapesPosition(
      merged.shapes,
      anchorMeasurementsRef.current.rects,
      calculateReserveSpaceGaps(merged.shapes),
    )).map((shape) => {
      // The edited shape and every untouched one keep their objects, so nothing on screen re-renders
      // for them (a 3D figure's live view, the text box's editor).
      const kept = previous.get(shape.id);
      return kept && (shape.id === editingShapeId || areStructurallyEqual(kept, shape)) ? kept : shape;
    });
    const nextAssets = areStructurallyEqual(merged.assets, assetsRef.current) ? assetsRef.current : merged.assets;
    // The base is now the document's, so everything this layer did not change moves to the
    // document's value with it, extensions too: a value left behind would be written next time as
    // this layer's change, over the other writer's.
    if (!areStructurallyEqual(merged.extensions, extensionsRef.current)) extensionsRef.current = merged.extensions;
    if (nextAssets === assetsRef.current && areStructurallyEqual(nextShapes, shapesRef.current)) {
      return;
    }
    // Taking in is not an edit of this layer's: no save, no history.
    explicitlySavedShapeStatesRef.current.add(nextShapes);
    shapesRef.current = nextShapes;
    assetsRef.current = nextAssets;
    const nextShapeIds = new Set(nextShapes.map((shape) => shape.id));
    selectedIdsRef.current = selectedIdsRef.current.filter((id) => nextShapeIds.has(id));
    setShapes(nextShapes);
    setAssets(nextAssets);
    setSelectedIds(selectedIdsRef.current);
  }, [anchorMeasurementsRef, applyExternalSnapshot, assetsRef, explicitlySavedShapeStatesRef, extensionsRef, overlayBaseRef, reconciledDocumentSnapshotRef, selectedIdsRef, setAssets, setSelectedIds, setShapes, shapesRef]);


  /**
   * 文書側の overlay が外から書き換えられていたら (AI提案の適用など)、自分の状態を捨てて採用する。
   *
   * 見送る条件が 3 つ。(1) 自分の書き込みの反響 — `writeOverlay` は overlay をそのまま文書へ置く
   * ので配列の同一性で分かる。(2) 中身が同じ — 再アンカー等の派生書き戻しで編集状態を壊さない。
   * (3) 自分が作業中 — ドラッグ中や保存待ちの 250ms に外部スナップショットを被せると、
   * その操作が途中で巻き戻る (グラフの移動直後にシェルがラベル位置を書き戻す、など)。
   * その場合は操作が終わって select に戻ったときに `mode` の effect からもう一度ここへ来る。
   * 図形1つの編集が続くあいだは、その図形以外だけを `takeInBesideEdit` で取り込む。
   *
   * 自分の書き込みが教材に入らなかったとき (`aheadOfDocumentRef`。MISS.md R39) は、教材が変わっていなくても
   * 教材に合わせ直す。(1) と (2) の近道は「教材と自分が同じ」前提なので通らない。
   */
  const reconcileWithDocument = useCallback(() => {
    const documentSnapshot = overlay.overlaySnapshot;
    const isAhead = aheadOfDocumentRef.current;
    if (!isAhead && (reconciledDocumentSnapshotRef.current === documentSnapshot || !documentSnapshot)) {
      reconciledDocumentSnapshotRef.current = documentSnapshot;
      return;
    }
    const emitted = lastEmittedSnapshotRef.current;
    if (!isAhead && emitted && documentSnapshot?.shapes === emitted.shapes && documentSnapshot.assets === emitted.assets) {
      reconciledDocumentSnapshotRef.current = documentSnapshot;
      return;
    }
    const currentMode = modeRef.current;
    if (saveTimeoutRef.current !== undefined || pendingOverlayHistoryRef.current) {
      return;
    }
    if (currentMode.id !== "overlay.select") {
      const editingShapeId = editedShapeId(currentMode);
      if (documentSnapshot && editingShapeId) takeInBesideEdit(documentSnapshot, editingShapeId);
      return;
    }
    reconciledDocumentSnapshotRef.current = documentSnapshot;
    const normalized = normalizeOverlaySnapshot(documentSnapshot);
    if (
      areStructurallyEqual(normalizeOverlayGroups(normalized.shapes), shapesRef.current)
      && areStructurallyEqual(normalized.assets, assetsRef.current)
      && areStructurallyEqual(normalized.extensions, extensionsRef.current)
    ) {
      aheadOfDocumentRef.current = false;
      return;
    }
    applyExternalSnapshot(normalized);
  }, [aheadOfDocumentRef, applyExternalSnapshot, assetsRef, extensionsRef, lastEmittedSnapshotRef, modeRef, overlay.overlaySnapshot, pendingOverlayHistoryRef, reconciledDocumentSnapshotRef, saveTimeoutRef, shapesRef, takeInBesideEdit]);


  useLayoutEffect(() => {
    const documentSnapshot = overlay.overlaySnapshot;
    const previous = seenDocumentSnapshotRef.current;
    const revisionChanged = externalRevisionRef.current !== externalRevision;
    const snapshotChanged = previous !== documentSnapshot;
    externalRevisionRef.current = externalRevision;
    seenDocumentSnapshotRef.current = documentSnapshot;
    const editingShapeId = editedShapeId(modeRef.current);
    (globalThis as any).note?.("doc " + (documentSnapshot?.shapes ?? []).map((s) => s.type[0] + s.id.slice(-4)).join() + (revisionChanged ? " REVISION" : "") + (snapshotChanged ? "" : " same") + " in " + modeRef.current.id + " save " + String(saveTimeoutRef.current !== undefined) + String(!!pendingOverlayHistoryRef.current));
    if (snapshotChanged && editingShapeId && (hasShape(documentSnapshot, editingShapeId) || hasShape(previous, editingShapeId))) {
      editedInDocumentRef.current = editingShapeId;
    }

    if (revisionChanged) {
      reconciledDocumentSnapshotRef.current = documentSnapshot;
      applyExternalSnapshot(normalizeOverlaySnapshot(documentSnapshot));
      return;
    }
    if (snapshotChanged) {
      reconcileWithDocument();
    }
  }, [applyExternalSnapshot, externalRevision, externalRevisionRef, modeRef, overlay.overlaySnapshot, reconcileWithDocument, reconciledDocumentSnapshotRef, seenDocumentSnapshotRef]);


  useEffect(() => {
    if (mode.id === "overlay.select") {
      reconcileWithDocument();
    }
  }, [failedWrites, mode.id, reconcileWithDocument]);

}

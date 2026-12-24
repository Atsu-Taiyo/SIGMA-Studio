"use client";
import { normalizeOverlaySnapshot, type PageOverlay } from "@/features/document";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { OverlayChangeOptions } from "../page-overlay-types";
import { createOverlayShapeId } from "./ids";
import type { PendingOverlaySave } from "./pending-save";
import { createGraphOwnedTextLabelReconciler } from "./shapes/graph-labels";
import type { OverlayAsset, OverlayShape, OverlaySnapshot } from "./types";

/** Derived editing session only. SigmaDoc and history remain owned by the host. */
interface SnapshotStateOptions {
  overlay: PageOverlay;
  canvasWidth: number;
  canvasHeight: number;
  documentId?: string;
  externalRevision: number;
  onChange(overlay: PageOverlay, options?: OverlayChangeOptions): void;
}

export function useOverlaySnapshotState({
  overlay, canvasWidth, canvasHeight, documentId, externalRevision, onChange,
}: SnapshotStateOptions) {

  const initialSnapshot = useMemo(() => normalizeOverlaySnapshot(overlay.overlaySnapshot), [overlay.overlaySnapshot]);
  const [shapes, setShapes] = useState<OverlayShape[]>(initialSnapshot.shapes);
  const [assets, setAssets] = useState<Record<string, OverlayAsset>>(initialSnapshot.assets);
  const [reconcileGraphLabels] = useState(() => createGraphOwnedTextLabelReconciler(createOverlayShapeId));

  const canvasWidthRef = useRef(canvasWidth);
  const canvasHeightRef = useRef(canvasHeight);
  const documentIdRef = useRef(documentId);
  useEffect(() => {
    documentIdRef.current = documentId;
  }, [documentId]);
  useEffect(() => {
    canvasWidthRef.current = canvasWidth;
  }, [canvasWidth]);
  useEffect(() => {
    canvasHeightRef.current = canvasHeight;
  }, [canvasHeight]);
  const saveTimeoutRef = useRef<number | undefined>(undefined);
  const pendingOverlayHistoryRef = useRef<PendingOverlaySave | null>(null);
  /**
   * 次に積まれる図形変更へ付けるコアレスキー (混在ペースト / 混在カット)。
   *
   * `deleteSelectedShapes` / `setShapes` の**シグネチャを変えずに**キーを運ぶための ref。
   * `deleteSelectedShapes` は `runContextMenuAction(deleteSelectedShapes)` としてコールバック値
   * のまま渡されており、引数を足すとイベントオブジェクトが options として流れ込む。
   */
  const pendingOverlaySaveHistoryGroupRef = useRef<string | null>(null);
  const imageCropDirtyRef = useRef(false);
  const mountedRef = useRef(false);
  /**
   * The states of the shapes which `useOverlaySaveEffects` saves nothing for: whoever made them saves them, or they
   * are no edit (taken in from the document, or moved along with the text). Each state is told by itself: two of
   * them can come in a row, and the second is no edit either.
   */
  const explicitlySavedShapeStatesRef = useRef(new WeakSet<OverlayShape[]>());
  /** The shapes and assets last written, or passed by `useOverlaySaveEffects`, which queues their save if they need one. */
  const savedOrQueuedRef = useRef({ shapes: initialSnapshot.shapes, assets: initialSnapshot.assets });
  const externalRevisionRef = useRef(externalRevision);
  // 直近に自分が文書へ書いたスナップショットと、文書側で最後に見たスナップショット。
  // 文書の overlay が「自分の書き込みの反響」でも「同じ内容」でもなく変わったら、それは
  // 外から来た変更 (AI提案の適用など) なので、自分の状態を捨てて文書に合わせる。
  // ホワイトボードではこの編集面が常設なので、これが無いと外部適用が画面に出ない。
  const lastEmittedSnapshotRef = useRef<OverlaySnapshot | null>(null);
  const seenDocumentSnapshotRef = useRef(overlay.overlaySnapshot);
  // 反響・同内容・採用のいずれかで「見終えた」文書スナップショット。作業中で見送ったものは
  // ここに入らないので、select に戻ったときにそれだけをもう一度見る。
  const reconciledDocumentSnapshotRef = useRef(overlay.overlaySnapshot);
  // What this layer's copy of the shapes was made from: the document's overlay it last took in, or
  // its own last write. A write sends it along, so only what changed from it reaches the document.
  const overlayBaseRef = useRef<OverlaySnapshot>(initialSnapshot);
  // Whether this layer shows a write that the document could not take (MISS.md R39), and how many there were.
  const aheadOfDocumentRef = useRef(false);
  const [failedWrites, setFailedWrites] = useState(0);
  const onChangeRef = useRef(onChange);
  const shapesRef = useRef(shapes);
  const assetsRef = useRef(assets);
  const extensionsRef = useRef(initialSnapshot.extensions);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  // コミットした state を ref へ写す (updater が 2 度呼ばれて ref と state の同一性がずれても揃え直す)。
  // レイアウト effect で、描いたその場で写す。受動 effect まで待つと、その間に ref を先へ進めたもの
  // (続けてした変更、位置の解き直し) を、描き終えた古い state で巻き戻す。編集面を開いたときのアンカーの
  // 解決がこれで巻き戻り、それを読んだグラフのラベル整合が setShapes して、本文に付いた図形が保存時の
  // 位置へ戻って見えた (#207)。
  // 最初の state は写さない。ref はその値で始まっている。StrictMode は開いたときの effect を 2 度走らせる
  // ので、写すと 2 度目に同じ巻き戻しが起きる。
  const initialShapesRef = useRef(shapes);
  useLayoutEffect(() => {
    if (shapes === initialShapesRef.current) {
      return;
    }
    shapesRef.current = shapes;
  }, [shapes]);

  useEffect(() => {
    const next = reconcileGraphLabels(
      shapesRef.current,
      { width: canvasWidth, height: canvasHeight },
    );
    if (next === shapesRef.current) {
      return;
    }

    shapesRef.current = next;
    setShapes(next);
  }, [canvasWidth, canvasHeight, reconcileGraphLabels, shapes]);

  useLayoutEffect(() => {
    assetsRef.current = assets;
  }, [assets]);

  /**
   * Whether the layer holds an edit whose save is not queued yet: that happens only after the edit is drawn.
   * Until then, neither the document nor the text moving may take it for something already saved.
   */
  const hasUnqueuedEdit = useCallback(() => (
    (shapesRef.current !== savedOrQueuedRef.current.shapes || assetsRef.current !== savedOrQueuedRef.current.assets)
    && !explicitlySavedShapeStatesRef.current.has(shapesRef.current)
  ), []);
  return {
    shapes,
    setShapes,
    assets,
    setAssets,
    canvasWidthRef,
    canvasHeightRef,
    documentIdRef,
    saveTimeoutRef,
    pendingOverlayHistoryRef,
    pendingOverlaySaveHistoryGroupRef,
    imageCropDirtyRef,
    mountedRef,
    explicitlySavedShapeStatesRef,
    savedOrQueuedRef,
    hasUnqueuedEdit,
    externalRevisionRef,
    lastEmittedSnapshotRef,
    seenDocumentSnapshotRef,
    reconciledDocumentSnapshotRef,
    overlayBaseRef,
    aheadOfDocumentRef,
    failedWrites,
    setFailedWrites,
    onChangeRef,
    shapesRef,
    assetsRef,
    extensionsRef,
  };
}

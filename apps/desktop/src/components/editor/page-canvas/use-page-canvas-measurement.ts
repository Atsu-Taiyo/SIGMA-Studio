"use client";
import { measureInlineMath } from "./measure-inline-math";
import { atPaperScale, captureTextMeasurements, type TextMeasurements } from "./measured-text";
import { useMathRenderEnvironment } from "@/features/rendering/adapters/react";
import { type TextFlowBoxFragmentSourceLayout } from "@/components/editor/TextFlowEditor";
import type { PageMetrics,SigmaDocument } from "@/features/document";
import { normalizeOverlaySnapshot,PAGE_GAP_PX,type OverlaySnapshot,type PageOverlay } from "@/features/document";
import { isNotebookVersion } from "@/features/document/model/version";
import { getRotatedShapeVisualBounds } from "@/features/drawing";
import { getEffectiveZoom } from "@/features/rendering/adapters";
import { EDITOR_ZOOM_CHANGE_EVENT } from "@/features/rendering/adapters/editor-zoom-event";
import {
  buildFlowModel,
  createPageArrangement,
  placeFlow,
  planArrangedFlowRender,
  type FlowColumnRulePiece,
  type FlowUnitPiece,
  type FlowDisplacement,
  type PageArrangement,
  type TextFlowColumnBlockLayout,
} from "@/features/rendering/core";
import { collectManualBreakHostIds } from "@/features/text-editing";
import { collectBlocksById } from "@/lib/document-tree";
import { countPerformanceEvent,measurePerformance } from "@/lib/performance";
import type { Dispatch,RefObject,SetStateAction } from "react";
import { useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState } from "react";
import { flushSync } from "react-dom";
import {
  resolveShapesPosition,
  type BlockExtent,
} from "../overlay-canvas/anchor";
import { pagesDownTo, TEXT_INSET_PX } from "@/lib/notebook-pages";
import { attachUnanchoredShapesToMeasuredBlocks } from "../overlay-canvas/reanchor-model";
import { endBlockSpaceAfterPreview } from "../text-flow/block-space-after-preview";
import { isTextFlowMeasurementReady,TEXT_FLOW_MEASUREMENT_READY } from "../text-flow/measurement-revision";
import { type BlockAffordanceHover,type BlockSpaceAfterTarget } from "./block-affordances";
import { hasBreakBefore } from "./block-ops";
import { reanchorOverlayShapesAfterDeletion } from "./deletion-reanchor";
import type { PendingContentDeletion } from "./editor-contracts";
import {
  createInitialPageLayoutSnapshot,
  getNodeDisplacementsKey,
  readFlowDisplacementSignature,
  sameColumnRulePieces,
  sameDisplacementMap,
  sameUnitPieces,
} from "./flow-presentation";
import { collectFixedLines, withFixedLineAnchorTops } from "./fixed-lines";
import { createFlowProbeCache,FLOW_EXTENSION_NODE_ATTRIBUTE,probeFlow } from "./flow-probe";
import {
  canMeasureIncrementally,
  MAX_CONSECUTIVE_INCREMENTAL_MEASURES,
  resolveMeasureScope,
  type FlowMeasurement,
} from "./incremental-layout";
import {
  sameBlockExtentMap,
  sameEditorBoxBlockFragmentLayouts,
  sameGapMap,
  sameMeasuredBlockMap,
  sameNumberMap,
  samePageMetrics,
  sameProblemAreaColumnLayouts,
  sameProblemAreaFrameFragmentLayouts,
  sameTextFlowBlockLayouts,
  sameTextFlowBoxFragmentSourceLayouts,
  sameUnitLayouts,
} from "./layout-equality";
import {
  calculateReserveSpaceGaps,
  measureBoxLayoutSectionSideNotes,
  measureFlowBlocks,
  type LineMeasureCache,
} from "./layout-measure";
import { type PageLayoutSnapshot } from "./layout-snapshot";
import { measuredFontsHold, readMeasuredFonts, type MeasuredFonts } from "../text-flow/measured-fonts";
import { useConnectUnanchoredOnOpen } from "./use-connect-unanchored-on-open";
import { resolveOverlayBleed } from "./overlay-bleed";
import { drawnLineTargets, placeBlockAnchors, placeSplitLines } from "./placed-anchors";
import { useFiguresFollowText } from "./use-figures-follow-text";
import { waitForSpaceAfterCommitPaint } from "./space-after-commit-paint";
import { SpaceAfterDragSession } from "./space-after-drag-session";
import type {
  EditorBoxBlockFragmentLayout,
  FlowUnitLayout,
  ProblemAreaColumnLayout,
  ProblemAreaFrameFragmentLayout,
  RenderUnit,
} from "./types";

const NO_PREVIOUS_EXTENTS: ReadonlyMap<string, BlockExtent> = new Map();
const NO_PRESERVED_SHAPE_IDS: ReadonlySet<string> = new Set();
/** 測り直しでページ割りが動いたら、動いた先でもう一度測る。それでも決まらなければやめる。 */
const MAX_SETTLE_ROUNDS = 3;

interface MeasurementDocument {
  pageDocument: SigmaDocument;
  units: RenderUnit[];
  historyRevision: number;
  overlay: PageOverlay;
  overlaySource: PageOverlay | undefined;
  pendingDeletion: PendingContentDeletion | null;
  onReanchorOverlay: (overlay: PageOverlay, base: OverlaySnapshot) => void;
  /** 固定の補修が書き換えない図形 (`OverlayEditPolicy.preservedShapeIds`)。 */
  preservedShapeIds?: ReadonlySet<string>;
  /**
   * 変更口が人の編集を断る図形 (`OverlayEditPolicy.lockedShapeIds`。AI が編集中の図形など)。開いたときに本文へ
   * 繋ぐ書き換えも、これに触れるとコミットごと断られるので外す。
   */
  lockedShapeIds?: ReadonlySet<string>;
  /**
   * 紙面の一部を描いていない (設定 > 表示 で問題の領域を絞っている)。本文の高さが本来と違うので、開いたときに
   * 本文へ繋ぐのは絞りを外すまで待つ。
   */
  layoutFiltered?: boolean;
  windowed?: boolean;
  preparing?: boolean;
  /**
   * フロー内の拡張ノードの並びと中身の版 (`PageCanvasInlineContent.measureRevision`)。拡張ノードは
   * 文書ではないので、中身が同じ高さで変わっても文書の変化・ResizeObserver のどちらも鳴らない。
   */
  extensionMeasureKey?: string;
}
interface MeasurementGeometry {
  metrics: PageMetrics;
  zoom: number;
  fontSize: number;
  isWhiteboard: boolean;
  isPagedRender: boolean;
  /**
   * ページの並び (表示だけ)。ページ割りはモデル座標のまま行い、描く変位にだけページのずらしを足す。
   * 計測は描いた要素のずらしを引いてモデル座標を読む (`measureFlowBlocks`)。
   */
  arrangement?: PageArrangement;
}
interface MeasurementSurface {
  flowRef: RefObject<HTMLDivElement | null>;
  canvasRef: RefObject<HTMLDivElement | null>;
  flowElement: HTMLDivElement | null;
}
interface SpaceAfterMeasurementInteraction {
  spaceAfterSessionRef: RefObject<SpaceAfterDragSession>;
  setSpaceAfterDrag: Dispatch<SetStateAction<{ target: BlockSpaceAfterTarget; followerUnitIds: ReadonlySet<string> } | null>>;
  setBlockAffordance: Dispatch<SetStateAction<BlockAffordanceHover>>;
}
interface PageCanvasMeasurementInputs {
  content: MeasurementDocument;
  geometry: MeasurementGeometry;
  surface: MeasurementSurface;
  spaceAfter: SpaceAfterMeasurementInteraction;
}

/** Owns the one flow measurement/pagination session and all its asynchronous resources. */
export function usePageCanvasMeasurement({ content, geometry, surface, spaceAfter }: PageCanvasMeasurementInputs) {
  const { pageDocument, units, historyRevision, overlay, overlaySource, pendingDeletion, onReanchorOverlay, extensionMeasureKey = "", preservedShapeIds = NO_PRESERVED_SHAPE_IDS, lockedShapeIds = NO_PRESERVED_SHAPE_IDS, layoutFiltered = false } = content;
  const { metrics, zoom, fontSize, isWhiteboard, isPagedRender } = geometry;
  const singleArrangement = useMemo(() => createPageArrangement({
    mode: "single", pageWidth: metrics.page.widthPx, pageHeight: metrics.page.heightPx, pageGap: PAGE_GAP_PX,
  }), [metrics.page.heightPx, metrics.page.widthPx]);
  const arrangement = geometry.arrangement ?? singleArrangement;
  const { flowRef, canvasRef, flowElement } = surface;
  const { spaceAfterSessionRef, setSpaceAfterDrag, setBlockAffordance } = spaceAfter;
  const pageHeightPx = metrics.page.heightPx;
  const pageWidthPx = metrics.page.widthPx;
  const marginTopPx = metrics.margins.topPx;
  const contentHeightPx = metrics.content.heightPx;
  const isColumnPage = metrics.flow.columnCount > 1;

  const math = useMathRenderEnvironment();
  const preparing = content.preparing ?? false;
  const windowed = content.windowed ?? false;
  const [openedDocument, setOpenedDocument] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ key: object; values: TextMeasurements } | null>(null);
  // Unit identity tracks immutable content, including numbering. Changes to
  // shared typography or paper geometry invalidate even unchanged units.
  const measurementKey = useMemo(() => ({
    windowed, math, width: metrics.content.widthPx, docId: pageDocument.docId, fontSize, historyRevision,
  }), [windowed, math, metrics.content.widthPx, pageDocument.docId, fontSize, historyRevision]);
  const textMeasurements = windowed && saved?.key === measurementKey ? saved.values : null;

  const layoutInput = useMemo(() => ({
    documentId: pageDocument.docId, content: pageDocument.content, geometry: metrics, fontSize,
  }), [pageDocument.docId, pageDocument.content, metrics, fontSize]);

  const [layoutViewState, setLayoutViewState] = useState<PageLayoutSnapshot>(() => createInitialPageLayoutSnapshot(pageHeightPx));

  /** 次のレイアウトフェーズで、遅延ではなく同期でページ割りを取り直す予約。 */
  const { nodeDisplacements, unitDisplacements } = layoutViewState;
  const paginateBeforePaintRef = useRef(false);

  /** いちばん新しい計測。まだ描いていないことがある。 */
  const layoutViewStateRef = useRef(layoutViewState);

  /** いま描いている計測。 */
  const drawnViewStateRef = useRef(layoutViewState);

  const overlayRef = useRef(overlay);

  // Block geometry (canvas coords). `latestMeasureRef` is updated on every
  // recompute (including ResizeObserver, between renders); `prevMeasureRef` is
  // snapshotted only in the per-render layout effect, so it still holds the
  // PRE-deletion geometry when a deletion render's re-anchor effect runs.
  const latestMeasureRef = useRef<Map<string, BlockExtent>>(new Map());

  const prevMeasureRef = useRef<{ docId: string; extents: ReadonlyMap<string, BlockExtent> } | null>(null);

  // Persists intrinsic line-box measurements across recomputes so that only
  // blocks whose size changed pay the cost of re-measuring (see
  // `measureFlowBlocks`). Survives every keystroke; self-prunes deleted blocks.
  const lineMeasureCacheRef = useRef<LineMeasureCache>(new Map());

  const flowProbeCacheRef = useRef(createFlowProbeCache());

  /** 変位が変わったことだけを理由に予約した測り直しが、まだ走っていない。 */
  const displacementRemeasurePendingRef = useRef(false);

  /** 直前に走った測り直しが、変位の変化だけを理由にしたものだった。 */
  const lastRecomputeWasDisplacementRemeasureRef = useRef(false);

  const fontRevisionRef = useRef(0);
  /** 次の計測へ持ち越す行を測ったときの字体。 */
  const carriedFontsRef = useRef<MeasuredFonts | null>(null);
  /** 全体を測り直す。字体が載ったあとに呼ぶ。 */
  const remeasureFontsRef = useRef<() => void>(() => {});
  /** 載るのを待っている字体 (`FontFaceSet.ready`)。同じものを 2 度待たない。 */
  const awaitedFontsRef = useRef<unknown>(undefined);
  /** 字体が載る前に測った行を、載ったら測り直す。 */
  const remeasureWithFonts = useCallback((now: MeasuredFonts) => {
    if (now.loaded) {
      remeasureFontsRef.current();
      return;
    }
    if (awaitedFontsRef.current === now.ready) return;
    awaitedFontsRef.current = now.ready;
    void Promise.resolve(now.ready).catch(() => undefined).then(() => {
      if (awaitedFontsRef.current === now.ready) remeasureFontsRef.current();
    });
  }, []);
  /** 次の計測を、寸法が同じでも新しい計測として届ける。測り直しを待つ側が、もう一度確かめられるように。 */
  const publishNextMeasureRef = useRef(false);

  // 手動改ページは紙面の印ではなく文書から読む (PDF の出力面には印が描かれない)。
  const breakBeforeIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [id, block] of collectBlocksById(pageDocument.content)) {
      if (block.type !== "listItem" && hasBreakBefore(block)) ids.add(id);
    }
    return ids;
  }, [pageDocument.content]);

  const breakBeforeIdsRef = useRef(breakBeforeIds);

  // 固定行も文書から読む (PDF の出力面と同じ指定でページ割りする)。
  const fixedLines = useMemo(() => collectFixedLines(pageDocument.content), [pageDocument.content]);

  const fixedLinesRef = useRef(fixedLines);

  // 入れ子の区切りを探す最上位ブロックを文書から絞る (計測で引用・リスト・箱の中を毎回歩かない)。
  const breakHostIds = useMemo(() => collectManualBreakHostIds(pageDocument.content), [pageDocument.content]);

  const breakHostIdsRef = useRef(breakHostIds);

  useLayoutEffect(() => {
    breakBeforeIdsRef.current = breakBeforeIds;
    breakHostIdsRef.current = breakHostIds;
    fixedLinesRef.current = fixedLines;
  }, [breakBeforeIds, breakHostIds, fixedLines]);

  const onReanchorOverlayRef = useRef(onReanchorOverlay);
  const preservedShapeIdsRef = useRef(preservedShapeIds);
  const untouchableShapeIds = useMemo<ReadonlySet<string>>(
    () => lockedShapeIds.size === 0 ? preservedShapeIds : new Set([...preservedShapeIds, ...lockedShapeIds]),
    [lockedShapeIds, preservedShapeIds],
  );
  const untouchableShapeIdsRef = useRef(untouchableShapeIds);

  const lastHandledDeletionRef = useRef(0);

  const [bleed, setBleed] = useState({ x: 0, top: 0 });

  const previousBleedRef = useRef(bleed);

  const recomputeFrameRef = useRef<number | null>(null);
  /** 次の描画に予約した測り直し。 */
  const scheduledRecomputeRef = useRef<() => void>(() => {});

  /**
   * 次の recompute で測り直す範囲。
   *
   * 打鍵で位置が動くのは打った場所より下だけなので、そのユニット以降だけ測れば足りる。
   * 余白・フォント・undo のように紙面全体が動く変化は `fullDirty` にする
   * (`resolveMeasureStartUnitId` が知らない id を見つけたときも安全側で全体に倒れる)。
   * ズームは入らない。紙は transform で大きく描くだけで、本文の寸法も行の折り返しも変わらない。
   */
  const dirtyUnitIdsRef = useRef<Set<string>>(new Set());

  const fullMeasureDirtyRef = useRef(true);

  /** 直近に見た紙面の幅。幅が変わったときだけ全ブロックを測り直す。 */
  const flowWidthRef = useRef<number | null>(null);

  /**
   * 前回**成功した**パスの文書全体の計測。測り直さないブロックの出どころ。
   *
   * `docId` を添えるのは、印刷プレビューのステージ (`PagedRenderSurface`) が key 無しで同じ
   * インスタンスに別の教材を流し込むため。そこでは `historyRevision`/`fontSize` が定数で
   * 紙面設定も同じことがあり、構造変化として検出されない — docId を見ないと前の教材の幾何で
   * ページ割りと図形アンカーを解いてしまう (WI-8 のチャンク境界と同じ罠)。
   */
  const previousMeasurementRef = useRef<{
    appliedSpacerSignature: string;
    docId: string;
    marginTopPx: number;
    measurement: FlowMeasurement;
  } | null>(null);

  /** 増分計測を続けた回数。誤差の累積を切るために一定回数で全体計測へ戻す。 */
  const incrementalMeasureRunRef = useRef(0);

  /** 前回の計測を採ったときの描画ユニット。並びが変われば汚れの申告が無くても全体を測る。 */
  const unitsAtLastMeasureRef = useRef<readonly RenderUnit[] | null>(null);

  const markFullMeasureDirty = useCallback((reason = "other") => {
    countPerformanceEvent(`PageCanvasEditor.fullDirty.${reason}`);
    fullMeasureDirtyRef.current = true;
  }, []);

  /** 測って持ち越していた寸法をすべて捨てる。次の計測は紙面全体を測る。 */
  const forgetMeasured = useCallback(() => {
    fontRevisionRef.current += 1;
    setSaved(null);
    lineMeasureCacheRef.current.clear();
    markFullMeasureDirty();
  }, [markFullMeasureDirty]);

  const markUnitMeasureDirty = useCallback((unitId: string | null | undefined) => {
    if (!unitId) {
      countPerformanceEvent("PageCanvasEditor.fullDirty.noUnitId");
      fullMeasureDirtyRef.current = true;
      return;
    }
    dirtyUnitIdsRef.current.add(unitId);
  }, []);

  /** 同期計測が今の幅で測り終えた印。ResizeObserver の初回通知を空振りさせるために使う。 */
  const flowWidthMeasuredBySyncRef = useRef(false);

  const flowResizeObserverRef = useRef<ResizeObserver | null>(null);

  const observedFlowUnitsRef = useRef<Set<Element>>(new Set());

  /** 観測対象のフローユニットを差分で合わせる。要素の増減以外では何もしない。 */
  const scheduleRecomputeRef = useRef<(updatePrevMeasure?: boolean) => void>(() => {});

  const syncObservedFlowUnits = useCallback(() => {
    const observer = flowResizeObserverRef.current;
    const flow = flowRef.current;
    if (!observer || !flow) {
      return;
    }
    const observed = observedFlowUnitsRef.current;
    // 拡張ノード (本文の後ろの差し込み) も見張る: 最小高さのあるユニットの中では、差し込みの高さが
    // 変わってもユニットの寸法が変わらず、ユニットの通知だけでは測り直されない。
    const present = new Set<Element>(flow.querySelectorAll(`[data-flow-unit-id], [${FLOW_EXTENSION_NODE_ATTRIBUTE}]`));
    for (const element of present) {
      if (!observed.has(element)) {
        observer.observe(element);
        observed.add(element);
      }
    }
    for (const element of observed) {
      if (!present.has(element)) {
        observer.unobserve(element);
        observed.delete(element);
      }
    }
  }, [flowRef]);

  useLayoutEffect(() => {
    drawnViewStateRef.current = layoutViewState;
  }, [layoutViewState]);

  useLayoutEffect(() => {
    overlayRef.current = overlay;
  }, [overlay]);

  useLayoutEffect(() => {
    onReanchorOverlayRef.current = onReanchorOverlay;
  }, [onReanchorOverlay]);

  useLayoutEffect(() => {
    preservedShapeIdsRef.current = preservedShapeIds;
    untouchableShapeIdsRef.current = untouchableShapeIds;
  }, [preservedShapeIds, untouchableShapeIds]);

  /**
   * 描いている紙面が、いちばん新しい計測で組まれ、その計測が、いまの字体で測ったものか。違えば、測り直しが届く。
   * `beforeEdit` なら、本文の字体が揃っている紙面は、その後に始まった読み込みを待たない (`settleLines`)。
   */
  const isDrawnAsMeasured = useCallback((beforeEdit = false) => {
    const measured = layoutViewStateRef.current;
    if (drawnViewStateRef.current !== measured) return false;
    const fonts = readMeasuredFonts();
    if (measuredFontsHold(measured.fonts, fonts)) return true;
    remeasureWithFonts(fonts);
    return beforeEdit && measured.textFontsLoaded && !fonts.loaded;
  }, [remeasureWithFonts]);

  /**
   * いまの教材で紙面を組み終えたか。PDF とプレビューは、これが真になってから用紙に切る。測り直しは描画や知らせを
   * 待って遅れて走り、どれだけ遅れるかは決まっていないので、紙面がしばらく変わらないことは、組み終えたことを意味しない。
   */
  const isLayoutSettled = useCallback(
    () => layoutViewStateRef.current.input === layoutInput && recomputeFrameRef.current === null && isDrawnAsMeasured(),
    [isDrawnAsMeasured, layoutInput],
  );

  /**
   * 計測した行へ図形を繋いでよいか。繋ぎ方は教材へ書かれるので、計測した行が、いま描かれている位置にあるときだけ
   * 繋ぐ。字体が載った・ページ割りが本文を次のページや隣の段へ動かしたことによる測り直しは、描画や知らせを待って
   * 遅れて走る。どれだけ遅れるかは決まっていないので、時間では待たない。だめなら新しい計測が届き、もう一度聞かれる。
   * 錨の無い図形を繋ぐ所 (開いたときの 1 回・計測のたびの補修・図形の編集面) は、どれもここで確かめる。
   */
  const linesAreSettled = useCallback((beforeEdit = false) => {
    const flow = flowRef.current;
    if (!flow || !isDrawnAsMeasured(beforeEdit)) return false;
    if (recomputeFrameRef.current === null && layoutViewStateRef.current.drawnOffsets === readFlowDisplacementSignature(flow)) return true;
    publishNextMeasureRef.current = true;
    return false;
  }, [flowRef, isDrawnAsMeasured]);

  /**
   * 本文が変わる直前に、図形を繋いでよい行を読む。残っている測り直しは、次の描画を待たずに済ませる (待つと、測る前に
   * 本文が変わる)。一度字体が揃った本文の行は、また読み込みが始まっていても、その間に測り直した行でも使う: 本文は
   * 同じなので、読んでいるのは、本文を押して出た書式の島など、ほかの字の字体。まだ揃ったことが無いなど、決まらなければ null。
   */
  const settleLines = useCallback(() => {
    for (let round = 0; round < MAX_SETTLE_ROUNDS; round += 1) {
      if (linesAreSettled(true)) return layoutViewStateRef.current.blockAnchorable;
      const frame = recomputeFrameRef.current;
      if (frame !== null) window.cancelAnimationFrame(frame);
      flushSync(() => { if (frame !== null) scheduledRecomputeRef.current(); });
    }
    return null;
  }, [linesAreSettled]);

  /** いま描かれている字体で、行の折り返しが決まるか。まだなら、載ったところで新しい計測が届く。 */
  const fontsAreLoaded = useCallback(() => {
    const fonts = readMeasuredFonts();
    if (!fonts.loaded) remeasureWithFonts(fonts);
    return fonts.loaded;
  }, [remeasureWithFonts]);

  // 開いたときに 1 回だけ、本文と繋がっていない図形 (ページに固定・錨なし) を、
  // その図形がある高さの本文へ繋ぐ。紙面が落ち着くまで待つ。
  const isOpenPassPending = useConnectUnanchoredOnOpen({
    docId: pageDocument.docId,
    enabled: !isWhiteboard && !isPagedRender && pageDocument.metadata?.source?.layoutMode !== "fixedOverlay",
    paused: layoutFiltered,
    flowRef,
    blocks: layoutViewState.blockAnchorable,
    linesAreSettled,
    settleLines,
    band: { pageStridePx: pageHeightPx + PAGE_GAP_PX, contentTopPx: marginTopPx, contentHeightPx },
    overlayRef,
    onReanchorOverlayRef,
    untouchableShapeIdsRef,
  });

  // A shape inserted by AI or an importer may omit its body anchor. As soon as
  // the body is measurable (and therefore visible), attach it to nearby text.
  // The anchor line is an overlay control, so this repair never reserves flow
  // height or changes pagination. Not while the page settles after opening: the
  // pass above connects those shapes then, at the heights the text settles at.
  useLayoutEffect(() => {
    const snapshot = overlayRef.current.overlaySnapshot;
    // 教材が変わった直後は、前の教材の本文を測ったものしかない。動かした・消した・戻したページの図形は先に新しい
    // 場所へ来るので、前にそこにあった別のページの本文へ付いてしまう。いまの本文を測ったら、もう一度ここへ来る。
    if (isWhiteboard || !snapshot || layoutViewState.input !== layoutInput || layoutViewState.blockRects.size === 0 || isOpenPassPending()) {
      return;
    }

    const normalized = normalizeOverlaySnapshot(snapshot);
    const nextShapes = attachUnanchoredShapesToMeasuredBlocks(
      normalized.shapes,
      Array.from(layoutViewState.blockRects.values()),
      pageHeightPx + PAGE_GAP_PX,
      preservedShapeIdsRef.current,
    );
    if (nextShapes === normalized.shapes || !linesAreSettled()) {
      return;
    }

    const nextOverlay: PageOverlay = {
      ...overlayRef.current,
      overlaySnapshot: { ...normalized, shapes: nextShapes },
      updatedAt: new Date().toISOString(),
    };
    overlayRef.current = nextOverlay;
    onReanchorOverlayRef.current(nextOverlay, normalized);
  }, [isOpenPassPending, isWhiteboard, layoutInput, layoutViewState.blockRects, layoutViewState.input, linesAreSettled, overlay.overlaySnapshot, pageHeightPx]);

  // Before the repair for deleted blocks: joining two paragraphs removes one, but its words live on.
  useFiguresFollowText({
    enabled: !isWhiteboard && !isPagedRender && !layoutFiltered,
    docId: pageDocument.docId, content: pageDocument.content, zoomFactor: zoom / 100,
    fontRevision: layoutViewState.fontRevision, blockRects: layoutViewState.blockRects,
    overlay, flowRef, overlayRef, commitRef: onReanchorOverlayRef, preservedShapeIdsRef, fontsAreLoaded,
  });

  // When a content block is deleted, re-anchor figures glued to it and move them
  // UP by the deleted content's height (mirror of how a newline pushes them
  // down). Declared ABOVE the recompute layout effect so prevMeasureRef still
  // holds the PRE-deletion geometry; the live DOM here is already reflowed (POST).
  useLayoutEffect(() => {
    if (!pendingDeletion || pendingDeletion.docId !== pageDocument.docId ||
        pendingDeletion.revision <= lastHandledDeletionRef.current) {
      return;
    }
    lastHandledDeletionRef.current = pendingDeletion.revision;

    const flow = flowRef.current;
    const snapshot = overlayRef.current.overlaySnapshot;
    if (!flow || !snapshot) {
      return;
    }

    const liveBlocks = collectBlocksById(pageDocument.content);
    const deleted = new Set(pendingDeletion.deletedIds.filter((id) => !liveBlocks.has(id)));
    if (!deleted.size) return;
    const normalized = normalizeOverlaySnapshot(snapshot);
    const affected = normalized.shapes.some(
      (shape) => shape.anchor?.type === "block" && deleted.has(shape.anchor.blockId),
    );
    if (!affected) {
      return;
    }

    // Re-anchoring may land on any block a figure could have been anchored to,
    // including ones nested inside a list or a box block — not just the blocks
    // pagination flows between.
    const { anchorable } = measureFlowBlocks(flow, getEffectiveZoom(flow, "y"), marginTopPx, lineMeasureCacheRef.current);
    // 機能が守っている図形も付け替える (`deletion-reanchor.ts`)。
    const nextShapes = reanchorOverlayShapesAfterDeletion(
      normalized.shapes,
      deleted,
      prevMeasureRef.current?.docId === pageDocument.docId ? prevMeasureRef.current.extents : NO_PREVIOUS_EXTENTS,
      anchorable,
      // Opening/fonts/ResizeObserver can measure the real pre-deletion
      // geometry before the committed baseline has seen it. Fall back to
      // that snapshot only for targets it actually measured in this document.
      previousMeasurementRef.current?.docId === pageDocument.docId ? latestMeasureRef.current : undefined,
    );
    if (!nextShapes) {
      return;
    }

    onReanchorOverlayRef.current({
      overlaySnapshot: { ...normalized, shapes: nextShapes },
      updatedAt: new Date().toISOString(),
    }, normalized);
    // Fire only on a new deletion; the margin is read from the current closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageWidthPx, pendingDeletion]);

  /**
   * `"measured"` — the measurement was adopted.
   * `"skipped"` — the DOM still showed content this render has moved past; nothing was written and
   *               the caller should try again after paint.
   * `"unavailable"` — there was nothing to measure yet (no flow element); retrying changes nothing.
   */
  const recomputeLayout = useCallback((): "measured" | "skipped" | "unavailable" => {
    const flow = flowRef.current;
    if (!flow || (windowed && !flow.firstElementChild)) {
      return "unavailable";
    }
    // 描かれていない本文 (display: none の中など、矩形がすべて 0) は測らない。0 の矩形から
    // 「表示位置 − 与えた変位」を読むと、変位を与えるたびに自然位置が同じだけずれて、
    // 測り直しが止まらない。描かれた時点で ResizeObserver が測り直しを起こす。
    const flowRect = flow.getBoundingClientRect();
    if (flowRect.width <= 0 || flowRect.height <= 0) {
      return "unavailable";
    }
    const measuringText = windowed && !!flow.querySelector("[data-measure-text]");
    if (measuringText) {
      measureInlineMath(flow, math);
    }
    // A font requested by this layout can still change wrapping. Leave the
    // measurement shells intact until the font set has settled.
    if (measuringText && flow.ownerDocument.fonts?.status === "loading") {
      // This layout can start a new load *after* the mount effect observed
      // fonts.ready. WebKit may resolve it without dispatching loadingdone.
      void flow.ownerDocument.fonts.ready.then(() => {
        if (flowRef.current === flow) scheduleRecomputeRef.current();
      });
      return "skipped";
    }
    const selfTriggered = displacementRemeasurePendingRef.current;
    displacementRemeasurePendingRef.current = false;
    lastRecomputeWasDisplacementRemeasureRef.current = selfTriggered;

    // いま描かれている倍率で割り戻す。指でつまんでいるあいだと放した後の滑りのあいだは、確定した倍率 (`zoom`) と違う。
    const zoomFactor = getEffectiveZoom(flow, "y");
    const pageStride = pageHeightPx + PAGE_GAP_PX;
    const incrementalEligible = canMeasureIncrementally(units, isColumnPage);
    // 前回の計測を持ち越せるのは、描かれている変位が同じときだけ (変位が変われば表示位置が変わる)。
    const appliedSpacerSignature = readFlowDisplacementSignature(flow);

    // 測り直す範囲を決める。前回の計測がそのまま使えるのは「同じ余白で、汚れたユニットより上」の
    // ブロックだけ。計測は紙の px で持つので、前回と違うズームで測っていても使える。
    const carried = previousMeasurementRef.current;
    const reusablePrevious = carried
      && carried.docId === pageDocument.docId
      && carried.marginTopPx === marginTopPx
      // Spacers can commit before ResizeObserver marks their unit dirty. Mixing
      // cached block tops with the new DOM gaps makes natural positions depend
      // on the previous pagination output, sometimes suppressing manual breaks.
      && carried.appliedSpacerSignature === appliedSpacerSignature
      // 増分は「前回との差」を見るので、持ち越した値の誤差 (1px 未満の丸め) がそのまま次の
      // 基準になる。一定回数ごとに全部測り直して、累積を切る。
      && incrementalMeasureRunRef.current < MAX_CONSECUTIVE_INCREMENTAL_MEASURES
      ? carried.measurement
      : null;
    // Acknowledge the exact content revision, rather than adopting a stale
    // measurement after an arbitrary number of retries. Completion is event driven.
    if (!isTextFlowMeasurementReady(flow)) return "skipped";
    // 字体が載った知らせは、この計測より後に届くことがある。載る前に測った行を持ち越さない。
    const fonts = readMeasuredFonts();
    const carriedFonts = carriedFontsRef.current;
    carriedFontsRef.current = fonts;
    if (!fonts.loaded) {
      remeasureWithFonts(fonts);
    } else if (carriedFonts && !measuredFontsHold(carriedFonts, fonts)) {
      forgetMeasured();
      // 控えた寸法で描いている本文は、描き直してから測る (`setSaved` が次の描画を起こす)。
      if (textMeasurements) return "skipped";
    }
    const scope = resolveMeasureScope({
      dirtyUnitIds: dirtyUnitIdsRef.current,
      fullDirty: fullMeasureDirtyRef.current,
      hasPrevious: reusablePrevious !== null,
      incrementalEligible,
      unitsChangedSinceMeasure: unitsAtLastMeasureRef.current !== units,
      units,
    });
    countPerformanceEvent(`PageCanvasEditor.measure.${scope.kind}`);
    const measurement = measurePerformance(
      "PageCanvasEditor.measureFlowBlocks",
      () => measureFlowBlocks(flow, zoomFactor, marginTopPx, lineMeasureCacheRef.current, {
        scope,
        previous: reusablePrevious,
      }),
    );
    let placedMeasurement = measurement;
    // 採用したパスだけが「次に持ち越せる計測」になる。ここより後で捨てるパス (ページ割りの
    // 振動ガードによる `skipped`) は、この時点の計測自体は実際に採ったものなので持ち越して
    // よい。捨てたのはページ割りの答えであって幾何ではない。
    previousMeasurementRef.current = { appliedSpacerSignature, docId: pageDocument.docId, marginTopPx, measurement };
    unitsAtLastMeasureRef.current = units;
    incrementalMeasureRunRef.current = scope.kind === "all" ? 0 : incrementalMeasureRunRef.current + 1;
    fullMeasureDirtyRef.current = false;
    dirtyUnitIdsRef.current = new Set();
    const normalizedOverlaySnapshot = overlayRef.current.overlaySnapshot
      ? normalizeOverlaySnapshot(overlayRef.current.overlaySnapshot)
      : null;
    const reserveSpaceGaps = calculateReserveSpaceGaps(normalizedOverlaySnapshot?.shapes ?? []);

    let textPageCount = 1;
    let nextGaps = layoutViewStateRef.current.gaps;
    const sectionPages: Record<string, number> = Object.create(null);
    const nextLayouts: Record<string, FlowUnitLayout> = {};
    const nextBlockLayouts: Record<string, TextFlowColumnBlockLayout> = {};
    let nextBoxBlockFragmentLayouts: Record<string, EditorBoxBlockFragmentLayout[]> = {};
    let nextBoxFragmentSourceLayouts: Record<string, TextFlowBoxFragmentSourceLayout> = {};
    let nextFrameFragmentLayouts: Record<string, ProblemAreaFrameFragmentLayout[]> = {};
    const nextMarkerLayouts: Record<string, FlowUnitLayout> = {};
    const nextAreaLayouts: Record<string, ProblemAreaColumnLayout> = {};
    let nextUnitPieces: Record<string, FlowUnitPiece[]> = {};
    let nextColumnRulePieces: Record<string, FlowColumnRulePiece[]> = {};
    let nextUnitDisplacements: Record<string, FlowDisplacement> = {};
    let nextModelUnitDisplacements: Record<string, FlowDisplacement> = {};
    let nextNodeDisplacements: Record<string, FlowDisplacement> = {};
    let nextVisualEnds: Record<string, number> = {};
    let nextSideNoteLabelYs: Record<string, number> = {};
    let nextMarkerDisplacements: Record<string, FlowDisplacement> = {};

    {
      // 開ループのページ割り: 自然配置を読む → 行モデル → 配置 → 描画の指示。
      // 変位はレイアウトに影響しない translate なので、この計測は前回の答えに依存しない。
      const tree = measurePerformance("PageCanvasEditor.probeFlow", () => probeFlow(flow, {
        zoomFactor,
        breakIds: breakBeforeIdsRef.current,
        breakHostIds: breakHostIdsRef.current,
        fixedLines: fixedLinesRef.current,
        cache: flowProbeCacheRef.current,
        segments: measurement.segments,
        cacheEpoch: fontRevisionRef.current,
      }));
      if (windowed && (!textMeasurements || measuringText)) {
        const values = captureTextMeasurements(flow, units, tree, measurement, zoomFactor, textMeasurements);
        if (values !== textMeasurements) {
          setOpenedDocument(pageDocument.docId);
          setSaved({ key: measurementKey, values });
        }
      }
      const built = buildFlowModel(tree, { breakTarget: isColumnPage ? "column" : "page" });
      const placement = placeFlow(built.model, {
        pageHeight: pageHeightPx,
        pageGap: PAGE_GAP_PX,
        contentTop: marginTopPx,
        contentHeight: contentHeightPx,
        contentLeft: metrics.margins.leftPx,
        contentWidth: metrics.content.widthPx,
        columnCount: metrics.flow.columnCount,
        columnWidth: isColumnPage ? metrics.flow.columnWidthPx : metrics.content.widthPx,
        columnGap: isColumnPage ? metrics.flow.columnGapPx : 0,
      });
      // 空の区間には本文の矩形がない。組版が置いた高さ 0 の印から直接読む。
      for (const piece of placement.blanks) {
        if (built.blanks.get(piece.key)?.sectionStart) sectionPages[piece.ownerId] = placement.regions[piece.regionIndex].page;
      }
      // 印刷・PDF の面は改ページの印を描かないので、印の場所で入れ物の片を切らない。
      // 描く指示はページの並びのずらしを含む (1 列では model と同じ)。
      const { display: flowPlan, model: modelPlan } = planArrangedFlowRender(
        built,
        placement,
        arrangement,
        { hideManualBreakMarkers: isPagedRender },
      );
      if (!isPagedRender && !isWhiteboard && normalizedOverlaySnapshot) {
        placedMeasurement = placeBlockAnchors(measurement, built, modelPlan, normalizedOverlaySnapshot.shapes);
      }
      // 描いた行の位置を測っておく。付いていくのは anchor.follow を持つ図形だけ (drawnLineTargets)。
      if (!isWhiteboard && normalizedOverlaySnapshot && drawnLineTargets(normalizedOverlaySnapshot.shapes).size > 0) {
        placedMeasurement = placeSplitLines(placedMeasurement, modelPlan);
      }
      if (placement.diagnostics.tallLines.length > 0) {
        countPerformanceEvent("PageCanvasEditor.tallLineOverflow");
      }
      nextBoxBlockFragmentLayouts = flowPlan.fragmentReplicas;
      nextBoxFragmentSourceLayouts = flowPlan.fragmentSources;
      nextFrameFragmentLayouts = flowPlan.framePieces;
      nextUnitPieces = flowPlan.unitPieces;
      nextColumnRulePieces = flowPlan.columnRulePieces;
      nextUnitDisplacements = flowPlan.unitDisplacements;
      nextModelUnitDisplacements = modelPlan.unitDisplacements;
      nextNodeDisplacements = flowPlan.nodeDisplacements;
      nextVisualEnds = flowPlan.visualEnds;
      nextSideNoteLabelYs = flowPlan.sideNoteLabelYs;
      nextMarkerDisplacements = flowPlan.markerDisplacements;
      nextGaps = {};
      textPageCount = flowPlan.pageCount;
    }

    const { anchorable, extents } = placedMeasurement;
    const blockCanvasRects = withFixedLineAnchorTops(placedMeasurement.rects, fixedLinesRef.current, {
      stride: pageHeightPx + PAGE_GAP_PX,
      contentTop: marginTopPx,
    });
    latestMeasureRef.current = extents;
    const nextBoxLayoutSectionSideNoteLayouts = measureBoxLayoutSectionSideNotes(
      flow,
      zoomFactor,
      nextBoxFragmentSourceLayouts,
    );

    // The page count must also cover overlay figures, which can sit below the
    // last text block (or on a page that has no text at all). Without this a
    // figure-only region would have no backing sheet and get clipped away.
    // ページ数もはみ出し量も同じ「解決済み図形」から出る。以前は同じ引数で
    // `resolveShapesPosition` を 2 回呼んでいて、図形の多い文書では recompute の
    // 定数倍がそのまま倍になっていた。
    let maxShapeBottom = 0;
    // Calculate overflow for out-of-page shapes. Horizontal bleed is applied
    // symmetrically so the centered page never shifts beneath the pointer.
    let minShapeLeft = 0;
    let minShapeTop = 0;
    let maxShapeRight = 0;
    if (normalizedOverlaySnapshot) {
      const resolved = resolveShapesPosition(normalizedOverlaySnapshot.shapes, blockCanvasRects, reserveSpaceGaps);
      for (const shape of resolved) {
        if (shape.hidden) {
          continue;
        }
        // Page count follows painted ink, including rotation and stroke.
        // Hit-target padding must not create an extra blank page.
        const bounds = getRotatedShapeVisualBounds(shape);
        // Pen marks can touch a paper edge. Page creation belongs to the text flow and explicit sections.
        if (shape.type !== "line" || !shape.props.ink) {
          maxShapeBottom = Math.max(maxShapeBottom, bounds.y + bounds.h);
        }
        if (bounds.x < 0) {
          minShapeLeft = Math.min(minShapeLeft, bounds.x);
        }
        if (bounds.y < 0) {
          minShapeTop = Math.min(minShapeTop, bounds.y);
        }
        const shapeRight = bounds.x + bounds.w;
        if (shapeRight > pageWidthPx) {
          maxShapeRight = Math.max(maxShapeRight, shapeRight - pageWidthPx);
        }
      }
    }
    const nextBleed = resolveOverlayBleed({
      left: -minShapeLeft,
      right: maxShapeRight,
      top: -minShapeTop,
    });
    setBleed((current) => (
      current.x === nextBleed.x && current.top === nextBleed.top
        ? current
        : nextBleed
    ));

    const figurePageCount = pagesDownTo(maxShapeBottom, { stride: pageStride, height: pageHeightPx }, isNotebookVersion(pageDocument.version) ? TEXT_INSET_PX : 0);
    const nextPageCount = Math.max(textPageCount, figurePageCount);

    const nextTotalHeight = (nextPageCount - 1) * pageStride + pageHeightPx;
    // 描画を待たずに控える (`linesAreSettled` が、いちばん新しい計測を描いたかを見る)。
    const current = layoutViewStateRef.current;
    const publish = publishNextMeasureRef.current;
    publishNextMeasureRef.current = false;
    if (
      !publish &&
      current.input === layoutInput &&
      current.fontRevision === fontRevisionRef.current &&
      current.fonts.ready === fonts.ready && current.fonts.loaded === fonts.loaded &&
      current.drawnOffsets === appliedSpacerSignature &&
      current.pageCount === nextPageCount &&
      current.textPageCount === textPageCount &&
      current.figurePageCount === figurePageCount &&
      sameNumberMap(current.sectionPages, sectionPages) &&
      current.totalHeight === nextTotalHeight &&
      sameUnitLayouts(current.boxLayoutSectionSideNoteLayouts, nextBoxLayoutSectionSideNoteLayouts) &&
      sameEditorBoxBlockFragmentLayouts(current.boxBlockFragmentLayouts, nextBoxBlockFragmentLayouts) &&
      sameTextFlowBoxFragmentSourceLayouts(current.boxFragmentSourceLayouts, nextBoxFragmentSourceLayouts) &&
      sameProblemAreaFrameFragmentLayouts(current.frameFragmentLayouts, nextFrameFragmentLayouts) &&
      sameUnitPieces(current.unitPieces, nextUnitPieces) &&
      sameGapMap(current.gaps, nextGaps) &&
      sameUnitLayouts(current.unitLayouts, nextLayouts) &&
      sameTextFlowBlockLayouts(current.textFlowBlockLayouts, nextBlockLayouts) &&
      sameUnitLayouts(current.paginationMarkerLayouts, nextMarkerLayouts) &&
      sameProblemAreaColumnLayouts(current.problemAreaColumnLayouts, nextAreaLayouts) &&
      sameMeasuredBlockMap(current.blockRects, blockCanvasRects) &&
      sameBlockExtentMap(current.blockExtents, extents) &&
      sameDisplacementMap(current.unitDisplacements, nextUnitDisplacements) &&
      sameDisplacementMap(current.modelUnitDisplacements, nextModelUnitDisplacements) &&
      sameDisplacementMap(current.nodeDisplacements, nextNodeDisplacements) &&
      sameColumnRulePieces(current.columnRulePieces ?? {}, nextColumnRulePieces) &&
      sameNumberMap(current.visualEnds, nextVisualEnds) &&
      sameNumberMap(current.sideNoteLabelYs, nextSideNoteLabelYs) &&
      sameDisplacementMap(current.markerDisplacements, nextMarkerDisplacements)
    ) {
      return "measured";
    }

    const next: PageLayoutSnapshot = {
      input: layoutInput,
      fontRevision: fontRevisionRef.current,
      fonts,
      textFontsLoaded: fonts.loaded || (current.textFontsLoaded && current.input === layoutInput),
      drawnOffsets: appliedSpacerSignature,
      // 寸法が同じ計測は前の入れ物のまま返る。入れ物が変わるのを待つ側へ届くよう、写して渡す。
      blockAnchorable: publish ? [...anchorable] : anchorable,
      blockExtents: extents,
      blockRects: publish ? new Map(blockCanvasRects) : blockCanvasRects,
      boxLayoutSectionSideNoteLayouts: nextBoxLayoutSectionSideNoteLayouts,
      boxBlockFragmentLayouts: nextBoxBlockFragmentLayouts,
      boxFragmentSourceLayouts: nextBoxFragmentSourceLayouts,
      frameFragmentLayouts: nextFrameFragmentLayouts,
      unitPieces: nextUnitPieces,
      gaps: nextGaps,
      paginationMarkerLayouts: nextMarkerLayouts,
      sectionPages,
      pageCount: nextPageCount,
      textPageCount,
      figurePageCount,
      problemAreaColumnLayouts: nextAreaLayouts,
      revision: current.revision + 1,
      textFlowBlockLayouts: nextBlockLayouts,
      totalHeight: nextTotalHeight,
      unitLayouts: nextLayouts,
      columnRulePieces: nextColumnRulePieces,
      unitDisplacements: nextUnitDisplacements,
      modelUnitDisplacements: nextModelUnitDisplacements,
      nodeDisplacements: nextNodeDisplacements,
      visualEnds: nextVisualEnds,
      sideNoteLabelYs: nextSideNoteLabelYs,
      markerDisplacements: nextMarkerDisplacements,
    };
    layoutViewStateRef.current = next;
    setLayoutViewState(next);
    return "measured";
  }, [forgetMeasured, remeasureWithFonts, math, windowed, measurementKey, textMeasurements, flowRef, pageHeightPx, units, pageDocument.docId, pageDocument.version, marginTopPx, isColumnPage, contentHeightPx, metrics.margins.leftPx, metrics.content.widthPx, metrics.flow.columnCount, metrics.flow.columnWidthPx, metrics.flow.columnGapPx, isPagedRender, isWhiteboard, pageWidthPx, layoutInput, arrangement]);

  // 再ページ割り 1 回ぶんの実測。打鍵ごとに rAF で走るので、ここが 1 フレームを超えると
  // そのまま入力の詰まりになる (perf-probe の typing フェーズがこの measure を見る)。
  const recompute = useCallback(
    (): "measured" | "skipped" | "unavailable" | "animating" => {
      // WebKit は紙が滑る間、倍率を読んでから各段落の矩形を読むまでにも transform を進める。
      // 別の倍率で割った誤差は下のページほど大きく、変位を引いても自然位置に戻らない。
      // 紙自体のアニメーションだけを待つ。指で動かす間の直接指定は同期計測の途中で変わらない。
      const stack = flowRef.current?.closest(".page-stack");
      if (stack?.getAnimations().some(animation => animation.playState === "running")) return "animating";
      return measurePerformance("PageCanvasEditor.recompute", () => windowed
        ? atPaperScale(flowRef.current, recomputeLayout)
        : recomputeLayout());
    },
    [flowRef, recomputeLayout, windowed],
  );

  // A queued frame can outlive a document commit. It must measure the DOM
  // with that commit's inputs, never the content captured when scheduled.
  const recomputeRef = useRef(recompute);

  useLayoutEffect(() => {
    recomputeRef.current = recompute;
  }, [recompute]);

  useLayoutEffect(() => {
    const previousBleed = previousBleedRef.current;
    previousBleedRef.current = bleed;

    const canvas = canvasRef.current;
    const scroller = canvas?.closest<HTMLElement>(".editor-canvas");
    if (!canvas || !scroller) {
      return;
    }

    const parsedZoom = Number.parseFloat(
      getComputedStyle(canvas).getPropertyValue("--editor-zoom"),
    );
    const zoomScale = Number.isFinite(parsedZoom) ? parsedZoom : 1;
    const dX = bleed.x - previousBleed.x;
    const dTop = bleed.top - previousBleed.top;

    if (scroller.scrollWidth > scroller.clientWidth) {
      scroller.scrollLeft = Math.max(0, scroller.scrollLeft + dX * zoomScale);
    }
    scroller.scrollTop = Math.max(0, scroller.scrollTop + dTop * zoomScale);
  }, [bleed, canvasRef]);

  // `--editor-zoom` scales the page stack with a transform, so nothing downstream is re-laid out
  // and `ResizeObserver` stays silent. Canvases that must match the painted resolution (the live
  // 3D view) learn about the new scale here.
  useEffect(() => {
    globalThis.dispatchEvent?.(new CustomEvent(EDITOR_ZOOM_CHANGE_EVENT, { detail: { zoom } }));
  }, [zoom]);

  const scheduleRecompute = useCallback((updatePrevMeasure = false) => {
    // 予約の「性格」は凍結の前に記録する。ここを後回しにすると、凍結中に来た打鍵経路の
    // 予約 (updatePrevMeasure = true) が握り潰され、解凍後の計測で `prevMeasureRef` が
    // 更新されない = 削除レンダーのアンカー再解決が古い baseline を見る。
    // 下端つまみを掴んでいる間はページ割りを凍らせる。プレビューは平行移動なので寸法は
    // 変わらず ResizeObserver は鳴らないが、フォントの遅延ロードのような外因はここへ来る。
    // ドラッグ中に答えが変わると、後続ブロックが「別のページへ一気に移る」ように見える。
    if (!spaceAfterSessionRef.current.requestRecompute(updatePrevMeasure)) return;
    // ほかの理由の予約と同じ frame に畳まれたら、変位の変化だけが理由の測り直しではない。
    displacementRemeasurePendingRef.current = false;
    if (recomputeFrameRef.current !== null) {
      window.cancelAnimationFrame(recomputeFrameRef.current);
    }
    scheduledRecomputeRef.current = () => {
      recomputeFrameRef.current = null;
      const result = recomputeRef.current();
      if (result === "animating") {
        // 予約の理由と削除前の基準を更新する要求を保つ。中断して同じ倍率に戻っても測る。
        recomputeFrameRef.current = window.requestAnimationFrame(scheduledRecomputeRef.current);
        return;
      }
      countPerformanceEvent("PageCanvasEditor.deferredRecompute");
      // A skipped (stale) measurement leaves the baseline alone too — updating it from a
      // measurement we refused to adopt would drift every anchored shape. No retry is scheduled
      // from here: the render that made the measurement stale commits its own layout effect.
      // The pending flag is cleared either way, so it cannot leak into a later ResizeObserver or
      // fonts.ready run — those must never touch `prevMeasureRef`.
      if (spaceAfterSessionRef.current.consumeBaselineRefresh(result === "measured")) {
        const measured = previousMeasurementRef.current;
        if (measured) prevMeasureRef.current = { docId: measured.docId, extents: latestMeasureRef.current };
      }
    };
    recomputeFrameRef.current = window.requestAnimationFrame(scheduledRecomputeRef.current);
  }, [spaceAfterSessionRef]);

  useLayoutEffect(() => {
    scheduleRecomputeRef.current = scheduleRecompute;
  }, [scheduleRecompute]);

  // 拡張ノードの中身が変わったら 1 回測り直す。行の計測キャッシュは要素の版 (`data-flow-measure-revision`)
  // で捨てるので、高さが同じでも行の位置を読み直す。
  const lastExtensionMeasureKeyRef = useRef(extensionMeasureKey);
  useLayoutEffect(() => {
    if (lastExtensionMeasureKeyRef.current === extensionMeasureKey) return;
    lastExtensionMeasureKeyRef.current = extensionMeasureKey;
    scheduleRecomputeRef.current();
  }, [extensionMeasureKey]);

  // 変位はレイアウトに影響しないので ResizeObserver は鳴らない。配置が変わったコミットの後に
  // 1 回測り直して、図形のアンカー・キャレット・つまみが使う表示位置を新しい配置に揃える
  // (自然配置は変わらないので、測り直しても配置は同じ答えになる)。
  const displacementSignature = useMemo(
    () => `${getNodeDisplacementsKey(unitDisplacements)}#${getNodeDisplacementsKey(nodeDisplacements)}`,
    [nodeDisplacements, unitDisplacements],
  );

  const lastDisplacementSignatureRef = useRef(displacementSignature);

  useLayoutEffect(() => {
    if (lastDisplacementSignatureRef.current === displacementSignature) return;
    lastDisplacementSignatureRef.current = displacementSignature;
    // この測り直し自体が変位を変えたなら追いかけない。正しく描かれていれば測り直しは同じ答えに
    // なるので、ここへ来るのは表示位置が変位に追従しない環境 (座標を持たない DOM 実装など) だけ。
    // 追いかけると「表示位置 − 変位」が毎回ずれて止まらない。編集・リサイズの測り直しは別に起きる。
    if (lastRecomputeWasDisplacementRemeasureRef.current) return;
    scheduleRecomputeRef.current();
    displacementRemeasurePendingRef.current = true;
  }, [displacementSignature]);

  useEffect(() => {
    if (!flowElement) return;
    const onReady = (event: Event) => {
      const unitId = event.target instanceof HTMLElement
        ? event.target.closest<HTMLElement>("[data-flow-unit-id]")?.dataset.flowUnitId : undefined;
      markUnitMeasureDirty(unitId);
      scheduleRecomputeRef.current();
    };
    flowElement.addEventListener(TEXT_FLOW_MEASUREMENT_READY, onReady);
    return () => flowElement.removeEventListener(TEXT_FLOW_MEASUREMENT_READY, onReady);
  }, [flowElement, markUnitMeasureDirty]);

  /**
   * ドラッグ中に凍らせていた再計測を解く。
   *
   * `force` はコミットした側で立てる — 確定した余白は実際に紙面の寸法を変えるので、
   * 凍結中に予約が来ていなくても必ず 1 回測り直す。
   */
  const thawSpaceAfterRecompute = useCallback((force = false) => {
    if (!spaceAfterSessionRef.current.resumeRecompute(force)) return;
    markFullMeasureDirty("spaceAfterDragEnd");
    scheduleRecomputeRef.current();
  }, [markFullMeasureDirty, spaceAfterSessionRef]);

  /**
   * 下端つまみのプレビューを即座に畳んで元へ戻す。文書には **書かない**。
   *
   * Escape・pointercancel (別ウィンドウへ移った / タッチのキャンセル)・アンマウントの受け口。
   * pointercancel にコミット側 (`handlePointerUp`) を貼っていた頃は、キャンセルが確定に
   * なっていた。
   */
  const cancelBlockSpaceAfterDrag = useCallback(() => {
    spaceAfterSessionRef.current.cancel();
    endBlockSpaceAfterPreview();
    setSpaceAfterDrag(null);
    thawSpaceAfterRecompute();
  }, [setSpaceAfterDrag, spaceAfterSessionRef, thawSpaceAfterRecompute]);

  const cancelBlockSpaceAfterDragRef = useRef(cancelBlockSpaceAfterDrag);

  useLayoutEffect(() => {
    cancelBlockSpaceAfterDragRef.current = cancelBlockSpaceAfterDrag;
  }, [cancelBlockSpaceAfterDrag]);

  /**
   * 確定した余白が本文の面に **乗ったその瞬間** にプレビューを外す。
   *
   * コミットは React の props を通って ProseMirror の面まで運ばれるが、面がノードの
   * `--sigma-doc-space-after` を書き戻すのは commit のレイアウトフェーズより後 (実測で
   * 1 フレーム遅れる)。継ぎ目で描かれてはいけない中間状態が 2 つある:
   *
   * - 早すぎる解除 → 「余白 0 × 平行移動なし」= ドラッグ前の位置へ 1 フレーム戻る。
   * - 遅すぎる解除 → 「余白あり × 平行移動あり」= 2 倍下がったフレームが 1 枚出る。
   *
   * どちらも避けるには、**余白が DOM に書かれたのと同じ描画前のタイミング**で外すしかない。
   * MutationObserver のコールバックは書き換えた task の直後 (microtask) に走り、そのフレーム
   * の描画より前なので、そこで外せば、どちらの中間状態も一度も描かれない。rAF 側は
   * 保険 (コミットが弾かれた / 面が無い) の打ち切りだけを担う。
   */
  const releaseSpaceAfterPreviewWhenPainted = useCallback(() => {
    waitForSpaceAfterCommitPaint(spaceAfterSessionRef.current, {
      getCanvas: () => canvasRef.current,
      getFlow: () => flowRef.current,
      onFinished: (owned, painted) => {
        if (painted) {
          // つまみは「動かしている辺」そのもの。ホバーの取り直し (次のポインタ移動) を待つと、
          // 1 フレームだけ元の下端へ跳ね返って見える。
          //
          // 足すのは **まだドラッグ前の下端を指しているとき だけ**。待っている間にホバーが
          // 取り直されていれば、その値は既に確定後の下端なので、そこへさらに足すとつまみが
          // 2 倍下に residual として残る。
          setBlockAffordance((current) => (
            current.spaceAfter?.blockId === owned.blockId
            && Math.abs(current.spaceAfter.bottom - owned.bottomBefore) < 0.5
              ? {
                ...current,
                spaceAfter: {
                  ...current.spaceAfter,
                  bottom: current.spaceAfter.bottom + owned.deltaPx,
                  spaceAfterPx: owned.px,
                },
              }
              : current
          ));
        }
        endBlockSpaceAfterPreview();
        setSpaceAfterDrag(null);
        // 確定ぶんは寸法を変えたので、凍結を解いて測り直す。
        thawSpaceAfterRecompute(true);
      },
    });
  }, [canvasRef, flowRef, setBlockAffordance, setSpaceAfterDrag, spaceAfterSessionRef, thawSpaceAfterRecompute]);

  const releaseSpaceAfterPreviewWhenPaintedRef = useRef(releaseSpaceAfterPreviewWhenPainted);

  useLayoutEffect(() => {
    releaseSpaceAfterPreviewWhenPaintedRef.current = releaseSpaceAfterPreviewWhenPainted;
  }, [releaseSpaceAfterPreviewWhenPainted]);

  // Tracks the layout-structural inputs from the previous render so we can tell
  // a pure text edit (typing) apart from a change that reshapes the page.
  const structuralRecomputeDepsRef = useRef<{
    metrics: typeof metrics;
    fontSize: number;
    historyRevision: number;
    overlay: PageOverlay | undefined;
    arrangement: PageArrangement;
  } | null>(null);

  useLayoutEffect(() => {
    if (preparing) return;
    // 予約はこのフェーズで必ず使い切る。持ち越すと、無関係な次のレンダーが同期計測を背負う。
    const paginateBeforePaint = paginateBeforePaintRef.current;
    paginateBeforePaintRef.current = false;
    const previous = structuralRecomputeDepsRef.current;
    const structuralChanged =
      !previous ||
      !samePageMetrics(previous.metrics, metrics) ||
      previous.fontSize !== fontSize ||
      previous.historyRevision !== historyRevision ||
      previous.overlay !== overlaySource ||
      previous.arrangement.mode !== arrangement.mode;
    structuralRecomputeDepsRef.current = {
      metrics,
      fontSize,
      historyRevision,
      overlay: overlaySource,
      arrangement,
    };

    if (structuralChanged) {
      // 掴んだまま余白・用紙・フォント・undo が動いた。ドラッグの起点は pointerdown で固定しているので、
      // 続行すると換算が合わない値をコミットしてしまう。可逆な側 = 破棄に倒す (ズームは下の効果)。
      if (spaceAfterSessionRef.current.isFrozen) {
        cancelBlockSpaceAfterDragRef.current();
      }
      // First mount or a layout-reshaping change (margins/page size, font,
      // undo/redo, overlay): recompute synchronously before paint so the page
      // doesn't flash an un-paginated frame.
      countPerformanceEvent("PageCanvasEditor.syncRecompute");
      // 紙面を作り直す変化 (余白・用紙・フォント・undo/redo・図形) では前回の
      // 計測を持ち越さない。
      markFullMeasureDirty("structural");
      lineMeasureCacheRef.current.clear();
      const result = recompute();
      if (result === "animating") {
        scheduleRecompute(true);
        return;
      }
      if (result !== "measured") {
        // Nothing was adopted, so the baseline must not move either — updating it from a
        // measurement we refused would drift every anchored shape.
        //
        // No retry is scheduled from here on purpose: an extra deferred pass lands in whatever
        // transient the page is in and paints a layout that matches neither the before nor the
        // after state (observed in the two-column fixture). The next render's layout effect and
        // the ResizeObserver both recompute anyway, which is how this recovered before the guard.
        return;
      }
      // Snapshot THIS render's measurement as the pre-deletion baseline. Only the
      // per-render layout effect updates prevMeasureRef (recompute alone, e.g. via
      // ResizeObserver between renders, must not), so on a deletion render the
      // re-anchor effect (declared above) still sees the prior render's geometry.
      prevMeasureRef.current = { docId: pageDocument.docId, extents: latestMeasureRef.current };
      // ResizeObserver の初回通知は「今の幅」を報告するだけで、この同期計測が既にその幅で
      // 測り終えている。印を立てておかないと、開くたびに全体計測がもう 1 回走る。
      //
      // 幅の数値をここで先に入れることはできない: ResizeObserver が渡すのは content box、
      // `getBoundingClientRect()` は border box で、`.page-flow` は padding を持つので
      // 値が一致しない (実測で不一致のまま全体計測が走っていた)。初回だけ「記録はするが
      // 汚さない」と決める。
      //
      // 印を立てるのは **実際に採用できたときだけ**。上の early return (採用しなかった場合)
      // では ResizeObserver が復旧経路として働くことを当てにしているので、そこは塞がない。
      flowWidthMeasuredBySyncRef.current = true;
    } else if (paginateBeforePaint && recompute() === "measured") {
      // 分割されたブロックに触った打鍵。ここだけは描く前にページ割りを取り直す。
      //
      // 遅延させると「新しい内容 × 古いページ割り」が 1〜2 フレーム描かれる: 箱がページ
      // 下端をはみ出し、その下の本文が 1 行ぶん下がってから戻り、キャレットも 1 行だけ
      // 跳ねる。普通のブロックにはこの往復が無い (伸びた分だけ下へ動いて終わる) ので、
      // 「箱の外と同じ挙動」にするにはここを揃えるしかない。undo/redo の同期計測
      // (上の structural 分岐) と同じ手で、同じ理由。
      //
      // 計測が採用されなかったときは従来どおり遅延パスへ落ちる (下の else と同じ)。
      countPerformanceEvent("PageCanvasEditor.fragmentSyncRecompute");
      prevMeasureRef.current = { docId: pageDocument.docId, extents: latestMeasureRef.current };
    } else {
      // Pure content edit (typing): let the keystroke paint immediately and bring
      // pagination up to date just after, coalescing rapid keystrokes into one
      // recompute per frame. The deferred run refreshes prevMeasureRef itself.
      scheduleRecompute(true);
    }
  }, [preparing, overlaySource, fontSize, historyRevision, markFullMeasureDirty, metrics, pageDocument.docId, recompute, scheduleRecompute, units, spaceAfterSessionRef, arrangement]);

  // 拡大率だけの変化では測り直さない。
  const lastZoomRef = useRef(zoom);
  useLayoutEffect(() => {
    if (lastZoomRef.current === zoom) return;
    lastZoomRef.current = zoom;
    // 掴んでいる下端つまみは離す: ドラッグの起点の拡大率は pointerdown で固定しているので、続行すると
    // 換算が合わない値をコミットしてしまう。
    if (spaceAfterSessionRef.current.isFrozen) cancelBlockSpaceAfterDragRef.current();
    // 測り直しを待っているときは、次のフレームまで待たずに描く前に済ませる。教材を開いて幅に合わせた
    // ときがこれで、最初の計測の後に段落の中身が入って高さが変わっている。待つと、紙と手書きが前の
    // ページ割りの場所に描かれてから飛ぶ。
    if (recomputeFrameRef.current === null) return;
    markFullMeasureDirty("zoom");
    if (recompute() === "measured") prevMeasureRef.current = { docId: pageDocument.docId, extents: latestMeasureRef.current };
  }, [markFullMeasureDirty, pageDocument.docId, recompute, spaceAfterSessionRef, zoom]);

  // Webfonts land after the first layout and shift blocks by a pixel or two. That does
  // not always change the flow's own size, so the ResizeObserver below can miss it — and
  // the block rects captured before it stay in use, leaving anchored shapes resolved
  // against positions the text no longer occupies.
  useEffect(() => {
    // `document` is the SigmaDocument prop in this component — reach the DOM explicitly.
    const fonts = typeof window === "undefined" ? undefined : window.document.fonts;
    if (!fonts) {
      return;
    }
    let cancelled = false;
    // フォントが載ると紙面全体が数 px ずれる。ユニットの高さが変わらない差し替え (グリフの
    // 位置だけ動く) は ResizeObserver では拾えないので、ここで全体計測に倒す。
    const remeasure = () => {
      if (cancelled) {
        return;
      }
      // A previously registered font can finish loading without changing size.
      // Repeated notifications coalesce in scheduleRecompute, not by font count.
      forgetMeasured();
      // `scheduleRecompute` は打鍵のたびに identity が変わるので ref 越しに呼ぶ。deps に
      // 入れるとこの effect が毎打鍵で貼り直され、解決済みの `fonts.ready` が毎回 then を
      // 走らせて「全体を測り直せ」が立ちっぱなしになる (増分計測が一度も効かない)。
      scheduleRecomputeRef.current();
    };
    remeasureFontsRef.current = remeasure;
    if (!windowed || fonts.status === "loading") void fonts.ready.then(remeasure).catch(() => undefined);
    // `fonts.ready` は読み込みが再開すると別の promise に差し替わる。後から要求される字体
    // (数式フォント等) を取りこぼさないよう、完了イベントも購読しておく。
    fonts.addEventListener?.("loadingdone", remeasure);
    return () => {
      cancelled = true;
      fonts.removeEventListener?.("loadingdone", remeasure);
    };
  }, [forgetMeasured, windowed]);

  // ResizeObserver は 1 個だけ作って使い回す。`units` を deps に入れていたときは打鍵の
  // たびに disconnect → 再生成 → 全ユニット再 observe が走っていた。
  useEffect(() => {
    if (!flowElement || typeof ResizeObserver === "undefined") {
      return;
    }
    // コールバックは ref 越しに呼ぶ。`scheduleRecompute` は打鍵のたびに identity が
    // 変わるので、deps に入れると observer ごと作り直しになり「1 個に固定する」意味が消える。
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const target = entry.target;
        if (target === flowElement || !(target instanceof HTMLElement)) {
          // 紙面の**幅**が変われば行が折り返し直るので全ブロックを測り直す。高さだけの変化は
          // 「下の内容が動いた結果」であって原因ではない — その原因 (打鍵・ユニットの伸縮) は
          // 別途 dirty に入っているので、ここで全体に倒すと増分計測が毎回無効になる。
          const width = entry.contentRect.width;
          if (flowWidthRef.current === null && flowWidthMeasuredBySyncRef.current) {
            // 初回通知。直前の同期計測がこの幅で測り終えているので、記録だけして汚さない。
            flowWidthRef.current = width;
            flowWidthMeasuredBySyncRef.current = false;
            continue;
          }
          if (flowWidthRef.current === null || Math.abs(flowWidthRef.current - width) > 0.5) {
            flowWidthRef.current = width;
            markFullMeasureDirty("flowWidth");
          }
          continue;
        }
        markUnitMeasureDirty(
          target.getAttribute("data-flow-unit-id")
            ?? target.closest("[data-flow-unit-id]")?.getAttribute("data-flow-unit-id"),
        );
      }
      scheduleRecomputeRef.current();
    });
    observer.observe(flowElement);
    flowResizeObserverRef.current = observer;
    observedFlowUnitsRef.current = new Set();
    syncObservedFlowUnits();
    return () => {
      observer.disconnect();
      flowResizeObserverRef.current = null;
      observedFlowUnitsRef.current = new Set();
    };
  }, [flowElement, markFullMeasureDirty, markUnitMeasureDirty, syncObservedFlowUnits]);

  // ユニット・拡張ノードの増減にだけ反応して差分を observe/unobserve する。
  useEffect(() => {
    if (!preparing) syncObservedFlowUnits();
  }, [preparing, extensionMeasureKey, syncObservedFlowUnits, units]);

  // 保留中の recompute を取り消すのは unmount のときだけ。ResizeObserver の cleanup に
  // 相乗りさせていたときは、`units` が変わるたびに保留 rAF が巻き添えで消えていた。
  useEffect(() => () => {
    if (recomputeFrameRef.current !== null) {
      window.cancelAnimationFrame(recomputeFrameRef.current);
      recomputeFrameRef.current = null;
    }
  }, []);
  return {
    opening: windowed && openedDocument !== pageDocument.docId,
    textMeasurements,
    layoutViewState,
    layoutViewStateRef,
    linesAreSettled,
    isLayoutSettled,
    cancelBlockSpaceAfterDragRef,
    thawSpaceAfterRecompute,
    releaseSpaceAfterPreviewWhenPaintedRef,
    markUnitMeasureDirty,
    breakBeforeIdsRef,
    paginateBeforePaintRef,
    markFullMeasureDirty,
    bleed
  };
}

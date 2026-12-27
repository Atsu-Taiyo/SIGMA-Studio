"use client";
import { useStableCallback } from "@/lib/react/use-stable-callback";
import { flushSync } from "react-dom";
import { notebookHost } from "./notebook/host";
import { usePublishPageView } from "./notebook/page-view";
import { useNotebookRegions } from "./notebook/use-notebook-regions";
import { useInkLayout } from "./notebook/use-ink-layout";
import { openInkOverlay } from "./overlay-canvas/ink-overlay";
import { FLOW_SECTION_START_ATTRIBUTE, FLOW_SPAN_ATTRIBUTE } from "./page-canvas/flow-probe";
import { useOpeningWindow } from "./page-canvas/use-opening-window";
import { useDocumentSession, useDocumentWritable } from "./document-session-context";
import { useOwnsEditorInput } from "@/components/editor/editor-input-context";

import { isTextPointerSelectionClick } from "@/components/editor/text-pointer-selection";
import { BlockEditor } from "@/components/editor/BlockEditor";
import { CommentThreadsPanel } from "@/components/editor/CommentThreadsPanel";
import { EditorExtensionProvider } from "@/components/editor/editor-extension-context";
import { KEYBOARD_ZOOM_STEP } from "@/components/editor/editor-shell/constants";
import { ProblemSettingsDialog } from "@/components/editor/ProblemSettingsDialog";
import {
  cancelCaretKeeperWindow,
  finishCaretKeeperWindow,
  flushPendingCaret,
  keepCaretThroughChange,
  requestCaretKeeperReanchor,
  setFragmentTables,
  startCaretKeeperWindow,
  subscribeCaretKeeperTarget,
} from "@/components/editor/text-flow/caret-router";
import { mergeLargePasteDeferredBlockIds } from "@/components/editor/text-flow/large-text-paste";
import {
  clearTextRunSpanOnOutsidePointerDown,
  clearTextRunSpanForCanvas,
  getFocusedTextRunLeadingBlockIds,
  getFocusedTextRunUnitIds,
  isMultiEditorTextRunSpan,
  startTextRunMarginPointerSelection,
} from "@/components/editor/text-flow/text-run-span";
import { clearBoxFragmentSelection, clearBoxFragmentSelectionForCanvas } from "./text-flow/box-fragment-selection";
import { chooseBlockForTextFormat } from "./text-flow/text-format-recipient";
import { TextRunSelectionOverlay } from "@/components/editor/text-flow/TextRunSelectionOverlay";
import { ContextMenu, ContextMenuItem } from "@/components/ui/ContextMenu";
import { Icon } from "@/components/ui/Icon";
import {
  REQUEST_BOX_SETTINGS_EVENT,
  REQUEST_TEXT_PAGE_BREAK_EVENT,
  type TextFlowBoundaryDeleteOutcome,
  type TextFlowBoundaryDeleteRequest,
  type TextFlowChangeContext,
  type TextFlowMaterialInsertRequest,
  type TextPageBreakRequestDetail,
} from "@/components/editor/TextFlowEditor";
import { resolveVisibleBoundaryDelete } from "@/components/editor/page-canvas/boundary-delete-guard";
import {
  BLOCK_SPACE_AFTER_FOLLOWER_CLASS,
  blockSpaceAfterPx,
  ensurePageLayout,
  getPageMetrics,
  isWhiteboardPageLayout,
  MM_TO_PX,
  normalizeOverlaySnapshot,
  PAGE_GAP_PX,
  resolveBlockSpaceAfterKeyAction,
  roundHalfMm,
  type PageOverlay,
  type ProblemAreaKind,
  type ProblemNode,
  findPreviousProblem,
} from "@/features/document";
import { EmbeddedDocumentFonts, PageColumnRules, useMathLineFonts, type ApplicationFontResolver } from "@/features/rendering/adapters/react";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import {
  createPageArrangement,
  displayCanvasSize,
  displayToModel,
  getVisibleOverlayShapes,
  displaysProblemArea,
  isProblemDisplayFiltered,
  pageIndexAtDisplayPoint,
  pageOrigin,
  showsProblemArea,
  type PageArrangementMode,
} from "@/features/rendering/core";
import {
  bodyTextFlowBlockContainsId,
  canInsertManualPageBreakAfterBlock,
  canInsertManualPageBreakAt,
  collectBoxBlocksById,
  getNestedPageBreakBeforeIds,
  getNestedPageBreakBeforeKinds,
  getNextTopLevelTextFlowBlockId,
  getPageBreakBeforeIds,
  isBodyContextMenuBlock,
  isColumnWrapTargetBlock,
  isProblemAreaKind,
  isTextFlowBlock,
  resolveTextFlowBoundaryDelete,
  setBlockBreakBefore,
  setBlockSpaceAfter,
  setLayoutSectionColumnCount,
  type ManualTextPageBreakSelection,
  type TextFlowBlock,
} from "@/features/text-editing";
import { indexDragAnchors,indexDragUnits } from "@/lib/block-drag-move";
import { getCommentThreadsForBlock,visibleCommentThreads } from "@/lib/comments";
import {
  collectBlocksById,
  createParagraph,
  findBlock,
  findContainingBoxBlock,
  findContainingLayoutSection,
} from "@/lib/document-tree";
import { useT } from "@/lib/i18n/react";
import { createId } from "@/lib/id";
import { getSupportedOverlayImageFilesFromDataTransfer,hasSupportedOverlayImageData } from "@/lib/overlay-image-files";
import { countPerformanceEvent,measurePerformance } from "@/lib/performance";
import { getProblemNumberMap } from "@/lib/problem-numbering";
import { isInsertTextShapeAtCursorShortcut } from "@/shortcuts/editor-shortcuts";
import { GripVertical,Maximize } from "lucide-react";
import type {
  CSSProperties,
  DragEvent as ReactDragEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { getLocalFontBridge } from "@/lib/local-font-contracts";
import { memo,useCallback,useEffect,useImperativeHandle,useLayoutEffect,useMemo,useRef,useState } from "react";
import { ColumnRuleDialog } from "./ColumnRuleDialog";
import { createCameraDragAutoScrollPanBy } from "./drag-auto-scroll";
import type { OverlayBounds,OverlayPoint } from "./overlay-canvas/types";
import { createResolvedOverlayView,type OverlayIdentityCache } from "./overlay-canvas/view-cache";
import { RemoteOverlayPresenceLayer } from "./OverlayCanvasEditorClient";
import {
  blockHitProbeColumnLeftPx,
  EMPTY_BLOCK_AFFORDANCE_HOVER,
  isPointWithinColumnLaneAffordance,
  resolveBlockAffordanceHover,
  resolveBlockAffordancePointerOwner,
  resolveBlockInsertButtonLane,
  resolveStationaryBlockAffordanceRefresh,
  sameBlockAffordanceHover,
  type BlockAffordanceHover,
  type BlockInsertPoint,
  type BlockSpaceAfterTarget,
  type TopLevelBlockBox,
} from "./page-canvas/block-affordances";
import {
  BlockContextMenuItems,
  resolveContextMenuBreaksToColumn,
  resolvePageBreakMarkerKind,
} from "./page-canvas/block-context-menu";
import {
  layoutColumnDividerAdjoinsBlock,
  measureDragUnitPieces,
  pointHitsLayoutColumnResizeHandle,
  resolveLayoutColumnResizeHandleAt,
  type DragIndex,
} from "./page-canvas/block-drag-dom";
import { hasBreakBefore,PROBLEM_AREA_ORDER,problemAreaDraftKey } from "./page-canvas/block-ops";
import { shouldHandleBlockSelectionDelete } from "./page-canvas/block-selection-keyboard-policy";
import { shouldKeepBlockSelectionOnPagePointerDown } from "./page-canvas/block-selection-pointer-policy";
import { resolveBodyPointerRoute } from "./page-canvas/body-pointer-routing";
import { resolveBodyTextFlowTransition } from "./page-canvas/body-text-flow-transition";
import {
  findEditableElementUnderPoint,
  focusUnderlyingEditorAtPoint,
  selectUnderlyingEditorRange,
  type ClientPoint,
} from "./page-canvas/caret-focus";
import { resolveColumnCommandState } from "./page-canvas/column-command-state";
import {
  getColumnBreakBeforeBlockIdForContextMenu,
  measureLocalColumnContextMenuLayout,
  type LocalColumnContextMenuLayout,
} from "./page-canvas/column-layout";
import {
  BlockHandleSelection,
  BodyContextMenuState,
  PageCanvasEditorProps,
  ProblemAreaResizeState,
  ProblemContextMenuState,
} from "./page-canvas/editor-contracts";
import {
  bodyBlockDeleteLabel,
  scheduleCaretAddressFocus,
  scheduleTextBlockFocus,
  shouldHandlePageImagePaste,
  toCanvasPoint,
} from "./page-canvas/editor-dom-commands";
import type { PageCanvasInlineContent } from "./page-canvas/editor-extension";
import {
  EMPTY_SPACE_AFTER_FOLLOWER_UNITS,
  getFlowDisplacementProps,
  getFlowUnitBlockIds,
  getFlowUnitPlacementStyle,
  getFlowUnitSideNoteAttribute,
  mergeFlowUnitStyle,
} from "./page-canvas/flow-presentation";
import { getCanvasArrangementAttributes, pageShiftAtCanvasPoint } from "./page-canvas/page-arrangement-dom";
import { boardImagePlace, pageImagePlace } from "./page-canvas/image-place";
import { getFlowExtensionNodeId,getProblemAfterContentUnitIds,getProblemAfterInlineContent } from "./page-canvas/inline-content-composition";
import { calculateReserveSpaceGaps } from "./page-canvas/layout-measure";
import { LayoutSectionFlowUnit,layoutSectionSideLabel } from "./page-canvas/layout-section-view";
import { ownPageCount, publishLayoutSnapshot } from "./page-canvas/layout-snapshot";
import { canInsertManualBreakAtBlock } from "./page-canvas/manual-break-context";
import {
  materializeEmptyProblemAreaOverlayAnchors,
} from "./page-canvas/overlay-anchor-materialization";
import { Graph3DPictureFinisher, OverlayCanvasEditor } from "./page-canvas/overlay-editor-surface";
import type { Graph3DPictureRequests } from "./overlay-canvas/graph3d-picture";
import { Graph3DPictureRequestsContext } from "./overlay-canvas/graph3d-picture-requests";
import { InkWipe } from "./page-canvas/InkWipe";
import { useInkAfterPaper } from "./page-canvas/ink-after-paper";
import { BlockCommentBackground,OverlayPreview } from "./page-canvas/overlay-preview";
import { ColumnGuides,getBodyVerticalSnapGuides,PageBreakMarker } from "./page-canvas/page-chrome";
import {
  getCanvasPointerPoint,
  getPageDoubleTapHit,
  getWhiteboardPointerPoint,
  isPageBodyPoint,
  isPageDoubleTap,
  type PageDoubleTapCandidate,
} from "./page-canvas/pointer-model";
import {
  BLOCK_HIT_PROBE_INSET_PX,
  canvasLayoutScale,
  getClientOverlayPointOnCanvas,
  getClientOverlayPointOnPage,
  getPagePointerContext,
  getSelectionScopedBlockIds,
  hitTestTopLevelBlock,
} from "./page-canvas/pointer-targets";
import { usePageMenuRequest, type PageMenuPress } from "./page-canvas/page-menu-request";
import { getClosestBlockId,getContextMenuPosition,getProblemMenuPosition } from "./page-canvas/popover-anchors";
import {
  getHiddenOptionalProblemAreas,
  getOptionalProblemAreaBlockIdPrefix,
  OPTIONAL_PROBLEM_AREAS,
  resolveProblemAreaTransition,
} from "./page-canvas/problem-area-model";
import { ProblemAreaFlowUnit,problemAreaMenuLabel } from "./page-canvas/problem-area-view";
import {
  buildFragmentTypesetting,
  buildRenderUnits,
  getFlowLayoutStyle,
  getLayoutSectionColumnCount,
  getPageColumnSideNote,
  getRenderUnitManualBreakEdges,
  pickTextFlowBoxFragmentSourceLayouts,
  reconcileRenderUnits,
  SIDE_NOTE_IN_COLUMN_GAP,
} from "./page-canvas/render-units";
import { RunningRegionControls, RunningRegionPageView, type RunningFigureSurface } from "./page-canvas/running-region-view";
import { mergeSelectionExtensions } from "./page-canvas/selection-extension-merge";
import { OverlayMenuExtras } from "./overlay-canvas/menu-slots";
import { SelectionActionPopover, SelectionMenuExtras } from "./page-canvas/SelectionActionPopover";
import { SideNoteChip } from "./page-canvas/side-note-chip";
import { SpaceAfterDragSession } from "./page-canvas/space-after-drag-session";
import {
  resolveSpaceAfterDragPx,
  resolveSpaceAfterPreviewCohort,
  type SpaceAfterPreviewCohort,
} from "./page-canvas/space-after-preview";
import {
  changesTopLevelManualBreaks,
  DeferredLargePasteTextFlowUnit,
  EditorBoxBlockFragmentPreview,
  FlowExtensionFragmentPreview,
  FlowExtensionLayoutContext,
  hasNewTopLevelBlockIds,
  MeasureOnlyContext,
  TextFlowWithInlineContent,
} from "./page-canvas/text-flow-view";
import { PAGE_CONTROL_SELECTOR, PageControlsLayerContext } from "./page-canvas/page-controls-layer";
import {
  carryChunkBoundaryState,
  getChunkBoundaryState,
  type DocumentChunkBoundaryState,
} from "./page-canvas/text-run-chunking";
import { assignTextRunGroupIds } from "./page-canvas/text-run-groups";
import type { RenderUnit, RunningRegionKind } from "./page-canvas/types";
import { useBlockDrag } from "./page-canvas/use-block-drag";
import { createShapeHover, overBodyText, pickOnSurface, toolTakesPress } from "./overlay-canvas/pick-shape-at-point";
import { useOverlayPreviewHandoff } from "./page-canvas/use-overlay-preview-handoff";
import { usePageCanvasCommentGeometry } from "./page-canvas/use-page-canvas-comments";
import { usePageCanvasMeasurement } from "./page-canvas/use-page-canvas-measurement";
import { usePageCanvasRunningRegions } from "./page-canvas/use-page-canvas-regions";
import { usePageCanvasSelectionActions } from "./page-canvas/use-page-canvas-selection";
import { usePageCanvasViewport } from "./page-canvas/use-page-canvas-viewport";
import { getVisiblePageIndexes } from "./page-canvas/virtualization";
import { getWhiteboardBackgroundStyle, sheetBackgrounds } from "./page-canvas/whiteboard-background";
import { WhiteboardBackgroundControl } from "./page-canvas/WhiteboardBackgroundControl";
import type {
  OverlayActionRequest,
  OverlayActionRequestInput,
  OverlayChangeOptions,
  OverlayModeStatus,
  OverlaySelectionSummary,
  OverlaySelectPointRequest,
} from "./page-overlay-types";
import {
  beginBlockSpaceAfterPreview,
  endBlockSpaceAfterPreview,
  registerBlockSpaceAfterPreviewRoot,
  setBlockSpaceAfterPreviewDeltaPx,
} from "./text-flow/block-space-after-preview";
import { ProblemDisplayProvider } from "./text-flow/ProblemDisplayContext";
import { ProblemNumberingProvider } from "./text-flow/ProblemNumberingContext";

const PAGE_DOUBLE_TAP_MS = 450;

const PAGE_DOUBLE_TAP_DISTANCE_PX = 28;

/** Delay before resuming layout measurement after camera movement. */
const WHITEBOARD_ZOOM_SETTLE_MS = 160;

const EMPTY_INLINE_CONTENT_BY_TARGET_ID = new Map<string, readonly PageCanvasInlineContent[]>();

/** 初回描画で「前回のユニット」を指すための固定の空配列。 */
const EMPTY_RENDER_UNITS: readonly RenderUnit[] = [];

const LARGE_PASTE_UNITS_PER_FRAME = 1;

const LARGE_PASTE_PRIORITY_UNIT_RADIUS = 1;

/** Typing in any of these means the key belongs to the field, not to the selected block. */
const BLOCK_SELECTION_KEY_IGNORE_SELECTOR = "input, textarea, select, math-field, [contenteditable='true']";

/** Pressing the handle or its menu is part of the selection, not a click away from it. */
const BLOCK_SELECTION_KEEP_SELECTOR = ".page-block-handle, .page-block-space-handle, .page-context-menu, .problem-context-menu, .page-context-menu-submenu-panel";

/** 何も置かれていない用紙。ここから始めたドラッグは本文の選択になる。 */
const BLANK_PAPER_SELECTOR = ".page-canvas, .page-flow, .page-backdrop, .a4-page-sheet";

/** Overlay targets which manipulate an existing shape selection in overlay mode. */
const OVERLAY_SELECTION_KEEP_SELECTOR = "[data-overlay-shape-id], .overlay-selection-box";

/** The handle tracks the block's height but stays grabbable on one line and never runs a page long. */
const BLOCK_HANDLE_MIN_HEIGHT_PX = 20;

const BLOCK_HANDLE_MAX_HEIGHT_PX = 48;

const EMPTY_BLOCK_SELECTION: BlockHandleSelection = { ids: [], boxes: [] };

/** Only fonts this PC has get a face (desktop). Elsewhere the reference faces stay as they are. */
const resolveApplicationFonts: ApplicationFontResolver = (resourceIds) => {
  const resolve = getDesktopBridge()?.fonts?.resolve;
  return resolve ? resolve(resourceIds) : Promise.reject(new Error("FONT_RESOLVER_UNAVAILABLE"));
};

function PageCanvasEditorImpl({
  document,
  getDocument,
  selectedId,
  selectedInlineMath,
  commentThreads = [],
  activeCommentThreadId = null,
  highlightedCommentThreadId = null,
  showComments = true,
  commentPanel,
  overlaySelection,
  overlayCommentAnchor = null,
  shortcutsSuppressed = false,
  progressiveOpen = false,
  readingNote = false,
  onPageCountChange,
  renderBelowPages,
  onMeasuredBlockRectsChange,
  editorExtensions,
  pageExtension,
  fontSize,
  zoom,
  whiteboardStyleCard,
  whiteboardPanX = 0,
  whiteboardPanY = 0,
  onWhiteboardViewportChange,
  onWhiteboardPanBy,
  onWhiteboardZoomRequest,
  onWhiteboardCameraReset,
  historyRevision,
  onSelect,
  onChange,
  onDelete,
  onDeleteBlocks,
  onInsertBodyBlock,
  onMoveBlocks,
  onMoveBlocksByStep,
  onCopyBlock,
  onPasteBlock,
  canPasteProblem = false,
  onWrapBlockInColumns,
  onUnwrapColumns,
  onUnwrapBox,
  onResizeLayoutColumns,
  onBlockSpaceAfterChange,
  onDuplicate,
  onMove,
  onAddProblemBlock,
  onReplaceTextFlow,
  onPageLayoutChange,
  onOverlayChange,
  onGraph3DPicture,
  onOverlayImagesRequest,
  materials = [],
  onMaterialInsert,
  onMaterialSaveRequest,
  onSelectionMaterialSaveRequest,
  onSelectionPdfExport,
  onProblemCommand,
  onBodyBlockCommand,
  onHeadingCommand,
  pendingDeletion,
  onReanchorOverlay,
  overlayCommandRequest,
  overlayImageRequest,
  overlayActionRequest,
  overlayArrangeShortcutLabels,
  onOverlayEditingChange,
  onOverlayCommandHandled,
  onOverlayImageHandled,
  onOverlayActionHandled,
  onOverlayModeStatusChange,
  onOverlaySelectionSummaryChange,
  onOverlayActiveToolChange,
  onRunningRegionEditingChange,
  onCommentAnchorRequest,
  renderSelectionActions,
  onCommentAnchorCandidateChange,
  onCommentThreadSelect,
  suppressSelectionActions = false,
  selectionTools,
  externalDrop,
  presentation = "edit",
  layoutSettledRef,
  pageArrangement = "single",
  problemDisplay,
  problemNumbers: projectedProblemNumbers,
  publishesSessionPresence: publishesSessionPresenceProp,
}: PageCanvasEditorProps) {
  const ownsEditorInput = useOwnsEditorInput();
  const documentWritable = useDocumentWritable();
  const tEditorText = useT("editor");
  const tSettings = useT("settings");
  const isPagedRender = presentation === "paged";
  const publishesSessionPresence = !isPagedRender && publishesSessionPresenceProp !== false;
    countPerformanceEvent("PageCanvasEditor.render");
  const mathFractionSizing = (document.metadata.mathFractionSizing || 'uniform') as "uniform" | "texDefault";
  const mathLineFont = useMathLineFonts(document.content);
  const pageDocument = useMemo(() => ensurePageLayout(document), [document]);
  // 「いまの本文」を読むだけのコールバックが打鍵のたびに作り直されないよう、内容は ref で渡す。
  // ここを deps に入れると、memo 済みの本文ユニット全部に新しい関数が流れて memo が無効になる。
  const pageContentRef = useRef(pageDocument.content);
  useLayoutEffect(() => {
    pageContentRef.current = pageDocument.content;
  }, [pageDocument.content]);
  const getPreviousProblemStyle = useCallback((blockId: string) => findPreviousProblem(pageContentRef.current, blockId), []);
  const layout = pageDocument.pageLayout!;
  const isWhiteboard = isWhiteboardPageLayout(layout);
  const localFonts = getLocalFontBridge();
  const [resources, setResources] = useState(() => localFonts?.resources?.());
  useEffect(() => {
    const reload = () => setResources(localFonts?.resources?.());
    reload();
    return localFonts?.subscribe?.(reload);
  }, [localFonts]);
  const resolveFonts = useMemo<ApplicationFontResolver>(() => {
    if (!resources) return resolveApplicationFonts;
    const available = new Set(resources.map(font => font.hash));
    return async ids => ({ resources: Object.fromEntries(ids.filter(id => available.has(id)).map(id => [id, `sigma-app-font://${id}/`])) });
  }, [resources]);
  const [textRunDocumentId] = useState(() => createId("text_run_document"));
const {
    pageLayoutDraft,
    runningRegionResize,
    runningRegionEditKind,
    runningRegionOverlayEditing,
    setRunningRegionOverlayEditing,
    runningRegionEditPageNumber,
    horizontalMarginEditPageNumber,
    setRunningRegionEditKind,
    setHorizontalMarginEditPageNumber,
    editRunningRegion,
    enableRunningRegion,
    setRunningRegionShownOnPageAt,
    setRunningRegionPageRangeFor,
    setRunningRegionPageContentAt,
    clearRunningRegionPageContentsFor,
    beginPageMarginDrag,
    runningRegionFocusRequest,
    updateRunningRegionBlocks,
    resizeRunningRegionForContent,
    startRunningRegionDrag,
    startPageMarginDrag,
    updateRunningRegionOverlay
  } = usePageCanvasRunningRegions({ documentId: pageDocument.docId, onRunningRegionEditingChange, onSelect, onPageLayoutChange, layout, tEditorText, zoom });

  const visibleLayout = pageLayoutDraft ?? layout;
  // 手書きの層は編集面では線に広げる。書くときは EditorShell が畳み直す (lib/notebook-ink.ts)。
  const overlay = useMemo(() => openInkOverlay(layout.overlay ?? {}, pageDocument.ink), [layout.overlay, pageDocument.ink]);
  const metrics = useMemo(() => getPageMetrics(visibleLayout), [visibleLayout]);
  // 段組のページか。段組でも本文は段幅の自然フローとして置き、配置は変位で与える
  // (1 段組と同じ描画・同じ計測・同じページ割り)。手動改ページは改段になる。
  const isColumnPage = metrics.flow.columnCount > 1;
  const problemNumbers = useMemo(
    () => projectedProblemNumbers ?? getProblemNumberMap(pageDocument.content),
    [pageDocument.content, projectedProblemNumbers],
  );
  // 前回のユニット。打鍵のたびに `buildRenderUnits` は新しい配列を作るので、中身が変わって
  // いないユニットは前回のオブジェクトを使い回す (下流の memo が効くのはこれが前提)。
  const previousUnitsRef = useRef<readonly RenderUnit[]>(EMPTY_RENDER_UNITS);
  // 前回のチャンク境界 (= 各本文ユニットの先頭ブロック id)。これを渡すことで、先頭に 1 行
  // 足しただけで以降のユニット id が全部ずれる (= key が変わって作り直される) のを防ぐ。
  // undo で本文が丸ごと戻ったときは、もう存在しないアンカーが落ちるだけで自然に整う。
  // docId を添えるのは、印刷プレビューのステージが同じインスタンスで別の教材を描くため
  // (テンプレート複製の教材はブロック id が一致しうる → 前の教材の境界が効いてしまう)。
  const previousChunksRef = useRef<DocumentChunkBoundaryState | null>(null);
  const [largePasteHydration, setLargePasteHydration] = useState<{
    deferredBlockIds: ReadonlySet<string>;
    hydratedUnitIds: ReadonlySet<string>;
  } | null>(null);
  const largePasteCaretKeeperActiveRef = useRef(false);
  const units = useMemo(
    /* eslint-disable react-hooks/refs -- 前回の描画結果を引き継ぐための読み取り。書き込みは
       下の layout effect でのみ行う (レンダー中に書くと捨てられたレンダーの結果が残る)。 */
    () => {
      const previousUnits = previousChunksRef.current?.docId === pageDocument.docId ? previousUnitsRef.current : EMPTY_RENDER_UNITS;
      const nextUnits = reconcileRenderUnits(
        previousUnits,
        buildRenderUnits(
          pageDocument.content,
          carryChunkBoundaryState(previousChunksRef.current, pageDocument.docId),
          // フォーカス中のユニットの境界は小チャンク併合で動かさない。跨ぎ選択の IME 合成は
          // compositionstart で他ユニットの担当分だけ先に削除するため、前のチャンクが min を
          // 割った併合が合成中のエディタの key を消し、unmount で IME セッションごと落ちる。
          getFocusedTextRunUnitIds(),
          pageDocument.metadata.headingNumbering,
          problemDisplay,
          // 先頭ブロックの行頭で Enter を押したエディタは、新しいブロックを先頭の手前に持つ。
          // 同じユニットへ入れないと紙面に同じブロックが二つ描かれ、キャレットが飛ぶ。
          getFocusedTextRunLeadingBlockIds(),
          problemNumbers,
        ),
      );
      return nextUnits;
    },
    /* eslint-enable react-hooks/refs */
    [pageDocument.content, pageDocument.docId, pageDocument.metadata.headingNumbering, problemDisplay, problemNumbers],
  );
  const unitManualBreakEdges = useMemo(() => getRenderUnitManualBreakEdges(units), [units]);
  const textRunGroupByUnitId = useMemo(
    () => assignTextRunGroupIds(units, textRunDocumentId),
    [textRunDocumentId, units],
  );
  /**
   * ブロック id -> そのブロックを持つユニットの文書順。断片の複製は自分が何番目のユニットの
   * 続きなのかを知らないので、ここで渡す (順番が無いと上下移動の行き先になれない)。
   */
  const unitOrderByBlockId = useMemo(() => {
    const orders = new Map<string, number>();
    for (const unit of units) {
      const order = textRunGroupByUnitId.get(unit.id)?.order;
      if (order === undefined || !("blocks" in unit)) {
        continue;
      }
      for (const block of unit.blocks) {
        orders.set(block.id, order);
      }
    }
    return orders;
  }, [textRunGroupByUnitId, units]);
  useLayoutEffect(() => {
    previousUnitsRef.current = units;
    previousChunksRef.current = {
      docId: pageDocument.docId,
      state: getChunkBoundaryState(
        units.flatMap((unit) => unit.type === "textFlow" ? [unit.id] : []),
      ),
    };
  }, [pageDocument.docId, units]);
  const hydrateLargePasteUnits = useCallback((unitIds: readonly string[]) => {
    setLargePasteHydration((current) => {
      if (!current) {
        return current;
      }
      const pendingUnitIds = unitIds.filter((unitId) => !current.hydratedUnitIds.has(unitId));
      if (pendingUnitIds.length === 0) {
        return current;
      }
      countPerformanceEvent("PageCanvasEditor.largePaste.unitHydrated");
      return {
        ...current,
        hydratedUnitIds: new Set([...current.hydratedUnitIds, ...pendingUnitIds]),
      };
    });
  }, [setLargePasteHydration]);
  const hydrateLargePasteUnit = useCallback((unitId: string) => {
    hydrateLargePasteUnits([unitId]);
  }, [hydrateLargePasteUnits]);
  const prioritizeLargePasteCaretUnit = useCallback((blockId: string) => {
    const targetIndex = units.findIndex((unit) => (
      unit.type === "textFlow" && unit.blocks.some((block) => block.id === blockId)
    ));
    if (targetIndex < 0) {
      return;
    }
    const priorityUnitIds = units
      .slice(
        Math.max(0, targetIndex - LARGE_PASTE_PRIORITY_UNIT_RADIUS),
        targetIndex + LARGE_PASTE_PRIORITY_UNIT_RADIUS + 1,
      )
      .flatMap((unit) => unit.type === "textFlow" ? [unit.id] : []);
    hydrateLargePasteUnits(priorityUnitIds);
  }, [hydrateLargePasteUnits, units]);
  useEffect(
    () => subscribeCaretKeeperTarget(prioritizeLargePasteCaretUnit),
    [prioritizeLargePasteCaretUnit],
  );
  useLayoutEffect(() => {
    if (largePasteHydration) {
      requestCaretKeeperReanchor();
    }
  }, [largePasteHydration]);
  useEffect(() => {
    if (!largePasteHydration) {
      return;
    }
    const pendingUnitIds = units.flatMap((unit) => (
      unit.type === "textFlow"
      && !largePasteHydration.hydratedUnitIds.has(unit.id)
      && unit.blocks.every((block) => largePasteHydration.deferredBlockIds.has(block.id))
        ? [unit.id]
        : []
    ));
    const frameId = window.requestAnimationFrame(() => {
      if (pendingUnitIds.length === 0) {
        setLargePasteHydration(null);
        countPerformanceEvent("PageCanvasEditor.largePaste.hydrationComplete");
        return;
      }
      for (const unitId of pendingUnitIds.slice(0, LARGE_PASTE_UNITS_PER_FRAME)) {
        hydrateLargePasteUnit(unitId);
      }
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [hydrateLargePasteUnit, largePasteHydration, units]);
  useEffect(() => {
    if (largePasteHydration !== null || !largePasteCaretKeeperActiveRef.current) {
      return;
    }
    finishCaretKeeperWindow();
  }, [largePasteHydration]);
  useEffect(() => () => {
    if (largePasteCaretKeeperActiveRef.current) {
      largePasteCaretKeeperActiveRef.current = false;
      cancelCaretKeeperWindow();
    }
  }, []);
  const inlineContentByTargetId = pageExtension?.inlineContentByTargetId
    ?? EMPTY_INLINE_CONTENT_BY_TARGET_ID;
  const inlineContentTargetIds = useMemo(
    () => new Set(inlineContentByTargetId.keys()),
    [inlineContentByTargetId],
  );
  /**
   * フロー内の拡張ノード (差し込み) の id → 中身。ページの境目で切れた拡張ノードの続きを、同じ中身の
   * 複製として描くために引く。並びと版はページ割りの測り直しの合図にもなる (`extensionMeasureKey`)。
   */
  const { extensionContentByNodeId, extensionMeasureKey } = useMemo(() => {
    const byNodeId = new Map<string, PageCanvasInlineContent>();
    const keys: string[] = [];
    for (const items of inlineContentByTargetId.values()) {
      for (const item of items) {
        const nodeId = getFlowExtensionNodeId(item.key);
        byNodeId.set(nodeId, item);
        keys.push(`${nodeId}\u0000${item.measureRevision ?? ""}`);
      }
    }
    return { extensionContentByNodeId: byNodeId, extensionMeasureKey: keys.join("\u0001") };
  }, [inlineContentByTargetId]);
  const textFlowChangeDecorationState = pageExtension?.textFlowChangeDecorationState;
  // 畳んだブロック (`collapsedIds`) は境界の削除から読む。イベントの時点の値を ref で引く。
  const collapsedBlockIdsRef = useRef(textFlowChangeDecorationState?.collapsedIds);
  useLayoutEffect(() => {
    collapsedBlockIdsRef.current = textFlowChangeDecorationState?.collapsedIds;
  }, [textFlowChangeDecorationState]);
  const overlayShapeClassNames = pageExtension?.overlayShapeClassNames;
  const resolveOverlayPresentation = pageExtension?.resolveOverlayPresentation;
  const featureSelectionExtension = pageExtension?.selection;
  const selectionExtension = useMemo(
    () => mergeSelectionExtensions(selectionTools, featureSelectionExtension),
    [featureSelectionExtension, selectionTools],
  );
  const [overlayEditing, setOverlayEditing] = useState(false);
  const [bodyOverlayModeStatus, setBodyOverlayModeStatus] = useState<OverlayModeStatus | null>(null);
  const [overlayBackgroundLayerElement, setOverlayBackgroundLayerElement] = useState<HTMLDivElement | null>(null);
  const [pageControlsLayerElement, setPageControlsLayerElement] = useState<HTMLDivElement | null>(null);
  const [glass, setGlass] = useState<HTMLDivElement | null>(null);
  const [shortcutOverlayActionRequest, setShortcutOverlayActionRequest] = useState<OverlayActionRequest | null>(null);
  const [selectPointRequest, setSelectPointRequest] = useState<OverlaySelectPointRequest | null>(null);
  const overlayDestructiveSelectionCountRef = useRef(overlaySelection.selectedCount);
  const [whiteboardTextRepaint, setWhiteboardTextRepaint] = useState<{
    revision: number;
    bounds: OverlayBounds;
  } | null>(null);
  const [blockAffordance, setBlockAffordance] = useState<BlockAffordanceHover>(EMPTY_BLOCK_AFFORDANCE_HOVER);
  // ホバー解決はイベント時に「いま表示中のもの」を読む (段間で右の段のつまみを保つ判定)。
  const blockAffordanceRef = useRef<BlockAffordanceHover>(EMPTY_BLOCK_AFFORDANCE_HOVER);
  useLayoutEffect(() => {
    blockAffordanceRef.current = blockAffordance;
  }, [blockAffordance]);
  /**
   * 掴んでいる下端つまみ。描画用の state と、ポインタハンドラが読む ref の 2 本立て。
   *
   * **px は state に持たない**。移動量は `block-space-after-preview` のストアが CSS の
   * custom property 1 本として運び、追従するブロックとつまみが transform で読む。ここに
   * 持つと pointermove ごとに 8000 行の紙面が丸ごと再レンダーされる (それが「ポインタに
   * 追いつかず、まとめて瞬間移動する」の直接の原因だった)。掴んだ瞬間に 1 回だけ決まる
   * 追従集合 (cohort) だけを持つ。
   */
  const [spaceAfterDrag, setSpaceAfterDrag] = useState<{
    target: BlockSpaceAfterTarget;
    /** 殻ごと動かすユニット。中のブロックへの印はストア経由で各編集面が付ける。 */
    followerUnitIds: ReadonlySet<string>;
  } | null>(null);
  const spaceAfterSessionRef = useRef(new SpaceAfterDragSession());
  /** 直近にホバー解決した位置。文書が変わった後につまみを置き直すのに使う。 */
  const lastAffordancePointRef = useRef<{ x: number; y: number } | null>(null);
  const lastAffordanceLayoutRef = useRef({ revision: 0, zoom });
  /** 下余白コミットの再計測予約。通常の本文更新も下の coalesced effect で再計測する。 */
  const spaceAfterHoverRefreshRef = useRef(false);
  // Ids and their measured boxes move together: both are captured when the handle is clicked,
  // so the outline can never point at a block the selection no longer holds.
  const [blockSelection, setBlockSelection] = useState<BlockHandleSelection>(EMPTY_BLOCK_SELECTION);
  const blockSelectionAnchorRef = useRef<string | null>(null);
  const [bodyContextMenu, setBodyContextMenu] = useState<BodyContextMenuState | null>(null);
  const [problemContextMenu, setProblemContextMenu] = useState<ProblemContextMenuState | null>(null);
  const [problemSettingsId, setProblemSettingsId] = useState<string | null>(null);
  const [problemAreaHeightDrafts, setProblemAreaHeightDrafts] = useState<Record<string, number>>({});
  const [columnRuleTarget, setColumnRuleTarget] = useState<{ sectionId: string; blockId: string } | null>(null);
  const [columnRulePage, setColumnRulePage] = useState<number | null>(null);
  const columnRuleSection = columnRuleTarget ? findBlock(pageDocument, columnRuleTarget.sectionId) : null;
  const requestColumnRuleSettings = useCallback((sectionId: string, blockId: string) => {
    setColumnRuleTarget({ sectionId, blockId });
  }, []);
  const closeColumnRuleSettings = () => {
    setColumnRuleTarget(null);
    if (columnRuleTarget) {
      onSelect(columnRuleTarget.blockId);
      scheduleTextBlockFocus(pageContentRef.current, columnRuleTarget.blockId, "end");
    }
  };
  const requestBoxSettings = useCallback((boxId: string) => {
    window.dispatchEvent(new CustomEvent(REQUEST_BOX_SETTINGS_EVENT, {
      detail: { boxId },
    }));
  }, []);
  const requestBoxTitleEdit = useCallback((boxId: string) => {
    window.dispatchEvent(new CustomEvent(REQUEST_BOX_SETTINGS_EVENT, {
      detail: { boxId, focusTitle: true },
    }));
  }, []);
  const unwrapBoxFromContextMenu = useStableCallback((boxId: string) => {
    if (!onUnwrapBox?.(boxId)) return;
    blockSelectionAnchorRef.current = null;
    setBlockSelection(EMPTY_BLOCK_SELECTION);
  });
  const deleteBoxFromContextMenu = useCallback((boxId: string) => {
    onDelete(boxId);
    onSelect(null);
  }, [onDelete, onSelect]);
  const problemAreaResizeRef = useRef<ProblemAreaResizeState | null>(null);
  const problemAreaHeightDraftsRef = useRef<Record<string, number>>({});
  const pageDoubleTapRef = useRef<PageDoubleTapCandidate | null>(null);
  const selectPointRequestIdRef = useRef(0);
  const lastPagePointerPointRef = useRef<OverlayPoint | null>(null);
  const hasOverlayRequest = !!overlayCommandRequest || !!overlayImageRequest || !!overlayActionRequest;
  // 図形の編集面は、届いた依頼を受け取ると依頼を消す。図形モードに入るのは、依頼が届いたのと同じ描画で決める。
  // 後から (前はタイマーで) 入れると、その間に紙面を押されたとき、編集面が依頼を消したところで図形モードごと
  // 閉じ、選んだばかりの道具が消えていた。
  if (hasOverlayRequest && runningRegionEditKind && !runningRegionOverlayEditing) setRunningRegionOverlayEditing(true);
  if (hasOverlayRequest && !runningRegionEditKind && !overlayEditing) setOverlayEditing(true);
  // ホワイトボードには本文面がない。preview から editor へ押下を引き継ぐのではなく、
  // 常設の編集面が図形と空白の pointer interaction を直接所有する。
  const pageOverlayEditing = isWhiteboard || overlayEditing;
  const activeRunningRegionOverlayEditing = runningRegionOverlayEditing && !!runningRegionEditKind;
  const isOverlayEditing = pageOverlayEditing || activeRunningRegionOverlayEditing;
  const [graph3DPictureRequests] = useState<Graph3DPictureRequests>(() => new Map());
  const [canvasWasOpened, setCanvasWasOpened] = useState(false);
  if (isOverlayEditing && !canvasWasOpened) setCanvasWasOpened(true);
  // The figure layers no canvas has open: an open one takes the pictures of its figures itself.
  const closedOverlaySnapshots = [
    pageOverlayEditing ? undefined : layout.overlay?.overlaySnapshot,
    ...(["header", "footer"] as const).map((kind) => (
      activeRunningRegionOverlayEditing && runningRegionEditKind === kind ? undefined : layout[kind]?.overlay?.overlaySnapshot
    )),
  ];
  const graph3DPictureFinisher = onGraph3DPicture && canvasWasOpened && (
    <Graph3DPictureFinisher requests={graph3DPictureRequests} snapshots={closedOverlaySnapshots} onStore={onGraph3DPicture} />
  );
  const handleBodyOverlayModeStatusChange = useCallback((status: OverlayModeStatus) => {
    setBodyOverlayModeStatus(status);
    onOverlayModeStatusChange?.(status);
  }, [onOverlayModeStatusChange]);
  useEffect(() => {
    overlayDestructiveSelectionCountRef.current = overlaySelection.selectedCount;
  }, [overlaySelection.selectedCount]);
  const handleOverlaySelectedCountChange = useCallback((count: number) => {
    overlayDestructiveSelectionCountRef.current = count;
  }, []);
  const handleOverlaySelectionSummaryChange = useCallback((summary: OverlaySelectionSummary) => {
    overlayDestructiveSelectionCountRef.current = summary.selectedCount;
    onOverlaySelectionSummaryChange?.(summary);
  }, [onOverlaySelectionSummaryChange]);
  const displayedCommentThreads = useMemo(
    () => showComments ? visibleCommentThreads(commentThreads, { activeThreadId: activeCommentThreadId }) : [],
    [activeCommentThreadId, commentThreads, showComments],
  );
  const contextMenuProblem = problemContextMenu
    ? findBlock(pageDocument, problemContextMenu.problemId)
    : null;
  const contextMenuProblemNode = contextMenuProblem?.type === "problem" ? contextMenuProblem : null;
  const problemSettingsBlock = problemSettingsId
    ? findBlock(pageDocument, problemSettingsId)
    : null;
  const problemSettingsProblem = problemSettingsBlock?.type === "problem" ? problemSettingsBlock : null;
  // 表示で隠している領域は「追加」に出さない (足しても紙面に出ず、何も起きなかったように見える)。
  const contextMenuHiddenAreas = contextMenuProblemNode
    ? getHiddenOptionalProblemAreas(contextMenuProblemNode)
      .filter((area) => !problemDisplay || displaysProblemArea(problemDisplay, contextMenuProblemNode.id, area))
    : [];
  const contextMenuBlock = bodyContextMenu ? findBlock(pageDocument, bodyContextMenu.blockId) : null;
  const activeBodyContextMenu = bodyContextMenu && contextMenuBlock && isBodyContextMenuBlock(contextMenuBlock)
    ? bodyContextMenu
    : null;
  const contextMenuLayoutSection = activeBodyContextMenu
    ? findContainingLayoutSection(pageDocument, activeBodyContextMenu.blockId)
    : null;
  const contextMenuBox = activeBodyContextMenu
    ? findContainingBoxBlock(pageDocument, activeBodyContextMenu.blockId)
    : null;
  const contextMenuLayoutSectionBox = contextMenuLayoutSection
    ? findContainingBoxBlock(pageDocument, contextMenuLayoutSection.id)
    : null;
  const contextMenuBoxLayoutSection =
    contextMenuBox && contextMenuLayoutSectionBox?.id === contextMenuBox.id
      ? contextMenuLayoutSection
      : null;
  const effectiveContextMenuLayoutSection = contextMenuBox
    ? contextMenuBoxLayoutSection
    : contextMenuLayoutSection;
  const canWrapContextMenuBlockInColumns =
    !!activeBodyContextMenu &&
    !!onWrapBlockInColumns &&
    !effectiveContextMenuLayoutSection &&
    !!contextMenuBlock &&
    isColumnWrapTargetBlock(contextMenuBlock) &&
    resolveColumnCommandState(pageDocument, activeBodyContextMenu.blockId).enabled &&
    activeBodyContextMenu.selectionBlockIds.every((blockId) => {
      const block = findBlock(pageDocument, blockId);
      return !!block && isColumnWrapTargetBlock(block)
        && resolveColumnCommandState(pageDocument, blockId).enabled;
    });
  const canEditContextMenuColumns = !!activeBodyContextMenu && !!effectiveContextMenuLayoutSection
    && resolveColumnCommandState(pageDocument, activeBodyContextMenu.blockId).enabled;
  const canInsertContextMenuBreak = !!activeBodyContextMenu
    && canInsertManualBreakAtBlock(pageDocument, activeBodyContextMenu.blockId)
    && canInsertManualPageBreakAfterBlock(pageDocument.content, activeBodyContextMenu.blockId);
  const contextMenuBreaksToColumn = resolveContextMenuBreaksToColumn(isColumnPage, contextMenuLayoutSection);
  const problemContextMenuLayoutSection = problemContextMenu?.breakBlockId
    ? findContainingLayoutSection(pageDocument, problemContextMenu.breakBlockId)
    : null;
  const problemContextMenuBox = problemContextMenu?.breakBlockId
    ? findContainingBoxBlock(pageDocument, problemContextMenu.breakBlockId)
    : null;
  const problemContextMenuLayoutSectionBox = problemContextMenuLayoutSection
    ? findContainingBoxBlock(pageDocument, problemContextMenuLayoutSection.id)
    : null;
  const problemContextMenuBoxLayoutSection =
    problemContextMenuBox && problemContextMenuLayoutSectionBox?.id === problemContextMenuBox.id
      ? problemContextMenuLayoutSection
      : null;
  const effectiveProblemContextMenuLayoutSection = problemContextMenuBox
    ? problemContextMenuBoxLayoutSection
    : problemContextMenuLayoutSection;
  const canInsertProblemContextMenuBreak = !!problemContextMenu?.breakBlockId
    && canInsertManualBreakAtBlock(pageDocument, problemContextMenu.breakBlockId)
    && canInsertManualPageBreakAfterBlock(pageDocument.content, problemContextMenu.breakBlockId);
  const problemContextMenuBreaksToColumn = resolveContextMenuBreaksToColumn(isColumnPage, problemContextMenuLayoutSection);
  const problemContextMenuBlock = problemContextMenu?.breakBlockId
    ? findBlock(pageDocument, problemContextMenu.breakBlockId)
    : null;
  const canWrapProblemContextMenuBlockInColumns =
    !!problemContextMenu?.breakBlockId &&
    problemContextMenu.area !== "prompt" &&
    !!onWrapBlockInColumns &&
    !effectiveProblemContextMenuLayoutSection &&
    !!problemContextMenuBlock &&
    isColumnWrapTargetBlock(problemContextMenuBlock) &&
    resolveColumnCommandState(pageDocument, problemContextMenu.breakBlockId).enabled &&
    problemContextMenu.selectionBlockIds.every((blockId) => {
      const block = findBlock(pageDocument, blockId);
      return !!block && isColumnWrapTargetBlock(block)
        && resolveColumnCommandState(pageDocument, blockId).enabled;
    });
  const canEditProblemContextMenuColumns =
    problemContextMenu?.area !== "prompt" &&
    !!problemContextMenu?.breakBlockId &&
    !!effectiveProblemContextMenuLayoutSection
    && resolveColumnCommandState(pageDocument, problemContextMenu.breakBlockId).enabled;

  const pageWidthPx = metrics.page.widthPx;
  const pageHeightPx = metrics.page.heightPx;
  // ページの並び。ホワイトボードと印刷・PDF の面は常に 1 列 (1 列ではすべての変換が恒等写像)。
  const arrangementMode: PageArrangementMode = pageArrangement === "spread" && !isWhiteboard && !isPagedRender
    ? "spread"
    : "single";
  const arrangement = useMemo(() => createPageArrangement({
    mode: arrangementMode,
    pageWidth: pageWidthPx,
    pageHeight: pageHeightPx,
    pageGap: PAGE_GAP_PX,
  }), [arrangementMode, pageHeightPx, pageWidthPx]);
  const contentWidthPx = metrics.content.widthPx;
  const contentHeightPx = metrics.content.heightPx;
  const bodyVerticalSnapGuides = useMemo(() => getBodyVerticalSnapGuides(metrics), [metrics]);

  // --- Pagination: measure the continuous flow and place page-break gaps. ---
  const flowRef = useRef<HTMLDivElement | null>(null);
  const [flowElement, setFlowElement] = useState<HTMLDivElement | null>(null);
  const setFlowRef = useCallback((node: HTMLDivElement | null) => {
    flowRef.current = node;
    setFlowElement((current) => current === node ? current : node);
  }, []);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const selectionBoundaryRef = useRef({ documentId: pageDocument.docId, historyRevision });
  useLayoutEffect(() => {
    const previous = selectionBoundaryRef.current;
    if (previous.documentId !== pageDocument.docId || previous.historyRevision !== historyRevision) {
      // The entire set of text surfaces can be replaced by a restore. Observe the
      // revision here too, where the owner survives those surface replacements.
      clearTextRunSpanForCanvas(canvasRef.current);
      clearBoxFragmentSelectionForCanvas(canvasRef.current);
    }
    selectionBoundaryRef.current = { documentId: pageDocument.docId, historyRevision };
  }, [historyRevision, pageDocument.docId]);
  // Feature layers need the current element reactively; handlers and
  // measurement code continue to use the imperative ref.
  const [canvasElement, setCanvasElement] = useState<HTMLDivElement | null>(null);
  const setCanvasRef = useCallback((node: HTMLDivElement | null) => {
    canvasRef.current = node;
    setCanvasElement((current) => current === node ? current : node);
  }, []);
  const session = useDocumentSession();
  const readingProblems = readingNote && !isPagedRender && !session && !isColumnPage && !isWhiteboard
    && !inlineContentByTargetId.size && !textFlowChangeDecorationState && !displayedCommentThreads.length;
  const { start: windowStart, end: windowEnd, pending: windowed, preparing, mounting } = useOpeningWindow(pageDocument.docId, units,
    readingProblems || (progressiveOpen && !session && !isPagedRender && !isWhiteboard && !isColumnPage && !isOverlayEditing
      && !pendingDeletion && !largePasteHydration && !runningRegionEditKind
      && !inlineContentByTargetId.size && !problemDisplay && !shortcutsSuppressed
      && arrangement.columns === 1 && !overlay.overlaySnapshot?.shapes.some(shape => shape.anchor?.type !== "block")),
    flowRef, readingProblems);
  // The tablet keeps every line on the paper, including its real layout and anchors.
  const loadingBody = windowed && !readingProblems;
  const stackRef = useRef<HTMLDivElement | null>(null);
  const [stackElement, setStackElement] = useState<HTMLDivElement | null>(null);
  const extensionPortalRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    pageExtension?.portal?.onReady?.(extensionPortalRef.current);
    return () => pageExtension?.portal?.onReady?.(null);
  }, [pageExtension?.portal]);

  // The stack is painted through a transform so that zoom cannot change the layout, and
  // a transform leaves no footprint — the scroll area would be the unscaled size. These
  // publish the stack's own (untransformed) size so `.page-mode` can reserve the scaled
  // space. `offsetWidth`/`offsetHeight` are unaffected by the transform, which is exactly
  // why this needs no knowledge of the stack's padding.
  const setStackRef = useCallback((node: HTMLDivElement | null) => {
    stackRef.current = node;
    setStackElement((current) => current === node ? current : node);
  }, []);

  useEffect(() => {
    const stack = stackElement;
    const mode = stack?.parentElement;
    if (!stack || !mode || typeof ResizeObserver === "undefined") {
      return;
    }
    const publish = () => {
      const height = `${stack.offsetHeight}px`;
      if (mode.style.getPropertyValue("--page-stack-natural-height") !== height) {
        mode.style.setProperty("--page-stack-natural-height", height);
      }
    };
    publish();
    // The padding alone can change as well: that of a note goes with the zoom (`tablet.css`).
    const observer = new ResizeObserver(publish);
    observer.observe(stack, { box: "border-box" });
    return () => observer.disconnect();
  }, [stackElement]);
  const {
    opening,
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
  } = usePageCanvasMeasurement({
    content: { windowed: loadingBody, preparing, pageDocument, units, historyRevision, overlay, overlaySource: document.pageLayout?.overlay, pendingDeletion, onReanchorOverlay, extensionMeasureKey, preservedShapeIds: editorExtensions?.overlayEditPolicy?.preservedShapeIds, lockedShapeIds: editorExtensions?.overlayEditPolicy?.lockedShapeIds, layoutFiltered: loadingBody || (problemDisplay !== undefined && isProblemDisplayFiltered(problemDisplay)) },
    geometry: { metrics, zoom, fontSize, isWhiteboard, isPagedRender, arrangement },
    surface: { flowRef, canvasRef, flowElement },
    spaceAfter: { spaceAfterSessionRef, setSpaceAfterDrag, setBlockAffordance },
  });
  useImperativeHandle(layoutSettledRef, () => isLayoutSettled, [isLayoutSettled]);

  const {
    blockRects,
    boxLayoutSectionSideNoteLayouts,
    boxBlockFragmentLayouts,
    boxFragmentSourceLayouts,
    frameFragmentLayouts,
    sectionPages,
    pageCount,
    problemAreaColumnLayouts,
    totalHeight,
    columnRulePieces,
    unitDisplacements,
    modelUnitDisplacements,
    nodeDisplacements,
    visualEnds,
    sideNoteLabelYs,
    markerDisplacements,
  } = layoutViewState;
  // 図形の選択ポップオーバーの描いた幅 (中身で変わる)。紙面に浮かべる部品が避ける矩形に使う。
  const { overlaySelectionKey, selectionActionPopover, selectionControlsRects, onOverlayCardBoundsChange } = usePageCanvasSelectionActions({ overlaySelection, suppressSelectionActions, pageOverlayEditing, selectionExtension, selectedId, document, bodyOverlayModeStatus, overlayCommentAnchor, canvasRef, zoom, isWhiteboard, whiteboardPanX, whiteboardPanY, onCommentAnchorCandidateChange, isOverlayEditing, onCommentAnchorRequest, renderSelectionActions, selectedInlineMath, totalHeight, layoutRevision: layoutViewState.revision, blockHandleSelected: selectedId !== null && blockSelection.ids.includes(selectedId) });
  const showSelectionCard = !overlaySelection.shapeContextMenuOpen && !activeBodyContextMenu && !problemContextMenu;
  const selectionMenuExtras = selectionActionPopover && (
    <SelectionMenuExtras popover={selectionActionPopover} overlay={pageOverlayEditing}
      onCommentAnchorRequest={onCommentAnchorRequest} renderSelectionActions={renderSelectionActions} />
  );
  useLayoutEffect(() => {
    requestCaretKeeperReanchor();
  }, [layoutViewState]);
  // ページ総数の真値はここ (layoutViewState) にしかない。Word風のステータスバーが
  // 「ページ N / M」を出すので上へ通知する。数値なので、値が変わったときだけ発火する
  // (毎レイアウトで呼ばない)。
  const ownPages = useMemo(() => ownPageCount(layoutViewState), [layoutViewState]);
  useEffect(() => {
    onPageCountChange?.(ownPages, pageCount);
  }, [onPageCountChange, ownPages, pageCount]);
  useLayoutEffect(() => {
    onMeasuredBlockRectsChange?.(loadingBody ? new Map() : blockRects);
  }, [blockRects, loadingBody, onMeasuredBlockRectsChange]);
  // 問題そのものを対象にした差し込みは、問題ごとに 1 つのユニットの後ろにだけ描く。
  const problemAfterContentUnitIds = useMemo(() => getProblemAfterContentUnitIds(units), [units]);
  // 拡張ノードが読むページ割りの答え。編集面は自分のブロックの分だけを props で受けるので、
  // この値が変わって描き直されるのは拡張ノードだけ。
  const flowExtensionLayout = useMemo(
    () => ({ nodeDisplacements, fragmentSources: boxFragmentSourceLayouts }),
    [boxFragmentSourceLayouts, nodeDisplacements],
  );
  const boxBlocksById = useMemo(() => collectBoxBlocksById(pageDocument.content), [pageDocument.content]);
  // Top-level text blocks (paragraphs, headings, lists) can also be split into
  // clipped fragments when they are taller than a page/column, so their
  // continuation previews need to resolve the source block too.
  const topLevelTextBlocksById = useMemo(() => {
    const map = new Map<string, TextFlowBlock>();
    for (const block of pageDocument.content) {
      if (isTextFlowBlock(block)) {
        map.set(block.id, block);
      }
    }
    return map;
  }, [pageDocument.content]);
  const problemAreaFlowBlocksById = useMemo(() => {
    const map = new Map<string, {
      block: TextFlowBlock;
      problemId: string;
      area: ProblemAreaKind;
    }>();
    for (const unit of units) {
      if (unit.type !== "problemArea") {
        continue;
      }
      for (const block of unit.blocks) {
        map.set(block.id, {
          block,
          problemId: unit.problem.id,
          area: unit.area,
        });
      }
    }
    return map;
  }, [units]);
  const unitTextFlowBlocksById = useMemo(() => {
    const map = new Map<string, TextFlowBlock>();
    for (const unit of units) {
      if (!("blocks" in unit)) {
        continue;
      }
      for (const block of unit.blocks) {
        map.set(block.id, block);
      }
    }
    return map;
  }, [units]);
  const fragmentTypesetting = useMemo(() => buildFragmentTypesetting(units, inlineContentByTargetId), [inlineContentByTargetId, units]);
  /** ブロック id -> 同じ編集面に並ぶブロック。続きの複製が、前後のブロックから続くコメントの範囲を読む。 */
  const unitBlocksByBlockId = useMemo(() => new Map(units.flatMap((unit) => (
    "blocks" in unit ? unit.blocks.map((block) => [block.id, unit.blocks as TextFlowBlock[]] as const) : []
  ))), [units]);
  const editorBoxBlockFragments = useMemo(() => {
    const fragments = Object.values(boxBlockFragmentLayouts).flat();
    if (!loadingBody) return fragments;
    // Continuations are editing surfaces too. They do not participate in measurement.
    const mounted = new Set<string>();
    for (const unit of units.slice(windowStart, windowEnd)) {
      if ("blocks" in unit) for (const block of unit.blocks) mounted.add(block.id);
    }
    return fragments.filter(fragment => mounted.has(fragment.blockId));
  }, [boxBlockFragmentLayouts, loadingBody, units, windowEnd, windowStart]);
  /**
   * 箱の続きプレビューにキャレットを戻すためのブックマーク。
   *
   * **記録は常に ref へ**。プレビューが 1 つも無いときに state を動かすと、誰も読まない値の
   * ために打鍵のたびに紙面全体が再描画される。一方で「箱があふれた最初の打鍵」こそこの機構が
   * 効いてほしい瞬間なので、プレビューが 0→1 になった時点で ref の値を state へ持ち上げる。
   */
  // ページ割りが決めた断片の並びをルーターへ渡す。キャレットの宛先はこの表だけで決まる。
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const unpublish = canvas ? publishLayoutSnapshot(canvas, layoutViewState) : undefined;
    if (ownsEditorInput()) setFragmentTables(layoutViewState.boxFragmentSourceLayouts, layoutViewState.boxBlockFragmentLayouts);
    return unpublish;
  }, [layoutViewState, ownsEditorInput, shortcutsSuppressed]);
  /**
   * 今この瞬間、断片へ分割されて描かれているブロックの id。
   *
   * 分割されたブロックの見た目 (正本のクリップ・続きの位置と高さ・その下の本文の位置) は
   * **ページ割りの答えそのもの**なので、内容の変化だけを先に描くと「新しい内容 × 古い
   * ページ割り」というどちらでもない状態がそのまま 1〜2 フレーム描かれる。打鍵経路が
   * この集合に触るときだけ、描く前にページ割りを取り直す (`paginateBeforePaintRef`)。
   */
  const fragmentedBlockIdsRef = useRef<ReadonlySet<string>>(new Set());
  useLayoutEffect(() => {
    fragmentedBlockIdsRef.current = new Set(Object.keys(boxFragmentSourceLayouts));
  }, [boxFragmentSourceLayouts]);
  /**
   * この編集が「ページを跨ぎうるブロック」に触るか。
   *
   * - 既に分割されているブロックを含むユニットの編集: どこを打っても分割位置が動く。
   * - 箱の中の編集: まだ分割されていなくても、この打鍵が分割の始まりになりうる。
   *
   * 箱の外の普通の段落はここに入らない (伸びた分だけ下へ動いて終わり、往復が無い)。
   */
  const editTouchesPageSplitBlock = useCallback((
    previousIds: readonly string[],
    nextBlocks: readonly TextFlowBlock[],
    activeBlockId?: string | null,
  ) => {
    const fragmented = fragmentedBlockIdsRef.current;
    if (previousIds.some((id) => fragmented.has(id))) {
      return true;
    }
    if (!activeBlockId) {
      return false;
    }
    return nextBlocks.some((block) => (
      block.type === "boxBlock"
      && (block.id === activeBlockId || bodyTextFlowBlockContainsId(block, activeBlockId))
    ));
  }, []);
const { visiblePageRange } = usePageCanvasViewport({ isPagedRender, pageCount, canvasRef, zoom, pageHeightPx, pagesPerRow: arrangement.columns });

const { candidateCommentTop, pendingCommentTop, commentThreadPositions } = usePageCanvasCommentGeometry({ commentPanel, totalHeight, zoom, showComments, canvasRef });

  const onOverlayEditingChangeRef = useRef(onOverlayEditingChange);

  useEffect(() => {
    onOverlayEditingChangeRef.current = onOverlayEditingChange;
  }, [onOverlayEditingChange]);

  useEffect(() => {
    onOverlayEditingChangeRef.current?.(isOverlayEditing);
  }, [isOverlayEditing]);

  const pageStyle = {
    "--page-width": `${pageWidthPx}px`,
    "--page-height": `${pageHeightPx}px`,
    "--page-gap": `${PAGE_GAP_PX}px`,
    "--page-margin-top": `${metrics.margins.topPx}px`,
    "--page-margin-right": `${metrics.margins.rightPx}px`,
    "--page-margin-bottom": `${metrics.margins.bottomPx}px`,
    "--page-margin-left": `${metrics.margins.leftPx}px`,
    "--page-column-count": String(metrics.flow.columnCount),
    "--page-column-gap": `${metrics.flow.columnGapPx}px`,
    "--page-column-width": `${metrics.flow.columnWidthPx}px`,
    "--editor-font-size": `${fontSize}pt`,
    "--editor-zoom": String(isWhiteboard ? 1 : zoom / 100),
    // 2 ページ並びの紙面の幅 (コメント欄など、紙面の右に置くものの基準)。1 列では `--page-width` のまま。
    ...(arrangement.columns > 1 ? { "--page-canvas-width": `${displayCanvasSize(arrangement, 1).width}px` } : {}),
  } as CSSProperties;
  const visiblePageIndexes = useMemo(() => getVisiblePageIndexes(
    visiblePageRange,
    pageCount,
    [
      runningRegionEditKind ? runningRegionEditPageNumber : null,
      horizontalMarginEditPageNumber,
    ].filter((pageNumber): pageNumber is number => typeof pageNumber === "number"),
  ), [horizontalMarginEditPageNumber, pageCount, runningRegionEditKind, runningRegionEditPageNumber, visiblePageRange]);
  // Carried across renders (stable, not a ref so it is safe to read in useMemo).
  // Lets the overlay view reuse unchanged shape object identities so memoized
  // shape views (and their katex / graph rendering) don't re-run when typing
  // doesn't move a figure.
  const [overlayIdentityCache] = useState<OverlayIdentityCache>(() => new Map());
  const reserveSpaceGaps = useMemo(
    () => calculateReserveSpaceGaps(
      overlay.overlaySnapshot ? normalizeOverlaySnapshot(overlay.overlaySnapshot).shapes : [],
    ),
    [overlay.overlaySnapshot],
  );
  // ホワイトボードにページは無い。図形の層は 1 枚の面 (20000px) として扱う。
  const overlayPageHeightPx = isWhiteboard ? 20000 : pageHeightPx;
  // Before the first measurement every unresolved block anchor falls on page one.
  const showAnchoredShapes = !loadingBody || layoutViewState.input?.documentId === pageDocument.docId;
  const drawingOverlay=useInkLayout(canvasRef,overlay,pageDocument,layoutViewState.revision);
  const overlayView = useMemo(
    () => measurePerformance("PageCanvasEditor.createResolvedOverlayView", () => createResolvedOverlayView(
      drawingOverlay,
      isWhiteboard ? new Map() : blockRects,
      {
        canvasHeight: isWhiteboard ? 20000 : totalHeight,
        canvasWidth: isWhiteboard ? 20000 : pageWidthPx,
        pageGapPx: isWhiteboard ? 0 : PAGE_GAP_PX,
        pageHeightPx: overlayPageHeightPx,
        revision: layoutViewState.revision,
        reserveSpaceGaps,
      },
      overlayIdentityCache,
    )),
    [blockRects, isWhiteboard, layoutViewState.revision, drawingOverlay, overlayIdentityCache, overlayPageHeightPx, pageWidthPx, reserveSpaceGaps, totalHeight],
  );
  usePublishPageView(canvasRef, overlayView);
  const inkAfterPaper = useInkAfterPaper(overlayView, !isPagedRender && !isWhiteboard, canvasRef, pageHeightPx, arrangement.columns, zoom);
  const overlayPresentation = useMemo(
    () => resolveOverlayPresentation?.({
      overlayShapes: overlay.overlaySnapshot?.shapes ?? [],
      overlayAssets: overlay.overlaySnapshot?.assets ?? {},
      blockRects,
      blockGaps: reserveSpaceGaps,
      contentWidthPx: metrics.content.widthPx,
      pageWidthPx,
      pageHeightPx: overlayPageHeightPx,
      selectionControlsRects,
      pageArrangement: arrangement.columns > 1 ? arrangement : null,
    }),
    [arrangement, blockRects, metrics.content.widthPx, overlay.overlaySnapshot?.assets, overlay.overlaySnapshot?.shapes, overlayPageHeightPx, pageWidthPx, reserveSpaceGaps, resolveOverlayPresentation, selectionControlsRects],
  );
  const pinnedOverlayShapeIds = overlaySelection.selectedShapeIds;
  const visibleBodyHitShapes = useMemo(
    () => [
      ...getVisibleOverlayShapes(overlayView, "background", visiblePageRange, pinnedOverlayShapeIds),
      ...getVisibleOverlayShapes(overlayView, "foreground", visiblePageRange, pinnedOverlayShapeIds),
    ].reverse(),
    // `overlaySelectionKey` intentionally collapses the selection array to primitive deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [overlaySelectionKey, overlayView, visiblePageRange],
  );
  // Same reason: the pointer handler needs the selected ids, but taking the array itself as a
  // dependency would hand it a new identity on every render.
  const routableOverlayShapeIds = useMemo(
    () => pinnedOverlayShapeIds,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [overlaySelectionKey],
  );

  const nextSelectPointRequestId = useCallback(() => {
    selectPointRequestIdRef.current += 1;
    return Date.now() * 1000 + selectPointRequestIdRef.current;
  }, []);

  const requestShortcutOverlayAction = useCallback((request: OverlayActionRequestInput) => {
    setShortcutOverlayActionRequest({
      id: nextSelectPointRequestId(),
      ...request,
    } as OverlayActionRequest);
  }, [nextSelectPointRequestId]);

  useEffect(() => {
    const handleShortcutKeyDown = (event: KeyboardEvent) => {
      if (!ownsEditorInput()) return;
      if (!isInsertTextShapeAtCursorShortcut(event) || runningRegionEditKind || shortcutsSuppressed) {
        return;
      }

      const point = lastPagePointerPointRef.current;
      if (!point) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      setOverlayEditing(true);
      requestShortcutOverlayAction({ type: "insertTextAtPoint", point });
    };

    window.addEventListener("keydown", handleShortcutKeyDown, true);
    return () => window.removeEventListener("keydown", handleShortcutKeyDown, true);
  }, [ownsEditorInput, requestShortcutOverlayAction, runningRegionEditKind, shortcutsSuppressed]);

  // 座標変換はポインタイベントの中でしか呼ばれない。ページ数や寸法を deps に入れると
  // ページ割りのたびに識別子が変わり、これに依存する `handleMaterialInsert` 経由で
  // memo 済みの本文ユニットが全部描き直される。値は ref から「その瞬間の最新」を読む。
  const pageGeometryRef = useRef({ metrics, pageCount, pageHeightPx });
  useLayoutEffect(() => {
    pageGeometryRef.current = { metrics, pageCount, pageHeightPx };
  }, [metrics, pageCount, pageHeightPx]);
  const whiteboardGeometryRef = useRef({ isWhiteboard, whiteboardPanX, whiteboardPanY, zoom });
  useLayoutEffect(() => {
    whiteboardGeometryRef.current = { isWhiteboard, whiteboardPanX, whiteboardPanY, zoom };
  }, [isWhiteboard, whiteboardPanX, whiteboardPanY, zoom]);
  const getOverlayPointFromClient = useCallback((clientX: number, clientY: number): OverlayPoint | null => {
    const whiteboardGeometry = whiteboardGeometryRef.current;
    if (whiteboardGeometry.isWhiteboard) {
      const bounds = canvasRef.current?.getBoundingClientRect();
      if (!bounds) {
        return null;
      }
      return getWhiteboardPointerPoint({
        canvasRect: bounds,
        clientX,
        clientY,
        panX: whiteboardGeometry.whiteboardPanX,
        panY: whiteboardGeometry.whiteboardPanY,
        zoom: whiteboardGeometry.zoom,
      });
    }
    return getClientOverlayPointOnPage({
      canvas: canvasRef.current,
      clientX,
      clientY,
      metrics: pageGeometryRef.current.metrics,
      pageCount: pageGeometryRef.current.pageCount,
      pageHeightPx: pageGeometryRef.current.pageHeightPx,
    });
  }, []);

  /** 写真のボタンのように、場所を指定せずに入れる画像の置き場所。 */
  const getImagePlace = useStableCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    return isWhiteboard
      ? boardImagePlace(canvas, getOverlayPointFromClient)
      : pageImagePlace(canvas, arrangement, metrics, pageCount);
  });

  const getOverflowOverlayPointFromClient = useCallback((clientX: number, clientY: number): OverlayPoint | null => (
    getClientOverlayPointOnCanvas({
      canvas: canvasRef.current,
      clientX,
      clientY,
      metrics: pageGeometryRef.current.metrics,
    })
  ), []);

  const handleMaterialInsert = useCallback((request: TextFlowMaterialInsertRequest) => {
    const origin = getOverlayPointFromClient(request.screenPoint.x, request.screenPoint.y);
    if (!origin) {
      return;
    }
    onMaterialInsert?.({
      ...request,
      origin,
    });
  }, [getOverlayPointFromClient, onMaterialInsert]);

  // Hovering a block reveals a handle in the left margin (click to select the whole block,
  // Delete to remove it) and, near a block edge, the line that inserts a paragraph there.
  // Both live in a pointer-events:none layer, so only the two small controls take clicks.
  const blockAffordancesEnabled = !isPagedRender && !isOverlayEditing && !runningRegionEditKind;

  /**
   * 掴む単位の索引 (箱の中の段落・リストの項目まで)。打鍵のたびに引き直すが O(ブロック数) で、
   * 描画の外 (ホバー・ドラッグ) からしか読まない。
   */
  const dragIndex = useMemo<DragIndex>(() => ({
    units: indexDragUnits(pageDocument.content),
    anchors: indexDragAnchors(pageDocument.content),
  }), [pageDocument.content]);
  // ドラッグはイベント時に最新を読む。render 中に ref を書かず、commit 後に同期する。
  const dragIndexRef = useRef(dragIndex);
  const pageDocumentRef = useRef(pageDocument);
  const blockSelectionIdsRef = useRef<readonly string[]>([]);
  useLayoutEffect(() => {
    dragIndexRef.current = dragIndex;
    pageDocumentRef.current = pageDocument;
  }, [dragIndex, pageDocument]);
  const ghostLayerRef = useRef<HTMLDivElement | null>(null);

  const columnProbeClientX = useCallback((clientX: number): number => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return clientX;
    }
    const canvasRect = canvas.getBoundingClientRect();
    const scale = canvasLayoutScale(canvas);
    // ドラッグ中のポインタの y はページを決めない (ページの間にも居る) ので、x の列だけで決める。
    const pointerShift = pageShiftAtCanvasPoint(canvas, { x: (clientX - canvasRect.left) / scale, y: 0 });
    const probeColumnLeftPx = blockHitProbeColumnLeftPx(
      {
        contentLeftPx: metrics.margins.leftPx,
        columnCount: metrics.flow.columnCount,
        columnWidthPx: metrics.flow.columnWidthPx,
        columnGapPx: metrics.flow.columnGapPx,
      },
      (clientX - canvasRect.left) / scale - pointerShift.x,
    ) + pointerShift.x;
    return canvasRect.left + (probeColumnLeftPx + BLOCK_HIT_PROBE_INSET_PX) * scale;
  }, [metrics]);

  const blockDrag = useBlockDrag({
    getCanvas: () => canvasRef.current,
    getGhostLayer: () => ghostLayerRef.current,
    getDocument: () => pageDocumentRef.current,
    getIndex: () => dragIndexRef.current,
    getSelectedUnitIds: () => blockSelectionIdsRef.current,
    getColumnProbeClientX: columnProbeClientX,
    onCommit: (request) => {
      onMoveBlocks?.(request);
      setBlockSelection(EMPTY_BLOCK_SELECTION);
      setBlockAffordance(EMPTY_BLOCK_AFFORDANCE_HOVER);
      setBodyContextMenu(null);
      setProblemContextMenu(null);
    },
  });

  const resolveBlockAffordanceAtPoint = useCallback((clientX: number, clientY: number): BlockAffordanceHover => {
    const canvas = canvasRef.current;
    if (!canvas || pointHitsLayoutColumnResizeHandle(canvas, clientX, clientY)) {
      return EMPTY_BLOCK_AFFORDANCE_HOVER;
    }
    return resolveBlockAffordanceHover(
      hitTestTopLevelBlock(
        canvas,
        pageDocumentRef.current,
        dragIndexRef.current,
        clientX,
        clientY,
        metrics,
      ),
      toCanvasPoint(canvas, clientX, clientY),
    );
  }, [metrics]);

  const updateBlockAffordanceHover = useCallback((clientX: number, clientY: number, target?: EventTarget | null) => {
    // 下端つまみを掴んでいる間はホバー解決を凍結する。ポインタがブロックから離れた瞬間に
    // affordance が空になり、掴んでいるつまみごと unmount されるのを防ぐ。
    const canvas = canvasRef.current;
    const divider = canvas ? resolveLayoutColumnResizeHandleAt(canvas, clientX, clientY) : null;
    const shown = blockAffordanceRef.current;
    // 列境界をドラッグ中 (ポインタは境界ボタンに捕捉されている)。
    const resizingColumns = target instanceof Element
      && !!target.closest('.layout-section-column-resize-handle[data-dragging="true"]');
    const pointerOwner = resolveBlockAffordancePointerOwner({
      dragging: spaceAfterSessionRef.current.isDragging || blockDrag.isDragging(),
      resizingColumns,
      targetIsAffordance: target instanceof Element && !!target.closest(".page-block-affordance-layer"),
      hitsColumnDivider: !!divider,
      keepsColumnLaneAffordance: !!canvas && !!divider && !!shown.handle
        && isPointWithinColumnLaneAffordance(shown, toCanvasPoint(canvas, clientX, clientY))
        && layoutColumnDividerAdjoinsBlock(divider, shown.handle.blockId),
    });
    // 表示中のグリップ／つまみ自身が最前面なら、その上に居る間は現在の解決を保つ。
    // ドラッグ中も同じ: control が unmount されると pointer capture ごと消える。
    if (pointerOwner === "frozen") {
      return;
    }
    // 段間 (列境界の実 DOM 矩形) は列境界のもの。表示中の右の段のつまみはその行の間だけ保つ (上)。
    if (pointerOwner === "divider") {
      // 列幅のドラッグ中は、プレビューの再計測で走る「静止中の取り直し」に基準点を渡さない。
      // 渡すと、ドラッグで本文の上に来たポインタの位置でグリップが出し直される。
      lastAffordancePointRef.current = resizingColumns ? null : { x: clientX, y: clientY };
      setBlockAffordance((current) => (
        current === EMPTY_BLOCK_AFFORDANCE_HOVER ? current : EMPTY_BLOCK_AFFORDANCE_HOVER
      ));
      return;
    }
    // 書き込み後の取り直しは「次にホバーが動くまで」で十分。ここを通ったら予約は消化済み。
    spaceAfterHoverRefreshRef.current = false;
    if (!blockAffordancesEnabled || !canvas) {
      setBlockAffordance((current) => (
        current === EMPTY_BLOCK_AFFORDANCE_HOVER ? current : EMPTY_BLOCK_AFFORDANCE_HOVER
      ));
      return;
    }

    lastAffordancePointRef.current = { x: clientX, y: clientY };
    const next = resolveBlockAffordanceAtPoint(clientX, clientY);
    setBlockAffordance((current) => (sameBlockAffordanceHover(current, next) ? current : next));
  }, [blockAffordancesEnabled, blockDrag, resolveBlockAffordanceAtPoint]);

  const hoverShape = useMemo(() => createShapeHover(), []);
  const runningFiguresRef = useRef<RunningFigureSurface>(null);
  const pickBodyShape = useCallback((event: ReactMouseEvent<HTMLElement> | ReactPointerEvent<HTMLElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    if (isOverlayEditing || runningRegionEditKind || !visibleBodyHitShapes.length ||
      target?.closest(PAGE_CONTROL_SELECTOR + ", .page-margin-ruler, .page-running-edge, button, .page-running-editor-band, .page-running-options")) return;
    const point = getOverflowOverlayPointFromClient(event.clientX, event.clientY);
    if (!point) return;
    const client = { x: event.clientX, y: event.clientY };
    const shape = pickOnSurface(canvasRef.current, visibleBodyHitShapes, point, client, {
      pointerType: "pointerType" in event ? event.pointerType : "mouse", scale: zoom / 100,
      eligible: item => !editorExtensions?.overlayEditPolicy?.unselectableShapeIds?.has(item.id),
    });
    const route = resolveBodyPointerRoute({
      hitShapeId: shape?.id ?? null,
      selectedShapeIds: routableOverlayShapeIds,
      pointerOverBodyText: !!shape && !event.ctrlKey && !event.metaKey &&
        !(shape.type === "image" && shape.props.tikz) && overBodyText(client, target),
      pointerOnLink: !!target?.closest(".url-detected"),
      modifiers: { alt: event.altKey, ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey },
    });
    return { shape, route };
  }, [editorExtensions?.overlayEditPolicy?.unselectableShapeIds, getOverflowOverlayPointFromClient, isOverlayEditing, routableOverlayShapeIds, runningRegionEditKind, visibleBodyHitShapes, zoom]);

  const updateLastPagePointerPoint = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    lastPagePointerPointRef.current = getOverlayPointFromClient(event.clientX, event.clientY);
    updateBlockAffordanceHover(event.clientX, event.clientY, event.target);
    const hit = event.buttons || isWhiteboard || toolTakesPress(event.currentTarget) ? undefined : pickBodyShape(event);
    hoverShape(event.currentTarget, hit?.route === "overlayShape" ? hit.shape : undefined, event.target);
    runningFiguresRef.current?.hover(event);
  }, [getOverlayPointFromClient, updateBlockAffordanceHover, hoverShape, isWhiteboard, pickBodyShape]);

  /**
   * 掴んだ瞬間に「何が追従するか」を 1 回だけ決める。
   *
   * ドラッグ中はページ割りを凍らせるので、この答えは離すまで変わらない。実測 (`blockRects`)
   * は今まさに描かれている紙面そのものなので、ページ段組・局所段組・問題エリア段組の
   * どれでも同じ 1 つの判定で済む。
   */
  const resolveBlockSpaceAfterCohort = useCallback((blockId: string): SpaceAfterPreviewCohort => {
    // リスト項目の余白は続きの段落の下に描かれる。続きは掴んだ辺の上にあるので動かさない。
    const block = findBlock(pageDocument, blockId);
    return resolveSpaceAfterPreviewCohort({
      units: units.map((unit) => ({ id: unit.id, blockIds: getFlowUnitBlockIds(unit) })),
      blockRects: layoutViewStateRef.current.blockRects,
      pageStride: pageHeightPx + PAGE_GAP_PX,
      draggedBlockId: blockId,
      draggedOwnedBlockIds: block?.type === "listItem" ? (block.continuations ?? []).map((continuation) => continuation.id) : [],
    });
  }, [layoutViewStateRef, pageDocument, pageHeightPx, units]);

  /**
   * ブロックの下端を掴んで下余白を伸ばす。
   *
   * ドラッグ中は **紙面の寸法を一切変えない**。追従するブロック (掴んだブロックより下で、
   * 同じページ・同じ段にあるもの) は `transform: translateY()` で平行移動するだけで、値は
   * `block-space-after-preview` のストアが custom property 1 本として運ぶ。つまり
   * pointermove 1 回のコストは `setProperty` 1 回きり — React 再レンダーも ProseMirror の
   * transaction も 0。寸法が変わらないので ResizeObserver も鳴らず、再ページ割りの連鎖が
   * そもそも起きない。
   *
   * 文書には離した時に 1 回だけ書く (ドラッグ中に書くと同期キーが変わって `setContent` が
   * 走り、キャレットと選択が飛ぶ)。
   */
  const startBlockSpaceAfterResize = useCallback((
    target: BlockSpaceAfterTarget,
    event: ReactPointerEvent<HTMLElement>,
  ) => {
    // `preventDefault` はここでは呼ばない — pointerdown を止めると互換の mouse イベントごと
    // 消えてダブルクリックの取り消しが効かなくなる。フォーカスと選択を動かさないのは
    // `onMouseDown` 側 (既存のブロックグリップと同じ形)。
    event.stopPropagation();

    // 掴み直し (前のドラッグが pointerup を取り逃していた等) は前のドラッグを畳んでから。
    // 上書きすると前の `handlePointerUp` が新しいドラッグの値をコミットしてしまう。
    spaceAfterSessionRef.current.resetForStart();

    // 起点は **いま文書が持っている値**。ホバーの値は前回のコミット後に取り直されていない
    // ことがあり、そこから足すと 2 回目のドラッグで紙面が前の値まで巻き戻る。
    const currentBlock = collectBlocksById(pageDocument.content).get(target.blockId);
    const startPx = currentBlock ? blockSpaceAfterPx(currentBlock) : target.spaceAfterPx;
    const zoomFactor = zoom / 100;
    const cohort = resolveBlockSpaceAfterCohort(target.blockId);
    // ハンドラは全部この 1 つの状態を閉じ込めて読む。ref 越しに読むと、掴み直しや破棄で
    // ref が差し替わった後に古いハンドラが新しいドラッグを畳んでしまう。
    const drag = {
      target,
      startClientY: event.clientY,
      startPx,
      px: startPx,
      clientY: event.clientY,
      zoomFactor,
      frame: null as number | null,
      stop,
    };

    /** 1 フレームに 1 回だけ、溜めた clientY からプレビュー値を出して custom property を書く。 */
    function applyPreviewFrame() {
      drag.frame = null;
      const next = resolveSpaceAfterDragPx({
        startPx: drag.startPx,
        startClientY: drag.startClientY,
        clientY: drag.clientY,
        zoomFactor: drag.zoomFactor,
      });
      if (next === drag.px) {
        return;
      }
      drag.px = next;
      // ここが pointermove 1 回あたりの全コスト。
      setBlockSpaceAfterPreviewDeltaPx(next - drag.startPx);
    }

    function handlePointerMove(moveEvent: PointerEvent) {
      // 溜めるだけ。ポインタは 1 フレームに何度も来るので、描く仕事は rAF 1 回に畳む。
      drag.clientY = moveEvent.clientY;
      if (drag.frame !== null) {
        return;
      }
      drag.frame = window.requestAnimationFrame(applyPreviewFrame);
    }

    function handleKeyDown(keyEvent: KeyboardEvent) {
      if (keyEvent.key !== "Escape") {
        return;
      }
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      cancelBlockSpaceAfterDragRef.current();
    }

    /** ドラッグを畳む。アンマウントで途中終了したときもここを通す (予約とリスナを残さない)。 */
    function stop() {
      if (drag.frame !== null) {
        window.cancelAnimationFrame(drag.frame);
        drag.frame = null;
      }
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      window.removeEventListener("keydown", handleKeyDown, true);
      // プレビューはここでは外さない。確定を待ってから、同じレイアウトフェーズで外す
      // (先に外すと「戻ってから下がる」フレームが 1 枚描かれる)。破棄側は
      // `cancelBlockSpaceAfterDrag` が即座に外す。
    }

    /**
     * ポインタが失われた (別ウィンドウへ、タッチのキャンセル)。**破棄** であって確定ではない。
     * ここに `handlePointerUp` を貼っていた頃は、キャンセルが文書への書き込みになっていた。
     */
    function handlePointerCancel() {
      cancelBlockSpaceAfterDragRef.current();
    }

    function handlePointerUp(upEvent: PointerEvent) {
      if (!spaceAfterSessionRef.current.release(drag)) {
        // 既に畳まれている (Escape / pointercancel / 掴み直し)。何も確定しない。
        return;
      }

      // 確定値は **離した位置** から出し直す。rAF の間引きに任せると、最後の pointermove の
      // 次のフレームが来る前に離した速いドラッグで、動かした分がまるごと落ちる。
      drag.clientY = upEvent.clientY;
      drag.px = resolveSpaceAfterDragPx({
        startPx: drag.startPx,
        startClientY: drag.startClientY,
        clientY: drag.clientY,
        zoomFactor: drag.zoomFactor,
      });
      // 確定するまでは平行移動が見た目を担う。ここを飛ばすと、離した瞬間だけ元へ戻る。
      setBlockSpaceAfterPreviewDeltaPx(drag.px - drag.startPx);

      if (drag.px === drag.startPx) {
        // 動いていない (クリックだけ)。文書は触らず、プレビューだけ畳む。
        endBlockSpaceAfterPreview();
        setSpaceAfterDrag(null);
        thawSpaceAfterRecompute();
        return;
      }

      spaceAfterHoverRefreshRef.current = true;
      spaceAfterSessionRef.current.beginCommit({
        blockId: drag.target.blockId,
        px: drag.px,
        deltaPx: drag.px - drag.startPx,
        bottomBefore: drag.target.bottom,
      });
      if (onBlockSpaceAfterChange) onBlockSpaceAfterChange(drag.target.blockId, drag.px);
      else onChange(drag.target.blockId, (block) => setBlockSpaceAfter(block, drag.px));
      // プレビューはここでは外さない。確定した余白が実際に描かれたフレームまで待ってから
      // 外す (コミットが弾かれても数フレームで必ず畳む)。
      releaseSpaceAfterPreviewWhenPaintedRef.current();
    }

    spaceAfterSessionRef.current.start(drag);
    // 順序が意味を持つ: 先に cohort をストアへ渡して各面へ印を配り (PM transaction 1 本)、
    // その後で React に 1 レンダーだけさせる。以後ドラッグが終わるまでどちらも動かない。
    beginBlockSpaceAfterPreview({ blockId: target.blockId, followerBlockIds: cohort.followerBlockIds });
    setSpaceAfterDrag({ target, followerUnitIds: new Set(cohort.followerUnitIds) });
    // ポインタを掴んでおく。掴まないと、離した位置に `pointerup` を止める別の UI (コメントの
    // ドックなど) があるだけで window までイベントが届かず、ドラッグが終われなくなる。
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // 取れなくても window のリスナで拾えるので続行する。
    }
    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    // capture で拾う: 本文やポップオーバーが Escape を先に食べても、掴んでいる間はこちらが勝つ。
    window.addEventListener("keydown", handleKeyDown, true);
  }, [cancelBlockSpaceAfterDragRef, onBlockSpaceAfterChange, onChange, pageDocument.content, releaseSpaceAfterPreviewWhenPaintedRef, resolveBlockSpaceAfterCohort, thawSpaceAfterRecompute, zoom]);

  /** キーボードからの微調整。ドラッグでは出せない 1px 刻みをここで出す。 */
  const adjustBlockSpaceAfter = useCallback((blockId: string, deltaPx: number) => {
    spaceAfterHoverRefreshRef.current = true;
    if (onBlockSpaceAfterChange) {
      const block = findBlock(pageDocument, blockId);
      if (block) onBlockSpaceAfterChange(blockId, blockSpaceAfterPx(block) + deltaPx);
    } else {
      onChange(blockId, (block) => setBlockSpaceAfter(block, blockSpaceAfterPx(block) + deltaPx));
    }
  }, [onBlockSpaceAfterChange, onChange, pageDocument]);

  // 掴んだままアンマウントされたときの後始末。ストアは紙面ごとではなくモジュール単位なので、
  // ここで畳まないとプレビューの印と平行移動が残り続ける。
  useEffect(() => () => {
    cancelBlockSpaceAfterDragRef.current();
  }, [cancelBlockSpaceAfterDragRef]);

  // 平行移動を運ぶ custom property の書き込み先。`.page-stack` の `transform: scale()` の
  // **内側**なので、canvas px のまま書けばズームは自動で乗る。
  useEffect(() => {
    if (!canvasElement) {
      return;
    }
    return registerBlockSpaceAfterPreviewRoot(canvasElement);
  }, [canvasElement]);

  // 文書更新後に、静止中のポインタから singleton affordance を取り直す。Enter / Backspace /
  // 貼り付け / 通常入力のどれも行高と改ページ位置を変え得るため、space-after 操作だけを
  // 特別扱いすると座標が古いまま残る。React 更新後の rAF へ集約し、1 文書更新につき最大1回、
  // 寸法が確定した DOM を測る (pointermove 中の再レンダーは増やさない)。拡大率だけの変化では紙面を
  // 測り直さないが、止まったポインタの下の本文は動くので、ここは同じように取り直す。
  useEffect(() => {
    const last = lastAffordanceLayoutRef.current;
    const revision = layoutViewState.revision;
    lastAffordanceLayoutRef.current = { revision, zoom };
    const previousRevision = last.zoom === zoom ? last.revision : revision - 1;
    const point = lastAffordancePointRef.current;
    if (!point || revision <= previousRevision || spaceAfterSessionRef.current.isDragging) return;
    const frame = window.requestAnimationFrame(() => {
      spaceAfterHoverRefreshRef.current = false;
      const next = resolveBlockAffordanceAtPoint(point.x, point.y);
      setBlockAffordance((current) => resolveStationaryBlockAffordanceRefresh({
        previousRevision,
        revision,
        point,
        current,
        next,
      }).hover);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [layoutViewState.revision, resolveBlockAffordanceAtPoint, zoom]);

  const resetBlockSpaceAfter = useCallback((blockId: string) => {
    spaceAfterHoverRefreshRef.current = true;
    if (onBlockSpaceAfterChange) onBlockSpaceAfterChange(blockId, 0);
    else onChange(blockId, (block) => setBlockSpaceAfter(block, 0));
  }, [onBlockSpaceAfterChange, onChange]);

  const selectBlockWithHandle = useCallback((blockId: string, extend: boolean) => {
    const canvas = canvasRef.current;
    const measure = (ids: string[]): TopLevelBlockBox[] => (canvas
      ? ids.flatMap((id) => {
        const info = dragIndex.units.get(id);
        return info ? measureDragUnitPieces(canvas, id, info.type).map(({ box }) => ({ id, ...box })) : [];
      })
      : []);
    setBlockSelection((current) => {
      const selected = new Set(extend ? current.ids : []);
      if (extend && selected.has(blockId)) selected.delete(blockId);
      else selected.add(blockId);
      const ids = [...dragIndex.units.keys()].filter((id) => selected.has(id));
      blockSelectionAnchorRef.current = blockId;
      return { ids, boxes: measure(ids) };
    });
    setBodyContextMenu(null);
    setProblemContextMenu(null);
    onSelect(blockId);
    // Without dropping the caret the next Delete would go to ProseMirror, not the block.
    const active = window.document.activeElement;
    if (active instanceof HTMLElement && active.isContentEditable) {
      active.blur();
    }
    chooseBlockForTextFormat(blockId);
    window.getSelection()?.removeAllRanges();
  }, [dragIndex, onSelect]);

  const insertBodyBlockAtPoint = useCallback((insertPoint: BlockInsertPoint) => {
    // The next native input can arrive before an animation-frame focus callback.
    // Mount the new paragraph and deliver its caret before the click returns.
    flushSync(() => {
      onInsertBodyBlock?.(insertPoint.anchorBlockId, insertPoint.position, insertPoint.container);
      setBlockSelection(EMPTY_BLOCK_SELECTION);
      setBlockAffordance(EMPTY_BLOCK_AFFORDANCE_HOVER);
    });
    flushPendingCaret();
  }, [onInsertBodyBlock]);

  // A selection whose blocks no longer exist (an AI edit landed, undo ran) is dropped on the
  // spot rather than left drawing an outline over whatever moved into that position.
  const activeBlockSelection = useMemo(() => (
    blockSelection.ids.every((id) => dragIndex.units.has(id))
      ? blockSelection
      : EMPTY_BLOCK_SELECTION
  ), [blockSelection, dragIndex]);
  useEffect(() => {
    blockSelectionIdsRef.current = activeBlockSelection.ids;
  }, [activeBlockSelection]);

  // 掴んでいる間は掴んだ相手に固定する (ホバー解決は凍結済み)。つまみ自体は「動かしている辺」
  // だが、追従は CSS (`[data-dragging]` の translate) がやるので **ここは動かさない** —
  // 毎フレーム `top` を書き換えると、そのたびに紙面全体が React で再レンダーされる。
  const spaceAfterHandle = spaceAfterDrag?.target ?? blockAffordance.spaceAfter;
  const visibleBlockHandles = useMemo(
    () => blockAffordance.handle ? [blockAffordance.handle] : [],
    [blockAffordance.handle],
  );
  const visibleSpaceAfterHandles = useMemo(
    () => spaceAfterDrag ? [spaceAfterDrag.target] : spaceAfterHandle ? [spaceAfterHandle] : [],
    [spaceAfterDrag, spaceAfterHandle],
  );
  const insertButtonLane = resolveBlockInsertButtonLane(blockAffordance);
  /**
   * 殻ごと平行移動するユニット。問題枠・サイドノート・問題番号は殻が持っているので、
   * 中身だけ動かすと枠が置き去りになる。殻を動かすユニットの中身には印を付けない
   * (二重に translate されるのを構造的に防ぐ = cohort が保証している)。
   */
  const spaceAfterFollowerUnitIds = spaceAfterDrag?.followerUnitIds ?? EMPTY_SPACE_AFTER_FOLLOWER_UNITS;
  const spaceAfterFollowerUnitClass = (unitId: string): string => (
    spaceAfterFollowerUnitIds.has(unitId) ? BLOCK_SPACE_AFTER_FOLLOWER_CLASS : ""
  );

  // Clearing on the canvas' own mousedown is not enough: ProseMirror stops the event inside
  // the text, so a click on another block would leave the previous one selected. The capture
  // phase runs before any editor sees it, so every click on the page lands here first.
  useEffect(() => {
    if (activeBlockSelection.ids.length === 0) {
      return;
    }

    const clearOnPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(BLOCK_SELECTION_KEEP_SELECTOR)) {
        return;
      }
      // Left presses inside the page need geometry-aware overlay hit testing. The page capture
      // handler below decides whether this is a shape selection or a normal click-away.
      if (event.button === 0 && target instanceof Element && target.closest(".page-stack")) {
        return;
      }
      setBlockSelection(EMPTY_BLOCK_SELECTION);
    };

    window.document.addEventListener("pointerdown", clearOnPointerDown, true);
    return () => window.document.removeEventListener("pointerdown", clearOnPointerDown, true);
  }, [activeBlockSelection.ids.length]);

  useEffect(() => {
    if (activeBlockSelection.ids.length === 0) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!ownsEditorInput()) return;
      if (event.key === "Escape") {
        setBlockSelection(EMPTY_BLOCK_SELECTION);
        return;
      }
      if (event.key !== "Delete" && event.key !== "Backspace") {
        return;
      }
      if (!shouldHandleBlockSelectionDelete({
        defaultPrevented: event.defaultPrevented,
        activeElement: canvasRef.current?.ownerDocument.activeElement ?? null,
        hasOverlayDestructiveSelection: overlayDestructiveSelectionCountRef.current > 0,
      })) {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement
        && (target.isContentEditable || target.closest(BLOCK_SELECTION_KEY_IGNORE_SELECTOR))
      ) {
        return;
      }

      event.preventDefault();
      onDeleteBlocks?.(activeBlockSelection.ids);
      setBlockSelection(EMPTY_BLOCK_SELECTION);
      setBlockAffordance(EMPTY_BLOCK_AFFORDANCE_HOVER);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [ownsEditorInput, activeBlockSelection, onDeleteBlocks]);

  // グリップ選択のままキーボードで動かしたあと、選択の面を新しい位置で測り直すための予約。
  const blockSelectionRefreshRef = useRef(false);

  // ⌥⇧↑/↓: キャレットのあるブロック (またはグリップで選んだブロック) を前後の兄弟と入れ替える。
  // ProseMirror より先に取る (capture)。⌥⇧+矢印は本文では単語選択に使っていない。
  useEffect(() => {
    if (!onMoveBlocksByStep || !blockAffordancesEnabled) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!ownsEditorInput()) return;
      if (
        !event.altKey || !event.shiftKey || event.metaKey || event.ctrlKey
        || (event.key !== "ArrowUp" && event.key !== "ArrowDown")
        || event.defaultPrevented
      ) {
        return;
      }
      const direction = event.key === "ArrowUp" ? "up" : "down";
      const selected = blockSelectionIdsRef.current;
      let unitIds: string[] = [];
      if (selected.length > 0) {
        unitIds = [...selected];
      } else {
        const canvas = canvasRef.current;
        const active = canvas?.ownerDocument.activeElement;
        if (!canvas || !(active instanceof HTMLElement) || !active.isContentEditable || !canvas.contains(active)) {
          return;
        }
        if (active.closest(".page-running-editor-band, .overlay-canvas-editor, .page-overlay-layer")) {
          return;
        }
        const selection = canvas.ownerDocument.getSelection();
        const node = selection?.anchorNode;
        const element = node instanceof Element ? node : node?.parentElement ?? null;
        let host = element?.closest<HTMLElement>("[data-sigma-doc-id]") ?? null;
        while (host && !dragIndexRef.current.units.has(host.getAttribute("data-sigma-doc-id") ?? "")) {
          host = host.parentElement?.closest<HTMLElement>("[data-sigma-doc-id]") ?? null;
        }
        const id = host?.getAttribute("data-sigma-doc-id");
        if (!id) {
          return;
        }
        unitIds = [id];
      }
      event.preventDefault();
      event.stopPropagation();
      onMoveBlocksByStep(unitIds, direction);
      if (selected.length > 0) {
        // 動かした後の箱は次の描画で測り直す (`blockSelectionRefreshRef`)。
        blockSelectionRefreshRef.current = true;
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [ownsEditorInput, blockAffordancesEnabled, onMoveBlocksByStep]);

  useEffect(() => {
    if (!blockSelectionRefreshRef.current) {
      return;
    }
    blockSelectionRefreshRef.current = false;
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      setBlockSelection((current) => {
        if (current.ids.length === 0) {
          return current;
        }
        const boxes = current.ids.flatMap((id) => {
          const info = dragIndexRef.current.units.get(id);
          return info ? measureDragUnitPieces(canvas, id, info.type).map(({ box }) => ({ id, ...box })) : [];
        });
        return { ids: current.ids, boxes };
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pageDocument.content]);

  const requestBodyOverlayImages = useCallback((files: File[], point?: OverlayPoint) => {
    if (runningRegionEditKind || files.length === 0) {
      return;
    }
    // On the tablet a picture goes in as a photo of the note, as one from the library does.
    if (notebookHost()) {
      window.dispatchEvent(new CustomEvent("sigma-photo-files", { detail: files }));
      return;
    }

    setOverlayEditing(true);
    onOverlayImagesRequest(files, point);
  }, [onOverlayImagesRequest, runningRegionEditKind]);

  useEffect(() => {
    const handleImagePaste = (event: ClipboardEvent) => {
      if (!ownsEditorInput()) return;
      if (runningRegionEditKind || !event.clipboardData) {
        return;
      }

      const point = lastPagePointerPointRef.current;
      if (!shouldHandlePageImagePaste(event.target, canvasRef.current, point)) {
        return;
      }

      const files = getSupportedOverlayImageFilesFromDataTransfer(event.clipboardData);
      if (files.length === 0) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      requestBodyOverlayImages(files, point ?? undefined);
    };

    window.addEventListener("paste", handleImagePaste, true);
    return () => window.removeEventListener("paste", handleImagePaste, true);
  }, [ownsEditorInput, requestBodyOverlayImages, runningRegionEditKind]);

  const handlePageDragOver = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    if (runningRegionEditKind) {
      return;
    }
    if (!externalDrop?.accepts(event.dataTransfer) && !hasSupportedOverlayImageData(event.dataTransfer)) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
  }, [externalDrop, runningRegionEditKind]);

  const handlePageDrop = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    if (runningRegionEditKind) {
      return;
    }

    if (externalDrop?.accepts(event.dataTransfer)) {
      event.preventDefault();
      event.stopPropagation();
      externalDrop.drop(event.dataTransfer, {
        clientX: event.clientX,
        clientY: event.clientY,
        pagePoint: getOverlayPointFromClient(event.clientX, event.clientY),
      });
      return;
    }

    const files = getSupportedOverlayImageFilesFromDataTransfer(event.dataTransfer);
    if (files.length === 0) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    requestBodyOverlayImages(files, getOverlayPointFromClient(event.clientX, event.clientY) ?? undefined);
  }, [externalDrop, getOverlayPointFromClient, requestBodyOverlayImages, runningRegionEditKind]);

  const requestOverlayPreviewSelection = useCallback((
    bounds: DOMRect,
    clientX: number,
    clientY: number,
    startCrop: boolean,
    focusTextOnMiss = true,
    marqueePointerId: number | null = null,
    dragEndScreenPoint?: ClientPoint,
    targetShapeId?: string,
    openContextMenu = false,
  ) => {
    if (bounds.width <= 0 || bounds.height <= 0) {
      return;
    }

    const toCanvasPoint = (screenX: number, screenY: number) => {
      if (isWhiteboard) {
        return getWhiteboardPointerPoint({
          canvasRect: bounds,
          clientX: screenX,
          clientY: screenY,
          panX: whiteboardPanX,
          panY: whiteboardPanY,
          zoom,
        });
      }
      // Paper-mode hit testing and the editor handoff share page coordinates.
      return getCanvasPointerPoint({
        canvasRect: bounds,
        clientX: screenX,
        clientY: screenY,
        metrics,
        arrangement: arrangement.columns > 1 ? arrangement : null,
      });
    };
    const point = toCanvasPoint(clientX, clientY);
    const dragEndPoint = dragEndScreenPoint
      ? toCanvasPoint(dragEndScreenPoint.x, dragEndScreenPoint.y)
      : null;
    if (!point) {
      return;
    }

    const requestId = nextSelectPointRequestId();
    if (marqueePointerId !== null) {
      // 編集面が載る前に離したら、離した位置で範囲を確定する。載った後は編集面が押下を引き継ぎ、
      // 要求は処理済みなのでここは何もしない。
      const finish = (event: PointerEvent) => {
        if (event.pointerId !== marqueePointerId) {
          return;
        }
        window.removeEventListener("pointerup", finish, true);
        window.removeEventListener("pointercancel", finish, true);
        const end = event.type === "pointerup" ? toCanvasPoint(event.clientX, event.clientY) : null;
        setSelectPointRequest((current) => (
          current?.id === requestId ? { ...current, dragEndPoint: end ?? point } : current
        ));
      };
      window.addEventListener("pointerup", finish, true);
      window.addEventListener("pointercancel", finish, true);
    }

    setOverlayEditing(true);
    setSelectPointRequest({
      id: requestId,
      point,
      screenPoint: {
        x: clientX,
        y: clientY,
      },
      dragEndPoint: dragEndPoint ?? undefined,
      startCrop,
      focusTextOnMiss,
      startMarquee: marqueePointerId !== null,
      pointerId: marqueePointerId ?? undefined,
      targetShapeId,
      openContextMenu,
    });
  }, [arrangement, isWhiteboard, metrics, nextSelectPointRequestId, whiteboardPanX, whiteboardPanY, zoom]);

  const completeOverlayPreviewHandoff = useCallback((bounds: DOMRect, start: ClientPoint, end: ClientPoint, targetShapeId?: string) => {
    requestOverlayPreviewSelection(bounds, start.x, start.y, false, true, null, end, targetShapeId);
  }, [requestOverlayPreviewSelection]);
  // Select as soon as the editor mounts. The handoff keeps the original member for the drag.
  const activateBodyOverlayEditing = useCallback((bounds: DOMRect, start: ClientPoint, targetShapeId?: string) => {
    if (targetShapeId) requestOverlayPreviewSelection(bounds, start.x, start.y, false, false, null, undefined, targetShapeId);
    else setOverlayEditing(true);
  }, [requestOverlayPreviewSelection]);
  const startOverlayPreviewPointerHandoff = useOverlayPreviewHandoff(completeOverlayPreviewHandoff, activateBodyOverlayEditing);

  /**
   * 紙面の本文モードでは到達しない。図形を掴む経路は `handlePagePointerDownCapture` の
   * JS ヒットテストが所有する。ホワイトボードも同じ capture 経路を使うが、AI ロック中など
   * DOM 側が明示的にポインタを受けるプレビュー要素のフォールバックとして残す。
   */
  const handleOverlayPreviewPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.defaultPrevented) {
      return;
    }

    const bounds = isWhiteboard
      ? canvasRef.current?.getBoundingClientRect()
      : event.currentTarget.getBoundingClientRect();
    if (bounds) {
      startOverlayPreviewPointerHandoff(event, bounds);
    }
  }, [isWhiteboard, startOverlayPreviewPointerHandoff]);

  const handleOverlayPreviewDoubleClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();

    const bounds = isWhiteboard
      ? canvasRef.current?.getBoundingClientRect()
      : event.currentTarget.getBoundingClientRect();
    if (bounds) {
      requestOverlayPreviewSelection(
        bounds,
        event.clientX,
        event.clientY,
        true,
      );
    }
  }, [isWhiteboard, requestOverlayPreviewSelection]);

  const handleSelectPointHandled = useCallback((requestId: number, hitShape: boolean) => {
    const handledRequest = selectPointRequest?.id === requestId ? selectPointRequest : null;

    setSelectPointRequest((current) => current?.id === requestId ? null : current);
    if (!hitShape) {
      setOverlayEditing(false);
      onSelect(null);
      if (handledRequest?.screenPoint && handledRequest.focusTextOnMiss !== false) {
        focusUnderlyingEditorAtPoint(handledRequest.screenPoint);
      }
    }
  }, [onSelect, selectPointRequest]);

  const handleOverlayActionHandled = useCallback((requestId: number) => {
    setShortcutOverlayActionRequest((current) => current?.id === requestId ? null : current);
    onOverlayActionHandled(requestId);
  }, [onOverlayActionHandled]);

  const handleRequestTextMode = useCallback((screenPoint?: ClientPoint) => {
    setOverlayEditing(false);
    // 点が無いのは、もう本文にキャレットがあるとき (`backToBody`)。選ばれている段落はそのまま。
    if (!screenPoint) return;
    onSelect(null);
    focusUnderlyingEditorAtPoint(screenPoint);
  }, [onSelect]);

  /**
   * 図形を掴まなかったマーキーを本文の範囲選択として引き継ぐ。本文の上で始まったドラッグに
   * 限る — 紙の余白での空振りマーキーまで本文モードへ落とすと、図形モードの選び直しが要る。
   */
  const handleRequestTextSelection = useCallback((screenStart: ClientPoint, screenEnd: ClientPoint) => {
    if (!findEditableElementUnderPoint(screenStart)) {
      return;
    }

    setOverlayEditing(false);
    onSelect(null);
    selectUnderlyingEditorRange(screenStart, screenEnd);
  }, [onSelect]);

  const handleTextFlowChange = useCallback((
    previousIds: string[],
    nextBlocks: TextFlowBlock[],
    activeBlockId?: string | null,
    context?: TextFlowChangeContext,
  ) => {
    if (context?.deferredPasteBlockIds && context.deferredPasteBlockIds.length > 0) {
      countPerformanceEvent("PageCanvasEditor.largePaste.started");
      startCaretKeeperWindow();
      largePasteCaretKeeperActiveRef.current = true;
      const hydrationUnits = previousUnitsRef.current.flatMap((unit) => unit.type === "textFlow"
        ? [{ id: unit.id, blockIds: unit.blocks.map((block) => block.id) }]
        : []);
      setLargePasteHydration((current) => ({
        deferredBlockIds: mergeLargePasteDeferredBlockIds(
          current,
          hydrationUnits,
          context.deferredPasteBlockIds ?? [],
        ),
        hydratedUnitIds: new Set(),
      }));
    }
    // 本文ユニットの id は先頭ブロックの id (`text-run-chunking.ts`)。打鍵で位置が動くのは
    // このユニット以降だけなので、次の計測はここから始めれば足りる。
    markUnitMeasureDirty(previousIds[0]);
    keepCaretThroughChange(previousIds, nextBlocks, context);
    // 段組みでは新しいブロックの位置を decoration (次の計測の答え) が決める。遅延計測に
    // 載せると「配置の無いブロック」が 1〜2 フレーム描かれ、その間の打鍵でブラウザ自身の
    // キャレット追従が紙面を 1 ページ目の原点 (潰れた編集面 root) へ飛ばす。新しいブロック
    // が生まれる編集だけ、分割ブロックと同じく描く前にページ割りを取り直す。
    const beforePaint = context?.deferredPasteBlockIds !== undefined
      || editTouchesPageSplitBlock(previousIds, nextBlocks, activeBlockId)
      || hasNewTopLevelBlockIds(previousIds, nextBlocks)
      // 手動改ページの付け外しはユニットを切り直す。遅らせると、区切りの後ろへ移るブロックが
      // 1〜2 フレーム古い編集面に残り、そこへキャレットが落ちる。
      || changesTopLevelManualBreaks(breakBeforeIdsRef.current, nextBlocks)
      || previousIds.some((id) => !nextBlocks.some((block) => block.id === id))
      // Removing a line above a page spacer changes both the natural flow and
      // the spacer. Commit those together so the next page never jumps up for a frame.
      || Object.keys(layoutViewStateRef.current.gaps).length > 0;
    if (beforePaint) {
      paginateBeforePaintRef.current = true;
    }
    // 同期でページ割りを取り直す打鍵は、描画も遅らせない。transition に載せると
    // ProseMirror が書いた DOM だけが先に 1 フレーム描かれ、同期計測の意味が消える。
    // A window jump can unmount the editor before a deferred render publishes the latest text.
    onReplaceTextFlow(previousIds, nextBlocks, context, beforePaint || loadingBody ? { immediateRender: true } : undefined);
  }, [breakBeforeIdsRef, editTouchesPageSplitBlock, layoutViewStateRef, loadingBody, markUnitMeasureDirty, onReplaceTextFlow, paginateBeforePaintRef]);

  const updateProblemAreaBlocks = useStableCallback((
    problemId: string,
    area: ProblemAreaKind,
    previousIds: string[],
    nextBlocks: TextFlowBlock[],
    activeBlockId?: string | null,
    context?: TextFlowChangeContext,
  ) => {
    const owner = previousUnitsRef.current.find(unit => unit.type === "problemArea"
      && unit.problem.id === problemId && unit.area === area
      && unit.blocks.some(block => block.id === previousIds[0]));
    markUnitMeasureDirty(owner?.id);
    if (editTouchesPageSplitBlock(previousIds, nextBlocks, activeBlockId)) {
      paginateBeforePaintRef.current = true;
    }
    const transition = resolveBodyTextFlowTransition(pageContentRef.current, {
      scope: "problemArea",
      targetId: problemId,
      area,
      previousIds,
      nextBlocks,
    });
    keepCaretThroughChange(previousIds, nextBlocks, context);
    onChange(transition.targetId, transition.reduce, context);
  });

  const updateLayoutSectionBlocks = useStableCallback((
    sectionId: string,
    previousIds: string[],
    nextBlocks: TextFlowBlock[],
    activeBlockId?: string | null,
    context?: TextFlowChangeContext,
  ) => {
    markUnitMeasureDirty(sectionId);
    if (editTouchesPageSplitBlock(previousIds, nextBlocks, activeBlockId)) {
      paginateBeforePaintRef.current = true;
    }
    const transition = resolveBodyTextFlowTransition(pageContentRef.current, {
      scope: "layoutSection",
      targetId: sectionId,
      previousIds,
      nextBlocks,
    });
    keepCaretThroughChange(previousIds, nextBlocks, context);
    onChange(transition.targetId, transition.reduce, context);
  });

  // 描き直しが落ち着いてから 1 回だけ配る。2 rAF 待つのは、断片の複製がマウントされて
  // レイアウトが確定するまで宛先が決まらないため。
  useLayoutEffect(() => {
    let secondFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => flushPendingCaret());
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      window.cancelAnimationFrame(secondFrame);
    };
  }, [pageDocument.content]);

  const clearProblemArea = useCallback((problemId: string, area: ProblemAreaKind) => {
    const transition = resolveProblemAreaTransition(problemId, {
      type: "clearOptionalArea",
      area,
    });
    onChange(transition.targetId, transition.reduce);
  }, [onChange]);

  const showProblemArea = useCallback((problemId: string, area: ProblemAreaKind) => {
    const transition = resolveProblemAreaTransition(problemId, {
      type: "showOptionalArea",
      area,
      emptyBlockId: createId(getOptionalProblemAreaBlockIdPrefix(area)),
    });
    onChange(transition.targetId, transition.reduce);
  }, [onChange]);

  const startProblemAreaResize = useCallback((
    problem: ProblemNode,
    area: ProblemAreaKind,
    event: ReactPointerEvent<HTMLElement>,
  ) => {
    event.preventDefault();
    event.stopPropagation();

    if (area === "lead") {
      return;
    }

    const areaElement = event.currentTarget.closest<HTMLElement>(".problem-area-flow-unit");
    if (!areaElement) {
      return;
    }

    const zoomFactor = zoom / 100;
    const startHeightMm = areaElement.getBoundingClientRect().height / zoomFactor / MM_TO_PX;
    const key = problemAreaDraftKey(problem.id, area);
    problemAreaResizeRef.current = {
      problemId: problem.id,
      area,
      startClientY: event.clientY,
      startHeightMm,
    };

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const drag = problemAreaResizeRef.current;
      if (!drag) {
        return;
      }

      const deltaMm = ((moveEvent.clientY - drag.startClientY) / zoomFactor) / MM_TO_PX;
      const nextHeightMm = Math.max(0, roundHalfMm(drag.startHeightMm + deltaMm));
      const nextDrafts = { ...problemAreaHeightDraftsRef.current, [key]: nextHeightMm };
      problemAreaHeightDraftsRef.current = nextDrafts;
      setProblemAreaHeightDrafts(nextDrafts);
    };

    const handlePointerUp = () => {
      const drag = problemAreaResizeRef.current;
      problemAreaResizeRef.current = null;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);

      const nextHeightMm = drag ? problemAreaHeightDraftsRef.current[key] : undefined;
      const rest = { ...problemAreaHeightDraftsRef.current };
      delete rest[key];
      problemAreaHeightDraftsRef.current = rest;
      setProblemAreaHeightDrafts(rest);

      if (drag && typeof nextHeightMm === "number") {
        const transition = resolveProblemAreaTransition(drag.problemId, {
          type: "setMinHeight",
          area: drag.area,
          minHeightMm: nextHeightMm,
        });
        onChange(transition.targetId, transition.reduce);
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
  }, [onChange, zoom]);

  const handleTextFlowFocusChange = useCallback((focused: boolean) => {
    if (focused && runningRegionEditKind) {
      setRunningRegionOverlayEditing(false);
      setRunningRegionEditKind(null);
    }
    if (focused && horizontalMarginEditPageNumber !== null) {
      setHorizontalMarginEditPageNumber(null);
    }

  }, [horizontalMarginEditPageNumber, runningRegionEditKind, setHorizontalMarginEditPageNumber, setRunningRegionEditKind, setRunningRegionOverlayEditing]);

  const handleTextFlowBoundaryDelete = useCallback((request: TextFlowBoundaryDeleteRequest): TextFlowBoundaryDeleteOutcome => {
    // 面をまたぐ結合・削除は面のガードを通らない。畳んだ (描かれていない) ブロックを書き換える変更は
    // ここで断ってガードの案内を出し (文書の変更口も同じ集合で断る)、キャレットは見えるブロックへ置く。
    const outcome = resolveVisibleBoundaryDelete(
      request,
      (input) => resolveTextFlowBoundaryDelete(pageContentRef.current, input, problemDisplay),
      collapsedBlockIdsRef.current,
    );
    if (!outcome) {
      return false;
    }
    if ("blockedBlockId" in outcome) {
      return outcome;
    }
    const { deletion } = outcome;

    if (deletion.previousIds.length > 0 || deletion.nextBlocks.length > 0) {
      // 境界の削除は 2 つのユニットを繋ぐので、上流側の高さも変わる。「打った場所より下だけ」
      // では言い切れないので全体を測り直す。
      markFullMeasureDirty();
      onReplaceTextFlow(deletion.previousIds, deletion.nextBlocks);
    }
    onSelect(deletion.focusBlockId);
    scheduleTextBlockFocus(pageContentRef.current, deletion.focusBlockId, deletion.focusPosition);
    return true;
  }, [markFullMeasureDirty, onReplaceTextFlow, onSelect, problemDisplay]);

  const updateBreakBefore = useCallback((blockId: string, enabled: boolean) => {
    onChange(blockId, (block) => setBlockBreakBefore(block, enabled));
  }, [onChange]);

  const removeBreakBefore = useCallback((blockId: string) => {
    updateBreakBefore(blockId, false);
  }, [updateBreakBefore]);
  const markerRemoveHandler = isPagedRender ? undefined : removeBreakBefore;

  const updateLayoutSectionColumnCount = useCallback((sectionId: string, columnCount: number) => {
    onChange(sectionId, (block) => setLayoutSectionColumnCount(block, columnCount, () => createParagraph("")));
  }, [onChange]);

  /**
   * キャレットの位置に手動改ページ (改段) を入れる。右クリックメニュー・`/` コマンド・
   * ショートカットの共通の入口。区切りを実際に組み立てるのはキャレットを持つ本文エディタ
   * (`REQUEST_TEXT_PAGE_BREAK_EVENT`) で、ここは文書全体を見た可否 (独立段組みの中・文書の先頭)
   * と、どのエディタも受けなかったときの後始末だけを持つ。
   */
  const insertManualBreakAt = useCallback((
    blockId: string,
    selection?: ManualTextPageBreakSelection | null,
  ): boolean => {
    // 本文エディタへ渡る (memo の関門を越える) ので、文書は呼ばれたときに読み、打鍵ごとに作り直さない。
    // 描いた文書には打った直後の文字がまだ無く、最初の行の後ろでも「前に何も無い」として断ってしまう。
    const document = getDocument?.() ?? pageDocumentRef.current;
    if (!canInsertManualBreakAtBlock(document, blockId)) {
      return false;
    }
    const content = document.content;
    const nextBlockId = getNextTopLevelTextFlowBlockId(content, blockId);
    // 次のユニットの先頭が既に区切りを持つなら任せない。本文エディタが末尾に空の段落を足して
    // その前で区切る (続けて入れた改ページの分だけ空のページができる)。
    const documentNextBlockId = nextBlockId
      && content.find((block) => block.id === nextBlockId)?.pagination?.break !== true
      ? nextBlockId
      : null;
    const detail: TextPageBreakRequestDetail = {
      blockId,
      enabled: true,
      documentNextBlockId,
      selection: selection ?? null,
      canInsertAt: (point) => canInsertManualPageBreakAt(content, point),
    };
    // 区切りの後ろの面が描かれ、そこへキャレットが移ってから戻る。描き直しを後に回すと、それより先に
    // 来た文字が前のページの古い面に入る。その面はまだ区切りを知らないので、改ページも文字も消える。
    flushSync(() => window.dispatchEvent(new CustomEvent(REQUEST_TEXT_PAGE_BREAK_EVENT, { detail })));
    if (detail.handled) {
      if (detail.rejected) {
        return false;
      }
      // キャレットは区切りの後ろ (次のページの先頭)。本文エディタが変更と一緒に予約した位置は
      // 新しいユニットの登録時に配られるが、開発時の StrictMode の付け外しで焦点が落ちることが
      // あるので、描き直しが落ち着いた後に、届いていなければ同じ住所へ配る。
      if (detail.focusBlockId) {
        onSelect(detail.focusBlockId);
      }
      if (detail.focusAddress) {
        scheduleCaretAddressFocus(detail.focusAddress);
      }
      return true;
    }

    // どのエディタも受けなかった: 最上位のユニットの末尾で区切った (次のユニットの先頭が持つ) か、
    // 本文エディタを持たないブロック (区切り線など) の後ろで区切る。
    const fallbackBlockId = documentNextBlockId ?? blockId;
    const fallbackBlock = findBlock(document, fallbackBlockId);
    if (
      !canInsertManualPageBreakAt(content, { blockId: fallbackBlockId, offset: 0 })
      // 既に区切りを持つ: 空の行を挟むのは本文エディタの仕事で、ここでは足すものが無い。
      || (!!fallbackBlock && "pagination" in fallbackBlock && fallbackBlock.pagination?.break === true)
    ) {
      return false;
    }
    updateBreakBefore(fallbackBlockId, true);
    if (fallbackBlockId !== blockId) {
      onSelect(fallbackBlockId);
      scheduleTextBlockFocus(pageContentRef.current, fallbackBlockId, "start");
    }
    return true;
  }, [getDocument, onSelect, updateBreakBefore]);

  // Shared by both the body and problem context menus (the latter reuses it for breaks placed
  // on blocks inside a problem's prompt/hints/solution area): flips the manual break on/off for
  // whichever block a menu's "改ページ/改段 を挿入・解除" item targets.
  const applyContextMenuBreak = useCallback((
    target: { blockId: string; breakTargetBlockId: string | null; nextBreakBefore: boolean },
    enabled: boolean | undefined,
    closeMenu: () => void,
  ) => {
    const nextBreakBefore = enabled ?? target.nextBreakBefore;
    if (!nextBreakBefore) {
      if (target.breakTargetBlockId) {
        updateBreakBefore(target.breakTargetBlockId, false);
        onSelect(target.breakTargetBlockId);
        scheduleTextBlockFocus(pageContentRef.current, target.breakTargetBlockId, "start");
      }
      closeMenu();
      return;
    }
    closeMenu();
    insertManualBreakAt(target.blockId);
  }, [insertManualBreakAt, onSelect, updateBreakBefore]);

  const handleManualBreakCommand = useCallback(
    (selection: ManualTextPageBreakSelection) => insertManualBreakAt(selection.blockId, selection),
    [insertManualBreakAt],
  );

  const applyBodyContextMenuBreak = useCallback((enabled?: boolean) => {
    if (!bodyContextMenu) {
      return;
    }
    applyContextMenuBreak(bodyContextMenu, enabled, () => setBodyContextMenu(null));
  }, [applyContextMenuBreak, bodyContextMenu]);

  const applyProblemContextMenuBreak = useCallback((enabled?: boolean) => {
    if (!problemContextMenu?.breakBlockId) {
      return;
    }
    applyContextMenuBreak(
      {
        blockId: problemContextMenu.breakBlockId,
        breakTargetBlockId: problemContextMenu.breakTargetBlockId,
        nextBreakBefore: problemContextMenu.nextBreakBefore,
      },
      enabled,
      () => setProblemContextMenu(null),
    );
  }, [applyContextMenuBreak, problemContextMenu]);

  const openProblemActionMenu = useCallback((
    problemId: string,
    area: ProblemAreaKind,
    anchor: HTMLElement,
  ) => {
    onSelect(problemId);
    setBodyContextMenu(null);
    setProblemContextMenu({
      problemId,
      area,
      ...getProblemMenuPosition(anchor.getBoundingClientRect()),
      breakBlockId: null,
      selectionBlockIds: [],
      breakTargetBlockId: null,
      nextBreakBefore: true,
    });
  }, [onSelect]);

  /**
   * Opens the body block menu. Shared by the right-click handler and the block handle, so
   * both routes land on the same menu with the same items for the same block.
   */
  const openBodyContextMenu = useCallback((request: {
    blockId: string;
    clientX: number;
    clientY: number;
    paginationBlockId?: string | null;
    localColumnLayout?: LocalColumnContextMenuLayout | null;
    /** The element the pointer was over, when there was one — scopes a multi-block selection. */
    target?: Element | null;
  }) => {
    const canvas = canvasRef.current;
    const paginationBlockId = request.paginationBlockId ?? null;
    const breakTargetBlockId = paginationBlockId
      ?? getColumnBreakBeforeBlockIdForContextMenu({
        blockId: request.blockId,
        blocks: pageDocument.content,
        pageStridePx: pageHeightPx + PAGE_GAP_PX,
        problemAreaColumnLayouts,
        localColumnContextMenuLayout: request.localColumnLayout ?? null,
      });
    const breakTargetBlock = breakTargetBlockId ? findBlock(pageDocument, breakTargetBlockId) : null;
    const hasBreakTarget = !!breakTargetBlock
      && isBodyContextMenuBlock(breakTargetBlock)
      && hasBreakBefore(breakTargetBlock);

    onSelect(request.blockId);
    setBodyContextMenu({
      blockId: request.blockId,
      selectionBlockIds: canvas
        ? getSelectionScopedBlockIds(request.target ?? null, canvas, request.blockId)
        : [request.blockId],
      breakTargetBlockId: hasBreakTarget ? breakTargetBlockId : null,
      nextBreakBefore: !hasBreakTarget,
      ...getContextMenuPosition(request.clientX, request.clientY),
    });
    setProblemContextMenu(null);
  }, [
    onSelect,
    pageDocument,
    pageHeightPx,
    problemAreaColumnLayouts,
  ]);

  const handlePageContextMenu = useCallback((event: ReactMouseEvent<HTMLElement> | PageMenuPress) => {
    // Asked for by the notebook (`requestPageMenu`), it is the menu of the body. No figure takes its place, nor does the layer
    // of the figures, which stays there once a box was written in (`useTextBoxes`).
    const pressed = "nativeEvent" in event ? event : undefined;
    if (isOverlayEditing && pressed) {
      return;
    }

    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(".page-column-rule-control")) return;
    if (pressed && runningFiguresRef.current?.openMenu(pressed)) return;
    const canvas = canvasRef.current;
    const hit = pressed && pickBodyShape(pressed);
    const contextShape = hit?.route === "overlayShape" ? hit.shape : undefined;
    if (canvas && contextShape) {
      event.preventDefault();
      event.stopPropagation();
      setBodyContextMenu(null);
      setProblemContextMenu(null);
      requestOverlayPreviewSelection(canvas.getBoundingClientRect(), event.clientX, event.clientY, false, false, null, undefined, contextShape.id, true);
      return;
    }
    // Hit-test the empty gutter instead of putting a transparent button over full-width body text.
    if (!isPagedRender && canvas && !contextShape && !runningRegionEditKind && metrics.flow.columnCount > 1
      && !target?.closest('[data-flow-span="full"], .layout-section-independent-columns')) {
      const rect = canvas.getBoundingClientRect();
      const x = (event.clientX - rect.left) * 100 / zoom;
      const y = (event.clientY - rect.top) * 100 / zoom;
      const pageIndex = pageIndexAtDisplayPoint(arrangement, { x, y });
      const origin = pageOrigin(arrangement, pageIndex);
      const pageX = x - origin.x;
      const pageY = y - origin.y;
      const inBody = pageY >= metrics.margins.topPx && pageY <= pageHeightPx - metrics.margins.bottomPx;
      const nearRule = Array.from({ length: metrics.flow.columnCount - 1 }, (_, index) =>
        metrics.margins.leftPx + (index + 1) * metrics.flow.columnWidthPx + (index + 0.5) * metrics.flow.columnGapPx,
      ).some(left => Math.abs(pageX - left) <= Math.min(6, metrics.flow.columnGapPx / 2));
      if (pageIndex >= 0 && pageIndex < pageCount && inBody && nearRule) {
        event.preventDefault();
        event.stopPropagation();
        setBodyContextMenu(null);
        setProblemContextMenu(null);
        setColumnRulePage(pageIndex + 1);
        return;
      }
    }
    const problemAreaElement = target?.closest<HTMLElement>("[data-problem-area]") ?? null;
    const problemId = problemAreaElement?.closest("[data-problem-id]")?.getAttribute("data-problem-id") ?? null;
    const problemAreaValue = problemAreaElement?.getAttribute("data-problem-area") ?? null;
    const problemArea = isProblemAreaKind(problemAreaValue) ? problemAreaValue : null;

    const targetBlockId = target && canvas ? getClosestBlockId(target, canvas) : null;
    const paginationMarker = target?.closest("[data-page-break-marker]");
    const paginationBlockId = paginationMarker?.getAttribute("data-page-break-block-id") ?? null;
    const localColumnContextMenuLayout = measureLocalColumnContextMenuLayout(target, zoom / 100);

    // Every problem area (lead/prompt/hints/solution) shows the same problem menu — 改ページ/
    // 改段 insert+release live in it too now, so no area needs the old body-menu bypass.
    if (problemId && problemArea) {
      event.preventDefault();
      event.stopPropagation();
      onSelect(problemId);
      setBodyContextMenu(null);

      const breakBlockId = paginationBlockId ?? targetBlockId;
      const breakTargetBlockId = breakBlockId
        ? paginationBlockId ?? getColumnBreakBeforeBlockIdForContextMenu({
          blockId: breakBlockId,
          blocks: pageDocument.content,
          pageStridePx: pageHeightPx + PAGE_GAP_PX,
          problemAreaColumnLayouts,
          localColumnContextMenuLayout,
        })
        : null;
      const breakTargetBlock = breakTargetBlockId ? findBlock(pageDocument, breakTargetBlockId) : null;
      const hasBreakTarget = !!breakTargetBlock && isBodyContextMenuBlock(breakTargetBlock) && hasBreakBefore(breakTargetBlock);

      setProblemContextMenu({
        problemId,
        area: problemArea,
        left: event.clientX,
        top: event.clientY,
        breakBlockId,
        selectionBlockIds: breakBlockId
          ? (canvas ? getSelectionScopedBlockIds(target, canvas, breakBlockId) : [breakBlockId])
          : [],
        breakTargetBlockId: hasBreakTarget ? breakTargetBlockId : null,
        nextBreakBefore: !hasBreakTarget,
      });
      return;
    }

    const blockId = paginationBlockId ?? targetBlockId ?? selectedId;
    if (!blockId) {
      setProblemContextMenu(null);
      setBodyContextMenu(null);
      return;
    }

    const block = findBlock(pageDocument, blockId);
    if (!block || !isBodyContextMenuBlock(block)) {
      setProblemContextMenu(null);
      setBodyContextMenu(null);
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    openBodyContextMenu({
      blockId,
      clientX: event.clientX,
      clientY: event.clientY,
      paginationBlockId,
      localColumnLayout: localColumnContextMenuLayout,
      target,
    });
  }, [
    arrangement,
    pageCount,
    isOverlayEditing,
    isPagedRender,
    metrics,
    pickBodyShape,
    requestOverlayPreviewSelection,
    runningRegionEditKind,
    onSelect,
    openBodyContextMenu,
    pageDocument,
    pageHeightPx,
    problemAreaColumnLayouts,
    selectedId,
    zoom,
  ]);

  const pageMenuExtras = usePageMenuRequest(canvasRef, handlePageContextMenu, () => {
    if (!activeBodyContextMenu && !problemContextMenu) return false;
    setBodyContextMenu(null);
    setProblemContextMenu(null);
    return true;
  });

  /**
   * The handle is the pointer-driven twin of right-clicking the block: it selects, then opens
   * the very same menu — the problem menu for a problem, the body menu for everything else.
   */
  const openBlockHandleMenu = useCallback((blockId: string, handleElement: HTMLElement) => {
    const unit = findBlock(pageDocument, blockId);
    if (!unit) {
      return;
    }
    // リストの項目にはメニューが無い。項目を含むリストのメニューを出す。
    const block = unit.type === "listItem"
      ? (() => {
        const ownerId = dragIndex.units.get(blockId)?.container.ownerId ?? null;
        return ownerId ? findBlock(pageDocument, ownerId) : null;
      })()
      : unit;
    if (!block || block.type === "listItem") {
      return;
    }

    if (block.type === "problem") {
      const area = PROBLEM_AREA_ORDER.find((candidate) => showsProblemArea(block, candidate, problemDisplay));
      if (area) {
        openProblemActionMenu(block.id, area, handleElement);
      }
      return;
    }

    const rect = handleElement.getBoundingClientRect();
    openBodyContextMenu({ blockId: block.id, clientX: rect.right, clientY: rect.top });
  }, [dragIndex, openBodyContextMenu, openProblemActionMenu, pageDocument, problemDisplay]);

  const updateBodyOverlay = useCallback((nextOverlay: PageOverlay, options?: OverlayChangeOptions) => {
    const overlayLayer = window.document.querySelector<HTMLElement>(".overlay-canvas-editor") ?? canvasRef.current;
    const materialized = materializeEmptyProblemAreaOverlayAnchors(
      nextOverlay,
      pageDocument,
      overlayLayer,
      pageWidthPx,
      totalHeight,
      flowElement,
      editorExtensions?.overlayEditPolicy?.preservedShapeIds,
    );
    for (const addition of materialized.additions) {
      onAddProblemBlock(addition.problemId, addition.area, addition.block);
    }
    onOverlayChange(materialized.overlay, options);
  }, [editorExtensions?.overlayEditPolicy?.preservedShapeIds, flowElement, onAddProblemBlock, onOverlayChange, pageDocument, pageWidthPx, totalHeight]);

  // 図形の編集面は、箱を閉じた後も紙面に残っている。
  const editNotebookRegion = useCallback((kind: RunningRegionKind | null, page?: number) => {
    if (kind) setOverlayEditing(false);
    editRunningRegion(kind, page);
  }, [editRunningRegion]);
  const { draft: notebookRegionDraft, tapNotebookRegion } = useNotebookRegions({
    canvasRef, writable: documentWritable && !isPagedRender && !isWhiteboard && !activeRunningRegionOverlayEditing,
    metrics, pageCount, layout: visibleLayout, editing: runningRegionEditKind,
    edit: editNotebookRegion, enable: (kind, page) => { setOverlayEditing(false); enableRunningRegion(kind, page); },
  });
  const handlePagePointerDownCapture = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }

    // ホワイトボードは常設の OverlayCanvasEditor が shape/空白の押下を直接所有する。
    // paper 用の preview → editor handoff は capture 層から呼ばない。
    if (isWhiteboard) {
      return;
    }

    // A click does not guarantee a preceding pointermove. Keep the exact click position so a
    // keyboard edit can re-resolve its affordance after the next committed layout revision.
    lastAffordancePointRef.current = { x: event.clientX, y: event.clientY };

    const target = event.target instanceof Element ? event.target : null;
    // 紙面の操作の層は図形より上。下に図形があっても当たり判定に回さない (図形の無い所の押下と同じ扱い)。
    const overlayHit = pickBodyShape(event);
    const hitShape = overlayHit?.shape ?? null;
    const bodyPointerRoute = overlayHit?.route ?? resolveBodyPointerRoute({
      hitShapeId: null, selectedShapeIds: routableOverlayShapeIds, pointerOverBodyText: false,
      pointerOnLink: !!target?.closest(".url-detected"),
      modifiers: { alt: event.altKey, ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey },
    });
    hoverShape();
    if (activeBlockSelection.ids.length > 0 && !shouldKeepBlockSelectionOnPagePointerDown({
      isBlockSelectionControl: !!target?.closest(BLOCK_SELECTION_KEEP_SELECTOR),
      isOverlayEditing,
      isOverlaySelectionTarget: !!target?.closest(OVERLAY_SELECTION_KEEP_SELECTOR),
      hitShapeId: hitShape?.id ?? null,
      bodyPointerRoute,
    })) {
      setBlockSelection(EMPTY_BLOCK_SELECTION);
    }

    if (isOverlayEditing) {
      return;
    }

    if (!target?.closest(".ProseMirror")) {
      const activeElement = canvasRef.current?.ownerDocument.activeElement;
      if (activeElement instanceof HTMLElement && activeElement.classList.contains("ProseMirror")) {
        const ownerWindow = activeElement.ownerDocument.defaultView ?? window;
        const startPoint = { x: event.clientX, y: event.clientY };
        ownerWindow.addEventListener("pointerup", (upEvent) => {
          const moved = Math.hypot(upEvent.clientX - startPoint.x, upEvent.clientY - startPoint.y) > 3;
          if (!moved && activeElement.ownerDocument.activeElement === activeElement) {
            activeElement.blur();
          }
        }, { once: true });
      }
    }
    if (target?.closest(".page-running-direct-editor, .page-running-options, .page-context-menu, .problem-context-menu, .page-context-menu-submenu-panel, .selection-action-popover")) {
      return;
    }
    // A running-region band owns its Ctrl/Cmd selection gesture, including entry from body mode.
    if ((event.ctrlKey || event.metaKey) && target?.closest(".page-running-editor-band")) {
      return;
    }
    // 編集中のヘッダー/フッターの図で、帯の外へはみ出した部分。図に当たらない押下は本文へ通す。
    if (runningFiguresRef.current?.press(event)) return;

    const targetIsLayoutControl = !!target?.closest(".page-margin-ruler, .page-running-edge");
    const point = getPagePointerContext({
      canvas: canvasRef.current,
      clientX: event.clientX,
      clientY: event.clientY,
      metrics,
      pageCount,
      pageHeightPx,
    });

    if (!targetIsLayoutControl && point && isPageBodyPoint(point, metrics)) {
      if (runningRegionEditKind) {
        editRunningRegion(null);
      }
      if (horizontalMarginEditPageNumber !== null) {
        setHorizontalMarginEditPageNumber(null);
      }
    }

    if (targetIsLayoutControl) {
      return;
    }

    if (
      !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey
      && !hitShape
      && !target?.closest(".ProseMirror")
    ) {
      // ページ余白 (エディタ外) への素のクリックは跨ぎ選択の解除。単一エディタの「余白
      // クリックで選択解除」に合わせる。click イベントは跨ぎドラッグでも共通祖先で発火して
      // 区別できない (section の onClick ガード) ため、経路はドラッグと衝突しない
      // pointerdown に置く。図形ヒットは除外 — 図形操作中は本文選択を保持する契約。
      clearTextRunSpanOnOutsidePointerDown();
      clearBoxFragmentSelection();
    }

    if (!runningRegionEditKind && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      const canvas = canvasRef.current;
      if (canvas && hitShape && bodyPointerRoute === "overlayShape") {
        pageDoubleTapRef.current = null;
        startOverlayPreviewPointerHandoff(event, canvas.getBoundingClientRect(), hitShape.id);
        return;
      }
      if (hitShape) {
        // 透過するのは本文へのポインタだけ。ページ余白やヘッダー帯に置かれた図形の上では
        // `getPageDoubleTapHit` が margin / runningRegion を返すので、そのまま落とすと図形を
        // ダブルクリックしただけで余白ドラッグやヘッダー編集が始まってしまう。候補を捨てて
        // ページ側のダブルタップ操作には渡さない。
        pageDoubleTapRef.current = null;
      }
    }

    // Ctrl/Cmd は経路が "overlayShape" のときだけ図形側へ渡す。リンクの上 (図形に当たっていない) では
    // 本文へ落とし、本文の拡張 (url-detection) がクリックでリンクを開く。
    if ((event.ctrlKey || event.metaKey) && bodyPointerRoute === "overlayShape") {
      const canvas = canvasRef.current;
      if (!canvas) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      // 図形に当たった Ctrl/Cmd クリックは、その図形を掴む要求として渡す。
      //
      // 掴んだ id を渡さずマーキーだけを要求すると、オーバーレイが載った後にもう一度
      // 当たり判定をやり直すことになる。ところが載った瞬間に図形は動く (本文モードの
      // プレビューと編集面ではブリードの分だけ座標系が違う) ので、押した場所には既に
      // 図形が無く、選択されないままマーキーが開いたままになる —「本文を選んだまま
      // Cmd+クリックで図形を足す」が 2 クリック必要だったのはこれが理由。
      // 何にも当たっていない Ctrl/Cmd ドラッグは従来どおりマーキー。
      requestOverlayPreviewSelection(
        canvas.getBoundingClientRect(),
        event.clientX,
        event.clientY,
        false,
        false,
        hitShape === null ? event.pointerId : null,
        undefined,
        hitShape?.id,
      );
      return;
    }

    const hit = point ? getPageDoubleTapHit(point, visibleLayout, metrics) : null;
    if (!hit) {
      pageDoubleTapRef.current = null;
      return;
    }

    const previous = pageDoubleTapRef.current;
    const current: PageDoubleTapCandidate = {
      hit,
      timeStamp: event.timeStamp,
      clientX: event.clientX,
      clientY: event.clientY,
    };
    const isDoubleTap = isPageDoubleTap(
      previous,
      current,
      PAGE_DOUBLE_TAP_MS,
      PAGE_DOUBLE_TAP_DISTANCE_PX,
    );

    pageDoubleTapRef.current = current;

    if (!isDoubleTap || !documentWritable) {
      return;
    }

    pageDoubleTapRef.current = null;
    event.preventDefault();
    event.stopPropagation();

    if (hit.type === "runningRegion") {
      if (canvasRef.current?.closest(".tablet-editor [data-notebook]")) return;
      if (visibleLayout[hit.kind]?.enabled) {
        editRunningRegion(hit.kind, hit.pageNumber);
      } else {
        enableRunningRegion(hit.kind, hit.pageNumber);
      }
      return;
    }

    editRunningRegion(null);
    setHorizontalMarginEditPageNumber(hit.pageNumber);
    beginPageMarginDrag(hit.edge, event.clientX);
  }, [documentWritable, isWhiteboard, isOverlayEditing, runningRegionEditKind, pickBodyShape, hoverShape, routableOverlayShapeIds, activeBlockSelection.ids.length, metrics, pageCount, pageHeightPx, visibleLayout, editRunningRegion, setHorizontalMarginEditPageNumber, beginPageMarginDrag, horizontalMarginEditPageNumber, startOverlayPreviewPointerHandoff, requestOverlayPreviewSelection, enableRunningRegion]);

  useEffect(() => {
    if (!problemContextMenu && !bodyContextMenu) {
      return;
    }

    const closeMenu = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      // サブメニューはメニューの外 (body) に描かれるので、名前を挙げて外す。
      if (target?.closest(".problem-context-menu, .page-context-menu, .page-context-menu-submenu-panel")) {
        return;
      }
      setProblemContextMenu(null);
      setBodyContextMenu(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setProblemContextMenu(null);
        setBodyContextMenu(null);
      }
    };

    window.addEventListener("pointerdown", closeMenu);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", closeMenu);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [bodyContextMenu, problemContextMenu]);

  // Whiteboard pan/zoom handlers
  const whiteboardPanStartRef = useRef<{ x: number; y: number } | null>(null);
  const whiteboardPanningRef = useRef(false);

  /**
   * 紙面 (`.a4-page-sheet`) に敷く下地。
   *
   * **倍率は 100 固定**。ホワイトボードの切り出しは紙面 1 CSS px = ワールド 1px になるよう
   * 用紙サイズを決めており、画面のズームは `--editor-zoom` の transform で紙ごと拡大される。
   * ここで画面倍率を掛けると紙の中だけ二重にスケールされてマス目の大きさが狂う。
   * inline は個別プロパティで渡す — `background` ショートハンドにすると
   * `.a4-page-sheet` の `background: #ffffff` を巻き添えで消してしまう。
   */
  const pagePatterns = useMemo(() => sheetBackgrounds(
    pageDocument.content, visibleLayout.background, pageCount, sectionPages, { width: pageWidthPx, height: pageHeightPx },
  ), [pageDocument.content, visibleLayout.background, pageCount, sectionPages, pageWidthPx, pageHeightPx]);
  const sheetBackgroundStyle = (index: number) => {
    const pattern = pagePatterns[index];
    if (!pattern) {
      return null;
    }

    return {
      ...pattern,
      // 既定の `padding-box` だと、用紙の 1px ボーダーぶんパターンだけが内側へずれる。
      // 図形は用紙のボーダーボックス原点から置かれるので、そのままではマス目が図形に対して
      // ちょうど 1px 右下へずれた紙が出る (切り出し原点をセルへ寄せた意味が消える)。
      backgroundOrigin: "border-box" as const,
      // Chromium の印刷ダイアログは「背景のグラフィック」が既定 OFF で、これが無いと
      // ブラウザ印刷で下地だけ落ちた紙になる (Electron の PDF 書き出しは printBackground:true
      // なので無事だが、web の /print からの印刷は素通りする)。
      // ここに置くのはパターンがあるときだけ — 用紙全体に付けると紙モードの印刷で
      // 影やボーダーまで刷られてしまう。
      printColorAdjust: "exact" as const,
    };
  };

  /** 用紙の位置。2 ページ並びでは右の列・次の行へ置く (`pageOrigin`)。 */
  const getPageSheetStyle = (index: number): CSSProperties => {
    const origin = pageOrigin(arrangement, index);
    return {
      top: `${origin.y}px`,
      ...(origin.x ? { left: `${origin.x}px` } : {}),
      ...sheetBackgroundStyle(index),
    };
  };
  // 紙面の表示の寸法。1 列では従来どおり高さだけ (幅は CSS の `--page-width`)。
  const canvasDisplayStyle = useMemo((): CSSProperties => {
    if (arrangement.columns === 1) return { height: `${totalHeight}px` };
    const size = displayCanvasSize(arrangement, pageCount);
    return { height: `${size.height}px`, width: `${size.width}px` };
  }, [arrangement, pageCount, totalHeight]);
  // 紙の外箱。紙に重なるガラス (`.page-glass`) も同じ場所に組む。
  const stackClassName = showComments && commentPanel ? "comments-visible" : "";
  const stackStyle = { "--overlay-bleed-x": `${bleed.x}px`, "--overlay-bleed-top": `${bleed.top}px` } as CSSProperties;

  // しきい値で「描かない」を決めるので CSS 変数の算術では書けない (whiteboard-background.ts のコメント)。
  const whiteboardBackgroundStyle = useMemo(() => getWhiteboardBackgroundStyle({
    background: visibleLayout.background,
    zoom,
    panX: whiteboardPanX,
    panY: whiteboardPanY,
  }), [visibleLayout.background, zoom, whiteboardPanX, whiteboardPanY]);

  // ホイールとズーム倍率は EditorShell の単一カメラ経路が持つ。ここに実装を戻さないこと:
  // React の `onWheel` はルートへ passive で張られるため `preventDefault()` が効かず、
  // 加えて EditorShell の capture リスナに先に食われて到達しない。
  const setWhiteboardViewportRef = useCallback((node: HTMLDivElement | null) => {
    setCanvasRef(node);
    onWhiteboardViewportChange?.(node);
  }, [onWhiteboardViewportChange, setCanvasRef]);

  const whiteboardDragAutoScrollPanBy = useMemo(
    () => onWhiteboardPanBy ? createCameraDragAutoScrollPanBy(onWhiteboardPanBy) : undefined,
    [onWhiteboardPanBy],
  );

  useEffect(() => {
    if (!isWhiteboard || !canvasElement) {
      return;
    }

    const timeout = window.setTimeout(() => {
      const scale = Math.max(zoom / 100, 0.01);
      setWhiteboardTextRepaint((current) => ({
        revision: (current?.revision ?? 0) + 1,
        bounds: {
          x: -whiteboardPanX / scale,
          y: -whiteboardPanY / scale,
          w: canvasElement.clientWidth / scale,
          h: canvasElement.clientHeight / scale,
        },
      }));
    }, WHITEBOARD_ZOOM_SETTLE_MS);

    return () => window.clearTimeout(timeout);
  }, [canvasElement, isWhiteboard, whiteboardPanX, whiteboardPanY, zoom]);

  const handleWhiteboardMouseDown = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 1) {
      // Only middle button to start panning
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    whiteboardPanStartRef.current = { x: event.clientX, y: event.clientY };
    whiteboardPanningRef.current = true;
  }, []);

  const handleWhiteboardPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.defaultPrevented || event.target !== event.currentTarget) {
      return;
    }

    setOverlayEditing(false);
    onSelect(null);
  }, [onSelect]);

  const handleWhiteboardMouseMove = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!whiteboardPanningRef.current || !whiteboardPanStartRef.current) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const dx = event.clientX - whiteboardPanStartRef.current.x;
    const dy = event.clientY - whiteboardPanStartRef.current.y;
    whiteboardPanStartRef.current = { x: event.clientX, y: event.clientY };
    onWhiteboardPanBy?.(dx, dy);
  }, [onWhiteboardPanBy]);

  const handleWhiteboardMouseUp = useCallback(() => {
    whiteboardPanningRef.current = false;
    whiteboardPanStartRef.current = null;
  }, []);

  if (isWhiteboard) {
    return (
      <Graph3DPictureRequestsContext.Provider value={graph3DPictureRequests}>
      {graph3DPictureFinisher}
      <section className="page-mode whiteboard-mode" style={pageStyle}>
        <EmbeddedDocumentFonts snapshot={document.pageLayout?.overlay?.overlaySnapshot} resolveFonts={resolveFonts} />
        {whiteboardStyleCard}
        <div className="page-stack whiteboard-page-stack">
          <div
            tabIndex={0}
            className="page-canvas whiteboard-page-canvas"
            ref={setWhiteboardViewportRef}
            style={{
              "--whiteboard-pan-x": `${whiteboardPanX}px`,
              "--whiteboard-pan-y": `${whiteboardPanY}px`,
              "--whiteboard-zoom": `${zoom / 100}`,
              "--whiteboard-canvas-width": "20000px",
              "--whiteboard-canvas-height": "20000px",
            } as CSSProperties}
            onContextMenuCapture={handlePageContextMenu}
            onDragOver={handlePageDragOver}
            onDrop={handlePageDrop}
            onPointerMove={updateLastPagePointerPoint}
            onPointerDownCapture={handlePagePointerDownCapture}
            onPointerDown={handleWhiteboardPointerDown}
            onMouseDown={handleWhiteboardMouseDown}
            onMouseMove={handleWhiteboardMouseMove}
            onMouseUp={handleWhiteboardMouseUp}
            onMouseLeave={handleWhiteboardMouseUp}
          >
            <div className="whiteboard-background" style={whiteboardBackgroundStyle ?? undefined} />
            <div className="whiteboard-canvas page-overlay-layer editing">
              <OverlayMenuExtras.Provider value={selectionMenuExtras}>
              <OverlayCanvasEditor
                key="overlay-canvas"
                externalRevision={historyRevision}
                documentId={document.docId}
                overlay={overlay}
                canvasWidth={20000}
                canvasHeight={20000}
                bleedValues={{ x: 0, top: 0 }}
                imageInsertAreaWidth={20000}
                imageInsertAreaHeight={20000}
                getImagePlace={getImagePlace}
                blockAnchorScopeElement={null}
                bodyBlockRects={null}
                bodyAnchorableBlocks={null}
                visiblePageRange={null}
                textRepaint={whiteboardTextRepaint}
                pageHeightPx={20000}
                pageGapPx={0}
                showAnchorHandles={false}
                autoScrollPanBy={whiteboardDragAutoScrollPanBy}
                autoScrollViewportElement={canvasElement}
                syncBlockAnchors={false}
                verticalSnapGuides={[]}
                commandRequest={runningRegionEditKind ? null : overlayCommandRequest}
                imageRequest={runningRegionEditKind ? null : overlayImageRequest}
                actionRequest={runningRegionEditKind ? null : shortcutOverlayActionRequest ?? overlayActionRequest}
                arrangeShortcutLabels={overlayArrangeShortcutLabels}
                acceptsStylePreview={!runningRegionEditKind}
                selectPointRequest={selectPointRequest}
                backgroundLayerElement={overlayBackgroundLayerElement}
                onCommandHandled={onOverlayCommandHandled}
                onImageHandled={onOverlayImageHandled}
                onActionHandled={handleOverlayActionHandled}
                onSelectPointHandled={handleSelectPointHandled}
                onRequestTextMode={handleRequestTextMode}
                retainEmptySelection
                onModeStatusChange={handleBodyOverlayModeStatusChange}
                onSelectionSummaryChange={handleOverlaySelectionSummaryChange}
                onSelectedCountChange={handleOverlaySelectedCountChange}
                onActiveToolChange={onOverlayActiveToolChange}
                onMaterialSaveRequest={onMaterialSaveRequest ? () => onMaterialSaveRequest() : undefined}
                onSelectionPdfExport={onSelectionPdfExport}
                onChange={updateBodyOverlay}
                editPolicy={editorExtensions?.overlayEditPolicy}
                shapeDecorations={editorExtensions?.overlayShapeDecorations}
                diffShapeClassNames={overlayShapeClassNames}
                publishesSessionPresence={publishesSessionPresence}
              />
              </OverlayMenuExtras.Provider>
              {!isPagedRender && <RemoteOverlayPresenceLayer shapes={overlayView.shapes} arrangement={arrangement} />}
              <OverlayPreview
                arrangement={arrangement}
                resolvedView={overlayView}
                visiblePageRange={{ start: -999, end: 9999, overscan: 0 }}
                stackLayer="all"
                renderShapes={false}
                ghostShapes={overlayPresentation?.ghostShapes}
                pinnedShapeIds={pinnedOverlayShapeIds}
                commentThreads={displayedCommentThreads}
                highlightedCommentThreadId={highlightedCommentThreadId}
              />
              {overlayPresentation?.floatingContent}
            </div>
            <div className="whiteboard-glass" />
            <div className="whiteboard-canvas-controls">
            {/* コミットの土台は draft ではなく `layout`。ルーラーのドラッグ中など
                プレビュー用の draft が生きている状態で押されたら、それを一緒に
                確定させてしまう (他の onPageLayoutChange 呼び出しも layout 基準)。 */}
            <WhiteboardBackgroundControl
              value={layout.background ?? "dots"}
              onChange={(background) => onPageLayoutChange(
                { ...layout, background },
                { silent: true },
              )}
            />
            <div className="whiteboard-zoom-controls" data-preserve-canvas-selection>
              <button
                type="button"
                aria-label={tEditorText("pageCanvas.zoomOut")}
                title={tEditorText("pageCanvas.zoomOut")}
                onClick={() => onWhiteboardZoomRequest?.((current) => current - KEYBOARD_ZOOM_STEP)}
              >
                <Icon name="zoomOut" size={14} />
              </button>
              <output>{Math.round(zoom)}%</output>
              <button
                type="button"
                aria-label={tEditorText("pageCanvas.zoomIn")}
                title={tEditorText("pageCanvas.zoomIn")}
                onClick={() => onWhiteboardZoomRequest?.((current) => current + KEYBOARD_ZOOM_STEP)}
              >
                <Icon name="zoomIn" size={14} />
              </button>
              <button
                type="button"
                className="whiteboard-reset-button"
                aria-label={tEditorText("pageCanvas.resetView")}
                title={tEditorText("pageCanvas.resetView")}
                onClick={() => onWhiteboardCameraReset?.()}
              >
                <Maximize size={14} />
                <span>{tEditorText("pageCanvas.reset")}</span>
              </button>
            </div>
            </div>
          </div>
        </div>
        {showSelectionCard && selectionActionPopover && (
          <SelectionActionPopover
            popover={selectionActionPopover}
            onCommentAnchorRequest={onCommentAnchorRequest}
            renderSelectionActions={renderSelectionActions}
            onBoundsChange={onOverlayCardBoundsChange}
          />
        )}
      </section>
      </Graph3DPictureRequestsContext.Provider>
    );
  }

  return (
    <ProblemNumberingProvider numbers={problemNumbers}>
    <ProblemDisplayProvider display={problemDisplay}>
    <EditorExtensionProvider value={editorExtensions}>
    <Graph3DPictureRequestsContext.Provider value={graph3DPictureRequests}>
      {graph3DPictureFinisher}
      <EmbeddedDocumentFonts snapshot={document.pageLayout?.overlay?.overlaySnapshot} resolveFonts={resolveFonts} />
      <TextRunSelectionOverlay />
      {mathLineFont.css && <style>{mathLineFont.css}</style>}
      <section
        data-math-line-font-scope={mathLineFont.scope}
        className={`page-mode${isPagedRender ? " paged-render" : ""}`}
        style={pageStyle}
        data-overlay-editing={isOverlayEditing ? "true" : "false"}
        data-paged-render={isPagedRender ? "true" : undefined}
        onClick={(event) => {
          if (isTextPointerSelectionClick(event.nativeEvent)) return;
          // 選択バーとそこから開くメニューは、紙面の外 (ポータル) に描かれても React では紙面の子
          // なので click がここまで来る。選択に対する操作なので、選択を解除しない。
          if (event.target instanceof Element && event.target.closest(".selection-action-popover, [data-toolbar-popover]")) {
            return;
          }
          // 跨ぎドラッグは mousedown/mouseup のターゲットが別エディタになり、click は
          // 共通祖先 (ここ) で発火する。そのまま選択解除すると、跨ぎ選択が確定した瞬間に
          // selectedId が消えてリボンの書式ボタンが全部 disabled になる (選択ブロックは
          // アンカー側の mousedown で選ばれている) ので、span が生きている間は保つ。
          if (!isMultiEditorTextRunSpan()) {
            onSelect(null);
          }
        }}
      >
      <div
        ref={setStackRef}
        className={`page-stack ${stackClassName}`}
        style={stackStyle}
        onPointerDownCapture={handlePagePointerDownCapture}
      >
        <div
          className="page-canvas"
          onClickCapture={tapNotebookRegion}
          ref={setCanvasRef}
          style={canvasDisplayStyle}
          data-page-count={pageCount}
          data-body-loading={loadingBody || undefined}
          data-window-start={loadingBody ? windowStart : undefined}
          data-window-end={loadingBody ? windowEnd : undefined}
          data-page-height={pageHeightPx}
          data-page-stride={pageHeightPx + PAGE_GAP_PX}
          {...getCanvasArrangementAttributes(arrangement)}
          onContextMenuCapture={handlePageContextMenu}
          onDragOver={handlePageDragOver}
          onDrop={handlePageDrop}
          onPointerMove={updateLastPagePointerPoint}
          onPointerLeave={() => {
            hoverShape();
            runningFiguresRef.current?.hover();
            if (!blockDrag.isDragging()) {
              lastAffordancePointRef.current = null;
              setBlockAffordance(EMPTY_BLOCK_AFFORDANCE_HOVER);
            }
          }}
          onMouseDown={(event) => {
            if (event.button === 0 && !isOverlayEditing) {
              setProblemContextMenu(null);
              setBodyContextMenu(null);
              setBlockSelection(EMPTY_BLOCK_SELECTION);
              onSelect(null);
              if (event.target instanceof Element && event.target.matches(BLANK_PAPER_SELECTOR)) {
                startTextRunMarginPointerSelection(event, event.currentTarget);
              }
            }
          }}
        >
          <div className="page-backdrop" aria-hidden="true">
            {visiblePageIndexes.map((index) => (
              <div
                className="a4-page-sheet"
                key={index}
                style={getPageSheetStyle(index)}
              >
                <ColumnGuides metrics={metrics} pageNumber={index + 1} />
                <PageColumnRules metrics={metrics} pageNumber={index + 1} />
                {!(documentWritable && runningRegionEditKind === "header" && index + 1 === runningRegionEditPageNumber) && (
                  <RunningRegionPageView
                    region={visibleLayout.header}
                    kind="header"
                    layout={visibleLayout}
                    title={pageDocument.metadata.title}
                    pageNumber={index + 1}
                    totalPages={Math.max(ownPages, index + 1)}
                    metrics={metrics}
                    mathFractionSizing={mathFractionSizing}
                  />
                )}
                {!(documentWritable && runningRegionEditKind === "footer" && index + 1 === runningRegionEditPageNumber) && (
                  <RunningRegionPageView
                    region={visibleLayout.footer}
                    kind="footer"
                    layout={visibleLayout}
                    title={pageDocument.metadata.title}
                    pageNumber={index + 1}
                    totalPages={Math.max(ownPages, index + 1)}
                    metrics={metrics}
                    mathFractionSizing={mathFractionSizing}
                  />
                )}
              </div>
            ))}
          </div>
          {!isPagedRender && arrangement.columns === 1 && renderBelowPages?.({
            layout: layoutViewState, height: pageHeightPx, stride: pageHeightPx + PAGE_GAP_PX, pattern: sheetBackgroundStyle(pageCount - 1), zoom, glass,
          })}

          <div className="page-overlay-background-layer" ref={setOverlayBackgroundLayerElement} aria-hidden="true">
            {!pageOverlayEditing && (
              <OverlayPreview
                arrangement={arrangement}
                resolvedView={overlayView}
                visiblePageRange={visiblePageRange}
                renderShapes={showAnchoredShapes}
                inkAfterPaper={inkAfterPaper}
                stackLayer="background"
                pinnedShapeIds={pinnedOverlayShapeIds}
                commentThreads={displayedCommentThreads}
                highlightedCommentThreadId={highlightedCommentThreadId}
                diffShapeClassNames={overlayShapeClassNames}
                shapeDecorations={editorExtensions?.overlayShapeDecorations}
                onPointerDown={handleOverlayPreviewPointerDown}
                onDoubleClick={handleOverlayPreviewDoubleClick}
              />
            )}
          </div>

          {documentWritable && !pageOverlayEditing && (
            <div className="page-layout-controls" aria-label={tEditorText("running.controlsAria")}>
              {!isPagedRender && metrics.flow.columnCount > 1 && visiblePageIndexes.flatMap(index =>
                Array.from({ length: metrics.flow.columnCount - 1 }, (_, divider) => (
                  <button key={`column-rule-${index}-${divider}`} type="button"
                    className="page-column-rule-control"
                    data-column-rule-page={index + 1}
                    aria-label={tSettings("columnRule.title")}
                    title={tSettings("columnRule.title")}
                    style={{
                      top: pageOrigin(arrangement, index).y + Math.max(0, metrics.margins.topPx - 24),
                      left: pageOrigin(arrangement, index).x + metrics.margins.leftPx + (divider + 1) * metrics.flow.columnWidthPx + (divider + 0.5) * metrics.flow.columnGapPx,
                      height: 24,
                    }}
                    onMouseDown={event => event.stopPropagation()}
                    onClick={() => setColumnRulePage(index + 1)}
                    onContextMenu={event => { event.preventDefault(); event.stopPropagation(); setColumnRulePage(index + 1); }}
                  ><span /></button>
                )),
              )}
              {visiblePageIndexes.map((index) => (
                <RunningRegionControls
                  key={`running-region-controls-${index}`}
                  marginEditing={horizontalMarginEditPageNumber === index + 1}
                  layout={notebookRegionDraft && index + 1 === runningRegionEditPageNumber ? notebookRegionDraft : visibleLayout}
                  metrics={metrics}
                  pageTopPx={pageOrigin(arrangement, index).y}
                  pageLeftPx={pageOrigin(arrangement, index).x}
                  pageNumber={index + 1}
                  title={pageDocument.metadata.title}
                  totalPages={Math.max(ownPages, index + 1)}
                  mathFractionSizing={mathFractionSizing}
                  editingKind={runningRegionEditKind}
                  editingPageNumber={runningRegionEditPageNumber}
                  figureSurfaceRef={runningFiguresRef}
                  resizing={runningRegionResize}
                  focusRequest={runningRegionFocusRequest}
                  historyRevision={historyRevision}
                  onEdit={editRunningRegion}
                  onShownOnPageChange={(kind, pageNumber, shown) => setRunningRegionShownOnPageAt(kind, pageNumber, shown, ownPages)}
                  onPageRangeChange={setRunningRegionPageRangeFor}
                  onPageContentChange={(kind, pageNumber, enabled) => setRunningRegionPageContentAt(kind, pageNumber, enabled, ownPages)}
                  onClearPageContents={clearRunningRegionPageContentsFor}
                  onBlocksChange={updateRunningRegionBlocks}
                  onContentHeightChange={notebookRegionDraft ? () => {} : resizeRunningRegionForContent}
                  onEdgePointerDown={startRunningRegionDrag}
                  onMarginPointerDown={startPageMarginDrag}
                  overlayCommandRequest={runningRegionEditKind ? overlayCommandRequest : null}
                  overlayImageRequest={runningRegionEditKind ? overlayImageRequest : null}
                  overlayActionRequest={runningRegionEditKind ? overlayActionRequest : null}
                  overlayArrangeShortcutLabels={overlayArrangeShortcutLabels}
                  runningRegionOverlayEditing={activeRunningRegionOverlayEditing}
                  onRunningRegionOverlayEditingChange={setRunningRegionOverlayEditing}
                  onRunningRegionOverlayChange={updateRunningRegionOverlay}
                  onOverlayCommandHandled={onOverlayCommandHandled}
                  onOverlayImageHandled={onOverlayImageHandled}
                  onOverlayActionHandled={onOverlayActionHandled}
                  onOverlayModeStatusChange={onOverlayModeStatusChange}
                  onOverlaySelectionSummaryChange={handleOverlaySelectionSummaryChange}
                  onOverlayActiveToolChange={onOverlayActiveToolChange}
                />
              ))}
            </div>
          )}

          <div className="box-layout-section-side-note-layer">
            {Object.entries(boxLayoutSectionSideNoteLayouts).map(([sectionId, noteLayout]) => {
              const section = findBlock(pageDocument, sectionId);
              if (!section || section.type !== "layoutSection") {
                return null;
              }
              // 描いた位置は表示座標。どの段の横かは、そのページの中の位置で決める。
              const noteModelX = displayToModel(arrangement, noteLayout).x;
              const sideNote = getPageColumnSideNote(noteModelX, noteModelX, metrics);
              return (
                <div
                  key={`box-layout-section-side-note-${sectionId}`}
                  className={`box-layout-section-side-note-anchor ${selectedId === sectionId ? "selected" : ""}`}
                  data-box-layout-section-side-note={sectionId}
                  data-side-note={sideNote.inColumnGap ? SIDE_NOTE_IN_COLUMN_GAP : undefined}
                  style={{
                    ...getFlowLayoutStyle(noteLayout),
                    ...sideNote.style,
                  } as CSSProperties}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (isTextPointerSelectionClick(event.nativeEvent)) return;
                    onSelect(sectionId);
                  }}
                >
                  <div className="layout-section-side-note">
                    <SideNoteChip
                      label={layoutSectionSideLabel(getLayoutSectionColumnCount(section), tEditorText, sideNote.inColumnGap)}
                      title={sideNote.inColumnGap ? layoutSectionSideLabel(getLayoutSectionColumnCount(section), tEditorText) : undefined}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <FlowExtensionLayoutContext.Provider value={flowExtensionLayout}>
          <PageControlsLayerContext.Provider value={pageControlsLayerElement}>
          <div
            className={`page-flow ${isColumnPage ? "page-columns" : ""}`}
            ref={setFlowRef}
          >
            {!preparing && units.map((unit, index) => (
              <MeasureOnlyContext.Provider key={unit.type === "textFlow" ? unit.renderKey ?? unit.id : unit.id}
                value={index >= windowStart && index < windowEnd ? (opening ? "opening" : null)
                  : !readingProblems ? textMeasurements?.get(unit) ?? "measure"
                  : unit.type === "problemArea" && !layoutViewState.unitPieces[unit.id]?.some(({ region }) =>
                    region >= visiblePageRange.start && region <= visiblePageRange.end) ? (mounting ? "mounting" : "reading") : null}>
              {unit.type === "textFlow" ? (
                <div
                  key={`text-flow-${unit.renderKey ?? unit.id}`}
                  className={spaceAfterFollowerUnitClass(unit.id) || undefined}
                  data-flow-unit-id={unit.id}
                  data-text-run-group={textRunGroupByUnitId.get(unit.id)?.groupId}
                  data-text-run-continues={units[index + 1]?.type === "textFlow" || undefined}
                  {...getFlowDisplacementProps(unitDisplacements[unit.id]).attributes}
                  style={mergeFlowUnitStyle(getFlowUnitPlacementStyle(unit, modelUnitDisplacements[unit.id], metrics, isColumnPage), unitDisplacements[unit.id])}
                >
                  {largePasteHydration
                    && !largePasteHydration.hydratedUnitIds.has(unit.id)
                    && unit.blocks.every((block) => largePasteHydration.deferredBlockIds.has(block.id)) ? (
                      <DeferredLargePasteTextFlowUnit
                        blocks={unit.blocks}
                        onVisible={hydrateLargePasteUnit}
                        unitId={unit.id}
                      />
                    ) : (
                      <TextFlowWithInlineContent
                        blocks={unit.blocks}
                        headingNumbers={unit.headingNumbers}
                        selectedId={selectedId}
                        textRunGroupId={textRunGroupByUnitId.get(unit.id)?.groupId}
                        textRunOrder={textRunGroupByUnitId.get(unit.id)?.order}
                        textRunUnitId={unit.id}
                        textRunScopeId="document"
                        mathFractionSizing={mathFractionSizing}
                        commentThreads={displayedCommentThreads}
                        activeCommentThreadId={activeCommentThreadId}
                        highlightedCommentThreadId={highlightedCommentThreadId}
                        historyRevision={historyRevision}
                        nodeDisplacements={nodeDisplacements}
                        markerDisplacements={markerDisplacements}
                        paginationBeforeIds={[
                          ...getPageBreakBeforeIds(unit.blocks),
                          ...getNestedPageBreakBeforeIds(unit.blocks),
                        ]}
                        paginationMarkerKind={resolvePageBreakMarkerKind(isColumnPage)}
                        paginationMarkerKinds={getNestedPageBreakBeforeKinds(unit.blocks, isColumnPage ? "columnBreak" : "pageBreak")}
                        leadingManualBreak={unitManualBreakEdges.get(unit.id)?.leading}
                        trailingManualBreak={unitManualBreakEdges.get(unit.id)?.trailing}
                        onManualBreakCommand={isPagedRender ? undefined : handleManualBreakCommand}
                        onUnwrapBox={!isPagedRender && onUnwrapBox ? unwrapBoxFromContextMenu : undefined}
                        boxFragmentSourceLayouts={pickTextFlowBoxFragmentSourceLayouts(unit.blocks, boxFragmentSourceLayouts)}
                        showPlaceholder={units[0]?.type === "textFlow" && unit.id === units[0].id}
                        onSelect={onSelect}
                        onCommentThreadSelect={onCommentThreadSelect}
                        onChange={handleTextFlowChange}
                        onFocusChange={handleTextFlowFocusChange}
                        onBoundaryDelete={handleTextFlowBoundaryDelete}
                        materials={materials}
                        onMaterialInsert={handleMaterialInsert}
                        enableSelectionFormatMenu={false}
                        enableProblemCommands
                        onProblemCommand={onProblemCommand}
                        getPreviousProblemStyle={getPreviousProblemStyle}
                        onBodyBlockCommand={onBodyBlockCommand}
                        enableHeadingCommands
                        onHeadingCommand={onHeadingCommand}
                        inlineContentByTargetId={inlineContentByTargetId}
                        changeDecorationState={textFlowChangeDecorationState}
                      />
                    )}
                </div>
              ) : unit.type === "layoutSection" || unit.type === "problemLayoutSection" ? (
                <LayoutSectionFlowUnit
                  key={unit.id}
                  unit={unit}
                  manualBreakEdges={unitManualBreakEdges.get(unit.id)}
                  onManualBreakCommand={isPagedRender ? undefined : handleManualBreakCommand}
                  onUnwrapBox={!isPagedRender && onUnwrapBox ? unwrapBoxFromContextMenu : undefined}
                  textRunAssignment={textRunGroupByUnitId.get(unit.id)}
                  selectedId={selectedId}
                  mathFractionSizing={mathFractionSizing}
                  historyRevision={historyRevision}
                  isColumnPage={isColumnPage}
                  displacement={unitDisplacements[unit.id]}
                  nodeDisplacements={nodeDisplacements}
                  markerDisplacements={markerDisplacements}
                  visualEnd={visualEnds[unit.id]}
                  sideNoteLabelY={sideNoteLabelYs[unit.id]}
                  columnRulePieces={columnRulePieces?.[unit.id]}
                  columnLayout={problemAreaColumnLayouts[unit.id]}
                  boxFragmentSourceLayouts={boxFragmentSourceLayouts}
                  layoutStyle={getFlowUnitPlacementStyle(unit, modelUnitDisplacements[unit.id], metrics, isColumnPage)}
                  sideNoteAttribute={getFlowUnitSideNoteAttribute(modelUnitDisplacements[unit.id], metrics)}
                  spaceAfterFollowerClass={spaceAfterFollowerUnitClass(unit.id)}
                  pageColumnGapPx={metrics.flow.columnGapPx}
                  pageColumnGapMm={metrics.flow.columnGapMm}
                  pageContentHeightPx={metrics.content.heightPx}
                  onSelect={onSelect}
                  onChange={updateLayoutSectionBlocks}
                  onLayoutChange={(sectionId, updater) => onChange(sectionId, updater)}
                  onResizeColumns={onResizeLayoutColumns}
                  onRemoveBreak={markerRemoveHandler}
                  commentThreads={displayedCommentThreads}
                  activeCommentThreadId={activeCommentThreadId}
                  highlightedCommentThreadId={highlightedCommentThreadId}
                  onCommentThreadSelect={onCommentThreadSelect}
                  materials={materials}
                  onMaterialInsert={handleMaterialInsert}
                  onHeadingCommand={onHeadingCommand}
                  inlineContentByTargetId={inlineContentByTargetId}
                  changeDecorationState={textFlowChangeDecorationState}
                />
              ) : unit.type === "problemArea" ? (
                <ProblemAreaFlowUnit
                  key={unit.id}
                  unit={unit}
                  manualBreakEdges={unitManualBreakEdges.get(unit.id)}
                  onManualBreakCommand={isPagedRender ? undefined : handleManualBreakCommand}
                  onUnwrapBox={!isPagedRender && onUnwrapBox ? unwrapBoxFromContextMenu : undefined}
                  textRunAssignment={textRunGroupByUnitId.get(unit.id)}
                  selectedId={selectedId}
                  mathFractionSizing={mathFractionSizing}
                  historyRevision={historyRevision}
                  isColumnPage={isColumnPage}
                  displacement={unitDisplacements[unit.id]}
                  nodeDisplacements={nodeDisplacements}
                  markerDisplacements={markerDisplacements}
                  visualEnd={visualEnds[unit.id]}
                  sideNoteLabelY={sideNoteLabelYs[unit.id]}
                  boxFragmentSourceLayouts={boxFragmentSourceLayouts}
                  frameFragments={frameFragmentLayouts[unit.id]}
                  layoutStyle={getFlowUnitPlacementStyle(unit, modelUnitDisplacements[unit.id], metrics, isColumnPage)}
                  sideNoteAttribute={getFlowUnitSideNoteAttribute(modelUnitDisplacements[unit.id], metrics)}
                  spaceAfterFollowerClass={spaceAfterFollowerUnitClass(unit.id)}
                  draftMinHeightMm={problemAreaHeightDrafts[problemAreaDraftKey(unit.problem.id, unit.area)]}
                  pageContentHeightPx={metrics.content.heightPx}
                  onSelect={onSelect}
                  onChange={updateProblemAreaBlocks}
                  onRemoveBreak={markerRemoveHandler}
                  onResizeStart={startProblemAreaResize}
                  onActionMenuOpen={openProblemActionMenu}
                  inlineContentByTargetId={inlineContentByTargetId}
                  afterInlineContent={getProblemAfterInlineContent(
                    unit.problem.id,
                    problemAfterContentUnitIds.has(unit.id),
                    inlineContentByTargetId,
                  )}
                  commentThreads={displayedCommentThreads}
                  activeCommentThreadId={activeCommentThreadId}
                  highlightedCommentThreadId={highlightedCommentThreadId}
                  onCommentThreadSelect={onCommentThreadSelect}
                  materials={materials}
                  onMaterialInsert={handleMaterialInsert}
                  changeDecorationState={textFlowChangeDecorationState}
                />
              ) : unit.block.type === "pageSection" ? (
                // 区間の開始。高さ 0 の印で、紙を改めるのは組版が決める (flow-probe の FLOW_SECTION_START_ATTRIBUTE)。
                <div
                  key={unit.block.id}
                  aria-hidden="true"
                  data-flow-unit-id={unit.id}
                  {...{ [FLOW_SECTION_START_ATTRIBUTE]: unit.block.id, [FLOW_SPAN_ATTRIBUTE]: "full" }}
                  {...getFlowDisplacementProps(unitDisplacements[unit.id]).attributes}
                  style={mergeFlowUnitStyle({ ...getFlowUnitPlacementStyle(unit, modelUnitDisplacements[unit.id], metrics, isColumnPage), height: 0 }, unitDisplacements[unit.id])}
                />
              ) : (
                <div
                  id={unit.block.id}
                  data-page-block=""
                  data-flow-unit-id={unit.id}
                  className={spaceAfterFollowerUnitClass(unit.id) || undefined}
                  key={unit.block.id}
                  {...getFlowDisplacementProps(unitDisplacements[unit.id]).attributes}
                  style={mergeFlowUnitStyle(getFlowUnitPlacementStyle(unit, modelUnitDisplacements[unit.id], metrics, isColumnPage), unitDisplacements[unit.id])}
                >
                  {hasBreakBefore(unit.block) && (
                    <PageBreakMarker blockId={unit.block.id} onRemove={markerRemoveHandler} displacement={markerDisplacements[unit.id]} />
                  )}
                  <BlockEditor
                    block={unit.block}
                    selectedId={selectedId}
                    historyRevision={historyRevision}
                    onSelect={onSelect}
                    onChange={onChange}
                    onDelete={onDelete}
                    onDuplicate={onDuplicate}
                    onMove={onMove}
                    onAddProblemBlock={onAddProblemBlock}
                  />
                  <BlockCommentBackground
                    threads={getCommentThreadsForBlock(displayedCommentThreads, unit.block.id)}
                    activeThreadId={highlightedCommentThreadId}
                  />
                </div>
              )}
              </MeasureOnlyContext.Provider>
            ))}
          </div>
          </PageControlsLayerContext.Provider>
          </FlowExtensionLayoutContext.Provider>

          {/*
            下端つまみのドラッグ中、この層に印は付かない。断片は「ページ (段) をまたいだ続き」
            なので、掴んだブロックと同じページ・同じ段には原理的に存在しない = 追従集合に
            入らない (`resolveSpaceAfterPreviewCohort`)。
          */}
          {editorBoxBlockFragments.length > 0 && (
            <div className="page-box-fragment-layer">
              {editorBoxBlockFragments.map((fragment) => {
                // フロー内の拡張ノードの続きは、同じ中身の操作できない複製で描く。
                const extensionContent = extensionContentByNodeId.get(fragment.blockId);
                if (extensionContent) {
                  return (
                    <FlowExtensionFragmentPreview
                      key={`${fragment.blockId}:${fragment.fragmentIndex}`}
                      item={extensionContent}
                      fragment={fragment}
                      typesetting={fragmentTypesetting.get(fragment.blockId)}
                    />
                  );
                }
                const problemAreaSource = problemAreaFlowBlocksById.get(fragment.blockId);
                const block = boxBlocksById.get(fragment.blockId)
                  ?? topLevelTextBlocksById.get(fragment.blockId)
                  ?? problemAreaSource?.block
                  ?? unitTextFlowBlocksById.get(fragment.blockId);
                return block ? (
                  <EditorBoxBlockFragmentPreview
                    textRunOrder={unitOrderByBlockId.get(fragment.blockId)}
                    key={`${fragment.blockId}:${fragment.fragmentIndex}`}
                    block={block}
                    fragment={fragment}
                    typesetting={fragmentTypesetting.get(fragment.blockId)}
                    historyRevision={historyRevision}
                    selectedId={selectedId}
                    onSelect={onSelect}
                    changeDecorationState={textFlowChangeDecorationState}
                    unitBlocks={unitBlocksByBlockId.get(fragment.blockId)}
                    commentThreads={displayedCommentThreads}
                    activeCommentThreadId={activeCommentThreadId}
                    highlightedCommentThreadId={highlightedCommentThreadId}
                    onCommentThreadSelect={onCommentThreadSelect}
                    pagedRender={isPagedRender}
                    paginationMarkerKind={resolvePageBreakMarkerKind(isColumnPage)}
                    fragmentPageIndex={pageIndexAtDisplayPoint(arrangement, fragment)}
                  />
                ) : null;
              })}
            </div>
          )}

          {!isPagedRender && <div className="page-block-drag-ghost-layer" ref={ghostLayerRef} aria-hidden="true" />}
          {!isPagedRender && (blockAffordancesEnabled || activeBlockSelection.boxes.length > 0 || blockDrag.session) && (
            <div className="page-block-affordance-layer">
              {blockDrag.session?.sources.map((source, index) => (
                <div
                  key={`block-drag-source-${index}`}
                  className="page-block-drag-source-veil"
                  aria-hidden="true"
                  style={{
                    top: `${source.top}px`,
                    left: `${source.left}px`,
                    width: `${Math.max(0, source.right - source.left)}px`,
                    height: `${Math.max(0, source.bottom - source.top)}px`,
                  }}
                />
              ))}
              {blockDrag.session?.resolution && (
                <div
                  className="page-block-drop-line"
                  data-orientation={blockDrag.session.resolution.indicator.orientation}
                  data-target-kind={blockDrag.session.resolution.target.kind}
                  aria-hidden="true"
                  style={blockDrag.session.resolution.indicator.orientation === "horizontal"
                    ? {
                      top: `${blockDrag.session.resolution.indicator.top}px`,
                      left: `${blockDrag.session.resolution.indicator.left}px`,
                      width: `${blockDrag.session.resolution.indicator.width}px`,
                    }
                    : {
                      top: `${blockDrag.session.resolution.indicator.top}px`,
                      left: `${blockDrag.session.resolution.indicator.left}px`,
                      height: `${blockDrag.session.resolution.indicator.height}px`,
                    }}
                />
              )}
              {activeBlockSelection.boxes.map((box, pieceIndex) => (
                <div
                  key={`block-selection-${box.id}-${pieceIndex}`}
                  className="page-block-selection-outline"
                  aria-hidden="true"
                  style={{
                    top: `${box.top}px`,
                    left: `${box.left}px`,
                    width: `${box.right - box.left}px`,
                    height: `${box.bottom - box.top}px`,
                  }}
                />
              ))}
              {/* The mapped values are frozen hover snapshots. These callbacks run only after a
                  pointer/key event; none of the referenced handlers is invoked during render. */}
              {/* eslint-disable react-hooks/refs */}
              {blockAffordancesEnabled && onDeleteBlocks && visibleBlockHandles.map((handle) => (
                <button
                  key={`block-handle-${handle.blockId}`}
                  type="button"
                  className={`page-block-handle ${activeBlockSelection.ids.includes(handle.blockId) ? "selected" : ""}`}
                  // 2 段目以降のガターは段間。段の本文に寄せた細いレーンへ出し、列境界と左の段から離す。
                  data-gutter-lane={handle.columnLaneWidthPx ? "column" : undefined}
                  data-block-id={handle.blockId}
                  style={{
                    top: `${handle.top}px`,
                    left: `${handle.left}px`,
                    height: `${Math.max(BLOCK_HANDLE_MIN_HEIGHT_PX, Math.min(handle.bottom - handle.top, BLOCK_HANDLE_MAX_HEIGHT_PX))}px`,
                    ...(handle.columnLaneWidthPx ? { "--column-lane-width": `${handle.columnLaneWidthPx}px` } : {}),
                  } as CSSProperties}
                  aria-label={tEditorText("pageCanvas.selectBlock")}
                  title={tEditorText("pageCanvas.selectBlockHint")}
                  onMouseDown={(event) => {
                    // Keep the canvas handler from clearing the selection this click creates.
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                  onPointerDown={(event) => {
                    if (onMoveBlocks) {
                      blockDrag.handlePointerDown(event, handle.blockId);
                    }
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    // ドラッグして離した直後の click は「ドラッグの終わり」。選択もメニューも要らない。
                    if (blockDrag.consumeClickSuppression()) {
                      return;
                    }
                    selectBlockWithHandle(handle.blockId, event.shiftKey);
                    // Shift-click is still building a range; the menu would only get in the way.
                    if (!event.shiftKey) {
                      openBlockHandleMenu(handle.blockId, event.currentTarget);
                    }
                  }}
                >
                  {/* 段間のレーンではアイコンもレーン幅に収める (はみ出すと列境界の線に当たる)。 */}
                  <GripVertical size={handle.columnLaneWidthPx ? Math.min(14, handle.columnLaneWidthPx) : 14} aria-hidden="true" />
                </button>
              ))}
              {blockAffordancesEnabled && visibleSpaceAfterHandles.map((handle) => (
                <button
                  key={`block-space-${handle.blockId}`}
                  type="button"
                  className="page-block-space-handle"
                  // 問題エリアの左ガターには問題番号・サイドノート・エリア高さハンドルが同居する。
                  // 1 レーン外へ寄せて重なりを構造的に避ける。
                  data-gutter-lane={handle.insideProblemArea ? "problem" : handle.columnLaneWidthPx ? "column" : undefined}
                  data-dragging={spaceAfterDrag ? "true" : undefined}
                  data-block-id={handle.blockId}
                  style={{
                    top: `${handle.bottom}px`,
                    left: `${handle.left}px`,
                    ...(handle.columnLaneWidthPx ? { "--column-lane-width": `${handle.columnLaneWidthPx}px` } : {}),
                  } as CSSProperties}
                  aria-label={tEditorText("pageCanvas.spaceAfter")}
                  title={tEditorText("pageCanvas.spaceAfterHint")}
                  onMouseDown={(event) => {
                    // フォーカスと本文選択を動かさない (キャレットが飛ばない)。pointerdown 側で
                    // 止めるとダブルクリックごと消えるので、既存のグリップと同じくここで止める。
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                  onPointerDown={(event) => startBlockSpaceAfterResize(handle, event)}
                  onClick={(event) => event.stopPropagation()}
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    resetBlockSpaceAfter(handle.blockId);
                  }}
                  onKeyDown={(event) => {
                    // ドラッグでは出しにくい 1px 刻み。Shift で 10px、Backspace/Delete で 0 に戻す。
                    // 刻みは図中テキストのつまみと共有する (`resolveBlockSpaceAfterKeyAction`)。
                    const action = resolveBlockSpaceAfterKeyAction(event);
                    if (!action) {
                      return;
                    }
                    event.preventDefault();
                    event.stopPropagation();
                    if (action.kind === "delta") {
                      adjustBlockSpaceAfter(handle.blockId, action.deltaPx);
                    } else {
                      resetBlockSpaceAfter(handle.blockId);
                    }
                  }}
                />
              ))}
              {/* eslint-enable react-hooks/refs */}
              {blockAffordancesEnabled && blockAffordance.insertPoint && onInsertBodyBlock && (
                <div
                  className="page-block-insert-line"
                  style={{
                    top: `${blockAffordance.insertPoint.top}px`,
                    left: `${blockAffordance.insertPoint.left}px`,
                    width: `${blockAffordance.insertPoint.width}px`,
                  }}
                >
                  <button
                    type="button"
                    className="page-block-insert-button"
                    // 下端つまみと同じ辺に出るときは 1 レーン外へ逃がす。重なると後から描かれる
                    // こちらが必ず上に乗り、つまみを掴めなくなる (問題・囲み枠の直前のブロック)。
                    data-lane={insertButtonLane === "default" ? undefined : insertButtonLane}
                    aria-label={tEditorText("pageCanvas.addBodyHere")}
                    title={tEditorText("pageCanvas.addBodyHere")}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (blockAffordance.insertPoint) {
                        insertBodyBlockAtPoint(blockAffordance.insertPoint);
                      }
                    }}
                  >
                    <Icon name="add" size={14} />
                  </button>
                </div>
              )}
            </div>
          )}

          <div className={`page-overlay-layer ${pageOverlayEditing ? "editing" : ""}`}>
            {pageOverlayEditing ? (
              <>
                <OverlayMenuExtras.Provider value={selectionMenuExtras}>
                <OverlayCanvasEditor
                  key="overlay-canvas"
                  externalRevision={historyRevision}
                  documentId={document.docId}
                  overlay={drawingOverlay}
                  placementMetrics={isWhiteboard ? undefined : metrics}
                  canvasWidth={pageWidthPx}
                  canvasHeight={totalHeight}
                  bleedValues={bleed}
                  imageInsertAreaWidth={contentWidthPx}
                  imageInsertAreaHeight={contentHeightPx}
                  getImagePlace={getImagePlace}
                  blockAnchorScopeElement={flowElement}
                  bodyBlockRects={blockRects}
                  bodyAnchorableBlocks={layoutViewState.blockAnchorable}
                  bodyLinesAreSettled={linesAreSettled}
                  visiblePageRange={visiblePageRange}
                  pageHeightPx={pageHeightPx}
                  pageGapPx={PAGE_GAP_PX}
                  pageArrangement={arrangement}
                  verticalSnapGuides={bodyVerticalSnapGuides}
                  commandRequest={runningRegionEditKind ? null : overlayCommandRequest}
                  imageRequest={runningRegionEditKind ? null : overlayImageRequest}
                  actionRequest={runningRegionEditKind ? null : shortcutOverlayActionRequest ?? overlayActionRequest}
                  arrangeShortcutLabels={overlayArrangeShortcutLabels}
                  acceptsStylePreview={!runningRegionEditKind}
                  selectPointRequest={selectPointRequest}
                  backgroundLayerElement={overlayBackgroundLayerElement}
                  onCommandHandled={onOverlayCommandHandled}
                  onImageHandled={onOverlayImageHandled}
                  onActionHandled={handleOverlayActionHandled}
                  onSelectPointHandled={handleSelectPointHandled}
                  onRequestTextMode={handleRequestTextMode}
                  onRequestTextSelection={handleRequestTextSelection}
                  onModeStatusChange={handleBodyOverlayModeStatusChange}
                  onSelectionSummaryChange={handleOverlaySelectionSummaryChange}
                  onSelectedCountChange={handleOverlaySelectedCountChange}
                  onActiveToolChange={onOverlayActiveToolChange}
                  onMaterialSaveRequest={onMaterialSaveRequest ? () => onMaterialSaveRequest() : undefined}
                  onSelectionPdfExport={onSelectionPdfExport}
                  onChange={updateBodyOverlay}
                  editPolicy={editorExtensions?.overlayEditPolicy}
                  shapeDecorations={editorExtensions?.overlayShapeDecorations}
                  diffShapeClassNames={overlayShapeClassNames}
                  publishesSessionPresence={publishesSessionPresence}
                />
                </OverlayMenuExtras.Provider>
                <OverlayPreview
                  arrangement={arrangement}
                  resolvedView={overlayView}
                  visiblePageRange={visiblePageRange}
                  stackLayer="all"
                  renderShapes={false}
                  pinnedShapeIds={pinnedOverlayShapeIds}
                  commentThreads={displayedCommentThreads}
                  highlightedCommentThreadId={highlightedCommentThreadId}
                  ghostShapes={overlayPresentation?.ghostShapes}
                />
              </>
            ) : (
              <OverlayPreview
                arrangement={arrangement}
                resolvedView={overlayView}
                visiblePageRange={visiblePageRange}
                renderShapes={showAnchoredShapes}
                inkAfterPaper={inkAfterPaper}
                stackLayer="foreground"
                pinnedShapeIds={pinnedOverlayShapeIds}
                commentThreads={displayedCommentThreads}
                highlightedCommentThreadId={highlightedCommentThreadId}
                diffShapeClassNames={overlayShapeClassNames}
                shapeDecorations={editorExtensions?.overlayShapeDecorations}
                ghostShapes={overlayPresentation?.ghostShapes}
                onPointerDown={handleOverlayPreviewPointerDown}
                onDoubleClick={handleOverlayPreviewDoubleClick}
              />
            )}
            {!isPagedRender && <InkWipe shapes={overlayView.shapes} arrangement={arrangement} />}
            {!isPagedRender && <RemoteOverlayPresenceLayer shapes={overlayView.shapes} arrangement={arrangement} />}
            {overlayPresentation?.floatingContent}
          </div>
          <div className="page-controls-layer" ref={setPageControlsLayerElement} />
          {showComments && commentPanel && (
            <div className="page-comment-gutter">
              <CommentThreadsPanel
                {...commentPanel}
                document={document}
                candidateTop={candidateCommentTop}
                panelHeight={totalHeight}
                pendingTop={pendingCommentTop}
                threadPositions={commentThreadPositions}
              />
            </div>
          )}
          {pageExtension?.renderCanvasLayer?.({
            document,
            blockRects,
            inlineContentTargetIds,
            canvasElement,
            pageArrangement: arrangement.columns > 1 ? arrangement : null,
            splitLayouts: layoutViewState,
          })}
          {pageExtension?.portal && (
            <div ref={extensionPortalRef} className={pageExtension.portal.className} />
          )}
        </div>
      </div>
      {!isPagedRender && <div className={`page-glass ${stackClassName}`} style={stackStyle}>
        <div ref={setGlass} style={canvasDisplayStyle} />
      </div>}
      {showSelectionCard && selectionActionPopover && (
        <SelectionActionPopover
          popover={selectionActionPopover}
          onCommentAnchorRequest={onCommentAnchorRequest}
          renderSelectionActions={renderSelectionActions}
          onBoundsChange={onOverlayCardBoundsChange}
        />
      )}
      {problemContextMenu && (
        <ContextMenu
          className="problem-context-menu"
          aria-label={tEditorText("pageCanvas.problemActions")}
          point={{ x: problemContextMenu.left, y: problemContextMenu.top }}
          onClose={() => setProblemContextMenu(null)}
        >
          {!pageOverlayEditing && selectionMenuExtras}
          {pageMenuExtras}
          {contextMenuProblemNode && (
            <ContextMenuItem
              icon={<Icon name="partSettings" />}
              onSelect={() => {
                setProblemSettingsId(contextMenuProblemNode.id);
                setProblemContextMenu(null);
              }}
            >
              {tEditorText("pageMenu.problemSettings")}
            </ContextMenuItem>
          )}
          <ContextMenuItem
            icon={<Icon name="copy" />}
            onSelect={() => {
              onCopyBlock(problemContextMenu.problemId);
              setProblemContextMenu(null);
            }}
          >
            {tEditorText("pageMenu.problemCopy")}
          </ContextMenuItem>
          {canPasteProblem && onPasteBlock && (
            <>
              <ContextMenuItem
                icon={<Icon name="paste" />}
                onSelect={() => {
                  onPasteBlock(problemContextMenu.problemId, "before");
                  setProblemContextMenu(null);
                }}
              >
                {tEditorText("pageMenu.problemPasteBefore")}
              </ContextMenuItem>
              <ContextMenuItem
                icon={<Icon name="paste" />}
                onSelect={() => {
                  onPasteBlock(problemContextMenu.problemId, "after");
                  setProblemContextMenu(null);
                }}
              >
                {tEditorText("pageMenu.problemPasteAfter")}
              </ContextMenuItem>
            </>
          )}
          {onMaterialSaveRequest && (
            <ContextMenuItem
              icon={<Icon name="addToMaterials" />}
              onSelect={() => {
                onMaterialSaveRequest(problemContextMenu.problemId);
                setProblemContextMenu(null);
              }}
            >
              {/* Explicitly scoped: the shared block items below carry their own
                  block-scoped "素材に追加", so the two must not read the same. */}
              {tEditorText("pageMenu.problemSaveAsMaterial")}
            </ContextMenuItem>
          )}
          {problemContextMenu.breakBlockId && (
            <BlockContextMenuItems
              targetBlockId={problemContextMenu.breakBlockId}
              selectionBlockIds={problemContextMenu.selectionBlockIds}
              layoutSection={effectiveProblemContextMenuLayoutSection}
              canWrapInColumns={canWrapProblemContextMenuBlockInColumns}
              canEditColumns={canEditProblemContextMenuColumns}
              onColumnRuleSettings={requestColumnRuleSettings}
              breakKind={problemContextMenuBreaksToColumn ? "columnBreak" : "pageBreak"}
              showInsertBreak={canInsertProblemContextMenuBreak}
              showRemoveBreak={!!problemContextMenu.breakTargetBlockId}
              onWrapBlockInColumns={onWrapBlockInColumns}
              onUnwrapColumns={onUnwrapColumns}
              onColumnCountChange={updateLayoutSectionColumnCount}
              onMaterialSaveRequest={onMaterialSaveRequest}
              onSelectionMaterialSaveRequest={onSelectionMaterialSaveRequest}
              boxId={problemContextMenuBox?.id}
              onBoxTitleEditRequest={requestBoxTitleEdit}
              onBoxSettingsRequest={requestBoxSettings}
              onBoxCopy={onCopyBlock}
              onBoxUnwrap={onUnwrapBox ? unwrapBoxFromContextMenu : undefined}
              onBoxDelete={deleteBoxFromContextMenu}
              onInsertBreak={() => applyProblemContextMenuBreak(true)}
              onRemoveBreak={() => applyProblemContextMenuBreak(false)}
              onClose={() => setProblemContextMenu(null)}
            />
          )}
          {contextMenuHiddenAreas.map((hiddenArea) => (
            <ContextMenuItem
              key={hiddenArea}
              icon={<Icon name="add" />}
              onSelect={() => {
                showProblemArea(problemContextMenu.problemId, hiddenArea);
                setProblemContextMenu(null);
              }}
            >
              {tEditorText("pageMenu.addArea", { replace: { area: problemAreaMenuLabel(hiddenArea, tEditorText) } })}
            </ContextMenuItem>
          ))}
          {OPTIONAL_PROBLEM_AREAS.includes(problemContextMenu.area) && (
            <ContextMenuItem
              danger
              icon={<Icon name="delete" />}
              onSelect={() => {
                clearProblemArea(problemContextMenu.problemId, problemContextMenu.area);
                setProblemContextMenu(null);
              }}
            >
              {tEditorText("pageMenu.deleteArea", { replace: { area: problemAreaMenuLabel(problemContextMenu.area, tEditorText) } })}
            </ContextMenuItem>
          )}
          <ContextMenuItem
            danger
            icon={<Icon name="delete" />}
            onSelect={() => {
              onDelete(problemContextMenu.problemId);
              setProblemContextMenu(null);
            }}
          >
            {tEditorText("pageMenu.deleteProblem")}
          </ContextMenuItem>
        </ContextMenu>
      )}
      {problemSettingsProblem && (
        <ProblemSettingsDialog
          problem={problemSettingsProblem}
          onChange={(updater) => {
            onChange(problemSettingsProblem.id, (block) => (
              block.type === "problem" ? updater(block) : block
            ));
          }}
          onClose={() => setProblemSettingsId(null)}
        />
      )}
      {columnRulePage !== null && <ColumnRuleDialog
        pageNumber={columnRulePage}
        columnCount={layout.flow.columnCount}
        value={layout.flow.pageColumnRules?.find(entry => entry.page === columnRulePage)?.rule ?? layout.flow.columnRule}
        onClose={() => setColumnRulePage(null)}
        onApply={rule => rule && onPageLayoutChange({
          ...layout,
          flow: { ...layout.flow, pageColumnRules: [
            ...(layout.flow.pageColumnRules ?? []).filter(entry => entry.page !== columnRulePage),
            { page: columnRulePage, rule },
          ] },
        })}
      />}
      {columnRuleSection?.type === "layoutSection" && (
        <ColumnRuleDialog key={columnRuleSection.id} section={columnRuleSection}
          onClose={closeColumnRuleSettings}
          onApply={columnRule => onChange(columnRuleSection.id, block => block.type === "layoutSection"
            ? { ...block, layout: { ...block.layout, columnRule } } : block)} />
      )}
      {activeBodyContextMenu && (
        <ContextMenu
          className="page-context-menu"
          aria-label={tEditorText("pageCanvas.bodyActions")}
          point={{ x: activeBodyContextMenu.left, y: activeBodyContextMenu.top }}
          onClose={() => setBodyContextMenu(null)}
        >
          {!pageOverlayEditing && selectionMenuExtras}
          {pageMenuExtras}
          <BlockContextMenuItems
            targetBlockId={activeBodyContextMenu.blockId}
            selectionBlockIds={activeBodyContextMenu.selectionBlockIds}
            layoutSection={effectiveContextMenuLayoutSection}
            canWrapInColumns={canWrapContextMenuBlockInColumns}
            canEditColumns={canEditContextMenuColumns}
            onColumnRuleSettings={requestColumnRuleSettings}
            breakKind={contextMenuBreaksToColumn ? "columnBreak" : "pageBreak"}
            showInsertBreak={canInsertContextMenuBreak}
            showRemoveBreak={!!activeBodyContextMenu.breakTargetBlockId}
            onWrapBlockInColumns={onWrapBlockInColumns}
            onUnwrapColumns={onUnwrapColumns}
            onColumnCountChange={updateLayoutSectionColumnCount}
            onMaterialSaveRequest={onMaterialSaveRequest}
            onSelectionMaterialSaveRequest={onSelectionMaterialSaveRequest}
            boxId={contextMenuBox?.id}
            onBoxTitleEditRequest={requestBoxTitleEdit}
            onBoxSettingsRequest={requestBoxSettings}
            onBoxCopy={onCopyBlock}
            onBoxUnwrap={onUnwrapBox ? unwrapBoxFromContextMenu : undefined}
            onBoxDelete={deleteBoxFromContextMenu}
            onInsertBreak={() => applyBodyContextMenuBreak(true)}
            onRemoveBreak={() => applyBodyContextMenuBreak(false)}
            onClose={() => setBodyContextMenu(null)}
          />
          {onDeleteBlocks && (
            <ContextMenuItem
              danger
              icon={<Icon name="delete" />}
              onSelect={() => {
                onDeleteBlocks(
                  activeBodyContextMenu.selectionBlockIds.length > 1
                    ? activeBodyContextMenu.selectionBlockIds
                    : [activeBodyContextMenu.blockId],
                );
                // 最後の段落は、同じ id の空の段落に替わることがある。選択を残すと、その段落が選ばれたままになる。
                setBlockSelection(EMPTY_BLOCK_SELECTION);
                setBodyContextMenu(null);
              }}
            >
              {activeBodyContextMenu.selectionBlockIds.length > 1
                ? tEditorText("pageMenu.deleteSelection")
                : bodyBlockDeleteLabel(contextMenuBlock, tEditorText)}
            </ContextMenuItem>
          )}
        </ContextMenu>
      )}
      </section>
    </Graph3DPictureRequestsContext.Provider>
    </EditorExtensionProvider>
    </ProblemDisplayProvider>
    </ProblemNumberingProvider>
  );
}

export {
cloneTextFlowBlock,
hasBreakBefore,
isProblemFrameArea,
PROBLEM_AREA_ORDER,
problemAreaBlocksForEditor,
problemAreaDraftKey,
shouldShowProblemArea,
TEXT_FLOW_BLOCKS_PER_RENDER_UNIT_TARGET
} from "./page-canvas/block-ops";

export { getColumnBreakBeforeBlockIdForContextMenu } from "./page-canvas/column-layout";

export { getSelectionActionPopoverPosition,viewportToCanvasAnchor } from "./page-canvas/popover-anchors";

export { buildRenderUnits } from "./page-canvas/render-units";

export type { FlowUnitLayout,ProblemAreaColumnLayout,RenderUnit } from "./page-canvas/types";

export type { PageCanvasEditorProps } from "./page-canvas/editor-contracts";
export { PageBreakMarker } from "./page-canvas/page-chrome";
export { calculateVisiblePageRange,getVisiblePageIndexes } from "./page-canvas/virtualization";

/**
 * 紙面の描画は文書 1 つ分をまとめて抱えるので、親が別の理由で描画されただけで巻き込まれると重い。
 *
 * ここで効くのは主に「AI ストアの更新で `AiEnabledPageCanvasEditor` だけが描画された」場合で、
 * 文書が変わったときは当然 bail out しない。EditorShell から渡るハンドラの一部はまだ毎レンダー
 * 作り直されるため、その経路での取りこぼしは follow-up。
 */
export const PageCanvasEditor = memo(PageCanvasEditorImpl);

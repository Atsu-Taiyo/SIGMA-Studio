import type { Ref } from "react";
import { type CommentThreadsPanelProps } from "@/components/editor/CommentThreadsPanel";
import { type EditorExtensionContextValue } from "@/components/editor/editor-extension-context";
import {
  type TextFlowBodyBlockCommandRequest,
  type TextFlowChangeContext,
  type TextFlowHeadingCommandRequest,
  type TextFlowMaterialInsertRequest,
  type TextFlowProblemCommandRequest,
  type TextFlowReplaceOptions,
} from "@/components/editor/TextFlowEditor";
import {
  type OverlayAsset,
  type OverlayGraph3DShape,
  type PageLayout,
  type OverlaySnapshot,
  type PageOverlay,
  type ProblemAreaBlock,
  type ProblemAreaKind,
  type RichBlock,
  type SigmaBlock,
  type SigmaCommentAnchor,
  type SigmaCommentThread,
  type SigmaDocument,
} from "@/features/document";
import { type ProblemDisplayFilter } from "@/features/rendering/core";
import { type TextFlowBlock } from "@/features/text-editing";
import { type BlockDragMoveRequest } from "@/lib/block-drag-move";
import type { MaterialItem } from "@/types/material";
import { type MeasuredBlock } from "../overlay-canvas/anchor";
import type { OverlayPoint,OverlayTool } from "../overlay-canvas/types";
import type {
  OverlayActionRequest,
  OverlayArrangeAction,
  OverlayChangeOptions,
  OverlayCommandRequest,
  OverlayImageRequest,
  OverlayModeStatus,
  OverlaySelectionSummary,
  PageLayoutChangeOptions,
} from "../page-overlay-types";
import { type BlockInsertContainer,type TopLevelBlockBox } from "./block-affordances";
import type {
  PageCanvasEditorExtension,
  PageCanvasSelectionAction,
  PageCanvasExternalDrop,
  PageCanvasSelectionExtension,
} from "./editor-extension";
import type { PageLayoutSnapshot } from "./layout-snapshot";

import type { PageArrangementMode } from "@/features/rendering/core";

export interface PendingContentDeletion {
  docId: string;
  revision: number;
  deletedIds: readonly string[];
}

/** 最後のページの下に見せるものへ渡す、いまの紙面。 */
export interface PaperBelow {
  layout: Pick<PageLayoutSnapshot, "pageCount" | "textPageCount" | "figurePageCount" | "sectionPages">;
  /** 紙の高さと、ページの上端から次のページの上端まで (倍率 100 での px)。 */
  height: number;
  stride: number;
  /** 最後のページの紙の模様。 */
  pattern: React.CSSProperties | null;
  zoom: number;
  /** 紙に重なるガラス (`paper-glass.ts`)。場所の数え方は紙と同じ。 */
  glass: HTMLElement | null;
}

export interface PageCanvasEditorProps {
  document: SigmaDocument;
  /** 打ったばかりの文字まで入った教材。文字は後から描くので、`document` には、打った直後の文字がまだ無い。 */
  getDocument?: () => SigmaDocument;
  selectedId: string | null;
  selectedInlineMath: { id: string; tex: string; blockId?: string } | null;
  commentThreads?: SigmaCommentThread[];
  activeCommentThreadId?: string | null;
  highlightedCommentThreadId?: string | null;
  showComments?: boolean;
  commentPanel?: Omit<CommentThreadsPanelProps, "document" | "candidateTop" | "panelHeight" | "pendingTop" | "threadPositions">;
  overlaySelection: OverlaySelectionSummary;
  overlayCommentAnchor?: SigmaCommentAnchor | null;
  /**
   * 教材のページ総数 (`ownPageCount`) か、組んである枚数が変わったときの通知。`laidOut` は、最後のページの下に
   * 見せているだけの白紙も数える。
   *
   * 真値は `layoutViewState.pageCount` だけで、EditorShell はこれを持っていない。
   * DOM の `data-page-count` から読み戻すのは派生の逆流なので prop で上げる。
   */
  onPageCountChange?: (pageCount: number, laidOut: number) => void;
  /** 最後のページの下に見せるもの。上から下へ 1 枚ずつ並べる編集面にだけ出し、出力や見開きには出さない。 */
  renderBelowPages?: (paper: PaperBelow) => React.ReactNode;
  /** Reports the current DOM-measured body geometry for destructive paper conversion. */
  onMeasuredBlockRectsChange?: (blockRects: ReadonlyMap<string, MeasuredBlock>) => void;
  /**
   * 本文を覆う面（Word風の Backstage など）が出ている間 true。
   *
   * ここが window の **capture** リスナーなのが効いていて、覆っている側が window
   * capture で stopPropagation() しても、同じ window に付いた別の capture リスナーは
   * 止まらない（止められるのは stopImmediatePropagation だけで、それは他人の
   * リスナーを巻き添えにする）。`inert` も window レベルのリスナーには効かない。
   * したがって EditorShell の handleCommandShortcut / handleInlineShortcut と同じく、
   * フラグを受け取って自分で降りる必要がある。
   */
  shortcutsSuppressed?: boolean;
  /** 画面外の段落と見出しを計測用の表示に切り替える。出力では使わない。 */
  progressiveOpen?: boolean;
  /** Keep offscreen paragraphs visible while deferring their editors in a large notebook. */
  readingNote?: boolean;
  /** Optional desktop features composed around the reusable page editor. */
  editorExtensions?: EditorExtensionContextValue;
  /** Optional feature presentation layered into the reusable page editor. */
  pageExtension?: PageCanvasEditorExtension;
  fontSize: number;
  zoom: number;
  whiteboardStyleCard?: React.ReactNode;
  whiteboardPanX?: number;
  whiteboardPanY?: number;
  /** 錨の基準になる `.whiteboard-page-canvas` を EditorShell へ渡す。 */
  onWhiteboardViewportChange?: (element: HTMLDivElement | null) => void;
  /** パンは差分で渡す。絶対値だと 1 フレームに複数回動いたとき古い値へ足し込んでしまう。 */
  onWhiteboardPanBy?: (dx: number, dy: number) => void;
  /**
   * 倍率の変更を EditorShell へ委ねる。クランプも錨もあちらの `applyZoom` が持つので、
   * ここでは「いくつにしたいか」だけを渡す (二重にクランプしない)。リボンの ± と同じく
   * 更新関数で渡せるので、再レンダー前に 2 回押しても 1 段ぶん落ちない。
   */
  onWhiteboardZoomRequest?: (nextZoom: number | ((current: number) => number)) => void;
  onWhiteboardCameraReset?: () => void;
  historyRevision: number;
  onSelect: (blockId: string | null) => void;
  onChange: (
    blockId: string,
    updater: (block: SigmaBlock | ProblemAreaBlock) => SigmaBlock | ProblemAreaBlock,
    context?: TextFlowChangeContext,
  ) => void;
  onDelete: (blockId: string) => void;
  /** Removes body blocks wherever they live, without emptying their text first. */
  onDeleteBlocks?: (blockIds: string[]) => void;
  /**
   * Adds an empty paragraph next to a top-level block, or at the end when the anchor is null.
   * `container` があれば、その入れ物の中 (問題の領域の末尾) へ足す。
   */
  onInsertBodyBlock?: (anchorBlockId: string | null, position: "before" | "after", container?: BlockInsertContainer) => void;
  /** グリップのドラッグ (Notion 風のブロック移動・段組化)。 */
  onMoveBlocks?: (request: BlockDragMoveRequest) => void;
  /** ⌥⇧↑/↓ で前後の兄弟と入れ替える。 */
  onMoveBlocksByStep?: (unitIds: string[], direction: "up" | "down") => void;
  onCopyBlock: (blockId: string) => void;
  onPasteBlock?: (blockId: string, position: "before" | "after") => void;
  canPasteProblem?: boolean;
  onWrapBlockInColumns?: (blockIds: string[], columnCount: number) => void;
  onUnwrapColumns?: (sectionId: string) => void;
  onUnwrapBox?: (boxId: string) => boolean;
  onResizeLayoutColumns?: (sectionId: string, dividerIndex: number, leftWidth: number, rightWidth: number) => void;
  onBlockSpaceAfterChange?: (blockId: string, spaceAfterPx: number) => void;
  onDuplicate: (blockId: string) => void;
  onMove: (blockId: string, direction: "up" | "down") => void;
  onAddProblemBlock: (problemId: string, area: ProblemAreaKind, block: RichBlock) => void;
  onReplaceTextFlow: (
    previousIds: string[],
    nextBlocks: TextFlowBlock[],
    context?: TextFlowChangeContext,
    options?: TextFlowReplaceOptions,
  ) => void;
  onPageLayoutChange: (layout: PageLayout, options?: PageLayoutChangeOptions) => void;
  onOverlayChange: (overlay: PageOverlay, options?: OverlayChangeOptions) => void;
  /**
   * Writes the picture taken of a 3D figure after its canvas was left, or drops the outdated one for null,
   * if the document still has the figure as it was drawn. Absent, nothing is drawn for a canvas once it is left.
   */
  onGraph3DPicture?: (figure: OverlayGraph3DShape, picture: OverlayAsset | null) => boolean;
  onOverlayImagesRequest: (files: File[], point?: OverlayPoint) => void;
  materials?: MaterialItem[];
  onMaterialInsert?: (request: TextFlowMaterialInsertRequest & { origin: OverlayPoint }) => void;
  onMaterialSaveRequest?: (targetBlockId?: string | null) => void;
  onSelectionMaterialSaveRequest?: (blockIds: string[]) => void;
  /** 選択中の図形だけを PDF に出力する。出力できる環境でだけ渡る。 */
  onSelectionPdfExport?: () => void;
  onProblemCommand?: (request: TextFlowProblemCommandRequest) => boolean;
  onBodyBlockCommand?: (request: TextFlowBodyBlockCommandRequest) => boolean;
  onHeadingCommand?: (request: TextFlowHeadingCommandRequest) => boolean;
  /** Signals a content deletion so figures anchored to removed blocks can re-anchor and move up. */
  pendingDeletion: PendingContentDeletion | null;
  /** Persists an automatic re-anchor without adding a separate undo entry (folds into the deletion). */
  /** `base` is what the change was computed from. A stroke drawn since then must stay (MISS.md R33). */
  onReanchorOverlay: (overlay: PageOverlay, base: OverlaySnapshot) => void;
  overlayCommandRequest: OverlayCommandRequest | null;
  overlayImageRequest: OverlayImageRequest | null;
  overlayActionRequest: OverlayActionRequest | null;
  overlayArrangeShortcutLabels?: Partial<Record<OverlayArrangeAction, string>>;
  onOverlayEditingChange?: (editing: boolean) => void;
  onOverlayCommandHandled: (requestId: number) => void;
  onOverlayImageHandled: (requestId: number) => void;
  onOverlayActionHandled: (requestId: number) => void;
  onOverlayModeStatusChange?: (status: OverlayModeStatus) => void;
  onOverlaySelectionSummaryChange?: (summary: OverlaySelectionSummary) => void;
  onOverlayActiveToolChange?: (tool: OverlayTool) => void;
  onRunningRegionEditingChange?: (kind: "header" | "footer" | null) => void;
  renderSelectionActions?: (anchor: SigmaCommentAnchor) => React.ReactNode;
  /** `placement` は本文の選択から押したときの錨 (画面座標)。その下に入力欄を浮かべる。 */
  onCommentAnchorRequest?: (anchor: SigmaCommentAnchor, placement?: { left: number; top: number }) => void;
  onCommentAnchorCandidateChange?: (anchor: SigmaCommentAnchor | null) => void;
  onCommentThreadSelect?: (threadId: string) => void;
  suppressSelectionActions?: boolean;
  /**
   * 選択の近くに出す編集操作 (書式・図形の操作)。機能側の選択アクション (AI など) と並べて出す。
   * 何を並べるかは呼び出し側が決め、紙面は選択の測定と配置だけを持つ。
   */
  selectionTools?: PageCanvasSelectionExtension;
  /** ポケットのように、紙面の外から運ばれてきたドラッグを受ける。 */
  externalDrop?: PageCanvasExternalDrop;
  /**
   * `"paged"` renders the canvas for output rather than for editing: every page is
   * materialized (no windowing) and the editing chrome is suppressed in CSS. The
   * geometry-producing code paths are deliberately untouched, because the PDF is a
   * clone of this DOM — see docs/pdf-parity-architecture.md.
   */
  presentation?: "edit" | "paged";
  /** 紙面を組み終えたかを答える関数を置く所。用紙に切る側 (`PagedRenderSurface`) が、切る直前に聞く。 */
  layoutSettledRef?: Ref<() => boolean>;
  /**
   * ページの並び (表示だけの設定。文書には書かない)。`"spread"` は 2 ページずつ横に並べる。
   * 座標・ページ割り・保存する値は 1 列のときと同じモデル座標のまま、描くときだけ動かす
   * (`features/rendering/core/page-arrangement.ts`)。ホワイトボードと `presentation="paged"` は常に 1 列。
   */
  pageArrangement?: PageArrangementMode;
  /**
   * 問題のうち見せる領域 (設定 > 表示 の 問題 / 解答 / コメント)。表示だけの絞り込みで、教材は変えない。
   * 隠した領域は描かず、ページ割りにも入れない。描いた領域はふだんどおり編集でき、領域ごとの書き戻し
   * (`replaceProblemAreaRichBlocks`) は描いていない領域に触れない。隠した領域に錨を下ろした図形は、
   * 呼び出し側が `editorExtensions` の `overlayEditPolicy` で見せず・触らせず・書き換えさせない
   * (`collectProblemDisplayHiddenShapeIds`)。
   */
  problemDisplay?: ProblemDisplayFilter;
  /** プレビューで本文を絞る前に確定した問題番号。通常の編集面では現在の教材から求める。 */
  problemNumbers?: ReadonlyMap<string, number>;
  /**
   * Whether this canvas announces the local selection to other participants of the
   * document session. Output surfaces never do; a read-only pane that only shows a
   * document next to the one being edited must not either (defaults to edit mode).
   */
  publishesSessionPresence?: boolean;
}

export interface BlockHandleSelection {
  ids: string[];
  boxes: TopLevelBlockBox[];
}

export interface ExtensionActionPopoverState {
  action: PageCanvasSelectionAction;
  position: { left: number; top: number };
}

/**
 * Measure every top-level flow block (paragraphs/headings inside text editors +
 * standalone block units) in unzoomed canvas coordinates (top includes the page
 * top margin, matching `measureBlockTops` / shape anchor resolution).
 */
/**
 * Per-block cache of intrinsic line boxes, keyed by block id. Line-box
 * measurement (`range.getClientRects()` in `measureElementLineBoxes`) is the
 * dominant per-keystroke cost on large documents — it runs for every top-level
 * block on every recompute. But a block's line layout only depends on its own
 * content, width, and zoom; typing in a sibling merely shifts its position. So
 * we store each block's line boxes RELATIVE to its own top/left and reuse them
 * whenever size and zoom are unchanged, re-offsetting by the current position
 * (which we read cheaply from `getBoundingClientRect` regardless).
 */
export interface ProblemContextMenuState {
  problemId: string;
  area: ProblemAreaKind;
  left: number;
  top: number;
  /** The clicked (or marker-owning) block id inside `area`; null in `lead` (a single block, so a manual break is meaningless there). */
  breakBlockId: string | null;
  /** Selection-aware sibling block ids for range operations, scoped to `breakBlockId`; empty when `breakBlockId` is null. */
  selectionBlockIds: string[];
  breakTargetBlockId: string | null;
  nextBreakBefore: boolean;
}

export interface BodyContextMenuState {
  blockId: string;
  /** Selection-aware sibling block ids used by range operations; always includes `blockId`. */
  selectionBlockIds: string[];
  breakTargetBlockId: string | null;
  nextBreakBefore: boolean;
  left: number;
  top: number;
}

export interface ProblemAreaResizeState {
  problemId: string;
  area: ProblemAreaKind;
  startClientY: number;
  startHeightMm: number;
}

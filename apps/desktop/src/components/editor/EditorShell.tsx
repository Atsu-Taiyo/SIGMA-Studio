"use client";

import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Inline, Inset } from "@/components/ui/layout";

import { PersistentWorkspaceEditors, PersistentWorkspaceCanvas, usePersistentWorkspacePane, usePersistentPaneLifecycle, workspacePersistenceState } from "./editor-shell/persistent-workspace";
import { EditorInputContext, OwnSurfacesContext } from "./editor-input-context";
import { isTextPointerSelectionClick } from "@/components/editor/text-pointer-selection";
import { stepBoard } from "./page-canvas/moving-board";
import { findCommentThreadElement, scrollToCommentMark } from "./page-canvas/comment-geometry";
import type { PaperBelow, PendingContentDeletion } from "./page-canvas/editor-contracts";
import type { DocumentSessionHost } from "@/features/document-session/contracts";
import { isDocumentWritable } from "@/features/document-session/writable";
import { DocumentSessionContext,DocumentWritableContext,DocumentWriteReport,DocumentWriteReportContext } from "./document-session-context";
import { DOCUMENT_BLOCK_OPERATION_PORTS } from "./editor-shell/document-operation-ports";
import { useProblemLibraryInsert } from "./editor-shell/use-problem-library-insert";
import { resolveHistoryCaret, type EditorHistorySelection } from "./editor-shell/history-caret";
import { scheduleEditorBlockFocus } from "./editor-shell/editor-focus";
import { useEditorHost } from "./editor-shell/editor-host";
import type { AiEditAttachment,AiEditPreviewState,AiEditReference,AiEditShapeOnlyPreview,AiProposalApplyOutcome } from "./editor-shell/editor-host-contracts";
import { tAi,tEditor,tShape,tWorkspace } from "./editor-shell/editor-translations";
import { writeToSession } from "./editor-shell/write-to-session";
import { statusAfterTabRecord } from "./editor-shell/tab-record-status";
import { useForgetOpenedBackups } from "./editor-shell/SaveStatusIndicators";
import { sessionReadOnlyExtensions } from "./editor-shell/session-read-only-extensions";
import { useAiInlineGeometry } from "./editor-shell/use-ai-inline-geometry";
import { useAiSurfaceController } from "./editor-shell/use-ai-surface-controller";
import { useCommandSettingsController } from "./editor-shell/use-command-settings-controller";
import { useCompactChrome } from "./editor-shell/use-compact-chrome";
import { useDesktopUpdateController } from "./editor-shell/use-desktop-update-controller";
import { useDocumentBodyCommands } from "./editor-shell/use-document-body-commands";
import { useDocumentPrintController } from "./editor-shell/use-document-print-controller";
import { useShapeSelectionPdfExport } from "./editor-shell/shape-selection-pdf-export";
import { useFigureCompatibility } from "./editor-shell/use-figure-compatibility";
import { useDocumentRecovery } from "./editor-shell/use-document-recovery";
import { useProblemDisplayEditing } from "./editor-shell/use-problem-display-editing";
import { OutlineDock } from "./OutlineDock";
import { AI_USAGE_SETTINGS_ENTRY_ID } from "./settings-catalog";
import { mergeEditorExtensionSets } from "./webmcp/webmcp-editor-extensions";
import { useEditorChromeController } from "./editor-shell/use-editor-chrome-controller";
import { useEditorDialogState } from "./editor-shell/use-editor-dialog-state";
import { useEmbeddedDocumentSync } from "./editor-shell/use-embedded-document-sync";
import { useMcpProposalController } from "./editor-shell/use-mcp-proposal-controller";
import { useOverlaySettingsController } from "./editor-shell/use-overlay-settings-controller";
import { PreferredFontContext } from "./text-flow/preferred-font-context";
import { useTextFormattingState } from "./editor-shell/use-text-formatting-state";
import { useWindowCloseBoundary } from "./editor-shell/use-window-close-boundary";
import { useWorkspaceDocumentNavigation } from "./editor-shell/use-workspace-document-navigation";
import { useWorkspaceInitialization } from "./editor-shell/use-workspace-initialization";
import { openStartupScreen as openStartupScreenGate } from "./editor-shell/startup-screen";
import { useWorkspaceTabCoordination } from "./editor-shell/use-workspace-tab-coordination";

import { registerEditorClipboardEvents } from "./editor-shell/clipboard-events";
import { copyDocumentBlockToClipboard, insertDocumentBlocksPaste } from "./editor-shell/document-block-clipboard";
import type { DocumentStorageChangeEvent,EmbeddedEditorHost } from "./editor-shell/document-lifecycle-types";
import { registerDocumentStorageSynchronization } from "./editor-shell/document-storage-sync";
import { type DocumentTabOpenOptions } from "./editor-shell/document-tab-commands";
import { MaterialLibraryDialogs } from "./editor-shell/material-library-dialogs";
import { useCommandPalette } from "./editor-shell/use-command-palette";
import { useCommentActions } from "./editor-shell/use-comment-actions";
import { useDesktopMenuActions } from "./editor-shell/use-desktop-menu-actions";
import { sigmaFileName, useDocumentFileCommands } from "./editor-shell/use-document-file-commands";
import { useDocumentSaveBoundary } from "./editor-shell/use-document-save-boundary";
import { useEditorCommandRouting } from "./editor-shell/use-editor-command-routing";
import { useExternalDocumentOpen } from "./editor-shell/use-external-document-open";
import { useMaterialLibraryController } from "./editor-shell/use-material-library-controller";
import { useWorkspaceDocumentCommands } from "./editor-shell/use-workspace-document-commands";
import { useRememberNewDocumentPageSetup } from "./editor-shell/new-document-page-setup-memory";
import { useNewMaterialTargets } from "./editor-shell/use-new-material-targets";
import type { CreatedMaterialNotice } from "./editor-shell/new-material-destination";
import { NewMaterialCreatedDialog } from "./NewMaterialCreatedDialog";
import { MaterialLinkFailureDialog } from "./MaterialLinkFailureDialog";
import { ReferenceFailureDialog } from "./ReferenceFailureDialog";
import { NO_WORDS, type SearchWords } from "./SearchPanel";
import { useDocumentReferences } from "./editor-shell/use-document-references";
import type { MaterialLinkFailureNotice } from "./editor-shell/use-document-file-commands";
export type { EmbeddedEditorHost } from "./editor-shell/document-lifecycle-types";

import { History, RotateCcw, TriangleAlert } from "lucide-react";
import type { CSSProperties,MouseEvent,ReactNode,RefObject,SetStateAction } from "react";
import { flushSync } from "react-dom";
import {
lazy,
Suspense,
startTransition,
useCallback,
useEffect,
useInsertionEffect,
useLayoutEffect,
useMemo,
useRef,
useState,
useSyncExternalStore
} from "react";

import { APP_READY_EVENT } from "@/components/StartupSplash";



import { CommandPalette } from "@/components/editor/CommandPalette";
import { CommandSettingsDialog } from "@/components/editor/CommandSettingsDialog";
import { CommentDock } from "@/components/editor/CommentDock";
import { CommentRail } from "@/components/editor/CommentRail";
import { FloatingCommentComposer } from "@/components/editor/FloatingCommentComposer";
import {
  applyFontToInlineMathSelection,
  captureInlineMathFontTarget,
  notifyInlineMathFontMenuClosed,
} from "@/components/tiptap/inline-math-font";
import type { CommentPanelAuthor } from "@/components/editor/CommentThreadsPanel";
import { DesktopSettingsModal } from "@/components/editor/DesktopSettingsModal";
import { ExtensionsDialog } from "@/components/editor/extensions/ExtensionsDialog";
import { DocumentLibraryDialog } from "@/components/editor/DocumentLibraryDialog";
import { DocumentOpenFailurePanel } from "@/components/editor/DocumentOpenFailurePanel";
import { FolderImportDialog } from "./extensions/FolderImportDialog";
import { ExtensionImportLoading } from "@/components/editor/ExtensionImportLoading";
import { ImportResultNotice } from "@/components/editor/ImportResultNotice";
import { useExtensionMenu } from "@/components/editor/extensions/use-extension-menu";
import { ProblemLibraryDialog } from "@/components/editor/ProblemLibraryDialog";
import { DocumentTextCopyDialog } from "@/components/editor/DocumentTextTransferDialog";
import {
type SelectedInlineMath
} from "@/components/editor/EditorSettings";
import { Graph3DSettingsPanelHost } from "@/components/editor/Graph3DSettingsPanel";
import { PageSettingsDialog } from "@/components/editor/PageSettingsDialog";
import { TexCommandReferenceDialog } from "@/components/editor/TexCommandReferenceDialog";
import { TexEnvironmentSettingsDialog } from "@/components/editor/TexEnvironmentSettingsDialog";
import { VersionHistoryPanel, type VersionHistorySelection } from "@/components/editor/VersionHistoryPanel";
import { WindowCloseSaveDialog } from "@/components/editor/WindowCloseSaveDialog";
import { type WorkspacePaneHandoff,type WorkspacePaneView } from "@/components/editor/WorkspaceTabGroupGrid";
import { WorkspaceTabStrip } from "@/components/editor/WorkspaceTabStrip";
import { isOverlayDragHistoryGroup } from "./overlay-canvas/drag-history-group";
import { OverlayImagePreviewContext } from "./overlay-canvas/image-preview-context";
import { useTikzEditor } from "./tikz/use-tikz-editor";
import { isApparatusMaterial } from "@/features/apparatus/catalog";
import { createOverlayClipboardPayload, isProblemPasteAvailable, setProblemPasteAvailable, subscribeProblemPasteAvailable } from "@/lib/editor-clipboard";
import { chemicalPayload } from "./chemistry/insertion";

import { HeldBodySelectionOverlay } from "@/components/editor/editor-shell/HeldBodySelectionOverlay";
import { useChromeHeldBodySelection } from "@/components/editor/editor-shell/use-chrome-held-body-selection";
import type { EditorChromeValue } from "@/components/editor/editor-shell/chrome/chrome-types";
import { renderEditorChrome } from "@/components/editor/editor-shell/chrome/editor-chrome";
import { NO_COLUMN_COMMAND,resolveColumnCommandState } from "@/components/editor/editor-shell/chrome/layout-commands";
import {
BASE_EDITOR_FONT_SIZE,
DEFAULT_OUTLINE_WIDTH,
EMPTY_OVERLAY_SELECTION,
filterFontFamilyGroups,
FORMAT_TEXT_EVENT,
INSERT_INLINE_MATH_EVENT,
MAX_DOCUMENT_HISTORY,
MAX_OUTLINE_WIDTH,
MIN_EDITOR_WIDTH_WHILE_RESIZING_OUTLINE,
MIN_OUTLINE_WIDTH,
PAGE_NAVIGATOR_MAX_SCALE,
PAGE_NAVIGATOR_MIN_SCALE,
PAGE_NAVIGATOR_PRINT_PAGE_HEIGHT_PX,
PAGE_NAVIGATOR_PRINT_PAGE_WIDTH_PX,
PAGE_NAVIGATOR_SCALE_GUTTER_PX,
REPORT_ISSUE_FORM_URL,
TEXT_ALIGN_OPTIONS,
ZOOM_PRESETS
} from "@/components/editor/editor-shell/constants";
import { type DocumentOpenFailure } from "@/components/editor/editor-shell/document-open-failure";
import { formatDocumentRecoveryStatus } from "@/components/editor/editor-shell/recovery-status";
import { WhiteboardStyleCard } from "./editor-shell/selection-toolbar/WhiteboardStyleCard";
import { SelectionToolbarProvider,type SelectionToolbarBinding } from "@/components/editor/editor-shell/selection-toolbar/binding";
import { fontFamilyFormatValue, type FontFamilyMenuModel } from "@/components/editor/editor-shell/FontFamilyMenuContent";
import { createSelectionToolbarExtension } from "@/components/editor/editor-shell/selection-toolbar/extension";
import { planShapeTools } from "@/components/editor/editor-shell/selection-toolbar/model";
import type { DocumentChange,DocumentChangeOptions,HiddenDocumentTargets } from "@/components/editor/editor-shell/types";
import { buildLineToolItems,buildShapeGallerySections,isLineToolCommand } from "@/components/editor/overlay-canvas/shape-gallery";
import type { ShapeTypeChangeCommand } from "@/components/editor/overlay-canvas/shape-type-change";
import type { OverlayPoint,OverlayTool } from "@/components/editor/overlay-canvas/types";
import {
FLUSH_OVERLAY_CHANGES_EVENT,
LEAVE_OVERLAY_EVENT,
type OverlayActionRequest,
type OverlayActionRequestInput,
type OverlayArrangeAction,
type OverlayChangeOptions,
type OverlayCommand,
type OverlayCommandRequest,
type OverlayImageRequest,
type OverlayModeStatus,
type OverlaySelectionStylePatch,
type OverlaySelectionSummary,
type PageLayoutChangeOptions,
settleOwnSurfaces
} from "@/components/editor/page-overlay-types";
import {
BODY_SELECTION_SHAPES_REQUEST_EVENT,
type BodySelectionShapesRequestDetail,
} from "@/components/editor/text-flow/body-shape-selection";
import { TEXT_FLOW_CHANGE_START_EVENT,TEXT_FLOW_SELECTION_BOOKMARK_EVENT } from "@/components/editor/text-flow/caret-bookmark-events";
import { deliverCaret,isCaretShown,requestCaret } from "@/components/editor/text-flow/caret-router";
import { OVERLAY_SHAPES_PASTE_REQUEST_EVENT,type OverlayShapesPasteRequestDetail } from "@/components/editor/text-flow/text-and-shapes-clipboard";
import type { TextFlowChangeContext,TextFlowReplaceOptions } from "@/components/editor/text-flow/types";
import { WebMcpBridge,type WebMcpBridgeHandle } from "@/components/editor/webmcp/WebMcpBridge";
import type { WebMcpHistoryEntry } from "@/components/editor/webmcp/webmcp-history";
import { LedgerSchemaFailurePanel } from "@/components/ledger/LedgerSchemaFailurePanel";
import { PdfExportSuccessDialog } from "@/components/print/PdfExportSuccessDialog";
import { ImportDialog, type ImportOutcome, type ImportRequest } from "@/components/transfer/ImportDialog";
import { drawPdfFirstPage, pickImportFile } from "@/components/transfer/import-files";
import { listImportKinds, type ImportPlace } from "@/components/transfer/import-kinds";
import { OutputDialog } from "@/components/transfer/OutputDialog";
import { listOutputFormats } from "@/components/transfer/output-formats";
import { PrintPreviewPageNavigator } from "@/components/print/PrintPreview";
import { PagedRenderSurface } from "@/components/print/paged-render/PagedRenderSurface";
import { TemplateGallery, type TemplateGalleryMode } from "@/components/templates/TemplateGallery";
import { SELECT_INLINE_MATH_EVENT } from "@/components/tiptap/inline-math-extension";
import { NATIVE_HISTORY_COMMAND_EVENT,type NativeHistoryCommandDetail } from "@/components/tiptap/native-history-guard";
import { QR_CODE_REQUEST_EVENT,type QrCodeRequestDetail } from "@/components/tiptap/url-detection-extension";
import { Tooltip } from "@/components/ui/Tooltip";
import {
closeRightDock
} from "@/features/right-dock/model/right-dock-state";
import { POCKET_PAGE_DROP, usePocketPageHost } from "@/components/editor/editor-shell/use-pocket-page-host";
import { PocketBar, usePocketPhase } from "@/features/pocket";
import { FilesPanel } from "@/features/right-dock/view/FilesPanel";
import { RightDockToggle } from "@/features/right-dock/view/RightDock";
import { RightDockHost } from "@/features/right-dock/view/RightDockHost";
import { resolveTextToolbarLockReason, resolveTextToolbarMarkState, resolveTextToolbarTarget } from "./editor-shell/text-toolbar-target";

import { readRenderedTextFontSize,type SelectionFontSize } from "@/components/tiptap/text-format-font-size";
import {
diffDeletedContentIds,
DocumentHistoryController,
ensurePageLayout,
expandMarginsForRunningRegions,
getPageLayoutIssues,
getPageMetrics,
inlineNodesToPlainText,
insertTopLevelDocumentBlocks,
isWhiteboardPageLayout,
MAX_LINE_HEIGHT,
MIN_LINE_HEIGHT,
MIN_PAGE_BODY_HEIGHT_MM,
MM_TO_PX,
mergeOverlaySnapshot,
normalizeLineHeight,
normalizeOverlaySnapshot,
normalizePageLayout,
PAGE_GAP_PX,
type OverlaySnapshot,
repairDuplicateTopLevelIds,
type BoxedVariant,
type CommentMutationPorts,
type InlineNode,
type OverlayAsset,
type OverlayGraph3DShape,
type OverlayShape,
type PageLayout,
type PageOverlay,
type ProblemAreaKind,
type RichBlock,
type SigmaBlock,
type SigmaCommentAnchor,
type SigmaCommentThread,
type SigmaDocument,
type SigmaTextRangeCommentAnchor,
type TextAlign,
  establishedBodyFontFamily,
  stepFontSize,
} from "@/features/document";
import { START_TEXT_BOX_WIDTH, type MeasuredBlock } from "@/features/drawing";
import { MathEnvironmentProvider } from "@/features/rendering/adapters/react";
import {
  createPageArrangement,
  displayCanvasSize,
  FULL_PROBLEM_DISPLAY,
  isProblemDisplayFiltered,
  parseDocumentTitleInlineNodes,
  PROBLEM_DISPLAY_PARTS,
  toggleProblemDisplayPart,
  type ProblemDisplayFilter,
  type ProblemDisplayPart,
} from "@/features/rendering/core";
import {
convertBlockStyle,
insertTopLevelTextFlowBlocks,
replaceTopLevelTextFlowBlocks,
setLayoutSectionColumnCount,
updateInlineMathTexInDocument,
type TextFlowBlock,
type TextFlowSelectionBookmark
} from "@/features/text-editing";
import {
decideAiApprovedDocument
} from "@/lib/ai-run-applier";







import { isUntouchedNewDocument } from "@/components/editor/editor-shell/new-document-draft";
import { saveUntilClean } from "@/components/editor/editor-shell/boundary-save-policy";
import { DEFAULT_AI_EDIT_MODEL,DEFAULT_AI_EDIT_REASONING_EFFORT } from "@/lib/ai/sigma-doc-edit-schema";
import { createEmptyEditorDocument } from "@/lib/blank-document";
import {
DEFAULT_COMMENT_COLOR,
visibleCommentThreads,
type CommentView,
} from "@/lib/comments";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { areWholeDocumentsEquivalent } from "@/lib/whole-document-equivalence";
import {
documentTitleInputValue,
isDocumentTitleExplicit,
resolveDocumentTitle,
resolveDocumentTitleContent
} from "@/lib/document-title";
import {
addRichBlockToProblem,
collectBlocksById,
createParagraph,
duplicateTopLevelBlock,
ensureEditableBody,
findBlock,
moveTopLevelBlock,
updateBlockInDocument
} from "@/lib/document-tree";
import {
createAddedFontCommands,
detectEditorShortcutPlatform,
findCommandByShortcut,
type EditorCommandId,
type EditorRuntimeCommandDefinition
} from "@/lib/editor-command-shortcuts";
import { DEFAULT_FILL_OPACITY } from "@/lib/fill-opacity";
import type { Graph2DPreset } from "@/lib/graph2d";
import { getHeadingNumberMap } from "@/lib/heading-numbering";
import {
getAppLocale
} from "@/lib/i18n";
import { useT } from "@/lib/i18n/react";
import { createId } from "@/lib/id";
import { requiredSigmaDocVersion } from "@/features/document/model/version";
import { settleNotebookEdit } from "@/lib/notebook";
import { withSheets, type BlankSheet } from "@/lib/notebook-next-sheets";
import { noteLocalEdit, noteRestoredBody } from "@/components/editor/page-canvas/use-figures-follow-text";
import { foldFigureLayer } from "./notebook/figures";
import { KeptPagesNotice } from "./notebook/KeptPagesNotice";
import { FoundPlace } from "./notebook/FoundPlace";
import { noticeInApp } from "./notebook/host";
import { NextSheet } from "./notebook/NextSheet";
import { NextSheets } from "./notebook/next-sheets";
import { openInkOverlay } from "./overlay-canvas/ink-overlay";
import { NotebookTools } from "./notebook/NotebookTools";
import type { NoteSearch } from "./notebook/NoteSearchPanel";
import { announceReceived } from "./notebook/received";
import { Button as NotebookButton } from "@/components/ui/Button";
import { availableDocumentTitle } from "@/lib/library-ledger";
import type { LedgerSchemaFailure } from "@/lib/library-schema";
import { buildOutlineNavigation } from "@/lib/outline-navigation";
import { getSupportedOverlayImageFiles } from "@/lib/overlay-image-files";
import { countPerformanceEvent,measurePerformance } from "@/lib/performance";
import { OPEN_LINK_REQUEST_EVENT, readOpenLinkRequest } from "@/lib/link-open-request";
import { generateQrPngFile } from "@/lib/qr-code";
import type { SigmaDocumentRecoveryIssue } from "@/lib/sigma-doc-schema";
import {
captureDocumentVersion,
createDocumentFromSigmaDocument,
createNewDocument,
createObservedDocumentWrite,
deleteDocument,
listSavedDocuments,
loadDocumentByFileIdWithRecovery,
saveWorkspaceState as persistWorkspaceState,
type DocumentMetadata
} from "@/lib/storage";
import { templateInsertContent } from "@/lib/templates";
import { useUiLayoutPreference } from "@/lib/ui-layout-preference";
import { usePageArrangementPreference, type PageArrangementPreference } from "@/lib/page-arrangement-preference";
import { useCustomFonts } from "@/lib/use-custom-fonts";
import { localFontMenuGroups } from "@/lib/local-font-menu";
import { formatSigmaValidationCode } from "@/lib/validation-text";
import {
reconcileWorkspaceLayoutDocuments,
workspaceLayoutOpenFileIds
} from "@/lib/workspace-tab-groups";
import type { TemplateItem } from "@/types/template";
import { useStore } from "zustand";

import {
deliverHistoryShortcutToFocusedSurface,
isTextEntryTarget,
} from "@/components/editor/editor-shell/command-shortcut-targets";
import type { DocumentReplacementHold, DocumentReplacementReason, DocumentReplacementSteps } from "@/components/editor/editor-shell/document-replacement-gate";
import {
documentReplacementAbandonedText,
documentReplacementInProgressText,
documentReplacementInputRefusedText,
useDocumentReplacementGate,
useDocumentReplacementLockExtensions,
useSessionReplacementHold,
} from "@/components/editor/editor-shell/use-document-replacement-gate";
import { useImeCompositionTracking } from "@/components/editor/editor-shell/use-ime-composition-tracking";
import {
getDefaultDocumentSelectionId,
sameDocumentMetadatas,
updateSavedDocumentMetadata,
sameOverlaySelectionSummary
} from "@/components/editor/editor-shell/document-helpers";
import {
queueLatestDocumentChange,
syncDocumentRefWhenStateIsCurrent,
takeLatestDocumentChange,
type AutoAppliedWrite,
type SuccessfulDocumentSave
} from "@/components/editor/editor-shell/document-state-sync";
import {
isDocumentVersionRestoreContextCurrent,
runDocumentVersionRestore,
type DocumentVersionRestoreResult,
} from "@/components/editor/editor-shell/document-version-restore";
import {
captureEditorTabViewState,
placeCaretAtPointWhenReady,
resolveEditorTabViewState,
scheduleEditorTabViewRestore,
type EditorTabViewState,
type ResolvedEditorTabViewState,
} from "@/components/editor/editor-shell/editor-tab-view-state";
import { followGraph3DPictures, storeGraph3DPicture } from "@/components/editor/editor-shell/graph3d-picture-document";
import { handleHeadingCommandAutoNumbering } from "@/components/editor/editor-shell/heading-command";
import {
convertOverlayToWhiteboard,
createOverlaySelectionCommentAnchor,
ensureOverlayAnchorOffsets,
getSharedOverlayLineDash,
getSharedOverlayLineSize,
} from "@/components/editor/editor-shell/overlay-helpers";
import { getVisibleEditorPageNumber,scrollEditorCanvasToPage } from "@/components/editor/editor-shell/page-navigation";
import {
clampBoxedTextPaddingY,
clampBoxedTextRoundness,
formatFontSize,
getFontFamilyLabel,
normalizeBoxedTextVariant,
normalizeToolbarFontFamily,
type BlockStyleCommandValue
} from "@/components/editor/editor-shell/toolbar-formatting";
import { useRequestedCommentThread } from "@/components/editor/editor-shell/use-requested-comment-thread";
import { useRequestedDocumentLocation } from "@/components/editor/editor-shell/use-requested-document-location";
import { holdPaper, releasePaper, type ZoomAnchor } from "@/components/editor/editor-shell/paper-zoom";
import { stepBetween, stepOfInk, type Direction, type Step } from "@/components/editor/notebook/next-step";
import type { Board } from "@/components/editor/notebook/use-board-view";
import { endWriting, textBoxPastePoint, type TextBoxes } from "@/components/editor/notebook/use-text-boxes";
import { framePasted } from "@/components/editor/notebook/Videos";
import {
panCamera,
resetCamera,
resolveNextZoom,
resolveWheelIntent,
WHEEL_LINE_HEIGHT_PX,
zoomCameraAt,
} from "@/components/editor/editor-shell/whiteboard-camera";
import {
createUnsavedEditBackupTitle,
uniqueStringIds,
type DegradedWatcherScope
} from "@/components/editor/editor-shell/workspace-request";
import { createBlockCommentAnchor } from "@/components/editor/page-canvas/popover-anchors";
import { isAnyBlockShown, scrollToShownElement } from "@/components/editor/page-canvas/visible-block-pieces";
import type {
TextFlowBodyBlockCommandRequest,
TextFlowHeadingCommandRequest,
TextFlowMaterialInsertRequest,
TextFlowProblemCommandRequest,
} from "@/components/editor/text-flow/types";
import { createEditorStore,EditorStoreProvider,type EditorStore } from "@/features/editor-state";
import { useStableCallback } from "@/lib/react/use-stable-callback";
import { beginTablePlacementFeedback,cancelTablePlacementFeedback,trackTablePlacementPointer } from "./overlay-canvas/table-placement-feedback";
import { getPointerPasteClientPoint, trackPointerForPaste } from "./overlay-canvas/pointer-paste";
/**
 * コメントの既定の作者。
 *
 * **参照が毎描画で変わってはいけない** — この値を依存に持つメモ化 (コメント追加・
 * 返信・リアクション・パネル props) が軒並み崩れるため。一方で表示名は言語で
 * 変わるので、`name` は getter にして**読むたびに**現在の言語で解決する。
 * 言語切り替え時に画面へ反映させるのは `commentPanelProps` の依存に入れた
 * `uiLocale` の役目。
 */
const COMMENT_AUTHOR: CommentPanelAuthor = {
  avatarUrl: null,
  get name() {
    return tEditor("shell.guest");
  },
};

/**
 * 本文編集面の文言 (`editor` namespace)。
 *
 * **`useT` ではなく呼び出し時にロケールを読む。** ステータス文言のほとんどは
 * `useCallback` の中から出るので、hook で受け取ると 40 本以上の依存配列に
 * 翻訳関数が載り、React Compiler の手動メモ化保持と噛み合わなくなる
 * (実測: lint エラーが 109 → 124 に増えた)。呼び出し時解決なら依存が増えず、
 * しかもイベント発火時点の言語で解決するので、こちらの方が意味的にも正しい。
 *
 * 画面 (JSX) から呼んだ場合も正しい言語になる: `EditorShell` は `useT` を
 * 経由してロケールストアを購読しているので、言語を切り替えれば再描画される。
 */
const COMMENT_MUTATION_PORTS: CommentMutationPorts = {
  now: () => new Date().toISOString(),
  createId,
};
/** 図形の無い文書でも参照が変わらないよう固定 (memo依存の無駄な再計算を避ける)。 */
const ChemicalStructureDialog = lazy(() => import("./chemistry/ChemicalStructureDialog"));
const EMPTY_OVERLAY_SHAPES: OverlayShape[] = [];
const EMPTY_RESULT_ONLY_TARGETS: HiddenDocumentTargets = { blockIds: new Set(), shapeIds: new Set() };
const EMPTY_PROPOSAL_IDS: ReadonlySet<string> = new Set();
/** コメントの無い文書でも参照が変わらないよう固定 (装飾更新の再 dispatch を避ける)。 */
const EMPTY_COMMENT_THREADS: SigmaCommentThread[] = [];

export interface EditorShellProps {
  /** Host-owned actions for a measured selection; no sharing implementation belongs to the editor. */
  renderSelectionActions?: (context: { fileId: string; document: SigmaDocument; metadata?: DocumentMetadata; anchor: SigmaCommentAnchor }) => ReactNode;
  commentIdentity?: CommentPanelAuthor & { userId: string };
  loadCommentMentionCandidates?: (fileId: string) => Promise<import("./comment-mentions").CommentMentionCandidate[]>;
  /** コメントに出てくる人の今の名前とアイコン (共有している相手だけ)。 */
  loadCommentPeople?: (userIds: string[]) => Promise<import("./comment-mentions").CommentMentionCandidate[]>;
  embeddedHost?: EmbeddedEditorHost;
  sessionHost?: DocumentSessionHost;
  renderDocumentActions?: (context: { fileId: string; document: SigmaDocument; getDocument: () => SigmaDocument; flush: () => Promise<unknown> }) => ReactNode;
  /** What the host has to ask about the handwriting, while the handwriting screen is open: the document actions are not there. */
  renderInkNotice?: (fileId: string) => ReactNode;
  /** Host-owned account chrome; public Editor remains authentication agnostic. */
  accountAction?: ReactNode;
}

/**
 * 画面 1 つ分の状態ストアを作って配るだけの薄い外側。
 *
 * **モジュール singleton にしない** — 同時に複数の文書 (別ウィンドウ・埋め込み) を開けるので、
 * ストアの寿命はこの画面の寿命に一致させる。React の外から `getState()` で同期的に読めるため、
 * 保存や CAS のように「今この瞬間の値」が要る経路も ref の二重管理なしに書ける。
 */
function EditorChromeSlot({ chrome, shellRef }: { chrome: Parameters<typeof renderEditorChrome>[0]; shellRef: RefObject<HTMLElement | null> }) {
  // ペンの画面や隣のペインから戻ると、見出しは作り直される。幅もそのたびに測り直す。
  useCompactChrome(shellRef, chrome.appMenu.uiLayoutPreference.mode);
  return renderEditorChrome(chrome);
}

function DocumentActionsSlot({ render, context }: {
  render: NonNullable<EditorShellProps["renderDocumentActions"]>;
  context: Parameters<NonNullable<EditorShellProps["renderDocumentActions"]>>[0];
}) {
  return render(context);
}

export function EditorShell(props: EditorShellProps = {}) {
  return props.embeddedHost ? <EditorShellInstance {...props} /> : <PersistentWorkspaceEditors renderPane={() => <EditorShellInstance {...props} />} />;
}

function EditorShellInstance({ embeddedHost, sessionHost, renderDocumentActions, renderInkNotice, renderSelectionActions, accountAction, commentIdentity, loadCommentMentionCandidates, loadCommentPeople }: EditorShellProps = {}) {
  // **毎レンダーで呼ばない。** `createEmptyEditorDocument()` は文書 1 個分を
  // 組み立てる (旧 `emptyEditorDocument` は module 定数だった)。打鍵のたびに
  // 走ると perf 予算 `typing.longTasksPerChar` を割る。
  const [editorStore] = useState(() => {
    const initialDocument = embeddedHost?.document ?? createEmptyEditorDocument();
    return createEditorStore({
      selectedId: getDefaultDocumentSelectionId(initialDocument),
      // ストアの初期値は 1 回きり (言語を切り替えたときは次のステータス更新で追いつく)。
      statusMessage: tEditor("status.ready"),
      outlineWidth: DEFAULT_OUTLINE_WIDTH,
    });
  });

  return (
    <EditorStoreProvider store={editorStore}>
      <EditorShellBody embeddedHost={embeddedHost} sessionHost={sessionHost} renderDocumentActions={renderDocumentActions} renderInkNotice={renderInkNotice} renderSelectionActions={renderSelectionActions} accountAction={accountAction} commentIdentity={commentIdentity} loadCommentMentionCandidates={loadCommentMentionCandidates} loadCommentPeople={loadCommentPeople} editorStore={editorStore} />
    </EditorStoreProvider>
  );
}

/**
 * `target` から `boundary` までの祖先に、このホイールを実際に消化できるスクロール要素があるか。
 *
 * ホワイトボードのホイールは capture で受けて `stopPropagation()` するので、これを見ないと
 * 盤面の中に置いた `overflow: auto` の中身 (数式の TeX 入力欄など) が二度とスクロールできない。
 * 「スクロールできる」だけでなく「その向きにまだ余地がある」まで見ないと、端まで来た要素に
 * ホイールを吸われて盤面が動かせなくなる。
 */
/**
 * overlay の変更を `commitDocumentChange` のオプションへ翻訳する。
 *
 * `coalesce` は「直前へマージ」ではなく **record を丸ごとスキップ**するので、
 * 本文編集に必ず後続する従属変更 (削除後の自動再アンカー) だけに使う。単独でも起こりうる
 * クリップボード操作は `historyGroup` (コアレスキー) を共有する形にする —— キーが違えば
 * 必ず record されるので、図形だけの操作が取りこぼされない
 * (`text-flow/clipboard-history-group.ts` の宣言コメント)。
 */
export function resolveOverlayCommitOptions(
  options?: OverlayChangeOptions,
): DocumentChangeOptions | undefined {
  // **キーが優先**。両方来たときに `coalesce` を採ると `record` が丸ごとスキップされ、
  // その変更を単独では戻せなくなる —— この設計が排除しようとしている唯一の消失形そのもの。
  // 今日の混在経路はすべて `history: "record"` を要求するのでここは通らないが、
  // 順序を逆にした瞬間に静かに壊れるので、優先順位をコードで固定しておく。
  if (options?.historyGroup) {
    return { historyGroup: options.historyGroup };
  }
  return options?.history === "coalesce" ? { coalesce: true } : undefined;
}

function canScrollWithin(
  target: EventTarget | null,
  boundary: HTMLElement,
  dx: number,
  dy: number,
): boolean {
  let node = target instanceof Element ? target : null;

  while (node && node !== boundary) {
    // 先に「はみ出しているか」だけを見る。何も置いていない盤面の上をパンしている間は
    // ここで全部弾けるので、ホイール 1 発ごとに `getComputedStyle` を呼ばずに済む。
    const overflowsY = node.scrollHeight > node.clientHeight;
    const overflowsX = node.scrollWidth > node.clientWidth;
    if (!overflowsY && !overflowsX) {
      node = node.parentElement;
      continue;
    }

    const style = window.getComputedStyle(node);
    const scrollsY = overflowsY && (style.overflowY === "auto" || style.overflowY === "scroll");
    const scrollsX = overflowsX && (style.overflowX === "auto" || style.overflowX === "scroll");

    if (dy !== 0 && scrollsY && (
      dy < 0
        ? node.scrollTop > 0
        : node.scrollTop + node.clientHeight < node.scrollHeight
    )) {
      return true;
    }
    if (dx !== 0 && scrollsX && (
      dx < 0
        ? node.scrollLeft > 0
        : node.scrollLeft + node.clientWidth < node.scrollWidth
    )) {
      return true;
    }

    node = node.parentElement;
  }

  return false;
}

function EditorShellBody({ embeddedHost, sessionHost, renderDocumentActions, renderInkNotice, renderSelectionActions, accountAction, commentIdentity, loadCommentMentionCandidates, loadCommentPeople, editorStore }: EditorShellProps & { editorStore: EditorStore }) {
  const { assistance, chemicalInsertionEnabled = !!embeddedHost?.notebook } = useEditorHost();
  const {
    EMPTY_AI_LOCKED_TARGETS,
    AiEditPanel,
    AiSettingsDialog,
    AiTaskDock,
    AI_INLINE_ANCHOR_OFFSET_Y,
    AiEditorHost,
    AI_REFERENCE_TEXT_RANGE_EVENT,
    aiDocumentWriteInProgressMessage,
    aiDocumentWriteInputRefusedMessage,
    aiDocumentWriteAbandonedMessage,
    AiPageCanvasEditor,
    buildAppliedTurnChangesByTurnId,
    buildInsertedShapePreviewsByTurnId,
    buildRestorableProposalsByTurnId,
    buildSourceReferencesByTurnId,
    deriveAiProposalPresentation,
    deriveAiReferenceRequestPlan,
    deriveAiRunStartTransition,
    describeAiLockedTargets,
    findAiLockedTargetsTouched,
    groupMcpProposalsForPreview,
    hasAiLockedTargetsTouched,
    isAiLockedBlock,
    isAiLockedShapeSelection,
    useAiLockedTargets,
    withAiResultOnlyTargets,
    aiLockedTargetsForOrigin,
    useAiPinnedReferences,
    useAiPendingAttachments,
    useAiWorkspaceTabTitles,
    useAiProposalActions,
    useCommentAiRun,
    useAiConnection,
    useClaudeConnection,
    useGeminiConnection,
    DEFAULT_CLAUDE_AI_EDIT_MODEL,
    DEFAULT_GEMINI_AI_EDIT_MODEL,
    isAiRunStatusActive,
    useAiRunSessions,
    deleteAiDataForDocument,
    focusSourceReferenceInDocument,
    resolveSourceReferenceNavigationTarget,
    closeSurface,
    isInlineToggleShortcut,
    openInline,
    promoteToSidebar,
    resolveAiSurface,
    toggleSurface,
    runAiEditViaDesktopRuntime
  } = assistance;
  const persistent = usePersistentWorkspacePane();
  const inBackground = !!embeddedHost?.background;
  const paneFocused = persistent ? persistent.workspace.isFocused(persistent.pane.id) : !inBackground;
  const ownsWorkspaceInput = useCallback(() => persistent ? persistent.workspace.isFocused(persistent.pane.id) : !inBackground, [persistent, inBackground]);
  countPerformanceEvent("EditorShell.render");
  // クロームの文言。`renderEditorChrome` は hook を呼べないので、ここで解決して
  // `chrome.shared.t` から配る。同一ロケール内では参照が変わらない。
  const t = useT("chrome");
  /**
   * **描画 (JSX) 用の翻訳関数。** イベントから出るステータス文言は `tEditor`
   * (呼び出し時にロケールを読む module 関数) を使うが、描画には使えない:
   * 静的 export の HTML は日本語で焼かれるので、最初のクライアント描画も
   * 日本語でなければハイドレーションがずれる。`useT` は `getServerAppLocale()`
   * を経由してそれを守っている (`lib/i18n/react.ts` の理由コメント参照)。
   */
  const tE = useT("editor");
  /** 図形の呼び名 (描画用)。クロームのツールバーにも出るのでハイドレーション安全な hook 版。 */
  const tShapeChrome = useT("shape");
  const tCommand = useT("command");
  const tSettings = useT("settings");
  // 同上。埋め込みホストが変わったときだけ作り直す。
  const initialDocument = useMemo(
    () => embeddedHost?.document ?? createEmptyEditorDocument(),
    [embeddedHost],
  );
  const isEmbedded = Boolean(embeddedHost);
  const isDesktopApp = useSyncExternalStore(
    useCallback(() => () => undefined, []),
    useCallback(() => Boolean(getDesktopBridge()), []),
    useCallback(() => false, []),
  );
  // コメントは、デスクトップ版では右上に浮かぶカードで見せる (本文の右横の欄・ホワイトボードのパネルは使わない)。
  // ホワイトボードも同じ並びで、通常の教材と同じく開いた状態から始まる。
  const commentsInRail = isDesktopApp && !isEmbedded;
  // 「取り込む」に並ぶ拡張機能。インストール済み・有効・権限ありの拡張機能がある間だけ中身が入る。
  const extensionMenu = useExtensionMenu(isDesktopApp && !isEmbedded);
  const embeddedHostRef = useRef(embeddedHost);
  useEffect(() => {
    embeddedHostRef.current = embeddedHost;
  }, [embeddedHost]);
  // 埋め込みホストから本文が空の文書を渡されても、最初の描画から入力できる状態で始める。
  const [document, setDocument] = useState<SigmaDocument>(() => ensureEditableBody(initialDocument).document);
  const documentRef = useRef(document);
  const getCurrentSessionDocument = useCallback(() => documentRef.current, []);
  // ノートの最後のページを過ぎてスクロールすると出てくる白紙。何か書くまでは教材 (`document`) に入れず、編集面とノートの
  // 道具にだけ、白紙を足した教材 (`shownDocument`) を見せる。保存・取り消し・同期・印刷・AI は `document` のまま。
  const [nextSheets] = useState(() => new NextSheets(getCurrentSessionDocument));
  const [blankSheets, setBlankSheets] = useState<{ docId: string; sheets: readonly BlankSheet[] }>();
  useEffect(() => nextSheets.subscribe(() => {
    const shown = { docId: documentRef.current.docId, sheets: nextSheets.get() };
    startTransition(() => setBlankSheets(shown));
  }), [nextSheets]);
  const shownDocument = useMemo(() => blankSheets?.docId === document.docId ? withSheets(document, blankSheets.sheets) : document, [document, blankSheets]);
  const getShownDocument = useCallback(() => nextSheets.shown(documentRef.current), [nextSheets]);
  const isWhiteboardDocument = isWhiteboardPageLayout(normalizePageLayout(document.pageLayout));
  const [documentStateStamp, setDocumentStateStamp] = useState(0);
  // action だけを購読する。通常の state 更新では識別子が変わらないので再描画せず、
  // store が差し替わったときは新しい action を使う。可変 snapshot を hooks へ持ち込まない。
  const clearCommentReplyDrafts = useStore(editorStore, (state) => state.clearCommentReplyDrafts);
  const setActiveCommentThreadId = useStore(editorStore, (state) => state.setActiveCommentThreadId);
  const setCommentAnchorCandidate = useStore(editorStore, (state) => state.setCommentAnchorCandidate);
  const setCommentReplyDraft = useStore(editorStore, (state) => state.setCommentReplyDraft);
  const setHighlightedCommentThreadId = useStore(editorStore, (state) => state.setHighlightedCommentThreadId);
  const setOutlineOpen = useStore(editorStore, (state) => state.setOutlineOpen);
  const setOutlineWidth = useStore(editorStore, (state) => state.setOutlineWidth);
  const setPendingCommentAnchor = useStore(editorStore, (state) => state.setPendingCommentAnchor);
  const setSaveState = useStore(editorStore, (state) => state.setSaveState);
  const setSelectedId = useStore(editorStore, (state) => state.setSelectedId);
  const setSelectedInlineMath = useStore(editorStore, (state) => state.setSelectedInlineMath);
  const setStatusMessage = useStore(editorStore, (state) => state.setStatusMessage);
  const addUnopenedBackup = useStore(editorStore, (state) => state.addUnopenedBackup);
  const selectedId = useStore(editorStore, (state) => state.selectedId);
  const [degradedWatcherScopes, setDegradedWatcherScopes] = useState<DegradedWatcherScope[]>([]);
  const announceRecovery = useCallback((
    issues: SigmaDocumentRecoveryIssue[],
    recoveryBackupPath?: string,
  ) => {
    const message = formatDocumentRecoveryStatus(issues, Boolean(recoveryBackupPath), tE);
    if (!message) {
      return;
    }
    setSaveState("warning");
    setStatusMessage(message);
    // ノートの道具には、保存の状態を出す所が無い。
    if (embeddedHostRef.current?.notebook) noticeInApp(t("transfer.import.done"), message);
  }, [setSaveState, setStatusMessage, t, tE]);
  const { recentFontFamilies, textFontSize, setTextFontSize, textFontSizeMixed, setTextFontSizeMixed, fontSizeInput, setFontSizeInput, boxedTextPaddingY: reportedBoxedTextPaddingY, setBoxedTextPaddingY, boxedTextActive: reportedBoxedTextActive, boldActive: reportedBoldActive, italicActive: reportedItalicActive, underlineActive: reportedUnderlineActive, blockStyleState, documentTextFormatTarget, hasMultiEditorTextRunSpan, boxedTextVariant: reportedBoxedTextVariant, setBoxedTextVariant, boxedTextRoundness: reportedBoxedTextRoundness, setBoxedTextRoundness, textColor, setTextColor, textBackgroundColor, setTextBackgroundColor, strokeColor, setStrokeColor, fontFamily, setFontFamily, preferredFontFamily, getPreferredFontFamily, defaultFontFamily, startDocumentFont, lineHeight, setLineHeight, lineHeightInput, setLineHeightInput, lineHeightInputError, setLineHeightInputError, lineHeightCustomOpen, setLineHeightCustomOpen, getLastBoxedFormat, rememberBoxedFormat, saveEditorFontFamilyPreference } = useTextFormattingState(ownsWorkspaceInput, !isEmbedded);
  // ツールバーの入力欄へフォーカスが移っても、本文の選択を見せ続ける (`HeldBodySelectionOverlay`)。
  const chromeHeldBodyEditor = useChromeHeldBodySelection();
  const zoom = useStore(editorStore, (state) => state.zoom);
  // パンは倍率と同じストアに置く (理由は EditorToolbarSlice の宣言のコメント)。
  const whiteboardPan = useStore(editorStore, (state) => state.whiteboardPan);
  // 錨の基準になるビューポート要素。PageCanvasEditor から ref 経由で受け取る。
  const whiteboardViewportRef = useRef<HTMLDivElement | null>(null);
  const handleWhiteboardViewportChange = useCallback((element: HTMLDivElement | null) => {
    whiteboardViewportRef.current = element;
  }, []);
  const { pageSettingsOpen, setPageSettingsOpen, commandSettingsOpen, setCommandSettingsOpen, commandPaletteOpen, setCommandPaletteOpen, settingsFocusEntryId, setSettingsFocusEntryId, texCommandReferenceOpen, setTexCommandReferenceOpen, texEnvironmentSettingsOpen, setTexEnvironmentSettingsOpen, documentListOpen, setDocumentListOpen, desktopSettingsOpen, setDesktopSettingsOpen, extensionsOpen, setExtensionsOpen, desktopSettingsUpdateCheckRequest, setDesktopSettingsUpdateCheckRequest, openDesktopSettingsFromChrome } = useEditorDialogState();
  const [workspaceReady, setWorkspaceReady] = useState(isEmbedded);
  /** 新規教材を作った直後に、作った場所を示すダイアログの中身。 */
  const [createdMaterialNotice, setCreatedMaterialNotice] = useState<CreatedMaterialNotice | null>(null);
  /** 公開サイトのリンクで教材を開けなかった理由。 */
  const [sharedBoxNoticeOpen, setSharedBoxNoticeOpen] = useState(false);
  const [materialLinkFailure, setMaterialLinkFailure] = useState<MaterialLinkFailureNotice | null>(null);
  const [ledgerFailure, setLedgerFailure] = useState<LedgerSchemaFailure | null>(null);
  const [workspaceReloadNonce, setWorkspaceReloadNonce] = useState(0);
  const [loadingFileId, setLoadingFileId] = useState<string | null>(null);
  // 教材の中身 (壊れたJSON / スキーマ違反) が原因で本文を組み立てられなかった教材。
  // その教材がアクティブな間だけ、編集キャンバスの代わりに原因と修復プロンプトを出す。
  const [documentMetadatas, setDocumentMetadatas] = useState<DocumentMetadata[]>([]);
  const documentMetadatasRef = useRef(documentMetadatas);
  useLayoutEffect(() => { documentMetadatasRef.current = documentMetadatas; }, [documentMetadatas]);
  const [localOpenFileIds, setOpenFileIds] = useState<string[]>(() => [initialDocument.docId]);
  const persistentLayout = persistent?.workspace.layout;
  const openFileIds = useMemo(() => persistentLayout ? workspaceLayoutOpenFileIds(persistentLayout) : localOpenFileIds, [persistentLayout, localOpenFileIds]);
  const [activeFileId, setActiveFileId] = useState(initialDocument.docId);
  const cameraByFileIdRef = useRef(new Map<string, { zoom: number; panX: number; panY: number }>());
  const cameraFileIdRef = useRef(initialDocument.docId);
  useLayoutEffect(() => {
    if (cameraFileIdRef.current === activeFileId) return;
    const store = editorStore.getState();
    cameraByFileIdRef.current.set(cameraFileIdRef.current, { zoom: store.zoom, ...store.whiteboardPan });
    cameraFileIdRef.current = activeFileId;
    const camera = cameraByFileIdRef.current.get(activeFileId) ?? { zoom: 100, panX: 0, panY: 0 };
    store.setWhiteboardCamera(camera.zoom, { panX: camera.panX, panY: camera.panY });
  }, [activeFileId, editorStore]);
  // 教材を開くたびに、その教材の書体 (まだ文字が無ければ既定の書体) から書き始める。
  useLayoutEffect(() => {
    startDocumentFont(establishedBodyFontFamily(documentRef.current.content));
  }, [activeFileId, document.docId, startDocumentFont]);
  const documentSession = sessionHost?.get(activeFileId);
  const documentSessionRef = useRef(documentSession);
  useLayoutEffect(() => { documentSessionRef.current = documentSession; }, [documentSession]);
  useEffect(() => {
    if (!sessionHost?.setActiveFile || !paneFocused) return;
    void sessionHost.setActiveFile(workspaceReady ? activeFileId : null);
    return () => { void sessionHost.setActiveFile?.(null); };
  }, [activeFileId, sessionHost, workspaceReady, paneFocused]);
  useEffect(() => workspaceReady ? sessionHost?.retainVisibleFile?.(activeFileId) : undefined, [activeFileId, sessionHost, workspaceReady]);
  // A shared file is written only through its session: main rejects a JSON save of it
  // (SHARED_SESSION_WRITE_REQUIRED). Loading waits for the session, so this only covers the
  // moment a file is shared while open: edits wait for the session instead of collecting in
  // a JSON copy that can never be saved. The connection itself never blocks editing.
  const activeFileShared = useMemo(
    () => Boolean(sessionHost) && documentMetadatas.some((item) => item.fileId === activeFileId && Boolean(item.sharing)),
    [activeFileId, documentMetadatas, sessionHost],
  );
  const awaitingSharedSession = activeFileShared && !documentSession;
  const { warning: figureWarning, recordUnsupportedFile, isUnsupportedFile, confirmIncompleteCopy, notice: figureNotice, confirming: confirmingCopy } = useFigureCompatibility(activeFileId);
  const subscribeWritable = (listener: () => void) => {
    const unsubscribeSession = documentSession?.subscribe(listener) ?? (() => {});
    const unsubscribeAuthority = sessionHost?.subscribeAuthority?.(listener) ?? (() => {});
    return () => { unsubscribeSession(); unsubscribeAuthority(); };
  };
  const sessionWritable = useSyncExternalStore(
    subscribeWritable,
    () => isDocumentWritable(sessionHost, activeFileId, activeFileShared),
    () => isDocumentWritable(sessionHost, activeFileId, activeFileShared),
  ) && !figureWarning;
  const sessionReplacing = useSyncExternalStore(subscribeWritable, () => Boolean(documentSession?.replacing), () => false) && !figureWarning;
  useEffect(() => {
    if (!awaitingSharedSession || !workspaceReady) return;
    void sessionHost?.attachSession?.(activeFileId, true);
  }, [activeFileId, awaitingSharedSession, sessionHost, workspaceReady]);
  const sessionWritableRef = useRef(sessionWritable);
  useLayoutEffect(() => { sessionWritableRef.current = sessionWritable; }, [sessionWritable]);
  const activeFileIdRef = useRef(activeFileId);
  const openFileIdsRef = useRef(openFileIds);
  const pendingPaneCaretRef = useRef<{ fileId: string; x: number; y: number } | null>(null);
  const editorTabViewStateByFileIdRef = useRef(new Map<string, EditorTabViewState>());
  const getActiveWorkspaceFileId = useCallback(() => activeFileIdRef.current, []);
  const installOpenWorkspaceFileIds = useCallback((ids: string[]) => { openFileIdsRef.current = ids; setOpenFileIds(ids); }, []);
  const workspaceDocumentActionsRef = useRef<{ open: (fileId: string, options?: DocumentTabOpenOptions) => Promise<void>; close: (fileId: string) => Promise<void> } | null>(null);
  const requestOpenWorkspaceDocument = useCallback((fileId: string, options?: DocumentTabOpenOptions) => workspaceDocumentActionsRef.current?.open(fileId, options) ?? Promise.resolve(), []);
  const requestCloseWorkspaceDocument = useCallback((fileId: string) => workspaceDocumentActionsRef.current?.close(fileId) ?? Promise.resolve(), []);
  const rememberWorkspacePaneHandoff = useCallback((fileId: string, handoff: WorkspacePaneHandoff) => {
    const saved = editorTabViewStateByFileIdRef.current.get(fileId);
    editorTabViewStateByFileIdRef.current.set(fileId, { selectedId: saved?.selectedId ?? null, textSelection: handoff.point ? null : saved?.textSelection ?? null, scrollTop: handoff.scrollTop, scrollLeft: handoff.scrollLeft });
    pendingPaneCaretRef.current = handoff.point ? { fileId, ...handoff.point } : null;
  }, []);
  const preparePaneReplacementRef = useRef<() => Promise<boolean>>(async () => true);
  const preparePaneReplacement = useCallback(() => preparePaneReplacementRef.current(), []);
  // 画面の教材とタブを変えた回数 (表示する教材の差し替えと、タブの並び・選択の書き換えのたびに進む)。
  // 起動の処理は、教材を読み込むあいだに利用者がタブを操作したか (AI のタブを選んだだけでも) をこれで知り、
  // 操作していたら自分の結果を出さない。
  const screenChangesRef = useRef(0);
  const getScreenChanges = useCallback(() => screenChangesRef.current, []);
  const noteScreenChange = useCallback(() => { screenChangesRef.current += 1; }, []);
  const { workspaceLayout, getWorkspaceLayout, setWorkspaceLayout, activateWorkspaceGroupTab, moveWorkspaceGroupTab, splitWorkspaceGroupTab, closeWorkspaceGroupTab, resizeWorkspaceGroupSplit, focusWorkspaceGroup } = useWorkspaceTabCoordination({ initialDocumentId: initialDocument.docId, getActiveFileId: getActiveWorkspaceFileId, setOpenFileIds: installOpenWorkspaceFileIds, openDocumentInWorkspace: requestOpenWorkspaceDocument, closeDocumentTab: requestCloseWorkspaceDocument, rememberPaneHandoff: rememberWorkspacePaneHandoff, prepareDocumentReplacement: preparePaneReplacement, noteLayoutChange: noteScreenChange });
  const { shortcutOverrides, setShortcutOverrides, customCommands, setCustomCommands, commandSettingsLoaded, commandSettingsError, openCommandSettings } = useCommandSettingsController(setCommandSettingsOpen, setStatusMessage);
  const { customFonts, systemFonts, reloadCustomFonts, browserFontAccess, requestSystemFonts } = useCustomFonts();
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchWords, setSearchWords] = useState(NO_WORDS);
  const changeSearchWords = useCallback((words: Partial<SearchWords>) => setSearchWords((current) => ({ ...current, ...words })), []);
  /** 検索の欄が開いている (ツールバーか「手書きツール」)。紙面には本文の全部が要る。 */
  const [searching, setSearching] = useState(false);
  // 開いているテンプレートギャラリーの用途 (閉じているときは null)。"use" は新規作成、"insert" は開いている教材へ挿入。
  const [templateGalleryMode, setTemplateGalleryMode] = useState<TemplateGalleryMode | null>(null);
  const closeTemplateGallery = useCallback(() => setTemplateGalleryMode(null), []);
  const canPasteProblem = useSyncExternalStore(subscribeProblemPasteAvailable, isProblemPasteAvailable, () => false);
  const preferredFont = useMemo(() => ({ fontFamily: preferredFontFamily, getFontFamily: getPreferredFontFamily, rememberFontFamily: saveEditorFontFamilyPreference }), [preferredFontFamily, getPreferredFontFamily, saveEditorFontFamilyPreference]);
  const [fontFamilyQuery, setFontFamilyQuery] = useState("");
  const outlineOpen = useStore(editorStore, (state) => state.outlineOpen);
  const outlineWidth = useStore(editorStore, (state) => state.outlineWidth);
  // 一旦、左側の印刷プレビュー（ページナビゲータ）は非表示にする。true に戻せば復活する。
  const [showPageNavigator] = useState(false);
  // 「アウトラインを表示」コマンドが OutlineDock を開く合図。増えるたびに開く。
  const [outlineDockRequest, setOutlineDockRequest] = useState(0);
  const [activePageNumber, setActivePageNumber] = useState(1);
  const [writing, setWriting] = useState(!!embeddedHost?.notebook);

  // 描画されたページ総数。真値は PageCanvasEditor の layoutViewState.pageCount だけなので
  // prop で上げてもらう（DOM の data-page-count から読み戻すのは派生の逆流）。
  const [editorPageCount, setEditorPageCount] = useState(1);
  // 最後のページの下に見せている白紙も入れた枚数。
  const [laidOutPageCount, setLaidOutPageCount] = useState(1);
  const showPageCounts = useCallback((own: number, laidOut: number) => { setEditorPageCount(own); setLaidOutPageCount(laidOut); }, []);
  const selectedInlineMath = useStore(editorStore, (state) => state.selectedInlineMath);
  const { setSelectedOverlayGraph, setSelectedOverlayChart, closeGraphSettings, closeChartSettings, closeGraph3DSettings, graph3DSettingsShapeId, overlayGraphSettingsDialog, overlayChartSettingsDialog } = useOverlaySettingsController(document, getCurrentSessionDocument);
  const [aiEditReference, setAiEditReference] = useState<AiEditReference | null>(null);
  // ワンドボタン「AIに追加」で明示的に積んだ参照 (複数)。本文選択だけの暗黙候補
  // (aiEditReference) とは別管理で、ブロック選択が移っても消えない。
  const {
    references: aiEditPinnedReferences,
    previews: aiEditPinnedReferencePreviews,
    clear: clearAiEditPinnedReferences,
    pin: pinAiEditPinnedReference,
    remove: removeAiPinnedReference,
    reconcileTextRanges: reconcileAiEditPinnedReferenceTextRanges,
  } = useAiPinnedReferences();
  // 範囲スクリーンショットの「AIに聞く」で撮った画像。入力欄の下書きとは別に持ち、
  // 送信するか外すか、インラインのAI面を閉じるまで入力欄へ差し込み続ける。
  const {
    attachments: aiPendingAttachments,
    add: addAiPendingAttachment,
    remove: removeAiPendingAttachment,
    setAnnotations: setAiPendingAttachmentAnnotations,
    clear: clearAiPendingAttachments,
  } = useAiPendingAttachments();
  const clearAiInlineSessionContext = useCallback(() => {
    clearAiEditPinnedReferences();
    clearAiPendingAttachments();
  }, [clearAiEditPinnedReferences, clearAiPendingAttachments]);
  // キャンバス右のサイドバー (開いているページのタブ列。ファイル / ブラウザ / サイドチャットは Hub から選ぶ)。
  // AIのサイドチャットが開いている状態は「ドックがチャットを見せている」ことそのもの (状態を二重に持たない)。
  const [versionHistoryOpen, setVersionHistoryOpen] = useState(false);
  const [versionHistoryPreviewState, setVersionHistoryPreviewState] = useState<{
    fileId: string;
    version: VersionHistorySelection;
  } | null>(null);
  const versionHistoryPreview = versionHistoryPreviewState?.fileId === activeFileId
    ? versionHistoryPreviewState.version
    : null;
  const versionHistoryPreviewActive = versionHistoryPreview !== null;
  // 共有教材の版を戻せるのは編集者以上 (見るのは全員)。ローカル教材の版はいつでも戻せる。
  const versionHistoryCanRestore = !figureWarning && (!versionHistoryPreview?.shared || Boolean(documentSession?.versionHistory?.canRestore()));
  const versionHistoryPreviewDate = versionHistoryPreview
    ? new Intl.DateTimeFormat(getAppLocale(), { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
      .format(new Date(versionHistoryPreview.capturedAt))
    : "";
  const [versionHistoryRestoreError, setVersionHistoryRestoreError] = useState<string | null>(null);
  const [versionHistoryRestoring, setVersionHistoryRestoring] = useState(false);
  // 共有教材の版を戻すと参加者全員の教材が置き換わるので、帯の中でもう一度確かめる。
  const [versionHistoryConfirmingSharedRestore, setVersionHistoryConfirmingSharedRestore] = useState(false);
  const [versionHistoryWarnings, setVersionHistoryWarnings] = useState<Record<string, string>>({});
  const versionHistoryWarning = versionHistoryWarnings[activeFileId] ?? null;
  // 設定 > 表示。「問題だけ」「解答だけ」など、紙面に出す領域の絞り込み。教材には書かず、
  // 画面を見ている間だけの状態。教材 (タブ) ごとに持ち、絞っていない教材は載せない。
  // 絞っている間も編集面はそのまま: 隠した領域を描かないだけで、見えている領域はふだんどおり編集できる。
  const [problemDisplayByFile, setProblemDisplayByFile] = useState<ReadonlyMap<string, ProblemDisplayFilter>>(() => new Map());
  const problemDisplay = problemDisplayByFile.get(activeFileId) ?? FULL_PROBLEM_DISPLAY;
  // ホワイトボードに問題は無いので、絞り込みの入口を出さない。
  const problemDisplayAvailable = !isWhiteboardDocument;
  const problemDisplayActive = problemDisplayAvailable && isProblemDisplayFiltered(problemDisplay);
  const toggleProblemDisplay = useCallback((part: ProblemDisplayPart) => {
    setProblemDisplayByFile((current) => {
      const base = current.get(activeFileId) ?? FULL_PROBLEM_DISPLAY;
      const next = toggleProblemDisplayPart(base, part);
      if (next === base) return current;
      const updated = new Map(current);
      if (isProblemDisplayFiltered(next)) updated.set(activeFileId, next);
      else updated.delete(activeFileId);
      return updated;
    });
  }, [activeFileId]);
  const showAllProblemParts = useCallback(() => {
    setProblemDisplayByFile((current) => {
      if (!current.has(activeFileId)) return current;
      const updated = new Map(current);
      updated.delete(activeFileId);
      return updated;
    });
  }, [activeFileId]);
  const measuredBodyBlockRectsRef = useRef<ReadonlyMap<string, MeasuredBlock>>(new Map());
  const captureMeasuredBodyBlockRects = useCallback((blockRects: ReadonlyMap<string, MeasuredBlock>) => {
    measuredBodyBlockRectsRef.current = blockRects;
  }, []);
  const measuredBlocksNow = useCallback(() => [...measuredBodyBlockRectsRef.current.values()], []);
  const { aiInlineRunAnchor, setAiInlineRunAnchor, aiInlineRunAnchorCanvas, setAiInlineRunAnchorCanvas, aiInlineRunPortal, aiInlineRunAnchorRef, handleInlineRunAnchorChange, handleInlineRunPortalReady } = useAiInlineGeometry(zoom, AI_INLINE_ANCHOR_OFFSET_Y);
  const metadataByFileId = useMemo(() => {
    return new Map(documentMetadatas.map((metadata) => [metadata.fileId, metadata]));
  }, [documentMetadatas]);
  const activeDocumentMetadata = metadataByFileId.get(activeFileId);
  // useMemo (not a plain derived const) so the compiler can prove this primitive is
  // stable across renders where activeDocumentMetadata's revision didn't change;
  // otherwise the mcpProposalPreview useMemo below can't preserve its memoization.
  const activeDocumentRevision = useMemo(
    () => activeDocumentMetadata?.revision ?? null,
    [activeDocumentMetadata],
  );
  const { mcpEditProposals, mcpProposalCitations, aiRunSessions, aiProposalPresentation, aiEditPreviewGroups, staleProposalGroups, resolvedMcpEditProposals, sourceReferencesByTurnId, insertedShapePreviewsByTurnId, restorableProposalsByTurnId, appliedChangesByTurnId, refreshMcpEditProposals, locallyResolvedProposalIdsRef } = useMcpProposalController({ activeFileId, activeDocumentRevision, overlayShapes: document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? EMPTY_OVERLAY_SHAPES, getActiveFileId: getActiveWorkspaceFileId, services: { groupMcpProposalsForPreview, useAiRunSessions, deriveAiProposalPresentation, isAiRunStatusActive, buildSourceReferencesByTurnId, buildInsertedShapePreviewsByTurnId, buildRestorableProposalsByTurnId, buildAppliedTurnChangesByTurnId } });
  // AI編集のロックは対象単位。live run が握っている anchor (ユーザーが依頼時に明示的に
  // 渡したブロック/図形) と、pending提案の対象のうち三者マージで合成できないもの (base を
  // 持たない旧レコードの対象・図形の整列・段組み設定) だけが読み取り専用になり、それ以外は
  // 人間が編集できる。保留中の提案の対象を直しても、承認は人の編集と AI の変更を合成する。
  // グラフのラベルはグラフの兄弟図形なので、ロック集合はラベルまで広げる (locked-targets.ts)。
  const localAiLockedTargets = useAiLockedTargets(
    activeFileId,
    aiProposalPresentation.previewGroups,
    document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? EMPTY_OVERLAY_SHAPES,
  );
  // 紙面のカードが「適用後だけ」で隠した変更前 (本文から畳んだブロックと、隠した図形)。見えないので、人の
  // 編集は文書の変更口と履歴の巻き戻し (共有セッションも) で同じ集合を使って断る (紙面の拡張が 1 か所で
  // 決め、ガード・面をまたぐ削除・検索と共有する)。AI の承認の適用・版の復元は止めない (`origin`)。
  const [aiResultOnlyTargets, setAiResultOnlyTargets] = useState<HiddenDocumentTargets>(EMPTY_RESULT_ONLY_TARGETS);
  const aiLockedTargets = useMemo(
    () => withAiResultOnlyTargets(documentSession ? EMPTY_AI_LOCKED_TARGETS : localAiLockedTargets, aiResultOnlyTargets),
    [EMPTY_AI_LOCKED_TARGETS, aiResultOnlyTargets, documentSession, localAiLockedTargets, withAiResultOnlyTargets],
  );
  // ⌘K のパネルが判断 (承認バー) を出している提案。紙面はその提案の浮かぶバーを出さない (1 本にする)。
  const [aiPanelDecisionProposalIds, setAiPanelDecisionProposalIds] = useState<ReadonlySet<string>>(EMPTY_PROPOSAL_IDS);
  const handleInlineDecisionShownChange = useCallback((proposalIds: readonly string[], shown: boolean) => {
    setAiPanelDecisionProposalIds((current) => {
      if (proposalIds.every((proposalId) => current.has(proposalId) === shown)) {
        return current;
      }
      const next = new Set(current);
      for (const proposalId of proposalIds) {
        if (shown) next.add(proposalId);
        else next.delete(proposalId);
      }
      return next;
    });
  }, []);
  // MCP プレビューの apply/dismiss の二重実行を防ぐ (承認済み提案への再実行で error 表示に
  // なるのを回避)。
  const mcpPreviewBusyRef = useRef(false);
  const [mcpPreviewBusy, setMcpPreviewBusy] = useState(false);
  const isImeCompositionActive = useImeCompositionTracking();
  // Commits what every mounted overlay editor still holds on its save debounce. Stable, because
  // the boundary save (and through it the window-close subscription) depends on it.
  const flushOverlayChanges = useCallback(() => {
    window.dispatchEvent(new CustomEvent(FLUSH_OVERLAY_CHANGES_EVENT));
  }, []);
  const [ownSurfaces] = useState(() => new EventTarget());
  // The same before this document may be closed or replaced.
  const settleOverlayChanges = useCallback(() => {
    flushOverlayChanges();
    ownSurfaces.dispatchEvent(new CustomEvent(LEAVE_OVERLAY_EVENT));
  }, [flushOverlayChanges, ownSurfaces]);
  // 断った入力の案内。AI の承認・取り消しは AI の文、ほかは差し替えの理由ごとの文 (MISS.md R36)。
  const replacementInputRefusedMessage = useCallback((reason: DocumentReplacementReason) => {
    if (reason === "aiEdit") return aiDocumentWriteInputRefusedMessage();
    return documentReplacementInputRefusedText(reason);
  }, [aiDocumentWriteInputRefusedMessage]);
  const replacementInProgressMessage = useCallback((reason: DocumentReplacementReason) => {
    if (reason === "aiEdit") return aiDocumentWriteInProgressMessage();
    return documentReplacementInProgressText(reason);
  }, [aiDocumentWriteInProgressMessage]);
  // 文書を丸ごと差し替える処理の唯一の入口と、唯一の文書全体ロック (MISS.md R35・R36)。入口は図形の編集を
  // 流し込んで入力を断り、断った直後に変換中でないと確かめる (変換中なら断るのを解いて確定を待ち、断り直す)。
  // 差し替えた文書が編集面に入ったら、後片付けが続いていても受け付ける。断った入力と、変換が終わらずに
  // やめた差し替えは、入口がここで上の状態表示へ出す (編集面を作り直すと、編集面の案内は消える)。
  // 変更口 (commitDocumentChange) は state ではなく `documentReplacementGate.lockReason()` を読む。
  const { gate: documentReplacementGate, lockReason: documentReplacementLock } = useDocumentReplacementGate({
    isComposing: isImeCompositionActive,
    flushPendingEdits: settleOverlayChanges,
    announceRefusedInput: (reason) => {
      setSaveState("warning");
      setStatusMessage(replacementInputRefusedMessage(reason));
    },
    announceAbandoned: (reason) => {
      setSaveState("warning");
      setStatusMessage(reason === "aiEdit" ? aiDocumentWriteAbandonedMessage() : documentReplacementAbandonedText(reason));
    },
  });
  // AI の承認・取り消しが入口を通った 1 回。`beginDocumentWrite` で入り、文書が編集面に入ったら
  // `endDocumentWrite` で入力を受け付け、busy を下ろすとき (`finishMcpPreviewBusy`) に後片付けを終える。
  // 変換が終わらずに入口がやめたら false (案内は入口が出した)。
  const aiDocumentWriteHoldRef = useRef<DocumentReplacementHold | null>(null);
  const beginAiDocumentWrite = useCallback(async () => {
    aiDocumentWriteHoldRef.current?.finish();
    aiDocumentWriteHoldRef.current = await documentReplacementGate.enter("aiEdit");
    return aiDocumentWriteHoldRef.current !== null;
  }, [documentReplacementGate]);
  const endAiDocumentWrite = useCallback(() => {
    aiDocumentWriteHoldRef.current?.landed();
  }, []);
  const finishAiDocumentWrite = useCallback(() => {
    const hold = aiDocumentWriteHoldRef.current;
    aiDocumentWriteHoldRef.current = null;
    hold?.finish();
  }, []);
  // 共有教材の記録の切り替え (版の復元・形式の更新) は、教材の側が入力を止める。短い間なので閲覧だけの教材としては
  // 見せず、ほかの差し替えと同じく入口が断る (MISS.md R36・R44)。
  const sessionEditable = useSessionReplacementHold(documentReplacementGate, sessionReplacing) || sessionWritable;
  const documentWriteBlocked = documentReplacementLock !== null || !sessionWritable;
  const sessionEditExtensions = useMemo(() => sessionEditable ? undefined
    : sessionReadOnlyExtensions(figureWarning ?? t(awaitingSharedSession ? "collaboration.sessionOpening" : "collaboration.readOnlyDocument")), [figureWarning, awaitingSharedSession, sessionEditable, t]);
  const replacementLockExtensions = useDocumentReplacementLockExtensions(
    documentReplacementLock,
    replacementInputRefusedMessage,
    documentReplacementGate.noteRefusedInput,
  );
  // 絞り込みで隠した領域に錨を下ろした図形は、見せず・触らせず・書き換えさせない (`useProblemDisplayEditing`)。
  const problemDisplayEditing = useProblemDisplayEditing(document, problemDisplayActive ? problemDisplay : undefined);
  const pageEditorExtensions = useMemo(
    () => mergeEditorExtensionSets(
      mergeEditorExtensionSets(sessionEditExtensions, replacementLockExtensions),
      problemDisplayEditing.editorExtensions,
    ),
    [problemDisplayEditing.editorExtensions, replacementLockExtensions, sessionEditExtensions],
  );
  // AI ロック集合の最新値。`commitDocumentChange` の deps に入れると、保存のたびに動く
  // 提案プレビュー由来でその識別子が変わり、ぶら下がる全コールバック → memo 済み本文ユニット
  // 全部が描き直される。**イベント処理から呼ばれる前提**の choke point なので ref で足りる
  // (書き込み中フラグは同期更新の `documentReplacementGate.lockReason()` をそのまま読む)。
  const aiLockedTargetsRef = useRef(aiLockedTargets);
  useLayoutEffect(() => {
    aiLockedTargetsRef.current = aiLockedTargets;
  }, [aiLockedTargets]);
  const seenActiveAiRunIdsRef = useRef(new Set<string>());
  const seededActiveAiRunIdsRef = useRef(false);
  useEffect(() => {
    const transition = deriveAiRunStartTransition({
      sessions: aiRunSessions.values(),
      activeDocumentId: activeFileId,
      seenRunIds: seenActiveAiRunIdsRef.current,
      initialized: seededActiveAiRunIdsRef.current,
      isRunActive: isAiRunStatusActive,
    });
    seenActiveAiRunIdsRef.current = transition.seenRunIds;

    if (!seededActiveAiRunIdsRef.current) {
      // マウント時点ですでに active の run は先に記録し、以前開始した run で再マウント時の選択解除が起きないようにする。
      seededActiveAiRunIdsRef.current = true;
      return;
    }

    if (!transition.shouldClearActiveDocumentReference) {
      return;
    }

    // A microtask runs before the browser can deliver another user-input event,
    // so this still clears only the selection that existed when the run appeared.
    window.queueMicrotask(() => {
      // startRun receives a snapshot of turnReferences before publishing this
      // active session. Replacing the UI arrays cannot mutate that run payload.
      setAiEditReference(null);
      clearAiEditPinnedReferences();

      // Remove only a native selection owned by the body editor. Selection API
      // changes neither focus nor scroll, so the AI composer keeps its input focus.
      const selection = window.getSelection();
      const selectionTouchesTextFlow = [selection?.anchorNode, selection?.focusNode].some((node) => {
        const element = node instanceof Element ? node : node?.parentElement;
        return Boolean(element?.closest(".text-flow-editor"));
      });
      if (selectionTouchesTextFlow) {
        selection?.removeAllRanges();
      }
    });
  }, [activeFileId, aiRunSessions, clearAiEditPinnedReferences, deriveAiRunStartTransition, isAiRunStatusActive]);
  // 決定B: baseRevision一致の pending proposal は runId (帰属不明なら "unattributed")
  // ごとに独立したプレビュー単位になる。各グループが自分の apply/dismiss を持つ。
  // AI run が書き込みtoolを複数回呼ぶ途中では、proposal watcherが同じカードを何度も
  // 増補して見せてしまう。roomに紐づくrunが完了するまではcanvas/本文プレビューだけを
  // 抑止し、完了後に集約済みグループを一度表示する。room帰属のない外部MCP提案は、
  // 対応するrun状態を特定できないため従来どおり即時表示する。
  const commentAnchorCandidate = useStore(editorStore, (state) => state.commentAnchorCandidate);
  const pendingCommentAnchor = useStore(editorStore, (state) => state.pendingCommentAnchor);
  const [pendingCommentDraft, setPendingCommentDraft] = useState<InlineNode[]>([]);
  const commentReplyDrafts = useStore(editorStore, (state) => state.commentReplyDrafts);
  const activeCommentThreadId = useStore(editorStore, (state) => state.activeCommentThreadId);
  const highlightedCommentThreadId = useStore(editorStore, (state) => state.highlightedCommentThreadId);
  const [commentsPanelOpen, setCommentsPanelOpen] = useState(() => !isWhiteboardDocument);
  const [commentView, setCommentView] = useState<CommentView>("open");
  const commentAuthor = commentIdentity ?? COMMENT_AUTHOR;
  const commentUserId = commentIdentity?.userId;
  const [overlayEditing, setOverlayEditing] = useState(false);
  const [overlayModeStatus, setOverlayModeStatus] = useState<OverlayModeStatus | null>(null);
  const [runningRegionEditingKind, setRunningRegionEditingKind] = useState<"header" | "footer" | null>(null);
  const [overlayCommandRequest, setOverlayCommandRequest] = useState<OverlayCommandRequest | null>(null);
  useEffect(trackTablePlacementPointer, []);
  // 図形の ⌘V をポインタの位置へ置くため、ポインタの最後の位置を覚える (描画し直さない軽い listener)。
  useEffect(trackPointerForPaste, []);
  useEffect(() => () => cancelTablePlacementFeedback(), [document.docId]);
  const [overlayImageRequest, setOverlayImageRequest] = useState<OverlayImageRequest | null>(null);
  const [overlayActionRequest, setOverlayActionRequest] = useState<OverlayActionRequest | null>(null);
  const [overlaySelection, setOverlaySelection] = useState<OverlaySelectionSummary>(EMPTY_OVERLAY_SELECTION);
  const [webMcpPreviewGroups, setWebMcpPreviewGroups] = useState<AiEditPreviewState[]>([]);
  const [webMcpHistory, setWebMcpHistory] = useState<WebMcpHistoryEntry[]>([]);
  const webMcpBridgeRef = useRef<WebMcpBridgeHandle | null>(null);
  const visibleAiEditPreviewGroups = useMemo(
    () => [...aiEditPreviewGroups, ...webMcpPreviewGroups],
    [aiEditPreviewGroups, webMcpPreviewGroups],
  );
  /** 常に最新の選択。state 側はシェルの見た目に関わる差分でしか進まない。 */
  const overlaySelectionRef = useRef<OverlaySelectionSummary>(EMPTY_OVERLAY_SELECTION);
  const [activeOverlayTool, setActiveOverlayTool] = useState<OverlayTool>({ kind: "select" });
  const [stylesCollapsed, setStylesCollapsed] = useState(false);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [documentInstanceRevision, setDocumentInstanceRevision] = useState(0);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const fontFamilyButtonRef = useRef<HTMLButtonElement | null>(null);
  /** フォントメニューを開いたときの数式の入力欄 (`captureInlineMathFontTarget`)。検索欄へ焦点が移っても、そこへ付ける。 */
  const inlineMathFontTargetRef = useRef<Element | null>(null);
  const blockStyleButtonRef = useRef<HTMLButtonElement | null>(null);
  const fontSizeInputRef = useRef<HTMLInputElement | null>(null);
  const fontSizeSkipBlurRef = useRef(false);
  const textColorButtonRef = useRef<HTMLButtonElement | null>(null);
  const textBackgroundColorButtonRef = useRef<HTMLButtonElement | null>(null);
  const strokeColorButtonRef = useRef<HTMLButtonElement | null>(null);
  const fillColorButtonRef = useRef<HTMLButtonElement | null>(null);
  const lineDashButtonRef = useRef<HTMLButtonElement | null>(null);
  const lineWidthButtonRef = useRef<HTMLButtonElement | null>(null);
  const shapeMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const lineToolMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const inlineMathButtonRef = useRef<HTMLButtonElement | null>(null);
  const inlineMathMenuCloseTimeoutRef = useRef<number | null>(null);
  const searchButtonRef = useRef<HTMLButtonElement | null>(null);
  const boxedTextButtonRef = useRef<HTMLButtonElement | null>(null);
  const lineHeightButtonRef = useRef<HTMLButtonElement | null>(null);
  const textAlignButtonRef = useRef<HTMLButtonElement | null>(null);
  const orderedListMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const moreBlocksMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const fileMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const insertMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const [problemLibraryOpen, setProblemLibraryOpen] = useState(false);
  // 「取り込む」を開いている間だけ入る。中身は、ショートカットが決めた種類と入る先。ノートでは、本文のどのブロックの下に入れるか (見えている所)。
  const [importWanted, setImportWanted] = useState<{ kind?: string; place?: ImportPlace; below?: string | null } | null>(null);
  const openImport = (wanted: { kind?: string; place?: ImportPlace; below?: string | null } = {}) => setImportWanted(wanted);
  const [chemicalFileId, setChemicalFileId] = useState<string | null>(null);
  const aiMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const newDocButtonRef = useRef<HTMLButtonElement | null>(null);
  const newDocMenuCloseTimerRef = useRef<number | null>(null);
  const settingsMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const editorCanvasRef = useRef<HTMLElement | null>(null);
  // A split re-parents the editor canvas. Track the node so native listeners follow it.
  const [editorCanvasElement, setEditorCanvasElement] = useState<HTMLElement | null>(null);
  const attachEditorCanvas = useCallback((element: HTMLElement | null) => {
    editorCanvasRef.current = element;
    setEditorCanvasElement(element);
  }, []);
  const overlayCommandRequestIdRef = useRef(0);
  const overlayImageRequestIdRef = useRef(0);
  const overlayActionRequestIdRef = useRef(0);
  const [documentHistory] = useState(
    () => new DocumentHistoryController<SigmaDocument, EditorHistorySelection>(MAX_DOCUMENT_HISTORY),
  );
  const runShortcutCommandRef = useRef<(commandId: EditorCommandId) => void>(() => undefined);
  // Ctrl+F1 のリスナーは毎レンダー張り替えたくないので、ハンドラは ref 越しに読む
  // (runShortcutCommandRef と同じ手)。
  const toggleRibbonCollapseRef = useRef<() => void>(() => undefined);
  // Revision observed at the boundary where documentRef.current was adopted.
  // Metadata refreshes deliberately never mutate this value: a newer catalog
  // revision must not be attached to an older in-memory payload.
  const documentObservedRevisionRef = useRef<number | null>(null);
  const selectedIdRef = useRef(selectedId);
  const textSelectionBookmarkRef = useRef<TextFlowSelectionBookmark | null>(null);
  const pendingTextHistorySelectionRef = useRef<TextFlowSelectionBookmark | null | undefined>(undefined);
  const materialBlockSelectionRef = useRef<string | null>(null);
  // 教材タブごとの選択・キャレット・スクロール。切替で document を差し替えても戻せるようにする。
  const untouchedNewDocumentsRef = useRef(new Map<string, SigmaDocument>());
  const pendingEditorTabViewRestoreRef = useRef<ResolvedEditorTabViewState | null>(null);
  // 編集していなかったペインを押した点。その教材が編集面に載ったらキャレットを置く。
  const workspaceReadyRef = useRef(workspaceReady);
  const lastSavedDocumentRef = useRef<SigmaDocument>(document);
  // 「rendererが最後にディスクと同期した時点の文書」全体。lastSavedDocumentRef はdirty判定用、
  // lastSyncedDocumentRefは3-wayマージ(mergeExternalDocumentChange)のbaseとして使う実体。
  // 初回ロード・resetEditorDocument (ファイル切替/revert/外部変更の従来フォールバック)・自動保存
  // 成功・外部変更のマージ成功、のいずれの時点でも「今ディスク上にある内容」に更新する。
  const lastSyncedDocumentRef = useRef<SigmaDocument>(document);
  const documentDirtyRevisionRef = useRef(0);
  /** そのうち、この人の一手ではないものの数: 編集の続きとしてアプリが書いたもの (`coalesce`) と、ほかの人が書いたもの。 */
  const followingChangesRef = useRef(0);
  const lastSavedDirtyRevisionRef = useRef(0);
  const inFlightSavePromiseRef = useRef<Promise<unknown> | null>(null);
  const successfulDocumentSavesRef = useRef(new Map<string, SuccessfulDocumentSave<SigmaDocument>>());
  const externalChangeFileIdsRef = useRef(new Set<string>());
  const pendingActiveDocumentChangeRef = useRef<DocumentStorageChangeEvent | null>(null);
  // mainの自動承認通知の直後には、同じ保存を見たfs watcherの一般通知も届く。後者が先の
  // 非同期loadを追い越してもAI適用の履歴情報を失わないよう、active file分だけ別に保持する。
  // 提案IDは、その承認が書いた版の指紋と組で持ち、書いた後に最初に採用した版で使い切る (MISS.md R36)。
  const pendingAutoAppliedWritesByFileRef = useRef(new Map<string, AutoAppliedWrite[]>());
  const documentStorageChangeProcessorRef = useRef<((event: DocumentStorageChangeEvent) => void) | null>(null);
  const saveWorkspaceState = useCallback(async (state: { openFileIds: string[]; activeFileId: string }) => {
    if (persistent?.workspace.layout && !persistent.workspace.isFocused(persistent.pane.id)) {
      return persistWorkspaceState(workspacePersistenceState(persistent.workspace.layout));
    }
    const layout = reconcileWorkspaceLayoutDocuments(
      getWorkspaceLayout(),
      state.openFileIds,
      state.activeFileId,
    );
    setWorkspaceLayout(layout);
    return persistWorkspaceState({ ...state, layout });
  }, [getWorkspaceLayout, setWorkspaceLayout, persistent]);

  const finishMcpPreviewBusy = useCallback(() => {
    mcpPreviewBusyRef.current = false;
    setMcpPreviewBusy(false);
    // 操作が書き込みロックを放さずに終わっても、編集面を閉ざしたままにしない。断った入力があれば、ここで知らせる。
    finishAiDocumentWrite();
    const pending = takeLatestDocumentChange(pendingActiveDocumentChangeRef);
    if (pending) {
      documentStorageChangeProcessorRef.current?.(pending);
    }
  }, [finishAiDocumentWrite]);

  const dispatchDocumentStorageChange = useCallback((event: DocumentStorageChangeEvent) => {
    if (event.fileId === activeFileIdRef.current && event.autoAppliedWrite?.proposalIds.length) {
      const existing = pendingAutoAppliedWritesByFileRef.current.get(event.fileId) ?? [];
      pendingAutoAppliedWritesByFileRef.current.set(event.fileId, [...existing, event.autoAppliedWrite]);
    }
    if (
      event.fileId === activeFileIdRef.current
      && mcpPreviewBusyRef.current
    ) {
      queueLatestDocumentChange(pendingActiveDocumentChangeRef, event);
      return;
    }
    documentStorageChangeProcessorRef.current?.(event);
  }, []);

  useEffect(() => {
    const updateSelectionBookmark = (event: Event) => {
      if (!ownsWorkspaceInput()) return;
      if (event instanceof CustomEvent) {
        textSelectionBookmarkRef.current = event.detail as TextFlowSelectionBookmark;
      }
    };
    const captureChangeStart = (event: Event) => {
      if (!ownsWorkspaceInput()) return;
      pendingTextHistorySelectionRef.current = event instanceof CustomEvent
        ? event.detail as TextFlowSelectionBookmark | null
        : null;
    };

    window.addEventListener(TEXT_FLOW_SELECTION_BOOKMARK_EVENT, updateSelectionBookmark);
    window.addEventListener(TEXT_FLOW_CHANGE_START_EVENT, captureChangeStart);
    return () => {
      window.removeEventListener(TEXT_FLOW_SELECTION_BOOKMARK_EVENT, updateSelectionBookmark);
      window.removeEventListener(TEXT_FLOW_CHANGE_START_EVENT, captureChangeStart);
    };
  }, [ownsWorkspaceInput]);
  const [pendingDeletion, setPendingDeletion] = useState<PendingContentDeletion | null>(null);
  const deletionSeqRef = useRef(0);
  /** Web版 = ブラウザで直接開かれたアプリ。Electronでも埋め込みSDKでもないときだけ
   * WebMCPのツール登録とAI面 (キャンバス左上のdock) を出す。 */
  const { appUpdateState, showTitleUpdateButton, titleUpdateButtonDisabled, handleTitleUpdateAction } = useDesktopUpdateController(isDesktopApp, setStatusMessage);
  const webMcpEnabled = !isDesktopApp && !isEmbedded;
  const dismissVersionHistory = useCallback(() => setVersionHistoryOpen(false), []);
  const clearInlineRunAnchor = useCallback(() => { setAiInlineRunAnchor(null); setAiInlineRunAnchorCanvas(null); }, [setAiInlineRunAnchor, setAiInlineRunAnchorCanvas]);
  const hasInlineRunAnchor = useCallback(() => aiInlineRunAnchorRef.current !== null, [aiInlineRunAnchorRef]);
  const surfacePreviewClearRef = useRef<() => void>(() => {});
  const clearSurfacePreview = useCallback(() => surfacePreviewClearRef.current(), []);
  const { rightDock, setRightDock, rightDockWidth, setRightDockWidth, aiSidebarOpen, aiDisplayMode, aiInlineOpen, aiInlineAnchor, aiInlineSessionId, aiInlineClosing, aiSettingsOpen, setAiSettingsOpen, applyAiSurface, openAiInline, promoteAiToSidebar, openRightDockSurface, closeAiSurface, collapseRightDock, closeRightDockChat } = useAiSurfaceController({ isDesktopApp, transitions: { openInline, promoteToSidebar, closeSurface }, dismissVersionHistory, clearRunAnchor: clearInlineRunAnchor, hasRunAnchor: hasInlineRunAnchor, clearAiEditPinnedReferences: clearAiInlineSessionContext, clearAiEditPreview: clearSurfacePreview });
  const [storedUiLayoutPreference, updateUiLayoutPreference] = useUiLayoutPreference();
  const [pageArrangementPreference, setPageArrangementPreference] = usePageArrangementPreference();
  // Word風リボンは再検討まで露出しない。保存済み設定は消さず、表示時だけ既定UIへ倒す。
  const uiLayoutPreference = useMemo(() => (
    storedUiLayoutPreference.mode === "docs"
      ? storedUiLayoutPreference
      : { ...storedUiLayoutPreference, mode: "docs" as const }
  ), [storedUiLayoutPreference]);
  const appShellRef = useRef<HTMLDivElement>(null);
  // サイドバーの内容のカードを差し込む場所 (キャンバス右上に浮かぶカードの並びの先頭)。
  const [rightDockPeekHost, setRightDockPeekHost] = useState<HTMLElement | null>(null);
  // その並びが小さなアイコンだけのとき、サイドバーの内容のカードも同じ大きさに合わせる。
  const [commentRailCompact, setCommentRailCompact] = useState(false);
  // アイコンだけになったコメントを、いまカードに広げているか。
  const [commentCardsExpanded, setCommentCardsExpanded] = useState(false);
  const materialMenuCloseRef = useRef<() => void>(() => {});
  const closeMaterialMenu = useCallback(() => materialMenuCloseRef.current(), []);
  const { shapeMenuOpen, setShapeMenuOpen, lineToolMenuOpen, setLineToolMenuOpen, inlineMathMenuOpen, setInlineMathMenuOpen, fontFamilyMenuOpen, setFontFamilyMenuOpen, blockStyleMenuOpen, setBlockStyleMenuOpen, boxedTextMenuOpen, setBoxedTextMenuOpen, lineHeightMenuOpen, setLineHeightMenuOpen, textAlignMenuOpen, setTextAlignMenuOpen, orderedListMenuOpen, setOrderedListMenuOpen, moreBlocksMenuOpen, setMoreBlocksMenuOpen, lineDashMenuOpen, setLineDashMenuOpen, lineWidthMenuOpen, setLineWidthMenuOpen, colorStylePanel, setColorStylePanel, lineEndpointMenu, setLineEndpointMenu, activeMenu, setActiveMenu, newDocMenuOpen, setNewDocMenuOpen, ribbonTabState, ribbonBackstageState, ribbonBackstageOpen, ribbonCollapse, ribbonContextualTabVisible, ribbonIdPrefix, selectRibbonTab, toggleRibbonCollapse, toggleRibbonBackstage, closeRibbonBackstage, selectRibbonBackstageSection, toggleMenu } = useEditorChromeController({ contextualVisible: overlaySelection.selectedCount > 0, uiLayoutPreference, updateUiLayoutPreference, closeMaterialMenu, setSearchOpen });
  // 開いた描画の直後 (検索欄へ焦点を移すより前) に覚える。キーボードで開いたときはボタンが返り、数式には付かない。
  // 閉じたら、検索欄にいる間は確定を待っていた数式の入力欄へ知らせる (焦点が戻っていなければ確定する)。
  useLayoutEffect(() => {
    inlineMathFontTargetRef.current = fontFamilyMenuOpen ? captureInlineMathFontTarget() : null;
    if (!fontFamilyMenuOpen) {
      notifyInlineMathFontMenuClosed();
    }
  }, [fontFamilyMenuOpen]);
  useEffect(() => { if (fontFamilyMenuOpen) reloadCustomFonts(); }, [fontFamilyMenuOpen, reloadCustomFonts]);
  const shortcutPlatform = useMemo(() => detectEditorShortcutPlatform(), []);
  const visibleCommentThreadsForPanel = useMemo(
    () => visibleCommentThreads(document.comments, {
      activeThreadId: activeCommentThreadId,
      view: commentView,
      userId: commentUserId,
    }),
    [activeCommentThreadId, commentUserId, commentView, document.comments],
  );
  const currentOverlayCommentAnchor = useMemo(
    () => createOverlaySelectionCommentAnchor(overlaySelection, tE),
    [overlaySelection, tE],
  );
  const currentCommentAnchor = useMemo((): SigmaCommentAnchor | null => {
    if (currentOverlayCommentAnchor) {
      return currentOverlayCommentAnchor;
    }
    return commentAnchorCandidate;
  }, [commentAnchorCandidate, currentOverlayCommentAnchor]);

  // 本文の選択の「コメント」から始めたコメントは、選んだところのすぐ下に入力欄を浮かべる
  // (コメントの欄のカードへは、外側を押したときに書きかけのまま移す)。
  const [pendingCommentPlacement, setPendingCommentPlacement] = useState<{ left: number; top: number } | null>(null);
  const openCommentComposer = useCallback((
    requestedAnchor: SigmaCommentAnchor | null,
    placement?: { left: number; top: number },
  ) => {
    // 対象が選ばれていなければ、場所を持たない文書全体へのコメントとして始める。
    const anchor: SigmaCommentAnchor = requestedAnchor ?? { type: "document" };
    // 候補アンカーは「場所」で持ち回しているので、引用文は最後に選択された時点のもの。
    // コメントを作る瞬間にいまの本文から取り直す (打鍵ごとに候補を作り直さないための対価)。
    const anchoredAtNow = anchor.type === "block"
      ? createBlockCommentAnchor(documentRef.current, anchor.blockId) ?? anchor
      : anchor;
    setPendingCommentAnchor(anchoredAtNow);
    setPendingCommentDraft([]);
    setActiveCommentThreadId(null);
    // 宛先のあるものだけを見ていると、書いたコメントが一覧に出ない。
    setCommentView((view) => (view === "mentions" ? "open" : view));
    setPendingCommentPlacement(placement ?? null);
    if (!placement) {
      setCommentsPanelOpen(true);
    }
    setStatusMessage(tEditor("status.commentReady"));
  }, [setCommentsPanelOpen, setActiveCommentThreadId, setPendingCommentAnchor, setPendingCommentDraft, setPendingCommentPlacement, setStatusMessage]);

  const focusCommentLocation = useCallback((threadId?: string | null) => {
    if (typeof window === "undefined") {
      return;
    }

    const targetThreadId = threadId ?? activeCommentThreadId ?? visibleCommentThreadsForPanel[0]?.id ?? null;
    if (!targetThreadId) {
      return;
    }

    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const canvas = editorCanvasRef.current;
        if (!canvas) {
          return;
        }

        const thread = documentRef.current.comments?.find((item) => item.id === targetThreadId);
        const viewport = canvas.querySelector<HTMLElement>(".whiteboard-page-canvas");
        let element: HTMLElement | null;
        if (viewport && thread?.anchor.type === "canvasRegion") {
          const { bounds } = thread.anchor;
          const store = editorStore.getState();
          const scale = store.zoom / 100;
          store.setWhiteboardPan({
            panX: viewport.clientWidth / 2 - (bounds.x + bounds.w / 2) * scale,
            panY: viewport.clientHeight / 2 - (bounds.y + bounds.h / 2) * scale,
          });
          element = findCommentThreadElement(canvas, targetThreadId);
        } else {
          element = scrollToCommentMark(canvas, targetThreadId);
        }
        element?.classList.add("comment-focus-pulse");
        window.setTimeout(() => element?.classList.remove("comment-focus-pulse"), 1000);
      });
    });
  }, [activeCommentThreadId, editorStore, visibleCommentThreadsForPanel]);

  const toggleCommentsPanel = useCallback(() => {
    setHighlightedCommentThreadId(null);
    setCommentsPanelOpen((current) => {
      const next = !current;
      if (next) {
        setVersionHistoryOpen(false);
        focusCommentLocation();
      }
      return next;
    });
  }, [setCommentsPanelOpen, focusCommentLocation, setHighlightedCommentThreadId, setVersionHistoryOpen]);

  const selectCommentThread = useCallback((threadId: string) => {
    setActiveCommentThreadId(threadId);
    setCommentsPanelOpen(true);
    // 窓が狭くてコメントが小さなアイコンになっていても、選んだコメントは読めるように広げる。
    setCommentCardsExpanded(true);
    focusCommentLocation(threadId);
  }, [setCommentsPanelOpen, focusCommentLocation, setActiveCommentThreadId]);
  // The workspace's comment list links here with `?commentThreadId=` to land on one thread.
  useRequestedCommentThread({ ready: workspaceReady, activeFileId, comments: document.comments, select: selectCommentThread });

  const resetEditorDocument = useCallback((
    incomingDocument: SigmaDocument,
    nextSelectedId?: string | null,
    nextObservedRevision?: number | null,
  ) => {
    noteScreenChange();
    // 本文が空の文書 (この不具合で空のまま保存されたファイル、埋め込みホストからの差し替え、
    // AI が全消しした正本) はここで直る — 開き直せば必ず入力できる状態から始まる。
    const nextDocument = ensureEditableBody(incomingDocument).document;
    const selected = nextSelectedId ?? getDefaultDocumentSelectionId(nextDocument);
    // **履歴は必ず消す。** 「後始末はするが履歴は残す」形も試したが、undo は文書を丸ごと
    // 差し替えるので、採用前のスナップショットがスタックに残っている限り ⌘Z 1 回で外部の
    // 変更がメモリから消え、dirty 判定になった autosave が採用済み revision (CAS 通過) で
    // 書き戻して**ディスク上の他者の変更を消す**。ここで消しておくと ⌘Z が空振りしてその
    // 事故が起きない。undo が外部同期をまたぐときの安全性は独立した設計課題。
    documentHistory.clear();
    documentRef.current = nextDocument;
    if (nextObservedRevision !== undefined) {
      documentObservedRevisionRef.current = nextObservedRevision;
    }
    selectedIdRef.current = selected;
    textSelectionBookmarkRef.current = null;
    // Toolbar measurements belong to the outgoing editor, not the incoming document.
    // Leave the size unknown until its restored caret or a new selection reports it.
    setTextFontSize(null);
    setTextFontSizeMixed(false);
    setFontSizeInput("");
    pendingTextHistorySelectionRef.current = undefined;
    materialBlockSelectionRef.current = null;
    measuredBodyBlockRectsRef.current = new Map();
    documentDirtyRevisionRef.current += 1;
    const nextDocumentStateStamp = documentDirtyRevisionRef.current;
    lastSavedDirtyRevisionRef.current = documentDirtyRevisionRef.current;
    lastSavedDocumentRef.current = nextDocument;
    lastSyncedDocumentRef.current = nextDocument;
    setDocument(nextDocument);
    setDocumentStateStamp(nextDocumentStateStamp);
    setSelectedId(selected);
    setSelectedInlineMath(null);
    // 文書まるごとの差し替えは documentInstanceRevision を進めて overlay ごと再マウントする。
    // 再マウント後は図形の選択が空へ戻り、パネルが握っているコールバックは破棄済み
    // インスタンスを指す (押しても何も起きないパネルが浮いたままになる)。開いたまま
    // 残す価値は無いので必ず閉じる。
    closeGraphSettings();
    setSelectedOverlayGraph(null);
    closeChartSettings();
    setSelectedOverlayChart(null);
    closeGraph3DSettings();
    setCommentAnchorCandidate(null);
    setPendingCommentAnchor(null);
    setPendingCommentDraft([]);
    clearCommentReplyDrafts();
    setActiveCommentThreadId(null);
    setHighlightedCommentThreadId(null);
    setCommentsPanelOpen(commentsInRail || !isWhiteboardPageLayout(normalizePageLayout(nextDocument.pageLayout)));
    setHistoryRevision((current) => current + 1);
    // A full authoritative replacement (tab switch, external reload, AI
    // revert) must also discard editor-engine state. Reusing a focused Tiptap
    // instance can otherwise retain the previous content even though SigmaDoc
    // state has already changed.
    setDocumentInstanceRevision((current) => current + 1);
    // ドキュメント切替(別ファイルを開く/revert/外部変更の全文リロード)ではAI編集の
    // 参照状態も引き継がない — pin済み参照はブロックIDありきなので、別ドキュメントの
    // 同名IDに誤って解決したり、存在しないブロックを指したまま残ったりする。
    setAiEditReference(null);
    clearAiEditPinnedReferences();
    setVersionHistoryPreviewState(null);
    setVersionHistoryRestoreError(null);
  }, [documentHistory, setFontSizeInput, setTextFontSize, setTextFontSizeMixed, setSelectedId, setSelectedInlineMath, closeGraphSettings, setSelectedOverlayGraph, closeChartSettings, setSelectedOverlayChart, closeGraph3DSettings, setCommentAnchorCandidate, setPendingCommentAnchor, clearCommentReplyDrafts, setActiveCommentThreadId, setHighlightedCommentThreadId, clearAiEditPinnedReferences, commentsInRail, setCommentsPanelOpen, setPendingCommentDraft, setVersionHistoryRestoreError, noteScreenChange]);

  const rememberLeavingEditorTabViewState = useCallback((leavingFileId: string | null, nextFileId: string) => {
    if (!leavingFileId || leavingFileId === nextFileId) {
      return;
    }
    editorTabViewStateByFileIdRef.current.set(
      leavingFileId,
      captureEditorTabViewState({
        selectedId: selectedIdRef.current,
        textSelection: textSelectionBookmarkRef.current,
        scroller: editorCanvasRef.current,
      }),
    );
  }, []);

  const prepareIncomingEditorTabViewState = useCallback((
    nextDocument: SigmaDocument,
    nextFileId: string,
  ): ResolvedEditorTabViewState => {
    const resolved = resolveEditorTabViewState(
      nextDocument,
      editorTabViewStateByFileIdRef.current.get(nextFileId),
    );
    pendingEditorTabViewRestoreRef.current = resolved;
    return resolved;
  }, []);

  useEffect(() => {
    const pending = pendingEditorTabViewRestoreRef.current;
    if (!pending || !workspaceReady) {
      return;
    }
    pendingEditorTabViewRestoreRef.current = null;
    scheduleEditorTabViewRestore({
      getScroller: () => editorCanvasRef.current,
      scrollTop: pending.scrollTop,
      scrollLeft: pending.scrollLeft,
      textSelection: pending.textSelection,
      restoreTextSelection: deliverCaret,
    });
    const caret = pendingPaneCaretRef.current;
    pendingPaneCaretRef.current = null;
    if (caret && caret.fileId === activeFileId) {
      placeCaretAtPointWhenReady({
        getScroller: () => editorCanvasRef.current,
        point: caret,
        scrollTop: pending.scrollTop,
      });
    }
  }, [activeFileId, documentInstanceRevision, workspaceReady]);

  const previousPaneFocusRef = useRef(paneFocused);
  useEffect(() => {
    const gainedFocus = paneFocused && !previousPaneFocusRef.current;
    previousPaneFocusRef.current = paneFocused;
    // Restore a mounted pane when returning to it. Initial loading must leave
    // text unselected until the user chooses an editing target.
    if (!persistent || !gainedFocus || !workspaceReady) return;
    const frame = window.requestAnimationFrame(() => {
      if (!ownsWorkspaceInput()) return;
      const active = window.document.activeElement;
      if (!(active instanceof HTMLElement) || persistent.pane.canvas.contains(active)) return;
      if (active !== window.document.body && !active.closest(".workspace-tabs-row, .workspace-document-editor")) return;
      const bookmark = textSelectionBookmarkRef.current;
      if (bookmark) deliverCaret(bookmark);
      else editorCanvasRef.current?.querySelector<HTMLElement>('.page-flow [contenteditable="true"]')?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [ownsWorkspaceInput, paneFocused, persistent, workspaceReady]);

  // 外部変更 (AI提案の自動承認などによる保存) を mergeExternalDocumentChange で人間の未保存編集と
  // 3-wayマージできた場合に使う、resetEditorDocument より軽量な反映経路。全文リロードではないため
  // undo/redoスタックや選択中ブロック以外のUI状態(コメント選択中アンカー等)は保持する — 通常の
  // commitDocumentChangeによる編集と同様、document状態だけを差し替える。マージ結果には人間の
  // 未保存編集がそのまま含まれているため、lastSavedDocumentRef は更新しない (=ドキュメントは
  // 保存前の状態と異なる「dirty」のままになり、既存の自動保存(450msデバウンス)がこの後で自然に
  // ディスクへ書き戻す)。lastSyncedDocumentRef だけは「ディスク上の最新状態」に合わせて更新し、
  // 次に外部変更が来たときの3-wayマージの base として使えるようにする。
  const applyMergedExternalDocument = useCallback((
    incomingMergedDocument: SigmaDocument,
    syncedDocument: SigmaDocument,
    syncedRevision: number,
  ) => {
    // 外部側が本文を空にしていても、こちらの画面はキャレットを置ける状態を保つ。
    // id 重複の修復も通す — マージ結果は mine と theirs の継ぎ合わせなので、重複が残ると
    // 次回リロードで id が振り直され、等価判定を落として全文リロード (履歴全消し) の種になる。
    // 無変更なら同一参照が返るので余計な再描画は増えない。
    const mergedDocument = ensureEditableBody(repairDuplicateTopLevelIds(
      incomingMergedDocument,
      DOCUMENT_BLOCK_OPERATION_PORTS,
    )).document;
    const currentSelectedId = selectedIdRef.current;
    const nextSelectedId = currentSelectedId && findBlock(mergedDocument, currentSelectedId)
      ? currentSelectedId
      : getDefaultDocumentSelectionId(mergedDocument);
    documentRef.current = mergedDocument;
    documentObservedRevisionRef.current = syncedRevision;
    selectedIdRef.current = nextSelectedId;
    documentDirtyRevisionRef.current += 1;
    const nextDocumentStateStamp = documentDirtyRevisionRef.current;
    lastSyncedDocumentRef.current = syncedDocument;
    setDocument(mergedDocument);
    setDocumentStateStamp(nextDocumentStateStamp);
    setSelectedId(nextSelectedId);
    // Tiptap keeps its own document state. An authoritative external update can
    // replace a block's content without changing its id, so a React prop update
    // alone is intentionally ignored while that editor is focused. Advance the
    // shared revision to force every mounted text-flow editor to consume the
    // merged SigmaDoc immediately instead of waiting for a tab remount.
    setHistoryRevision((current) => current + 1);
  }, [setDocument, setSelectedId]);

  // main側で自動承認されたAI提案は、一般の外部ファイル更新とは異なりユーザー操作として
  // undo可能でなければならない。resetEditorDocumentを通すと、それ以前の人手編集を含む履歴を
  // 全消去してしまうため、現在の文書を1手として積んでから承認済み正本（またはそのmerge結果）
  // を採用する。external canvas editorsの履歴境界の設計を参考に、外部処理の完了を明示的な履歴境界にする。
  const applyAutoApprovedExternalDocument = useCallback((params: {
    nextDocument: SigmaDocument;
    syncedDocument: SigmaDocument;
    syncedRevision: number;
    proposalIds: string[];
  }) => {
    const currentDocument = documentRef.current;
    const currentSelectedId = selectedIdRef.current;
    // AI が本文を全消しした正本を採用しても、入力できる場所は残す。
    //
    // id 重複の修復も通す。マージ結果は mine と theirs を継ぎ合わせたもので、重複が残ると
    // 次回リロードで id が振り直され、外部変更の等価判定を落として**履歴の全消しを再発
    // させる種**になる。無変更なら同一参照が返るので余計な再描画は増えない。
    const nextDocument = ensureEditableBody(repairDuplicateTopLevelIds(
      params.nextDocument,
      DOCUMENT_BLOCK_OPERATION_PORTS,
    )).document;
    const nextSelectedId = currentSelectedId && findBlock(nextDocument, currentSelectedId)
      ? currentSelectedId
      : getDefaultDocumentSelectionId(nextDocument);
    documentHistory.record({
      document: currentDocument,
      selection: {
        selectedId: currentSelectedId,
        textSelection: textSelectionBookmarkRef.current,
      },
      metadata: {
        origin: "automation",
        // 外部由来の採用はすべてここを通る。AI 提案に紐づかない (autosave 由来の) 採用では
        // 相関 id が無いので、空配列を残さず省く。
        ...(params.proposalIds.length > 0 ? { correlationIds: params.proposalIds } : {}),
      },
    });
    documentRef.current = nextDocument;
    documentObservedRevisionRef.current = params.syncedRevision;
    selectedIdRef.current = nextSelectedId;
    materialBlockSelectionRef.current = null;
    documentDirtyRevisionRef.current += 1;
    const nextDocumentStateStamp = documentDirtyRevisionRef.current;
    lastSavedDocumentRef.current = params.syncedDocument;
    lastSyncedDocumentRef.current = params.syncedDocument;
    if (areWholeDocumentsEquivalent(nextDocument, params.syncedDocument)) {
      lastSavedDirtyRevisionRef.current = documentDirtyRevisionRef.current;
    }
    setDocument(nextDocument);
    setDocumentStateStamp(nextDocumentStateStamp);
    setSelectedId(nextSelectedId);
    setSelectedInlineMath(null);
    setHistoryRevision((current) => current + 1);
  }, [documentHistory, setSelectedId, setSelectedInlineMath]);

  // AI承認待ち中の打鍵があれば、承認開始時点をbaseにAI結果と3-way mergeする。diskDocumentは
  // repair前の「実際にmainが保存した正本」で、保存済み判定と次回外部mergeのbaseは必ずこちらを
  // 使う。repair/normalize差分や人手編集を含む採用結果まで保存済み扱いにはしない。
  const applyAiApprovedDocument = useCallback((params: {
    diskDocument: SigmaDocument;
    normalizedApprovedDocument: SigmaDocument;
    documentAtApprovalStart: SigmaDocument;
    appliedProposalIds: string[];
    approvedRevision: number;
  }) => {
    const session = documentSessionRef.current;
    if (session) {
      // The server operation has already reached this replica through typed update IPC.
      // Never re-merge an approval response or record a second whole-document history step.
      const current = session.project();
      documentRef.current = current;
      setDocument(current);
      return { kind: "adopt" as const, document: current, adoptedDocumentMatchesDisk: true };
    }
    const currentDocument = documentRef.current;
    const decision = decideAiApprovedDocument({
      documentAtApprovalStart: params.documentAtApprovalStart,
      currentDocument,
      diskDocument: params.diskDocument,
      normalizedApprovedDocument: params.normalizedApprovedDocument,
    });
    lastSavedDocumentRef.current = params.diskDocument;
    lastSyncedDocumentRef.current = params.diskDocument;

    // 採用する正本が本文を持たないときも、画面側はキャレットを置ける状態を保つ
    // (差分はディスク正本 = `params.diskDocument` 側の判定には混ぜない)。
    const nextDocument = ensureEditableBody(decision.document).document;
    const currentSelectedId = selectedIdRef.current;
    const nextSelectedId = currentSelectedId && findBlock(nextDocument, currentSelectedId)
      ? currentSelectedId
      : getDefaultDocumentSelectionId(nextDocument);
    documentHistory.record({
      // Ctrl+ZではAI適用だけを戻し、承認待ち中に入力された人手編集は残す。
      document: currentDocument,
      selection: {
        selectedId: currentSelectedId,
        textSelection: textSelectionBookmarkRef.current,
      },
      metadata: {
        origin: "automation",
        ...(params.appliedProposalIds.length > 0 ? { correlationIds: params.appliedProposalIds } : {}),
      },
    });
    documentRef.current = nextDocument;
    documentObservedRevisionRef.current = params.approvedRevision;
    selectedIdRef.current = nextSelectedId;
    materialBlockSelectionRef.current = null;
    documentDirtyRevisionRef.current += 1;
    const nextDocumentStateStamp = documentDirtyRevisionRef.current;
    if (decision.adoptedDocumentMatchesDisk) {
      lastSavedDirtyRevisionRef.current = documentDirtyRevisionRef.current;
    }
    setDocument(nextDocument);
    setDocumentStateStamp(nextDocumentStateStamp);
    setSelectedId(nextSelectedId);
    setSelectedInlineMath(null);
    setHistoryRevision((current) => current + 1);
    return decision;
  }, [documentHistory, setSelectedId, setSelectedInlineMath]);

  const refreshDocumentMetadatas = useCallback(async (saved?: DocumentMetadata) => {
    if (saved) {
      setDocumentMetadatas((current) => updateSavedDocumentMetadata(current, saved));
      return;
    }
    // 一覧の取り直しは補助的な更新。ここで投げっぱなしにすると、保存先が使えない
    // 環境で unhandled rejection になって画面全体が落ちる。
    const metadatas = await listSavedDocuments().catch(() => null);
    if (!metadatas) {
      return;
    }
    // 保存のたびに読み直すので毎回新しい配列になる。中身が同じなら state を動かさない
    // (動かすと打鍵 1 回ごとに画面全体が再描画される)。
    setDocumentMetadatas((current) => sameDocumentMetadatas(current, metadatas) ? current : metadatas);
  }, []);

  // Inactive tabs show the shared catalog's names, which change after a rename, its retry, or someone else's edit.
  useEffect(() => getDesktopBridge()?.sharedCatalog?.onChange?.(() => { void refreshDocumentMetadatas(); }), [refreshDocumentMetadatas]);

  // 承認/却下IPCが成功した proposalId の楽観的確定集合。IPC成功後も、watcher経由で遅れて届く
  // 再取得が (書き込み完了前に読んだ) 「まだ pending」のリストを返すことがあり、確定済みの
  // 提案カードが一瞬 pending に戻って見えるレースがあった。ここに載っているIDはプレビュー
  // 集合へ戻さず、ディスク上で pending でなくなったことを確認できた時点で自動的に掃除する。
  const activateFailedDocument = useCallback(async (
    failure: DocumentOpenFailure,
    nextOpenFileIds: string[],
  ) => {
    const blank = createEmptyEditorDocument();
    resetEditorDocument({
      ...blank,
      docId: `doc_open_failed_${failure.fileId}`,
      metadata: { ...blank.metadata, title: failure.title },
    }, undefined, null);
    setOpenFileIds(nextOpenFileIds);
    setActiveFileId(failure.fileId);
    await saveWorkspaceState({ openFileIds: nextOpenFileIds, activeFileId: failure.fileId });
    await refreshDocumentMetadatas();
    setSaveState("error");
    setStatusMessage(tEditor("status.openFailedWithReason"));
  }, [refreshDocumentMetadatas, resetEditorDocument, saveWorkspaceState, setSaveState, setStatusMessage]);

  const rememberPristineDraft = useCallback((fileId: string, initial: SigmaDocument) => { untouchedNewDocumentsRef.current.set(fileId, initial); }, []);
  const { documentOpenFailure, documentOpenFailureRef, applyDocumentOpenFailure, takeRecordedDocumentOpenFailure, showRecordedDocumentOpenFailure, enterDocumentOpenFailureState, loadWorkspaceDocument: loadRecoveredWorkspaceDocument } = useDocumentRecovery({ recordUnsupportedFile, announceRecovery, rememberPristineDraft, activateFailedDocument });
  // Opening a shared file makes main announce its session. Show the file only once that
  // session is attached, so its edits go to the session (journaled locally, sent when the
  // sync gets through) and never to a JSON copy that main rejects; the editor never flashes
  // read-only meanwhile. A file the host holds back until its session arrives (`isReadOnly`)
  // counts as shared even before the library list has loaded (startup).
  const loadWorkspaceDocument = useCallback(async (fileId: string) => {
    const loaded = await loadRecoveredWorkspaceDocument(fileId);
    const shared = documentMetadatasRef.current.some((item) => item.fileId === fileId && Boolean(item.sharing))
      || (sessionHost?.isReadOnly?.(fileId) ?? false);
    if (loaded && sessionHost?.attachSession) await sessionHost.attachSession(fileId, shared);
    return loaded;
  }, [loadRecoveredWorkspaceDocument, sessionHost]);

  const isCurrentDocumentDirty = useCallback(() => {
    return !areWholeDocumentsEquivalent(documentRef.current, lastSavedDocumentRef.current);
  }, []);
  const {
    cancelPendingAutosaveRef,
    scheduleAutosaveRetry,
    updateVersionHistoryCaptureStatus,
    saveCurrentDocumentRecord,
    saveCurrentDocumentBeforeReplacement,
    attemptBoundarySave,
  } = useDocumentSaveBoundary({
    isUnsupportedFile,
    documentSessionRef,
    setVersionHistoryWarnings,
    t,
    documentOpenFailureRef,
    activeFileIdRef,
    documentDirtyRevisionRef,
    embeddedHostRef,
    documentRef,
    lastSavedDocumentRef,
    lastSavedDirtyRevisionRef,
    lastSyncedDocumentRef,
    tEditor,
    documentObservedRevisionRef,
    inFlightSavePromiseRef,
    successfulDocumentSavesRef,
    workspaceReadyRef,
    externalChangeFileIdsRef,
    mcpPreviewBusyRef,
    isCurrentDocumentDirty,
    flushPendingEdits: settleOverlayChanges,
    isEmbedded,
    setSaveState,
    setStatusMessage,
    dispatchDocumentStorageChange,
    autosave: { activeFileId, document, documentSession, workspaceReady, blocked: Boolean(ledgerFailure), isDesktopApp, openFileIds, setOpenFileIds, saveWorkspaceState, refreshDocumentMetadatas },
  });


  const createUnsavedEditBackup = useCallback(async (source: SigmaDocument) => {
    const backup = repairDuplicateTopLevelIds(ensurePageLayout({
      ...structuredClone(source),
      docId: createId("doc"),
      metadata: {
        ...source.metadata,
        title: createUnsavedEditBackupTitle(resolveDocumentTitle(source), tE),
      },
      updatedAt: new Date().toISOString(),
    }), DOCUMENT_BLOCK_OPERATION_PORTS);
    return createDocumentFromSigmaDocument(backup);
  }, [tE]);

  const saveUnsavedEditBackup = useCallback(async () => {
    if (!isCurrentDocumentDirty()) {
      return null;
    }
    return createUnsavedEditBackup(documentRef.current);
  }, [createUnsavedEditBackup, isCurrentDocumentDirty]);

  /**
   * 開いている教材の文書を差し替える処理は、すべてここを通る (MISS.md R36)。入力を断って変換中でないと
   * 確かめてから、`work` に未保存の編集の取り込み (`save` / `setAside`) と差し替え (`replace`) を渡す。文書が
   * 入ったら入力を受け付け、断った入力があれば終わったときに知らせる。変換が終わらずにやめたら、知らせて
   * `work` を走らせずに undefined。
   */
  const runDocumentReplacement = useCallback(<T,>(
    reason: DocumentReplacementReason,
    work: (steps: DocumentReplacementSteps<SigmaDocument>) => Promise<T>,
  ): Promise<T | undefined> => documentReplacementGate.run(reason, {
    save: saveCurrentDocumentBeforeReplacement,
    setAside: saveUnsavedEditBackup,
    replace: resetEditorDocument,
  }, work), [documentReplacementGate, resetEditorDocument, saveCurrentDocumentBeforeReplacement, saveUnsavedEditBackup]);
  // 別のペインの教材をこのペインへ出す前の保存も、入口で入力を断ってから行う。
  useLayoutEffect(() => {
    preparePaneReplacementRef.current = async () => (await runDocumentReplacement("open", ({ save }) => save())) ?? false;
  }, [runDocumentReplacement]);

  const cleanupUntouchedDraftsBeforeClose = useCallback(async (isCurrent: () => boolean): Promise<{ ok: boolean; error?: string }> => {
    const candidates = Array.from(untouchedNewDocumentsRef.current.entries());
    for (const [fileId, initialDraft] of candidates) {
      const loaded = await loadDocumentByFileIdWithRecovery(fileId);
      if (!loaded.ok || loaded.readOnlyReason || !isUntouchedNewDocument(initialDraft, loaded.document)) continue;
      if (fileId === activeFileIdRef.current && !isUntouchedNewDocument(initialDraft, documentRef.current)) continue;

      const metadata = (await listSavedDocuments()).find((item) => item.fileId === fileId);
      if (!metadata || metadata.sharing || metadata.sharingPending || sessionHost?.get(fileId) || sessionHost?.isReadOnly?.(fileId)) continue;
      // 読み込みを待つ間に閉じる処理が先へ進んだか、書き始められていたら、消さない。
      const mayDelete = () => isCurrent() && (fileId !== activeFileIdRef.current || isUntouchedNewDocument(initialDraft, documentRef.current));
      if (!mayDelete()) continue;
      try {
        await deleteAiDataForDocument(fileId);
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : tEditor("status.deleteFailed") };
      }
      if (!mayDelete()) continue;
      const result = await deleteDocument(fileId, { expectedRevision: loaded.revision });
      if (!result.ok) return { ok: false, error: result.error ?? tEditor("status.deleteFailed") };
      untouchedNewDocumentsRef.current.delete(fileId);
      editorTabViewStateByFileIdRef.current.delete(fileId);
    }
    return { ok: true };
  }, [deleteAiDataForDocument, sessionHost]);

  const isWorkspaceDirty = useCallback(() => isCurrentDocumentDirty() || Boolean(persistent?.workspace.panes.some(pane => pane.dirty?.())), [isCurrentDocumentDirty, persistent]);
  // ほかのペインを保存する間に、先に保存したペインへ変更が入ることもある。
  const saveWorkspaceBoundary = useCallback((reason: "tab-switch" | "app-close") => saveUntilClean(async () => {
    const own = await attemptBoundarySave(reason);
    if ((!own.ok || own.skipped) && isCurrentDocumentDirty()) return own;
    return persistent ? persistent.workspace.saveOthers(persistent.pane.id, reason) : own;
  }, isWorkspaceDirty), [attemptBoundarySave, isCurrentDocumentDirty, isWorkspaceDirty, persistent]);
  const cleanupWorkspaceBeforeClose = useCallback(async (isCurrent: () => boolean) => {
    const own = await cleanupUntouchedDraftsBeforeClose(isCurrent);
    if (!own.ok) return own;
    return persistent ? persistent.workspace.cleanupOthers(persistent.pane.id, isCurrent) : own;
  }, [cleanupUntouchedDraftsBeforeClose, persistent]);
  const shouldWarnBeforeUnload = useCallback(() => {
    // Include edits still on the overlay debounce, without leaving the editing surface
    // when the browser's user chooses to stay. The focused pane checks all panes.
    flushOverlayChanges();
    return isWorkspaceDirty();
  }, [flushOverlayChanges, isWorkspaceDirty]);
  const { windowCloseSaveDialog, attemptWindowCloseSave, finishWindowCloseSave } = useWindowCloseBoundary({
    enabled: paneFocused,
    shouldWarnBeforeUnload: workspaceReady && !isEmbedded ? shouldWarnBeforeUnload : undefined,
    attemptBoundarySave: saveWorkspaceBoundary,
    isCurrentDocumentDirty: isWorkspaceDirty,
    cleanupUntouchedDraftsBeforeClose: cleanupWorkspaceBeforeClose,
    tE,
  });

  const switchAwayFromDeletedFile = useCallback((deletedFileId: string) => runDocumentReplacement("deletedMaterial", async ({ setAside, replace }) => {
    const backup = await setAside();
    const metadata = await listSavedDocuments();
    const availableFileIds = new Set(metadata.map((item) => item.fileId));
    let nextOpenFileIds = uniqueStringIds([
      ...openFileIdsRef.current.filter((fileId) => fileId !== deletedFileId && availableFileIds.has(fileId)),
      ...(backup ? [backup.fileId] : []),
    ]);
    let nextActiveFileId = backup?.fileId ?? nextOpenFileIds[0] ?? metadata[0]?.fileId;
    const loaded = nextActiveFileId ? await loadWorkspaceDocument(nextActiveFileId) : null;
    let nextDocument = loaded?.document ?? null;
    let nextObservedRevision = loaded?.observedRevision ?? null;

    if (!nextDocument) {
      const created = await createNewDocument();
      nextDocument = created.document;
      nextActiveFileId = created.fileId;
      nextOpenFileIds = [nextActiveFileId];
      nextObservedRevision = created.metadata.revision;
    } else if (nextActiveFileId && !nextOpenFileIds.includes(nextActiveFileId)) {
      nextOpenFileIds = uniqueStringIds([...nextOpenFileIds, nextActiveFileId]);
    }

    const migrated = repairDuplicateTopLevelIds(
      ensurePageLayout(nextDocument),
      DOCUMENT_BLOCK_OPERATION_PORTS,
    );
    replace(migrated, undefined, nextObservedRevision);
    setOpenFileIds(nextOpenFileIds);
    setActiveFileId(nextActiveFileId);
    const recorded = await saveWorkspaceState({ openFileIds: nextOpenFileIds, activeFileId: nextActiveFileId });
    await refreshDocumentMetadatas();
    setSaveState("saved");
    setStatusMessage(statusAfterTabRecord(recorded, backup
      ? tEditor("status.deletedDocSetAside")
      : tEditor("status.deletedDocSwitched"), tEditor));
  }), [loadWorkspaceDocument, refreshDocumentMetadatas, runDocumentReplacement, saveWorkspaceState, setSaveState, setStatusMessage]);

  const restoreWorkspaceTextSelection = useCallback((selection: TextFlowSelectionBookmark) => { textSelectionBookmarkRef.current = selection; }, []);
  const openDocumentInWorkspace = useWorkspaceDocumentNavigation({ openFileIds, workspaceReady, getActiveFileId: getActiveWorkspaceFileId, setLoadingFileId, runDocumentReplacement, rememberLeavingEditorTabViewState, loadWorkspaceDocument, showRecordedDocumentOpenFailure, enterDocumentOpenFailureState, prepareIncomingEditorTabViewState, restoreTextSelection: restoreWorkspaceTextSelection, setOpenFileIds, setActiveFileId, saveWorkspaceState, refreshDocumentMetadatas, setSaveState, setStatusMessage });

  /** False when the document could not be read. */
  const openSourceReferenceDocument = useCallback(async (params: { fileId: string; blockId?: string }): Promise<boolean> => {
    const { fileId, blockId } = params;

    const revealReferencedLocation = (doc: SigmaDocument) => {
      focusSourceReferenceInDocument(doc, blockId, {
        selectBlock: (selectionId) => {
          setSelectedInlineMath(null);
          selectedIdRef.current = selectionId;
          setSelectedId(selectionId);
        },
        focusEditableBlock: scheduleEditorBlockFocus,
        scrollToElement: scrollToShownElement,
      });
    };

    if (fileId === activeFileIdRef.current) {
      revealReferencedLocation(documentRef.current);
      setStatusMessage(blockId?.trim() ? tEditor("status.showingSourceSpot") : tEditor("status.showingSourceDoc"));
      return true;
    }

    const nextOpenFileIds = uniqueStringIds([...openFileIds, fileId]);
    let readable = true;
    setLoadingFileId(fileId);
    try {
      await runDocumentReplacement("open", async ({ save, replace }) => {
        if (workspaceReady) {
          if (!(await save())) {
            return;
          }
        }

        rememberLeavingEditorTabViewState(activeFileIdRef.current, fileId);

        const loaded = await loadWorkspaceDocument(fileId);
        if (!loaded) {
          const failure = showRecordedDocumentOpenFailure(fileId);
          if (failure) {
            await enterDocumentOpenFailureState(failure, nextOpenFileIds);
            return;
          }
          readable = false;
          setSaveState("error");
          setStatusMessage(tEditor("status.openSourceFailed"));
          await refreshDocumentMetadatas();
          return;
        }

        const migrated = repairDuplicateTopLevelIds(
          ensurePageLayout(loaded.document),
          DOCUMENT_BLOCK_OPERATION_PORTS,
        );
        const selectionId = resolveSourceReferenceNavigationTarget(migrated, blockId).selectionId;
        // 参照ジャンプ先は revealReferencedLocation が決める。保存済みビューは使わない。
        replace(
          migrated,
          selectionId ?? undefined,
          loaded.observedRevision,
        );
        setOpenFileIds(nextOpenFileIds);
        setActiveFileId(fileId);
        const recorded = await saveWorkspaceState({ openFileIds: nextOpenFileIds, activeFileId: fileId });
        await refreshDocumentMetadatas();
        setSaveState("saved");
        setStatusMessage(statusAfterTabRecord(recorded, blockId?.trim() ? tEditor("status.openedSourceSpot") : tEditor("status.openedSourceDoc"), tEditor));
        revealReferencedLocation(migrated);
      });
      return readable;
    } finally {
      setLoadingFileId(null);
    }
  }, [openFileIds, focusSourceReferenceInDocument, setSelectedInlineMath, setSelectedId, setStatusMessage, workspaceReady, rememberLeavingEditorTabViewState, loadWorkspaceDocument, resolveSourceReferenceNavigationTarget, runDocumentReplacement, saveWorkspaceState, refreshDocumentMetadatas, setSaveState, showRecordedDocumentOpenFailure, enterDocumentOpenFailureState]);

  /**
   * ズームの唯一の入口。リボンの ±/選択、⌘+/⌘-、ホイール、右下コントロールが全部ここを通る。
   *
   * ホワイトボードは transform のカメラ、紙はスクロール位置で錨を取る。「どちらの錨か」の分岐は
   * この 1 箇所だけに置く。入口ごとに実装を持つと、片方だけ左上原点で拡大する破綻に戻る。
   * 錨を渡さない入口では、どちらも見えている範囲の中央が動かない (紙の始まりだけは、上の端。`viewAnchor`)。
   */
  const heldPaperRef = useRef<Required<ZoomAnchor> | null>(null);
  const applyZoom = useCallback((
    nextZoomInput: number | ((current: number) => number),
    anchor?: ZoomAnchor,
  ) => {
    // ホイールは再レンダーより速く連続するので、render 時の値を読むと 1 発ぶん古い。
    // ストアから直接引く (set は同期反映なので、連打でも常に最新)。
    const store = editorStore.getState();
    const currentZoom = store.zoom;
    const nextZoom = resolveNextZoom(
      currentZoom,
      typeof nextZoomInput === "function" ? nextZoomInput(currentZoom) : nextZoomInput,
    );

    if (nextZoom === currentZoom) {
      return;
    }

    if (isWhiteboardDocument) {
      const viewportRect = whiteboardViewportRef.current?.getBoundingClientRect();
      if (!viewportRect || viewportRect.width <= 0 || viewportRect.height <= 0) {
        // 錨が測れないなら倍率も動かさない。倍率だけ変えると左上原点で拡大され、
        // 「錨の下のワールド点は動かない」という唯一の約束が破れる。
        return;
      }

      const anchorPoint = anchor
        ? { x: anchor.clientX - viewportRect.left, y: anchor.clientY - viewportRect.top }
        : { x: viewportRect.width / 2, y: viewportRect.height / 2 };
      const next = zoomCameraAt(
        { zoom: currentZoom, ...store.whiteboardPan },
        nextZoom,
        anchorPoint,
      );
      // 倍率とパンは 1 回の set で当てる。分けると commit が割れて 1 フレーム絵が飛ぶ。
      stepBoard(whiteboardViewportRef.current);
      store.setWhiteboardCamera(next.zoom, { panX: next.panX, panY: next.panY });
      return;
    }

    // 紙の位置は、新しい倍率が画面に出た同じ描画の中で合わせる (下の useLayoutEffect)。
    const scroller = editorCanvasRef.current;
    heldPaperRef.current = scroller && holdPaper(scroller, anchor);
    store.setZoom(nextZoom);
  }, [editorStore, isWhiteboardDocument]);
  useLayoutEffect(() => {
    const held = heldPaperRef.current, scroller = editorCanvasRef.current;
    heldPaperRef.current = null;
    if (held && scroller) releasePaper(scroller, held);
  }, [zoom]);

  /** ⌘0 / 右下「リセット」。ホワイトボードでは倍率だけでなくパンも原点へ戻す。 */
  const resetZoom = useCallback(() => {
    if (isWhiteboardDocument) {
      const camera = resetCamera();
      editorStore.getState().setWhiteboardCamera(camera.zoom, {
        panX: camera.panX,
        panY: camera.panY,
      });
      return;
    }

    applyZoom(100);
  }, [applyZoom, editorStore, isWhiteboardDocument]);

  const pageArrangementRef = useRef(pageArrangementPreference);
  useLayoutEffect(() => {
    pageArrangementRef.current = pageArrangementPreference;
  }, [pageArrangementPreference]);

  /**
   * 並べたページ全体 (2 ページ並びなら 2 ページと間隔) が横に収まるまで倍率を下げる。
   * 上げはしない (手で決めた倍率とスプリッタのドラッグは使う人のもの)。
   */
  const fitZoomToPageWidth = useCallback(() => {
    const scroller = editorCanvasRef.current;
    if (!scroller) return;
    const style = window.getComputedStyle(scroller);
    const available = scroller.clientWidth - Number.parseFloat(style.paddingLeft || "0")
      - Number.parseFloat(style.paddingRight || "0");
    const metrics = getPageMetrics(ensurePageLayout(documentRef.current).pageLayout!);
    const pageWidth = displayCanvasSize(createPageArrangement({
      mode: pageArrangementRef.current,
      pageWidth: metrics.page.widthMm * MM_TO_PX,
      pageHeight: metrics.page.heightPx,
      pageGap: PAGE_GAP_PX,
    }), 2).width;
    if (available <= 0 || pageWidth <= 0) return;
    const fitted = Math.floor((available / pageWidth) * 100);
    if (fitted < editorStore.getState().zoom) applyZoom(Math.max(25, fitted));
  }, [applyZoom, editorStore]);

  // A newly narrowed pane should keep the entire page visible. Only lower the
  // zoom here; manual zoom changes and splitter dragging remain under user control.
  useEffect(() => {
    if (!editorCanvasElement || workspaceLayout.groups.length < 2 || isWhiteboardDocument || cameraByFileIdRef.current.has(activeFileId)) return;
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(fitZoomToPageWidth);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeFileId, editorCanvasElement, fitZoomToPageWidth, isWhiteboardDocument, workspaceLayout.groups.length]);

  /** 表示 > ページの並び。2 ページ並びにしたら、2 ページが横に収まる倍率まで下げる。 */
  const changePageArrangement = useCallback((next: PageArrangementPreference) => {
    setPageArrangementPreference(next);
    if (next !== "spread" || isWhiteboardDocument) return;
    pageArrangementRef.current = next;
    window.requestAnimationFrame(fitZoomToPageWidth);
  }, [fitZoomToPageWidth, isWhiteboardDocument, setPageArrangementPreference]);

  /**
   * パンは常に「差分」で受ける。中ボタンドラッグは 1 フレームに何度も動くので、
   * 絶対値で受けると render 時の古いパンに毎回足し込んで最後の 1 回だけが残り、
   * 速いドラッグが置いていかれる。
   */
  const panWhiteboardBy = useCallback((dx: number, dy: number) => {
    if (dx === 0 && dy === 0) {
      return;
    }

    const store = editorStore.getState();
    stepBoard(whiteboardViewportRef.current);
    store.setWhiteboardPan((currentPan) => {
      const next = panCamera({ zoom: store.zoom, ...currentPan }, dx, dy);
      return { panX: next.panX, panY: next.panY };
    });
  }, [editorStore]);

  useEffect(() => {
    const scroller = editorCanvasElement;
    if (!scroller) {
      return;
    }

    /**
     * ホイールの唯一の受け口。React の `onWheel` には載せられない — React は `wheel` を
     * ルートコンテナへ **passive** で張るので `preventDefault()` が効かず、そもそもこの
     * capture リスナの `stopPropagation()` で bubble 段階まで届かない。
     */
    const handleNativeWheel = (event: WheelEvent) => {
      if (isWhiteboardDocument) {
        const viewport = whiteboardViewportRef.current;
        const target = event.target;
        // ビューポートの外 (AIタスクDock・コメントパネル) のホイールは自前で処理しない。
        if (!viewport || !(target instanceof Node) || !viewport.contains(target)) {
          return;
        }

        const rect = viewport.getBoundingClientRect();
        const scale = {
          lineHeightPx: WHEEL_LINE_HEIGHT_PX,
          pageWidthPx: rect.width,
          pageHeightPx: rect.height,
        };
        const intent = resolveWheelIntent(event, scale);

        if (intent.kind === "pan") {
          // 盤面の中にスクロールできるもの (数式のTeX入力欄など) があればそちらに譲る。
          // capture で全部止めると、それらが二度とスクロールできなくなる。
          // 見る軸は **intent の軸** (パン量の符号を戻したもの)。生の delta で見ると
          // shift 単独 (縦 delta を横パンへ振り替える) のとき、横だけスクロールできる
          // 要素に届かない。
          if (canScrollWithin(target, viewport, -intent.dx, -intent.dy)) {
            return;
          }
        }

        event.preventDefault();
        event.stopPropagation();

        if (intent.kind === "zoom") {
          applyZoom(
            (current) => current * intent.factor,
            { clientX: event.clientX, clientY: event.clientY },
          );
          return;
        }

        panWhiteboardBy(intent.dx, intent.dy);
        return;
      }

      if (!event.ctrlKey && !event.metaKey) {
        return;
      }

      const intent = resolveWheelIntent(event, {
        lineHeightPx: WHEEL_LINE_HEIGHT_PX,
        pageWidthPx: scroller.clientWidth,
        pageHeightPx: scroller.clientHeight,
      });
      if (intent.kind !== "zoom") {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      applyZoom(
        (current) => current * intent.factor,
        { clientX: event.clientX, clientY: event.clientY },
      );
    };

    scroller.addEventListener("wheel", handleNativeWheel, { capture: true, passive: false });
    return () => scroller.removeEventListener("wheel", handleNativeWheel, { capture: true });
  }, [applyZoom, editorCanvasElement, isWhiteboardDocument, panWhiteboardBy]);

  useEffect(() => {
    if (workspaceReady) {
      window.dispatchEvent(new Event(APP_READY_EVENT));
    }
  }, [workspaceReady]);

  useLayoutEffect(() => {
    if (!documentSession) return;
    const apply = (received?: boolean) => {
      const next = documentSession.project();
      // An existing layer receives strokes independently of its placement and the body.
      const current = documentRef.current;
      if (areWholeDocumentsEquivalent(current, next)) return;
      nextSheets.left(current, next);
      documentRef.current = next;
      lastSavedDocumentRef.current = next;
      lastSyncedDocumentRef.current = next;
      documentObservedRevisionRef.current = 1;
      documentDirtyRevisionRef.current += 1;
      if (received) followingChangesRef.current += 1;
      lastSavedDirtyRevisionRef.current = documentDirtyRevisionRef.current;
      announceReceived(current, next);
      setDocument(next);
      setDocumentStateStamp(documentDirtyRevisionRef.current);
    };
    apply();
    return documentSession.subscribe(() => apply(true));
  }, [documentSession, nextSheets]);

  useLayoutEffect(() => documentSession?.subscribeUpdateFailure?.((operation) => {
    setSaveState("warning");
    setStatusMessage(operation === "undo" ? tEditor("status.undoFailed")
      : operation === "redo" ? tEditor("status.redoFailed") : tEditor("status.receiveFailed"));
  }), [documentSession, setSaveState, setStatusMessage]);

  // 編集面が書いた内容を、教材がそのまま採ったとは限らない書き込みを数える (MISS R26)。断った書き込みと、
  // 共有セッションへ渡した書き込み (何が教材に入るかはセッションが決める) で進める。書いた編集面は自分の
  // `onChange` の中でこれが進んだのを見て、次の描画で自分の表示を教材と突き合わせる。
  const [documentWriteReport] = useState(() => new DocumentWriteReport());
  // どの版が画面に出ているかも知らせる。編集面の layout effect が読むので、それより先に走る effect で書く。
  useInsertionEffect(() => documentWriteReport.markDrawn(documentStateStamp), [documentStateStamp, documentWriteReport]);
  const commitDocumentChange = useCallback((change: DocumentChange, options?: DocumentChangeOptions) => measurePerformance("EditorShell.commitDocumentChange", function commit(): boolean {
    const session = documentSessionRef.current;
    // AI 側の状態は ref から読む (上の `aiLockedTargetsRef` のコメント参照)。差し替え中は
    // state のミラーではなく、入口が入力を断り始めると同時に立つ `documentReplacementGate.lockReason()` を直接見る。
    const documentReplacementInProgress = documentReplacementGate.lockReason();
    if (!sessionWritableRef.current && !documentReplacementInProgress) {
      documentWriteReport.markUnsettled();
      return false;
    }
    const aiLockedTargets = aiLockedTargetsForOrigin(aiLockedTargetsRef.current, options?.origin ?? "human-edit");
    if (documentReplacementInProgress) {
      if (options?.settled && !embeddedHostRef.current?.notebook) {
        // 手書きの 1 本は断らずに預かり、差し替えが終わったら同じ教材へ入れる (MISS.md R41)。iPad のノートでは断る。
        // 入らなかった線は iPad のアプリが控えに持っていて、次の画面へ戻す (`ink-journal.ts`)。
        const { docId } = documentRef.current;
        documentReplacementGate.keepUntilAccepting(() => {
          if (documentRef.current.docId === docId && sessionWritableRef.current) commit();
          else documentReplacementGate.noteRefusedInput();
        });
        return true;
      }
      documentWriteReport.markUnsettled();
      // The refused input is not kept anywhere: say so, so it can be entered again (MISS.md R35). The gate
      // says it again once the replacement is done, as the editor that showed the notice may be gone (R36).
      if ((options?.origin ?? "human-edit") === "human-edit") documentReplacementGate.noteRefusedInput();
      setStatusMessage(replacementInputRefusedMessage(documentReplacementInProgress));
      return false;
    }
    const current = documentRef.current;
    // 編集面が見ている教材を変える。白紙のうち、何か載ったものだけが教材に入る (`NextSheets`)。
    const from = typeof change === "function" && !options?.stored ? nextSheets.shown(current) : current;
    const proposed = typeof change === "function" ? change(from) : change;
    // 本文を空のままにはしない。ブロック削除・切り取り・AI 適用のどれで空になっても、
    // ここで空段落が 1 つ残るので「消したら二度と入力できない」状態にはならない。
    let next = ensureEditableBody(repairDuplicateTopLevelIds(
      proposed,
      DOCUMENT_BLOCK_OPERATION_PORTS,
    )).document;

    if (!options?.settled || next !== proposed) next = settleNotebookEdit(next, from);
    const taken = nextSheets.take(next, from, {
      pages: options?.pages, derived: options?.stored || options?.coalesce || (options?.origin ?? "human-edit") !== "human-edit",
    });
    if (taken.note !== next) next = ensureEditableBody(taken.note).document;
    if (next === current) {
      // The reducer took nothing from the surface (its target is gone, or nothing changed).
      documentWriteReport.markUnsettled();
      taken.done(current);
      pendingTextHistorySelectionRef.current = undefined;
      return false;
    }

    // A paper chosen from either Page setup or the notebook menu is already part of
    // the document when exported, even before autosave. Keep the previous version on undo.
    if (next.version !== "2.2" && next.pageLayout?.background !== current.pageLayout?.background) {
      next = { ...next, version: requiredSigmaDocVersion(next) };
    }

    // The single mutation choke point, and therefore the backstop for every
    // surface the ProseMirror edit guard cannot see (overlay drags, block moves
    // and deletions, table/graph edits): refuse exactly the changes that would
    // alter what AI is holding, and let everything else through.
    const touchedAiTargets = findAiLockedTargetsTouched(current, next, aiLockedTargets);
    if (hasAiLockedTargetsTouched(touchedAiTargets)) {
      documentWriteReport.markUnsettled();
      setStatusMessage(describeAiLockedTargets(aiLockedTargets, touchedAiTargets));
      return false;
    }

    // `coalesce` folds derived overlay geometry into the preceding user edit.
    // This keeps automatic re-anchors and text auto-size corrections in the
    // same undo step as the deletion or text edit that caused them.
    const followPictures = options?.coalesce ? followGraph3DPictures(current, next) : null;
    if (session) {
      const written = writeToSession(session, current, next, {
        derived: followPictures !== null, coalesce: options?.coalesce,
        ...(isOverlayDragHistoryGroup(options?.historyGroup) ? { historyGroup: options.historyGroup } : {}), pages: taken.pages(),
        report: documentWriteReport,
        // What follows from an edit by itself (`coalesce`) is nothing that the user entered.
        announce: options?.coalesce ? undefined : (message) => {
          setSaveState("warning");
          setStatusMessage(message);
        },
      });
      if (!written) {
        pendingTextHistorySelectionRef.current = undefined;
        return false;
      }
      next = written;
    }
    if (!session && !options?.coalesce) {
      const pendingTextSelection = pendingTextHistorySelectionRef.current;
      documentHistory.record({
        document: current,
        selection: {
          selectedId: selectedIdRef.current,
          textSelection: pendingTextSelection === undefined
            ? textSelectionBookmarkRef.current
            : pendingTextSelection,
        },
        metadata: { origin: "user" },
      }, options?.historyGroup ? { coalescingKey: options.historyGroup } : undefined);
    }
    if (!session && followPictures) documentHistory.amend(followPictures);
    // 文字の箱だけを置いた白紙から、何も打たずに離れたとき。何も変わっていないので、取り消しの一手にもしない。
    if (!session && options?.coalesce) documentHistory.forget(next);
    pendingTextHistorySelectionRef.current = undefined;
    const initialDraft = untouchedNewDocumentsRef.current.get(activeFileIdRef.current);
    if (initialDraft && !isUntouchedNewDocument(initialDraft, next)) {
      untouchedNewDocumentsRef.current.delete(activeFileIdRef.current);
    }
    documentRef.current = next;
    taken.done(next);
    noteLocalEdit(nextSheets.shown(next).content);
    documentDirtyRevisionRef.current += 1;
    if (options?.coalesce) followingChangesRef.current += 1;
    const nextDocumentStateStamp = documentDirtyRevisionRef.current;
    documentWriteReport.markWritten(nextDocumentStateStamp);
    // A list, box or problem can survive the deletion of the actual figure
    // target inside it. Do not index the body for text-only materials.
    const hasBlockAnchors = current.content !== next.content && next.pageLayout?.overlay?.overlaySnapshot?.shapes.some(
      (shape) => shape.anchor?.type === "block",
    );
    const deletedIds = hasBlockAnchors && current.docId === next.docId
      ? diffDeletedContentIds(current, next, collectBlocksById)
      : [];
    const deletion = deletedIds.length > 0
      ? { docId: next.docId, revision: ++deletionSeqRef.current, deletedIds }
      : null;
    const publish = () => {
      setDocument(next);
      setDocumentStateStamp(nextDocumentStateStamp);
      // The anchor repair must observe the same committed body as the deletion,
      // never an urgent notice while the text change is still deferred.
      if (deletion) setPendingDeletion(deletion);
    };
    // Shared views also project remote changes into the focused editor. A deferred
    // local render can otherwise land after another keystroke and replace its
    // newer ProseMirror content with the older projection.
    if (options?.deferRender && !session) {
      startTransition(publish);
    } else {
      publish();
    }
    return true;
  }), [aiLockedTargetsForOrigin, describeAiLockedTargets, documentHistory, documentReplacementGate, documentWriteReport, findAiLockedTargetsTouched, hasAiLockedTargetsTouched, nextSheets, replacementInputRefusedMessage, setSaveState, setStatusMessage]);

  const hostMaterials = embeddedHost?.materials;
  const materialLibrary = useMaterialLibraryController({
    getRepository: useMemo(() => hostMaterials && (() => hostMaterials), [hostMaterials]),
    documentRef,
    selectedIdRef,
    overlaySelectionRef,
    materialBlockSelectionRef,
    commitDocumentChange,
    setSelectedId,
    setSelectedInlineMath,
    setStatusMessage,
    blockMutationPorts: DOCUMENT_BLOCK_OPERATION_PORTS,
    tEditor,
    tWorkspace,
  });
  const {
    materialLibraryOpen,
    setMaterialLibraryOpen,
    materials,
    setMaterialSearch,
    materialEditingOpenRef,
    materialAddDialogOpen,
    setMaterialActionMenu,
    captureMaterialBlockSelectionFromDom,
    openMaterialAddDialog,
    insertContentAt,
    insertMaterialAt,
  } = materialLibrary;

  const openReferencedMaterial = useCallback((name: string) => {
    setMaterialSearch(name);
    setMaterialLibraryOpen(true);
  }, [setMaterialSearch, setMaterialLibraryOpen]);
  const { referenceFailure, dismissReferenceFailure } = useDocumentReferences({
    canvas: editorCanvasElement, documents: documentMetadatas, activeFileId, materials,
    openDocument: openSourceReferenceDocument, openMaterial: openReferencedMaterial, refreshDocuments: refreshDocumentMetadatas,
  });

  useLayoutEffect(() => { materialMenuCloseRef.current = () => setMaterialActionMenu(null); }, [setMaterialActionMenu]);
  const restoreDocumentVersion = async (version: VersionHistorySelection): Promise<DocumentVersionRestoreResult> => {
    if (figureWarning) return { ok: false, error: figureWarning };
    if (version.shared) {
      // 共有教材の版は共有サーバーが戻す。戻した教材は新しい世代のセッションで届き、編集面はそれを読み直す。
      const history = documentSessionRef.current?.versionHistory;
      if (!history?.canRestore()) return { ok: false, error: t("versionHistory.sharedRestoreNotAllowed") };
      try {
        await history.restore(version.versionId);
      } catch {
        return { ok: false, error: t("versionHistory.restoreFailed") };
      }
      setStatusMessage(t("versionHistory.sharedRestored"));
      return { ok: true };
    }
    if (documentSessionRef.current) return { ok: false, error: t("versionHistory.restoreFailed") };
    const fileId = activeFileIdRef.current;
    const observedRevision = documentObservedRevisionRef.current;
    const dirtyRevision = documentDirtyRevisionRef.current;
    const documentAtStart = documentRef.current;
    if (observedRevision === null) {
      const result = { ok: false as const, error: t("versionHistory.restoreFailed") };
      setStatusMessage(result.error);
      return result;
    }
    const result = await runDocumentVersionRestore({
      captureBackup: () => captureDocumentVersion(createObservedDocumentWrite({
        fileId,
        document: documentRef.current,
        observedRevision,
      })),
      isContextCurrent: () => isDocumentVersionRestoreContextCurrent(
        { fileId, observedRevision, dirtyRevision, document: documentAtStart },
        {
          fileId: activeFileIdRef.current,
          observedRevision: documentObservedRevisionRef.current ?? -1,
          dirtyRevision: documentDirtyRevisionRef.current,
          document: documentRef.current,
        },
      ),
      applyVersion: () => commitDocumentChange(structuredClone(version.document), { origin: "history-restore" }),
      saveRestoredDocument: saveCurrentDocumentRecord,
      applyRejectedError: t("versionHistory.restoreApplyRejected"),
      saveAppliedError: t("versionHistory.restoreAppliedSaveFailed"),
      fallbackError: t("versionHistory.restoreFailed"),
    });
    setStatusMessage(result.ok ? t("versionHistory.restored") : result.error);
    return result;
  };

  const aiConnection = useAiConnection();
  const claudeConnection = useClaudeConnection();
  const geminiConnection = useGeminiConnection();
  const maybeTriggerCommentAiRunRef = useRef<(threadId: string, body: InlineNode[], anchor: SigmaCommentAnchor) => void>(() => {});
  const {
    addPendingCommentThread,
    replyToCommentThread,
    updateCommentResolved,
    editCommentThread,
    editCommentMessage,
    appendReplyMessage,
    toggleCommentReaction,
    deleteCommentThread,
    deleteCommentMessage,
  } = useCommentActions({
    documentRef,
    commentAuthor,
    pendingCommentAnchor,
    pendingCommentDraft,
    commentReplyDrafts,
    commitDocumentChange,
    setPendingCommentAnchor,
    setPendingCommentDraft,
    setActiveCommentThreadId,
    setCommentsPanelOpen,
    setCommentReplyDraft,
    setStatusMessage,
    onCommentSubmittedRef: maybeTriggerCommentAiRunRef,
    mutationPorts: COMMENT_MUTATION_PORTS,
    defaultCommentColor: DEFAULT_COMMENT_COLOR,
    tEditor,
  });
  useCommentAiRun({
    documentRef,
    activeFileIdRef,
    connectedProviders: {
      chatgpt: aiConnection.state.kind === "loggedIn",
      claude: claudeConnection.state.kind === "loggedIn",
      antigravity: geminiConnection.state.kind === "loggedIn",
    },
    appendReplyMessage,
    editCommentMessage,
    refreshMcpEditProposals,
    onCommentSubmittedRef: maybeTriggerCommentAiRunRef,
    models: {
      chatgpt: DEFAULT_AI_EDIT_MODEL,
      claude: DEFAULT_CLAUDE_AI_EDIT_MODEL,
      antigravity: DEFAULT_GEMINI_AI_EDIT_MODEL,
    },
    reasoningEffort: DEFAULT_AI_EDIT_REASONING_EFFORT,
    runAiEdit: runAiEditViaDesktopRuntime,
    tEditor,
    tAi,
  });

  const restoreDocumentHistory = useCallback((direction: "undo" | "redo") => {
    if (!sessionWritableRef.current) {
      const replacing = documentReplacementGate.lockReason();
      if (replacing) setStatusMessage(replacementInProgressMessage(replacing));
      return;
    }
    const session = documentSessionRef.current;
    if (session) {
      // 共有セッションの巻き戻しは結果を先に覗けない。人が見えないもの (「適用後だけ」で隠した変更前) を
      // 変えうる間は、通常の巻き戻しと同じ判定で断る (結果が分からない = 隠したものに触れうる)。
      const aiLockedTargets = aiLockedTargetsForOrigin(aiLockedTargetsRef.current, "human-edit");
      const touchedHidden = findAiLockedTargetsTouched(documentRef.current, undefined, aiLockedTargets);
      if (hasAiLockedTargetsTouched(touchedHidden)) {
        setStatusMessage(describeAiLockedTargets(aiLockedTargets, touchedHidden));
        return;
      }
      window.dispatchEvent(new CustomEvent(FLUSH_OVERLAY_CHANGES_EVENT));
      const next = session.restore(direction);
      if (next) {
        documentRef.current = next;
        documentDirtyRevisionRef.current += 1;
        setDocument(next);
        setDocumentStateStamp(documentDirtyRevisionRef.current);
      }
      return;
    }
    // AI 側の状態は ref から読む (`aiLockedTargetsRef` の宣言のコメント参照)。差し替え中は
    // state のミラーではなく、入口が入力を断り始めると同時に立つ `documentReplacementGate.lockReason()` を直接見る。
    //
    // **`commitDocumentChange` と対称にしておく。** 文書を書き換える choke point は 2 つ
    // (通常の編集と履歴の巻き戻し) で、AI が握っている対象を守る条件は同じでなければならない。
    // 片方だけ state のミラーを読むと、書き込みが始まった直後の 1 手 —— つまり**いちばん
    // 危ない瞬間の ⌘Z** —— だけがすり抜ける。state はレンダー 1 回ぶん遅れて届く。
    const documentReplacementInProgress = documentReplacementGate.lockReason();
    const aiLockedTargets = aiLockedTargetsForOrigin(aiLockedTargetsRef.current, "human-edit");
    if (documentReplacementInProgress) {
      setStatusMessage(sessionWritableRef.current
        ? replacementInProgressMessage(documentReplacementInProgress)
        : t("collaboration.readOnlyDocument"));
      return;
    }
    // Overlay edits reach the document on a short debounce. Undo pressed inside that window would
    // otherwise skip straight past the edit the user just made and swallow the previous one, so the
    // pending overlay change is committed first and becomes the step this undo takes back.
    window.dispatchEvent(new CustomEvent(FLUSH_OVERLAY_CHANGES_EVENT));
    // A restore swaps the whole document, so peek before either stack moves and
    // refuse only when the entry would alter what AI is holding. Undoing edits
    // elsewhere stays available during a run.
    const candidate = documentHistory.peek(direction);
    if (candidate) {
      const touchedAiTargets = findAiLockedTargetsTouched(
        documentRef.current,
        candidate.document,
        aiLockedTargets,
      );
      if (hasAiLockedTargetsTouched(touchedAiTargets)) {
        setStatusMessage(describeAiLockedTargets(aiLockedTargets, touchedAiTargets));
        return;
      }
    }
    const before = documentRef.current;
    const current = { selectedId: selectedIdRef.current, textSelection: textSelectionBookmarkRef.current };
    const entry = direction === "undo"
      ? documentHistory.undo({ document: before, selection: current })
      : documentHistory.redo({ document: before, selection: current });

    if (!entry) {
      setStatusMessage(direction === "undo" ? tEditor("status.nothingToUndo") : tEditor("status.nothingToRedo"));
      return;
    }

    // 見えているかは、描き直す前の紙面で測る。
    const { caret, selection } = resolveHistoryCaret({
      before,
      restored: entry.document,
      recorded: entry.selection,
      current,
      typing: isTextEntryTarget(window.document.activeElement),
      isCaretShown,
      isAnyBlockShown: (blockIds) => !!editorCanvasRef.current && isAnyBlockShown(editorCanvasRef.current, blockIds),
    });
    documentRef.current = entry.document;
    noteRestoredBody(nextSheets.shown(entry.document).content);
    documentDirtyRevisionRef.current += 1;
    const nextDocumentStateStamp = documentDirtyRevisionRef.current;
    selectedIdRef.current = selection.selectedId;
    textSelectionBookmarkRef.current = selection.textSelection;
    pendingTextHistorySelectionRef.current = undefined;
    setDocument(entry.document);
    setDocumentStateStamp(nextDocumentStateStamp);
    setSelectedId(selection.selectedId);
    setSelectedInlineMath(null);
    setCommentAnchorCandidate(null);
    setPendingCommentAnchor(null);
    setActiveCommentThreadId(null);
    setHistoryRevision((current) => current + 1);
    if (caret) {
      // 予約にする。同期で配ると `setDocument` が反映される前の ProseMirror doc に当たり、
      // 巻き戻し後の長さで clamp された選択がそのまま保存される。
      requestCaret(caret);
    }

    // AI適用エントリ: document の巻き戻し/やり直しに合わせて提案ストアの status も遷移させる
    // (undo: approved→reverted / redo: reverted→approved)。document 自体は上の通常undoと同じく
    // ローカル状態の差し替え + 既存の自動保存で永続化されるため、ここではstatus整合だけを取る。
    // ベストエフォート: IPCが失敗しても document の undo/redo 自体は成立させたままにする。
    const appliedProposalIds = entry.metadata?.correlationIds
      ? [...entry.metadata.correlationIds]
      : [];
    if (appliedProposalIds.length > 0) {
      const storage = getDesktopBridge()?.storage;
      const sync = direction === "undo"
        ? storage?.markMcpEditProposalsReverted
        : storage?.markMcpEditProposalsReapplied;
      if (sync) {
        sync(appliedProposalIds)
          .then(() => refreshMcpEditProposals())
          .catch((error) => {
            console.warn(tEditor("status.aiUndoStoreFailed"), error);
          });
      }
      setStatusMessage(direction === "undo" ? tEditor("status.aiUndone") : tEditor("status.aiRedone"));
      return;
    }
    setStatusMessage(direction === "undo" ? tEditor("status.undone") : tEditor("status.redone"));
  }, [aiLockedTargetsForOrigin, describeAiLockedTargets, documentHistory, documentReplacementGate, findAiLockedTargetsTouched, hasAiLockedTargetsTouched, nextSheets, refreshMcpEditProposals, replacementInProgressMessage, setActiveCommentThreadId, setCommentAnchorCandidate, setPendingCommentAnchor, setSelectedId, setSelectedInlineMath, setStatusMessage, t]);

  const undoDocumentChange = useCallback(() => {
    restoreDocumentHistory("undo");
  }, [restoreDocumentHistory]);

  const redoDocumentChange = useCallback(() => {
    restoreDocumentHistory("redo");
  }, [restoreDocumentHistory]);

  /** ノートの矢印に、次の取り消し・やり直しで何が変わるかを教える。 */
  const nextHistoryStep = useCallback((direction: Direction, shown: SigmaDocument): Step | undefined => {
    const session = documentSessionRef.current;
    if (session) {
      const ink = session.nextInk?.(direction);
      return ink && stepOfInk(ink, direction);
    }
    const entry = documentHistory.peek(direction);
    if (!entry || entry.metadata?.correlationIds?.length) return undefined;
    // 見えたままの白紙が、増えたり消えたりしたようには数えない。
    const other = nextSheets.shown(entry.document);
    return direction === "undo" ? stepBetween(other, shown) : stepBetween(shown, other);
  }, [documentHistory, nextSheets]);
  /** 次の取り消しで戻るものが変わるたびに、別の数になる。続きとして書かれたものは同じ一手なので、変わらない。 */
  const undoStep = useCallback(() => documentDirtyRevisionRef.current - followingChangesRef.current, []);

  useEffect(() => {
    // A deferred document render can lag behind documentRef. Only let state write
    // back after its paired revision has caught up to the latest committed change.
    syncDocumentRefWhenStateIsCurrent(
      documentRef,
      document,
      documentStateStamp,
      documentDirtyRevisionRef.current,
    );
    selectedIdRef.current = selectedId;
    activeFileIdRef.current = activeFileId;
    openFileIdsRef.current = openFileIds;
    workspaceReadyRef.current = workspaceReady;
  }, [activeFileId, document, documentStateStamp, openFileIds, selectedId, workspaceLayout, workspaceReady]);

  const acceptEmbeddedDocument = useCallback((nextDocument: SigmaDocument) => {
    resetEditorDocument(nextDocument, undefined, null);
    setOpenFileIds([nextDocument.docId]);
    setActiveFileId(nextDocument.docId);
    setStatusMessage(tEditor("status.hostUpdated"));
  }, [resetEditorDocument, setStatusMessage]);
  useEmbeddedDocumentSync({ embeddedHost, document, initialDocument, currentDocument: getCurrentSessionDocument, acceptDocument: acceptEmbeddedDocument });

  const installWorkspaceLayout = setWorkspaceLayout;
  const activateWorkspaceDocument = useCallback((nextDocument: SigmaDocument, fileId: string, fileIds: string[], revision: number) => {
    resetEditorDocument(nextDocument, undefined, revision);
    setOpenFileIds(fileIds);
    setActiveFileId(fileId);
  }, [resetEditorDocument]);
  // 開けなかった案内は、起動の処理が関門を通したときにだけ画面の失敗状態にする。
  const enterStartupOpenFailure = useCallback((failure: DocumentOpenFailure, fileIds: string[]) => {
    applyDocumentOpenFailure(failure);
    return enterDocumentOpenFailureState(failure, fileIds);
  }, [applyDocumentOpenFailure, enterDocumentOpenFailureState]);
  // 読み込みや取り込みで除いた所があると、起動の処理が終わる前に警告が出る。その文を「準備完了」で消さない。
  const setStartupStatus = useCallback((message: string) => {
    if (editorStore.getState().saveState !== "warning") setStatusMessage(message);
  }, [editorStore, setStatusMessage]);
  const openStartupScreen = useCallback(() => openStartupScreenGate({ activateDocument: activateWorkspaceDocument, installLayout: installWorkspaceLayout, enterDocumentOpenFailureState: enterStartupOpenFailure, saveWorkspaceState, setSaveState, setStatusMessage: setStartupStatus }, getScreenChanges), [activateWorkspaceDocument, installWorkspaceLayout, enterStartupOpenFailure, saveWorkspaceState, setSaveState, setStartupStatus, getScreenChanges]);
  const recordShownWorkspace = useCallback(() => persistWorkspaceState(workspacePersistenceState(getWorkspaceLayout())), [getWorkspaceLayout]);
  useWorkspaceInitialization({ isEmbedded, workspaceReloadNonce, loadWorkspaceDocument, takeRecordedDocumentOpenFailure, openStartupScreen, recordShownWorkspace, refreshDocumentMetadatas, setLedgerFailure, setWorkspaceReady });

  useEffect(() => {
    if (!isDesktopApp || !workspaceReady) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      void refreshMcpEditProposals();
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, [activeFileId, isDesktopApp, refreshMcpEditProposals, workspaceReady]);

  useEffect(() => {
    const selectInlineMath = (event: Event) => {
      if (!ownsWorkspaceInput()) return;
      // The editor on the paper owns its formula. Do not retain it as a body selection after the box closes.
      if (writing && appShellRef.current?.querySelector(".notebook-shape-editor")) return;
      if (!(event instanceof CustomEvent)) {
        return;
      }

      const detail = event.detail as Partial<SelectedInlineMath> | null;
      if (!detail || typeof detail.id !== "string" || typeof detail.tex !== "string" || typeof detail.updateTex !== "function") {
        return;
      }

      const id = detail.id;
      const updateTex = detail.updateTex;
      const setCursor = typeof detail.setCursor === "function" ? detail.setCursor : undefined;
      const cursor = typeof detail.cursor === "number" ? detail.cursor : detail.tex.length;
      const blockId =
        typeof detail.blockId === "string"
          ? detail.blockId
          : getInlineMathBlockIdFromDom(id);

      setSelectedInlineMath({
        id,
        tex: detail.tex,
        getCanonicalTex: typeof detail.getCanonicalTex === "function" ? detail.getCanonicalTex : undefined,
        cursor,
        blockId,
        setCursor: setCursor
          ? (nextCursor) => {
              setCursor(nextCursor);
              setSelectedInlineMath((current) => (current?.id === id ? { ...current, cursor: nextCursor } : current));
            }
          : undefined,
        updateTex: (tex, nextCursor) => {
          updateTex(tex, nextCursor);
          if (typeof nextCursor === "number") {
            setCursor?.(nextCursor);
          }
          setSelectedInlineMath((current) => (
            current?.id === id
              ? { ...current, tex, cursor: typeof nextCursor === "number" ? nextCursor : current.cursor }
              : current
          ));
        },
      });
      if (blockId) {
        selectedIdRef.current = blockId;
        setSelectedId(blockId);
      }
    };

    window.addEventListener(SELECT_INLINE_MATH_EVENT, selectInlineMath);
    return () => window.removeEventListener(SELECT_INLINE_MATH_EVENT, selectInlineMath);
  }, [ownsWorkspaceInput, setSelectedId, setSelectedInlineMath, writing]);

  const tikzEditor = useTikzEditor({
    ownsInput: ownsWorkspaceInput, document, fileId: activeFileId, writable: sessionWritable, commit: commitDocumentChange,
    getPasteAnchor: () => selectedIdRef.current,
    insertDocument: (imported, afterBlockId) => {
      return commitDocumentChange((current) => {
        const next = insertTopLevelDocumentBlocks(current, afterBlockId, imported.content, DOCUMENT_BLOCK_OPERATION_PORTS);
        const incoming = imported.pageLayout!.overlay!.overlaySnapshot!;
        const layout = ensurePageLayout(next).pageLayout!;
        const existing = layout.overlay?.overlaySnapshot;
        return { ...next, pageLayout: { ...layout, overlay: { ...layout.overlay!, overlaySnapshot: {
          ...existing, version: 1,
          shapes: [...(existing?.shapes ?? []), ...incoming.shapes],
          assets: { ...existing?.assets, ...incoming.assets },
        } } } };
      });
    },
    insert: (payload) => {
      overlayActionRequestIdRef.current += 1;
      setOverlayActionRequest({ id: overlayActionRequestIdRef.current, type: "pasteShapes", payload });
    },
  });

  // ホワイトボードの見えている範囲の中央 (カメラを引いた座標)。ポケットのクリック挿入と、
  // ホワイトボードへの本文のコピーの貼り付けで、文章の図形を置く場所に使う。
  const getWhiteboardViewportCenter = useCallback(() => {
    const viewport = editorCanvasRef.current?.querySelector<HTMLElement>(".whiteboard-page-canvas");
    if (!viewport) {
      return null;
    }
    const { zoom: currentZoom, whiteboardPan: pan } = editorStore.getState();
    const scale = Math.max(0.01, currentZoom / 100);
    return { x: (viewport.clientWidth / 2 - pan.panX) / scale, y: (viewport.clientHeight / 2 - pan.panY) / scale };
  }, [editorStore]);

  const copyDocumentBlock = useCallback((block: SigmaBlock, data?: DataTransfer) =>
    copyDocumentBlockToClipboard(documentRef.current, block, data, documentSessionRef.current), []);

  useEffect(() => registerEditorClipboardEvents({
    ownsInput: ownsWorkspaceInput,
    pasteTikz: tikzEditor.pasteTikz,
    overlayEditing,
    selectedInlineMath,
    getSelectedBlock: () => selectedIdRef.current
      ? documentRef.current.content.find((block) => block.id === selectedIdRef.current) ?? null
      : null,
    getDocumentId: () => documentRef.current.docId,
    copyDocumentBlock,
    isMaterialEditing: () => materialEditingOpenRef.current,
    insertBlocks: (paste) => {
      commitDocumentChange((current) => paste.kind === "documentBlocks"
        ? insertDocumentBlocksPaste(current, selectedIdRef.current, paste)
        : insertTopLevelTextFlowBlocks(current, selectedIdRef.current, paste.blocks));
      const nextSelectedId = paste.blocks[paste.blocks.length - 1]?.id ?? null;
      selectedIdRef.current = nextSelectedId;
      setSelectedId(nextSelectedId);
      setSelectedInlineMath(null);
    },
    pasteShapes: (payload, options) => {
      overlayActionRequestIdRef.current += 1;
      setOverlayActionRequest({
        id: overlayActionRequestIdRef.current,
        type: "pasteShapes",
        payload,
        centerAt: options?.centerAt,
        unbounded: options?.unbounded,
        pointerClient: options?.pointerClient,
      });
    },
    getPointerPastePoint: getPointerPasteClientPoint,
    bodyless: isWhiteboardDocument,
    getBodylessPasteCenter: getWhiteboardViewportCenter,
    // iPad のノートのページでは、貼った文章も文字の箱にする (本文の文章の中へ貼るときと、枠になる URL を除く)。
    getTextBoxPastePoint: (target, data) => embeddedHostRef.current?.notebook && !isWhiteboardDocument && !framePasted(target, data)
      ? textBoxPastePoint(editorCanvasRef.current, target) : null,
    setCanPasteProblem: setProblemPasteAvailable,
    setStatusMessage,
    translate: tEditor,
  }), [ownsWorkspaceInput, tikzEditor.pasteTikz, copyDocumentBlock, materialEditingOpenRef, commitDocumentChange, overlayEditing, selectedInlineMath, setSelectedId, setSelectedInlineMath, setStatusMessage, isWhiteboardDocument, getWhiteboardViewportCenter]);

  // 画面のアウトラインは表示言語で引く (`t` を省略すると `collectOutline` の既定 =
  // 日本語になる。既定が日本語なのは AI / MCP の呼び出しを固定するため)。
  const outlineItems = useMemo(
    () => buildOutlineNavigation(document, {
      t: tE,
      headingNumbers: getHeadingNumberMap(document.content, document.metadata.headingNumbering),
    }),
    [document, tE],
  );
  // コメント装飾は本文ユニットごとの effect で更新されるので、コメントの無い文書で
  // 毎回新しい空配列を渡すと打鍵のたびにユニット数だけ無駄な更新が走る。
  const commentThreads = document.comments ?? EMPTY_COMMENT_THREADS;
  const updateActivePageFromScroll = useCallback(() => {
    const nextPageNumber = getVisibleEditorPageNumber(editorCanvasRef.current, documentRef.current, zoom);
    if (!nextPageNumber) {
      return;
    }

    setActivePageNumber((current) => current === nextPageNumber ? current : nextPageNumber);
  }, [zoom]);
  const scrollToPage = useCallback((pageNumber: number, behavior?: ScrollBehavior, covered?: number) => {
    if (!scrollEditorCanvasToPage(editorCanvasRef.current, documentRef.current, zoom, pageNumber, behavior, covered)) {
      return;
    }

    setActivePageNumber(pageNumber);
  }, [zoom]);
  const selectOutlineItem = useCallback((blockId: string) => {
    setSelectedInlineMath(null);
    if (blockId !== selectedIdRef.current) {
      setAiEditReference(null);
    }
    selectedIdRef.current = blockId;
    materialBlockSelectionRef.current = blockId;
    setSelectedId(blockId);
    const element = window.document.getElementById(blockId);
    if (element) scrollToShownElement(element);
  }, [setSelectedId, setSelectedInlineMath]);
  const openOutlineDock = useCallback(() => {
    if (outlineItems.length === 0) {
      // 見出しも問題も無い教材では入口 (OutlineDock) 自体が無い。コマンドの押し損ねに理由を返す。
      setStatusMessage(tE("outline.empty"));
      return;
    }
    setOutlineDockRequest((current) => current + 1);
  }, [outlineItems.length, setStatusMessage, tE]);

  useEffect(() => {
    if (!workspaceReady) {
      return;
    }

    const scroller = editorCanvasElement;
    if (!scroller) {
      return;
    }

    let frame = 0;
    const scheduleUpdate = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(updateActivePageFromScroll);
    };

    scheduleUpdate();
    scroller.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate);
    return () => {
      window.cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
    };
  }, [
    activeFileId,
    document.content.length,
    document.pageLayout,
    editorCanvasElement,
    // A page added below the view changes which one is in the middle, without a scroll.
    laidOutPageCount,
    updateActivePageFromScroll,
    workspaceReady,
  ]);

  const selectedBlock = useMemo(() => {
    return selectedId ? findBlock(shownDocument, selectedId) : null;
  }, [shownDocument, selectedId]);
  const aiLockedBodySelection = isAiLockedBlock(aiLockedTargets, selectedId);
  const aiLockedOverlaySelection = isAiLockedShapeSelection(aiLockedTargets, overlaySelection.selectedShapeIds);
  const bodyTextToolbarLockReason = resolveTextToolbarLockReason({
    writable: sessionEditable, awaitingSession: awaitingSharedSession, previewBusy: documentReplacementLock === "aiEdit", aiLocked: aiLockedBodySelection,
  });
  const overlayTextToolbarLockReason = resolveTextToolbarLockReason({
    writable: sessionEditable, awaitingSession: awaitingSharedSession, previewBusy: documentReplacementLock === "aiEdit", aiLocked: aiLockedOverlaySelection,
  });
  const bodyToolbarLockedByAi = bodyTextToolbarLockReason !== null;
  const overlayToolbarLockedByAi = overlayTextToolbarLockReason !== null;
  const textToolbar = resolveTextToolbarTarget({
    selectedBlock,
    documentTextTarget: documentTextFormatTarget,
    hasTextRunSpan: hasMultiEditorTextRunSpan,
    runningRegionEditing: !!runningRegionEditingKind,
    overlayEditing,
    overlaySelection,
    bodyLockReason: bodyTextToolbarLockReason,
    overlayLockReason: overlayTextToolbarLockReason,
  });
  const canFormatSelectedText = textToolbar.canFormatSelectedText;
  const selectedTextStyle =
    selectedBlock?.type === "section"
      ? "h1"
      : selectedBlock?.type === "heading"
      ? `h${selectedBlock.level}`
      : selectedBlock?.type === "paragraph" || selectedBlock?.type === "listItem"
        ? "paragraph"
        : "";
  const canAlignSelectedText =
    selectedBlock?.type === "section" ||
    selectedBlock?.type === "paragraph" ||
    selectedBlock?.type === "heading" ||
    selectedBlock?.type === "listItem";
  const selectedTextAlign = canAlignSelectedText ? selectedBlock.align ?? "left" : "left";
  const activeTextAlignOption = TEXT_ALIGN_OPTIONS.find((option) => option.value === selectedTextAlign) ?? TEXT_ALIGN_OPTIONS[0];
  const customFontOptions = useMemo(
    () => customFonts.map((font) => ({ label: font.displayName, value: font.cssFamily })),
    [customFonts],
  );
  const availableFontFamilyGroups = useMemo(
    () => localFontMenuGroups(filterFontFamilyGroups(""), systemFonts) as ReturnType<typeof filterFontFamilyGroups>,
    [systemFonts],
  );
  // 追加フォントごとの「この書体にする」コマンド。組み込みの書体コマンドと同じ表でキーを引く。
  const addedFontCommands = useMemo(() => createAddedFontCommands(customFonts), [customFonts]);
  const runtimeCommands = useMemo<readonly EditorRuntimeCommandDefinition[]>(
    () => (addedFontCommands.length === 0 ? customCommands : [...customCommands, ...addedFontCommands]),
    [addedFontCommands, customCommands],
  );
  // ショートカット設定のカスタムコマンド作成欄で選べる書体。追加フォントを先頭に、メニューと同じ見出しで並べる。
  const commandFontFamilyOptions = useMemo(() => [
    ...(customFontOptions.length > 0 ? [{ label: t("format.font.customGroup"), options: customFontOptions }] : []),
    ...availableFontFamilyGroups.map((group) => ({ label: t(`format.font.group.${group.id}`), options: group.options })),
  ], [availableFontFamilyGroups, customFontOptions, t]);
  const defaultFontSetting = useMemo(
    () => ({ fontFamily: defaultFontFamily, groups: commandFontFamilyOptions }),
    [commandFontFamilyOptions, defaultFontFamily],
  );
  // コマンドの説明に出る CSS の font-family を、メニューと同じ書体名で読ませる。
  const commandFontLabel = useMemo(() => {
    const labels = new Map<string, string>();
    for (const option of [...customFontOptions, ...availableFontFamilyGroups.flatMap((group) => group.options)]) {
      if (!labels.has(option.value)) labels.set(option.value, option.label);
    }
    return (fontFamily: string) => labels.get(fontFamily);
  }, [availableFontFamilyGroups, customFontOptions]);
  const visibleFontFamilyGroups = useMemo(
    () => filterFontFamilyGroups(fontFamilyQuery, (group) => t(`format.font.group.${group.id}`), availableFontFamilyGroups),
    [fontFamilyQuery, availableFontFamilyGroups, t],
  );
  const visibleCustomFontOptions = useMemo(() => {
    const query = fontFamilyQuery.trim().toLocaleLowerCase("ja");
    if (!query) {
      return customFontOptions;
    }
    return customFontOptions.filter((option) => (
      `${option.label} ${option.value}`.toLocaleLowerCase("ja").includes(query)
    ));
  }, [customFontOptions, fontFamilyQuery]);
  const visibleRecentFontOptions = recentFontFamilies.flatMap(value => {
    const option = [...availableFontFamilyGroups.flatMap(group => group.options), ...customFontOptions].find(option => option.value === value);
    return option && `${option.label} ${option.value}`.toLocaleLowerCase("ja").includes(fontFamilyQuery.trim().toLocaleLowerCase("ja")) ? [option] : [];
  });
  const activeFontFamilyLabel = getFontFamilyLabel(fontFamily, customFontOptions);
  // Empty = the selection mixes fonts, so there is no "current font" to show. Without this the
  // dropdown would render a nameless row marked as the checked option.
  const fontFamilyIsMixed = fontFamily === "";
  const fontFamilyIsKnownOption = fontFamilyIsMixed
    || availableFontFamilyGroups.some(group => group.options.some(option => option.value === fontFamily))
    || customFontOptions.some((option) => option.value === fontFamily);
  const hasOverlaySelection = overlaySelection.selectedCount > 0;
  const canUseTextToolbar = textToolbar.enabled;
  const textToolbarDisabledReason = textToolbar.disabledReason
    ? t(`format.disabled.${textToolbar.disabledReason}`) : undefined;
  const canUseLineHeight = textToolbar.canUseLineHeight;
  const wholeTextShape = textToolbar.wholeTextShape;
  const [wholeTextShapeMeasurement, setWholeTextShapeMeasurement] = useState<{
    shape: NonNullable<typeof wholeTextShape>;
    size: SelectionFontSize | null;
  } | null>(null);
  useLayoutEffect(() => {
    if (!wholeTextShape) return;
    // Measure after the overlay's derived DOM has committed its new marks and typography.
    const frame = window.requestAnimationFrame(() => {
      const root = editorCanvasRef.current?.querySelector<HTMLElement>(
        `[data-overlay-shape-id="${CSS.escape(wholeTextShape.id)}"] .overlay-text-shape-content`,
      );
      setWholeTextShapeMeasurement({ shape: wholeTextShape, size: root ? readRenderedTextFontSize(root) : null });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [wholeTextShape]);
  // A measurement belongs to this exact shape revision, never the previously selected shape.
  const wholeTextShapeSize = wholeTextShapeMeasurement?.shape === wholeTextShape
    ? wholeTextShapeMeasurement?.size : null;
  const activeTextFontSize = !canUseTextToolbar ? null : wholeTextShape
    ? wholeTextShapeSize?.fontSize ?? null
    : textFontSize;
  const activeTextFontSizeMixed = wholeTextShape ? wholeTextShapeSize?.fontSizeMixed === true : textFontSizeMixed;
  // A shape selected as a whole has no text session to report its marks; the buttons read the shape.
  const {
    bold: boldActive,
    italic: italicActive,
    underline: underlineActive,
    boxed: boxedTextActive,
    boxedVariant: boxedTextVariant,
    boxedPaddingY: boxedTextPaddingY,
    boxedRoundness: boxedTextRoundness,
  } = resolveTextToolbarMarkState(wholeTextShape, {
    bold: reportedBoldActive,
    italic: reportedItalicActive,
    underline: reportedUnderlineActive,
    boxed: reportedBoxedTextActive,
    boxedVariant: reportedBoxedTextVariant,
    boxedPaddingY: reportedBoxedTextPaddingY,
    boxedRoundness: reportedBoxedTextRoundness,
  });
  useLayoutEffect(() => {
    // Sync before paint so a newly selected shape never displays the old size.
    // Keep the inline field in sync with the selection without replacing a value
    // while the user is in the middle of editing it.
    if (fontSizeInputRef.current === window.document.activeElement) return;
    setFontSizeInput(activeTextFontSize === null ? "" : formatFontSize(activeTextFontSize));
  }, [activeTextFontSize, setFontSizeInput]);
  const canUseTextBlockStyle = textToolbar.canUseTextBlockStyle;
  /**
   * ブロックのボタン (箇条書き・番号付き・引用・コード・区切り線) を押せるか。
   *
   * **いま居るブロックを解除するのも、このボタンの仕事**。だから「文章の書式が使える対象か」
   * (`canUseTextBlockStyle`) だけで閉じてはいけない — 区切り線そのものを選んでいるときのように、
   * 文字書式の対象ではないが解除はしたい状態がある。ブロックの中に居ることが分かっていれば通す。
   */
  const canUseBlockStructure = textToolbar.canUseOverlayBlockStructure
    || canUseTextBlockStyle
    || (!overlayEditing && !bodyToolbarLockedByAi && (
      blockStyleState.onDivider
      || blockStyleState.inQuoteBlock
      || blockStyleState.inCodeBlock
      || blockStyleState.listType !== null
    ));
  const canUseTextAlign = textToolbar.canUseTextAlign;
  const canUseStrokeStyleControls = !overlayToolbarLockedByAi && hasOverlaySelection && overlaySelection.canStyleStroke;
  const canArrangeOverlayShapes = !overlayToolbarLockedByAi && hasOverlaySelection && !overlaySelection.locked;
  const canUseFillStyleControls = !overlayToolbarLockedByAi && hasOverlaySelection && overlaySelection.canStyleFill;
  // The selection's own fill, not the last value the toolbar applied: reopening the palette on a
  // saved figure has to show what that figure stores, and a disagreeing selection has to show
  // nothing rather than one shape's value.
  const selectionFill = overlaySelection.fill;
  const selectionFillColor = selectionFill.kind === "solid" ? selectionFill.fillColor : null;
  const selectionFillOpacity = selectionFill.kind === "solid" ? selectionFill.fillOpacity : DEFAULT_FILL_OPACITY;
  /**
   * A colour-only change (a swatch, a shortcut, a custom command).
   *
   * `fillOpacity` is deliberately omitted so the figure keeps the transparency it already has —
   * except when that transparency is 0, where keeping it would answer a colour choice with no
   * visible change at all and no way to find out why.
   */
  const fillColorPatch = (color: string): OverlaySelectionStylePatch => (
    selectionFill.kind === "solid" && selectionFill.fillOpacity === 0
      ? { fill: "solid", fillColor: color, fillOpacity: DEFAULT_FILL_OPACITY }
      : { fill: "solid", fillColor: color }
  );
  const canUseLineStyleControls = !overlayToolbarLockedByAi && hasOverlaySelection && overlaySelection.canStyleLine;
  // 図形の種類の変更は、種類を変えられる図形が 1 つだけ選ばれているときに限る。
  const canChangeOverlayShapeTypeNow = canArrangeOverlayShapes && planShapeTools(overlaySelection).shapeType;

  const canUseLineEndpointControls = !overlayToolbarLockedByAi && hasOverlaySelection && overlaySelection.canStyleLineEndpoints;

  const selectedOverlayLineDash = useMemo(
    () => getSharedOverlayLineDash(overlaySelection.selectedShapes, overlaySelection.solidEdge),
    [overlaySelection.selectedShapes, overlaySelection.solidEdge],
  );
  const selectedOverlayLineSize = useMemo(
    () => getSharedOverlayLineSize(overlaySelection.selectedShapes, overlaySelection.solidEdge),
    [overlaySelection.selectedShapes, overlaySelection.solidEdge],
  );
  // 打鍵ごとに走る `renderEditorChrome` へ渡るので、言語が変わったときだけ組み直す。
  const lineToolItems = useMemo(() => buildLineToolItems(tShapeChrome), [tShapeChrome]);
  const shapeGallerySections = useMemo(() => buildShapeGallerySections(tShapeChrome), [tShapeChrome]);
  const activeLineToolItem =
    activeOverlayTool.kind === "insert" && isLineToolCommand(activeOverlayTool.command)
      ? lineToolItems.find((item) => item.command === activeOverlayTool.command) ?? lineToolItems[0]
      : lineToolItems[0];
  const zoomOptions = useMemo(() => {
    return ZOOM_PRESETS.includes(zoom as (typeof ZOOM_PRESETS)[number])
      ? ZOOM_PRESETS
      : [...ZOOM_PRESETS, zoom].sort((a, b) => a - b);
  }, [zoom]);

  const effectiveLineEndpointMenu = canUseLineEndpointControls ? lineEndpointMenu : null;
  const effectiveLineDashMenuOpen = canUseLineStyleControls && lineDashMenuOpen;
  const effectiveLineWidthMenuOpen = canUseLineStyleControls && lineWidthMenuOpen;
  const updateInlineMathTexFromDetails = useCallback((mathInlineId: string, tex: string, cursor?: number, canonicalTex = tex) => {
    if (!mathInlineId) {
      return;
    }

    commitDocumentChange((current) => updateInlineMathTexInDocument(current, mathInlineId, canonicalTex));
    setSelectedInlineMath((current) => (
      current?.id === mathInlineId
        ? { ...current, tex, cursor: typeof cursor === "number" ? cursor : current.cursor }
        : current
    ));
  }, [commitDocumentChange, setSelectedInlineMath]);
  const selectedInlineMathDetails = useMemo((): SelectedInlineMath | null => {
    if (!selectedInlineMath) {
      return null;
    }

    return {
      ...selectedInlineMath,
      updateTex: (tex, cursor) => {
        const restoredSelection: SelectedInlineMath = {
          ...selectedInlineMath,
          tex,
          cursor: typeof cursor === "number" ? cursor : selectedInlineMath.cursor,
        };
        const canonicalTex = selectedInlineMath.getCanonicalTex?.(tex) ?? tex;
        selectedInlineMath.updateTex(tex, cursor);
        updateInlineMathTexFromDetails(selectedInlineMath.id, tex, cursor, canonicalTex);
        window.setTimeout(() => {
          setSelectedInlineMath((current) => (
            current?.id === selectedInlineMath.id
              ? { ...current, tex, cursor: typeof cursor === "number" ? cursor : current.cursor }
              : restoredSelection
          ));
        }, 0);
      },
    };
  }, [selectedInlineMath, setSelectedInlineMath, updateInlineMathTexFromDetails]);

  useEffect(() => {
    if (selectedInlineMath) {
      return;
    }

    const timeoutId = window.setTimeout(() => setInlineMathMenuOpen(false), 0);
    return () => window.clearTimeout(timeoutId);
  }, [selectedInlineMath, setInlineMathMenuOpen]);
  // spec の購読はホスト側に閉じている。ここで持つとリボンごと再レンダーされる。
  const overlayGraph3DSettingsDialog = (
    <Graph3DSettingsPanelHost
      shapeId={graph3DSettingsShapeId}
      onClose={closeGraph3DSettings}
      onUndo={undoDocumentChange}
      onRedo={redoDocumentChange}
    />
  );

  const writeOverlay = (overlay: PageOverlay, options?: OverlayChangeOptions) => {
    commitDocumentChange((current) => {
      const withLayout = ensurePageLayout(current);
      const layout = withLayout.pageLayout!;
      // Only what the figure layer changed reaches the document: shapes others added or moved while
      // it held an older copy stay (MISS.md R33).
      // The figure layer edits handwriting as lines. Compare with the same view and fold back into the same chunks.
      const held = openInkOverlay(layout.overlay ?? {}, withLayout.ink).overlaySnapshot;
      const written = overlay.overlaySnapshot && options?.base
        ? mergeOverlaySnapshot(options.base, overlay.overlaySnapshot, held && normalizeOverlaySnapshot(held))
        : overlay.overlaySnapshot;

      return foldFigureLayer({
        ...withLayout,
        pageLayout: {
          ...layout,
          overlay: written === overlay.overlaySnapshot ? overlay : { ...overlay, overlaySnapshot: written },
        },
        updatedAt: new Date().toISOString(),
      }, withLayout);
    }, resolveOverlayCommitOptions(options));
  };

  const updateOverlay = (overlay: PageOverlay, options?: OverlayChangeOptions) => writeOverlay(overlay, options);
  const updateGraph3DPicture = useCallback((figure: OverlayGraph3DShape, picture: OverlayAsset | null): boolean => {
    const next = storeGraph3DPicture(documentRef.current, figure, picture);
    if (next === documentRef.current) return true;
    // Nobody entered anything, so there is no refused input to tell of.
    if (documentReplacementGate.lockReason()) return false;
    return commitDocumentChange({ ...next, updatedAt: new Date().toISOString() }, { coalesce: true });
  }, [commitDocumentChange, documentReplacementGate]);
  // Automatic re-anchor after a deletion: coalesce into the deletion's undo entry.
  const reanchorOverlay = (overlay: PageOverlay, base: OverlaySnapshot) => writeOverlay(overlay, { history: "coalesce", base });

  const outputFormats = useMemo(() => listOutputFormats({ isDesktopApp, isEmbedded, isNotebook: Boolean(embeddedHost?.notebook) }, t), [embeddedHost, isDesktopApp, isEmbedded, t]);
  const { format: outputFormat, setFormat: setOutputFormat, previewOpen, setPreviewOpen, pdfExporting, exportedFile, setExportedFile, pdfExportError, printPreviewRenderState, setPrintPreviewRenderState, withoutTape, setWithoutTape, openPrintPreview, output } = useDocumentPrintController({
    formats: outputFormats,
    figureWarning: figureWarning ? tEditor("figureCopy.exportWarning") : null,
    host: embeddedHost,
    getDocument: getCurrentSessionDocument,
    getActiveFileId: getActiveWorkspaceFileId,
    hasDocumentOpenFailed: () => documentOpenFailureRef.current?.fileId === activeFileIdRef.current,
    flushOverlayChanges,
    inFlightSavePromiseRef,
    saveCurrentDocumentRecord,
    setSaveState,
    setStatusMessage,
  });

  const { exportSelectionPdf, selectionPdfExport } = useShapeSelectionPdfExport({
    isDesktopApp,
    isEmbedded,
    selection: overlaySelection,
    getDocument: getCurrentSessionDocument,
    onExported: setExportedFile,
  });

  const getActiveTextTarget = (): "document" | "overlay" | "comment" => {
    // 浮かべたコメントの入力欄は body に出るので、欄 (`.comment-thread-panel`) の外にある。
    if (typeof window !== "undefined" && window.document.activeElement?.closest(".comment-thread-panel, .comment-composer")) {
      return "comment";
    }
    return overlayEditing ? "overlay" : "document";
  };

  const insertInlineMath = (tex: string, target: "document" | "overlay" | "comment" = "document", edit = true) => {
    window.dispatchEvent(new CustomEvent(INSERT_INLINE_MATH_EVENT, { detail: { tex, target, edit } }));
  };

  const cancelInlineMathMenuClose = () => {
    if (inlineMathMenuCloseTimeoutRef.current !== null) {
      window.clearTimeout(inlineMathMenuCloseTimeoutRef.current);
      inlineMathMenuCloseTimeoutRef.current = null;
    }
  };

  const openInlineMathMenu = () => {
    cancelInlineMathMenuClose();
    setInlineMathMenuOpen(true);
  };

  const scheduleInlineMathMenuClose = () => {
    cancelInlineMathMenuClose();
    if (embeddedHost?.notebook) return;
    inlineMathMenuCloseTimeoutRef.current = window.setTimeout(() => {
      inlineMathMenuCloseTimeoutRef.current = null;
      setInlineMathMenuOpen(false);
    }, 120);
  };

  const startInlineMathFromToolbar = () => {
    cancelInlineMathMenuClose();
    setShapeMenuOpen(false);
    setLineToolMenuOpen(false);
    setFontFamilyMenuOpen(false);
    setBlockStyleMenuOpen(false);
    setBoxedTextMenuOpen(false);
    setLineHeightMenuOpen(false);
    setTextAlignMenuOpen(false);
    setLineDashMenuOpen(false);
    setLineWidthMenuOpen(false);
    setColorStylePanel(null);
    setLineEndpointMenu(null);

    // Tablets cannot hover over Σ. A tap opens the same templates as on the desktop.
    if (embeddedHost?.notebook) { openInlineMathMenu(); return; }
    setInlineMathMenuOpen(false);
    insertInlineMath("", getActiveTextTarget());
    setStatusMessage(tEditor("status.mathAdded"));
  };

  // memo 済みの本文ユニットへ渡るので識別子を固定する (中身は commitDocumentChange だけを読む)。
  const getSelectedBlockId = useCallback(() => selectedIdRef.current, []);
  const getBodySelectionBookmark = useCallback(() => textSelectionBookmarkRef.current, []);
  const selectBodyBlock = useCallback((value: SetStateAction<string | null>) => {
    const next = typeof value === "function" ? value(selectedIdRef.current) : value;
    selectedIdRef.current = next;
    setSelectedId(next);
  }, [setSelectedId]);
  const { addBlock, insertProblemFromTextFlowCommand, wrapBlockInColumns, unwrapColumns, unwrapBox, resizeLayoutColumns, updateBlock, updateBlockSpaceAfter, removeBlock, removeBlocks, moveBlocksByDragRequest, moveBlocksByStepRequest, insertBodyBlockAt, copyBlockToClipboard, pasteBlockFromClipboard } = useDocumentBodyCommands({ getDocument: getShownDocument, copyDocumentBlock, selectedId, getSelectedId: getSelectedBlockId, setSelectedId: selectBodyBlock, setSelectedInlineMath, getSelectionBookmark: getBodySelectionBookmark, commitDocumentChange, setCanPasteProblem: setProblemPasteAvailable, setStatusMessage });

  const insertTemplate = useCallback((template: TemplateItem) => {
    insertContentAt(templateInsertContent(template), null, { x: 24, y: 24 }, tEditor("status.templateInserted"));
    closeTemplateGallery();
  }, [insertContentAt, closeTemplateGallery]);

  const openNewDocMenu = useCallback(() => {
    if (newDocMenuCloseTimerRef.current !== null) {
      window.clearTimeout(newDocMenuCloseTimerRef.current);
      newDocMenuCloseTimerRef.current = null;
    }
    setNewDocMenuOpen(true);
  }, [setNewDocMenuOpen]);

  const scheduleCloseNewDocMenu = useCallback(() => {
    if (newDocMenuCloseTimerRef.current !== null) {
      window.clearTimeout(newDocMenuCloseTimerRef.current);
    }
    newDocMenuCloseTimerRef.current = window.setTimeout(() => {
      setNewDocMenuOpen(false);
      newDocMenuCloseTimerRef.current = null;
    }, 140);
  }, [setNewDocMenuOpen]);

  const applyTextStyle = (style: string) => {
    if (!canUseTextBlockStyle) {
      return;
    }

    if (runningRegionEditingKind) {
      window.dispatchEvent(new CustomEvent(FORMAT_TEXT_EVENT, {
        detail: { command: "blockStyle", value: style, target: "document" },
      }));
      return;
    }

    if (!selectedId || !canFormatSelectedText) {
      return;
    }

    commitDocumentChange((current) =>
      updateBlockInDocument(current, selectedId, (node) => convertBlockStyle(node, style)),
    );
  };

  const blockStructureCommandRef = useRef<{
    canUse: boolean;
    apply: (value: BlockStyleCommandValue) => void;
  }>({ canUse: false, apply: () => undefined });

  /**
   * リスト化・引用・コード・区切り線。段落スタイル (`applyTextStyle`) と違って ProseMirror
   * 経由で送る。入れ子・分割・結合の規則を SigmaDoc 側で書き直すと、PM のコマンドが既に
   * 持っているものを二重に持つことになるため。
   *
   * ボタンを押した後にキャレットがどこに居るかは、**どのボタンでも同じ規則**で決める:
   *
   *   1. PM のコマンドが置いた位置がそのまま正しい (コードの中・引用の中・線の次の段落)。
   *   2. その位置のブロック id をエディタが `detail.focusBlockId` で返す。
   *   3. 焦点が失われていたときだけ、その id へ当て直す。
   *
   * 3 が要るのは、入れ物を作る操作 (引用・リスト) が本文ランの **先頭ブロック id** を変え、
   * ランの React キーがその id なので (`render-units.ts` の `id: chunk[0].id`) エディタごと
   * unmount → remount されるから。逆に失われていないときに触ってはいけない — `setNode` で
   * 済むコマンドで焦点をいじったら、打っている最中にキャレットを奪って文字が落ちた。
   */
  const applyBlockStructure = (value: BlockStyleCommandValue) => {
    if (!canUseBlockStructure) {
      return;
    }
    const target = textToolbar.target;
    const detail: { command: string; value: string; target: string; focusBlockId?: string | null } = {
      command: "blockStyle",
      value,
      target,
    };
    window.dispatchEvent(new CustomEvent(FORMAT_TEXT_EVENT, { detail }));

    // Overlay text stays inside one editor when its block structure changes, so the body-only
    // block-id handoff below would target an unrelated SigmaDoc block and steal focus.
    if (target === "overlay") {
      return;
    }

    const focusBlockId = detail.focusBlockId ?? selectedIdRef.current;
    if (focusBlockId) {
      selectedIdRef.current = focusBlockId;
      setSelectedId(focusBlockId);
      scheduleEditorBlockFocus(focusBlockId, { collapseToEnd: true, onlyIfLost: true });
    }
  };

  // `/` から来るブロック要求へ渡すための最新値。**毎レンダー**書き換える (依存配列を持たない
  // effect) ので、キャンバスへ渡すハンドラは識別子を変えずに最新の可否と関数を読める。
  useEffect(() => {
    blockStructureCommandRef.current = { canUse: canUseBlockStructure, apply: applyBlockStructure };
  });

  const applyTextAlign = (align: TextAlign) => {
    if (!canUseTextAlign) {
      return;
    }

    const target = textToolbar.target;
    window.dispatchEvent(new CustomEvent(FORMAT_TEXT_EVENT, { detail: { command: "textAlign", value: align, target } }));
  };

  const runEditCommand = (command: "bold" | "italic" | "underline" | "boxed" | "undo" | "redo") => {
    if (command === "undo") {
      undoDocumentChange();
      return;
    }

    if (command === "redo") {
      redoDocumentChange();
      return;
    }

    if (!canUseTextToolbar) {
      return;
    }

    window.dispatchEvent(new CustomEvent(FORMAT_TEXT_EVENT, { detail: { command, target: textToolbar.target } }));
  };

  // 文書を1本走査するので、実際にボタンが描かれるレイアウトタブを開いている
  // ときだけ計算する。docs では段組みコマンドが画面に無く、word でも他のタブでは
  // 読まれないため、毎キーストロークの走査を丸ごと省ける。
  useEffect(() => { toggleRibbonCollapseRef.current = toggleRibbonCollapse; });
  const ribbonRibbonBodyVisible = !ribbonCollapse.collapsed || ribbonCollapse.overlayOpen;
  const ribbonColumnCommand = uiLayoutPreference.mode === "word" && ribbonTabState.active === "layout" && !ribbonBackstageOpen && ribbonRibbonBodyVisible
    ? resolveColumnCommandState(document, selectedId)
    : NO_COLUMN_COMMAND;

  /**
   * 選択ブロックを columnCount 段にする。すでに段組の中なら段数を変え、
   * columnCount が 1 なら段組を解除する（どちらも右クリックメニューにある操作）。
   */
  const applyColumnCommand = (columnCount: number) => {
    if (!selectedId) {
      return;
    }
    // 描画用の値は開いているタブによって計算を省いているので、押された時点で取り直す。
    const state = resolveColumnCommandState(documentRef.current, selectedId);
    if (!state.enabled) {
      return;
    }
    if (!state.sectionId) {
      if (columnCount > 1) {
        wrapBlockInColumns([selectedId], columnCount);
      }
      return;
    }
    if (columnCount <= 1) {
      unwrapColumns(state.sectionId);
      return;
    }
    if (state.currentColumnCount === columnCount) {
      // 押されている段数をもう一度押しても文書は変わらない。setLayoutSectionColumnCount は
      // 常に新しいオブジェクトを返すので、素通しすると空の更新履歴と保存が積まれる。
      return;
    }
    updateBlock(state.sectionId, (block) => setLayoutSectionColumnCount(block, columnCount, () => createParagraph("")));
  };

  // AI実行中でも図形の新規挿入・整列などは通す。ロック図形そのものへの変更は overlay canvas の
  // transitionMode (lockedShapeIds) と commitDocumentChange の対象判定で弾かれるため、ここで
  // 選択内容まで見て一律禁止する必要はない。
  const runOverlayCommand = (command: OverlayCommand, graphPreset?: Graph2DPreset) => {
    if (documentWriteBlocked) {
      setStatusMessage(documentReplacementLock
        ? replacementInProgressMessage(documentReplacementLock)
        : t("collaboration.readOnlyDocument"));
      return;
    }
    captureMaterialBlockSelectionFromDom();
    overlayCommandRequestIdRef.current += 1;
    setShapeMenuOpen(false);
    setLineToolMenuOpen(false);
    setFontFamilyMenuOpen(false);
    setBlockStyleMenuOpen(false);
    setBoxedTextMenuOpen(false);
    setLineHeightMenuOpen(false);
    setTextAlignMenuOpen(false);
    setLineDashMenuOpen(false);
    setLineWidthMenuOpen(false);
    setColorStylePanel(null);
    setLineEndpointMenu(null);
    const request = { id: overlayCommandRequestIdRef.current, command, graphPreset };
    if (command === "table") {
      beginTablePlacementFeedback(request.id, tShapeChrome("table.dragHint"),
        () => setOverlayCommandRequest((current) => current?.id === request.id ? null : current),
        () => setOverlayCommandRequest(request));
    } else {
      cancelTablePlacementFeedback();
      setOverlayCommandRequest(request);
    }
    if (command !== "select") {
      setStatusMessage(command === "table"
        ? tShapeChrome("table.placeHint")
        : command === "graph"
        ? tEditor("status.graphDragHint")
        : command === "graph3d"
          ? tEditor("status.graph3dDragHint")
          : command === "circle" || command === "arc" || command === "sector"
            ? tEditor("status.centerDragHint")
            : tEditor("status.shapeDragHint"));
    }
  };

  const requestOverlayImages = useCallback((files: ArrayLike<File> | Iterable<File>, point?: OverlayPoint) => {
    captureMaterialBlockSelectionFromDom();
    const imageFiles = getSupportedOverlayImageFiles(files);
    if (imageFiles.length === 0) {
      setStatusMessage(tEditor("status.imageFormatsOnly"));
      setSaveState("error");
      return;
    }

    overlayImageRequestIdRef.current += 1;
    setShapeMenuOpen(false);
    setLineToolMenuOpen(false);
    setLineDashMenuOpen(false);
    setLineWidthMenuOpen(false);
    setOverlayImageRequest({
      id: overlayImageRequestIdRef.current,
      files: imageFiles,
      point,
    });
    setStatusMessage(imageFiles.length === 1
      ? tEditor("status.addImageToPage")
      : tEditor("status.addImagesToPage", { images: imageFiles.length }));
  }, [captureMaterialBlockSelectionFromDom, setLineDashMenuOpen, setLineToolMenuOpen, setLineWidthMenuOpen, setSaveState, setShapeMenuOpen, setStatusMessage]);

  // Turn a URL detected in the flow editor into a QR code, inserted on the page
  // as an overlay image (the same pipeline as pasted/imported images).
  useEffect(() => {
    const handleQrCodeRequest = (event: Event) => {
      if (!ownsWorkspaceInput()) return;
      const detail = event instanceof CustomEvent ? (event.detail as QrCodeRequestDetail | null) : null;
      const url = detail?.url?.trim();
      if (!url) {
        return;
      }
      void (async () => {
        try {
          const file = await generateQrPngFile(url);
          requestOverlayImages([file]);
          setStatusMessage(tEditor("status.qrAdded"));
        } catch {
          setStatusMessage(tEditor("status.qrFailed"));
          setSaveState("error");
        }
      })();
    };

    window.addEventListener(QR_CODE_REQUEST_EVENT, handleQrCodeRequest);
    return () => window.removeEventListener(QR_CODE_REQUEST_EVENT, handleQrCodeRequest);
  }, [ownsWorkspaceInput, requestOverlayImages, setSaveState, setStatusMessage]);

  // 本文のリンクを OS の既定のブラウザで開く。デスクトップ版は main の shell ブリッジ (http/https だけ通す)、
  // ブラウザ版は新しいタブ。Sigma 内で開く方は、タブを採用する右サイドバー (RightDockHost) が受ける。
  useEffect(() => {
    const handleOpenLinkRequest = (event: Event) => {
      if (!ownsWorkspaceInput()) return;
      const url = readOpenLinkRequest(event, "browser");
      if (!url) {
        return;
      }
      const shell = getDesktopBridge()?.shell;
      if (!shell) {
        window.open(url, "_blank", "noopener,noreferrer");
        return;
      }
      void shell.openExternal(url)
        .then((result) => {
          if (!result.ok) {
            setStatusMessage(result.error || tEditor("status.linkOpenFailed"));
          }
        })
        .catch(() => setStatusMessage(tEditor("status.linkOpenFailed")));
    };

    window.addEventListener(OPEN_LINK_REQUEST_EVENT, handleOpenLinkRequest);
    return () => window.removeEventListener(OPEN_LINK_REQUEST_EVENT, handleOpenLinkRequest);
  }, [ownsWorkspaceInput, setStatusMessage]);

  const requestOverlayAction = useCallback((request: OverlayActionRequestInput) => {
    overlayActionRequestIdRef.current += 1;
    setOverlayActionRequest({
      id: overlayActionRequestIdRef.current,
      ...request,
    } as OverlayActionRequest);
  }, []);
  /** 手書きツールからホワイトボードを動かし、文字を置く窓口。動かしている間の絵は `useBoardView` が持つ。 */
  const notebookBoard = useMemo((): Board => ({
    camera: () => {
      const { zoom, whiteboardPan } = editorStore.getState();
      return { zoom, ...whiteboardPan };
    },
    place: ({ zoom, panX, panY }) => editorStore.getState().setWhiteboardCamera(zoom, { panX, panY }),
    busy: () => overlaySelectionRef.current.selectedCount > 0
      || !!whiteboardViewportRef.current?.contains(window.document.activeElement?.closest("[contenteditable=true]") ?? null),
    release: () => {
      endWriting();
      requestOverlayAction({ type: "selectShapesForBlocks", blockIds: [] });
    },
    write: (point) => requestOverlayAction({ type: "writeTextAtPoint", point }),
  }), [editorStore, requestOverlayAction]);
  /** 手書きツールのテキストの道具がノートのページに置く文字の箱 (`notebook/use-text-boxes.ts`)。 */
  const notebookTextBoxes = useMemo((): TextBoxes => {
    // 図形の編集面が閉じているあいだは、何も選ばれていない。頼むと編集面が開き、書式の行き先が本文から図形へ変わる。
    const letGo = (request: OverlayActionRequestInput) => { if (editorCanvasRef.current?.querySelector(".page-canvas .page-overlay-layer.editing")) requestOverlayAction(request); };
    return {
      busy: () => !!window.document.activeElement?.closest(".page-canvas [data-overlay-shape-id] [contenteditable=true]"),
      release: () => {
        endWriting();
        letGo({ type: "selectShapesForBlocks", blockIds: [] });
      },
      body: () => letGo({ type: "backToBody" }),
      // 新しい箱は2字分の幅から始まり、打つ字に合わせて広がる (`features/drawing/text-box-width.ts`)。
      write: (point) => requestOverlayAction({ type: "writeTextAtPoint", point, width: START_TEXT_BOX_WIDTH }),
    };
  }, [requestOverlayAction]);
  // ポケットの項目を紙面へ置く窓口。ホワイトボードは本文が無いので、本文のコピーも文章の図形として置く。
  usePocketPageHost({
    ownsInput: ownsWorkspaceInput,
    ownsDropLocation: location => !persistent || persistent.pane.canvas.contains(window.document.elementFromPoint(location.clientX, location.clientY)),
    bodyless: isWhiteboardDocument,
    getViewportCenter: getWhiteboardViewportCenter,
    requestOverlayAction,
  });
  // 選択の近くに出す編集操作。中身は SelectionToolbarProvider 越しに読むので identity は不変でよい。
  const selectionToolbarExtension = useMemo(() => createSelectionToolbarExtension(), []);

  /**
   * コマンドを走らせる前の後始末。開いているメニュー・ポップオーバーを閉じる。
   *
   * **入口が 2 つあるので関数として共有する** — キーボード / コマンドパレット /
   * ネイティブメニューが通る `runShortcutCommandRef` と、ネイティブ undo を
   * `beforeinput` で受け止める経路。ここが割れていると、フォントサイズやブロック
   * スタイルのポップオーバーが「消えた内容の状態」を表示したまま残る。
   */
  const closeTransientCommandSurfaces = useCallback(() => {
    setActiveMenu(null);
    setShapeMenuOpen(false);
    setLineToolMenuOpen(false);
    setFontFamilyMenuOpen(false);
    setBlockStyleMenuOpen(false);
    setBoxedTextMenuOpen(false);
    setLineHeightMenuOpen(false);
    setTextAlignMenuOpen(false);
    setColorStylePanel(null);
    setLineEndpointMenu(null);
  }, [setActiveMenu, setBlockStyleMenuOpen, setBoxedTextMenuOpen, setColorStylePanel, setFontFamilyMenuOpen, setLineEndpointMenu, setLineHeightMenuOpen, setLineToolMenuOpen, setShapeMenuOpen, setTextAlignMenuOpen]);

  /**
   * 「いま他の面が前に出ているか」。**キーボード経路とメニュー経路で同じ抑止を使う。**
   * 片方だけに書くと、メニューがダイアログを飛び越えて背後の文書を戻す。
   */
  const isModalSurfaceOpen = !paneFocused || commandSettingsOpen
    || texCommandReferenceOpen
    || pageSettingsOpen
    || documentListOpen
    || previewOpen
    || importWanted !== null
    || aiSettingsOpen
    || desktopSettingsOpen
    || materialLibraryOpen
    || templateGalleryMode !== null
    || materialAddDialogOpen
    || ribbonBackstageOpen
    || commandPaletteOpen
    || versionHistoryPreviewActive
    || sharedBoxNoticeOpen
    || confirmingCopy
    || createdMaterialNotice !== null
    || materialLinkFailure !== null
    || referenceFailure !== null
    || windowCloseSaveDialog !== null;

  useEffect(() => {
    // ネイティブ undo / redo (右クリックメニュー・3 本指スワイプ・支援技術など) を
    // 本文エディタが `beforeinput` で止めて、こちらへ振り向けてくる。
    // 送り手は `components/tiptap/native-history-guard.ts` (逆流を避けて window イベント)。
    //
    // **これが 3 本目の入口。** キーボード・ネイティブメニューと同じフォーカスポリシーを
    // 通す —— 通さないと、モーダルの上でも IME 変換中でも、右クリック Undo が背後の文書を
    // 巻き戻す。
    //
    // `deliverToFocusedSurface: false` にしているのは、この経路では**面ごとの振り分けを
    // 既にガード側が済ませている**ため。shell に届いた時点で「文書で戻してほしい」の意味
    // しかなく、ここで下書き面へ `beforeinput` を投げ返すと同じ合図が往復する。
    // **IME の抑止はこの経路だけ二重に掛かる。どちらが効いているかを明記しておく。**
    // 1 段目はガード側の `view.composing` —— 本文 PM で変換中なら、ガードは
    //    `preventDefault()` だけして**この window イベントを投げない**。だからここには来ない。
    // 2 段目がこの `isComposing` —— ガードを経由しない面 (数式欄・下書き面) から来た合図と、
    //    `view.composing` が非同期にクリアされる約 20ms の窓を受け止める。
    // どちらで止まってもユーザーに見えるのは**静かな no-op** (合成した `beforeinput` は
    // untrusted なのでブラウザの既定 undo を起こさない = PM 所有 DOM は書き換わらない)。
    // 変換中に文書を差し替えて未確定の文字列ごと壊すより、この 1 回を飲むほうがよい。
    const handleNativeHistoryCommand = (event: Event) => {
      if (!ownsWorkspaceInput()) return;
      const detail = (event as CustomEvent<NativeHistoryCommandDetail>).detail;
      if (detail?.direction !== "undo" && detail?.direction !== "redo") {
        return;
      }
      const outcome = deliverHistoryShortcutToFocusedSurface({
        activeElement: window.document.activeElement,
        direction: detail.direction,
        isComposing: isImeCompositionActive(),
        ownerDocument: window.document,
        isModalSurfaceOpen,
        deliverToFocusedSurface: false,
      });
      if (outcome !== "document") {
        return;
      }
      // 後始末 (`closeTransientCommandSurfaces`) はキーボード / コマンドパレット /
      // ネイティブメニューが通る `runShortcutCommandRef` と**同じ関数を共有する**。
      // ここだけ後始末を飛ばすと、フォントサイズやブロックスタイルのポップオーバーが
      // 「消えた内容の状態」を表示したまま残る。
      closeTransientCommandSurfaces();
      if (detail.direction === "undo") {
        undoDocumentChange();
      } else {
        redoDocumentChange();
      }
    };
    window.addEventListener(NATIVE_HISTORY_COMMAND_EVENT, handleNativeHistoryCommand);
    return () => window.removeEventListener(NATIVE_HISTORY_COMMAND_EVENT, handleNativeHistoryCommand);
  }, [closeTransientCommandSurfaces, isImeCompositionActive, isModalSurfaceOpen, ownsWorkspaceInput,
    redoDocumentChange, undoDocumentChange]);

  useEffect(() => {
    const handleOverlayShapesPasteRequest = (event: Event) => {
      if (!ownsWorkspaceInput()) return;
      const detail = (event as CustomEvent<OverlayShapesPasteRequestDetail>).detail;
      if (
        materialEditingOpenRef.current
        || !detail?.source.closest(".page-flow")
        || detail.payload.shapes.length === 0
      ) {
        return;
      }
      requestOverlayAction({
        type: "pasteShapes",
        payload: detail.payload,
        anchorBlockIdMap: detail.anchorBlockIdMap,
        historyGroup: detail.historyGroup,
      });
      setStatusMessage(tEditor("status.bodyAndShapesPasted"));
    };
    window.addEventListener(OVERLAY_SHAPES_PASTE_REQUEST_EVENT, handleOverlayShapesPasteRequest);
    return () => window.removeEventListener(OVERLAY_SHAPES_PASTE_REQUEST_EVENT, handleOverlayShapesPasteRequest);
  }, [ownsWorkspaceInput, materialEditingOpenRef, requestOverlayAction, setStatusMessage]);

  useEffect(() => {
    const handleBodySelectionShapesRequest = (event: Event) => {
      if (!ownsWorkspaceInput()) return;
      const detail = (event as CustomEvent<BodySelectionShapesRequestDetail>).detail;
      if (materialEditingOpenRef.current || !detail?.source.closest(".page-flow")) {
        return;
      }
      requestOverlayAction({
        type: "selectShapesForBlocks",
        blockIds: detail.blockIds,
        allShapes: detail.wholeDocument === true,
      });
    };
    window.addEventListener(BODY_SELECTION_SHAPES_REQUEST_EVENT, handleBodySelectionShapesRequest);
    return () => window.removeEventListener(BODY_SELECTION_SHAPES_REQUEST_EVENT, handleBodySelectionShapesRequest);
  }, [ownsWorkspaceInput, materialEditingOpenRef, requestOverlayAction]);

  const pasteFigure = (payload: ReturnType<typeof createOverlayClipboardPayload>) => {
    const rect = editorCanvasRef.current?.getBoundingClientRect();
    requestOverlayAction({
      type: "pasteShapes", payload,
      centerAt: isWhiteboardDocument ? getWhiteboardViewportCenter() ?? undefined : undefined,
      unbounded: isWhiteboardDocument,
      pointerClient: rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : undefined,
    });
  };

  const applyOverlayStyle = (style: OverlaySelectionStylePatch) => {
    if (!hasOverlaySelection) {
      return;
    }

    requestOverlayAction({ type: "style", style });
  };
  const changeOverlayShapeType = (command: ShapeTypeChangeCommand) => {
    if (canChangeOverlayShapeTypeNow) {
      requestOverlayAction({ type: "changeShapeType", command });
    }
  };
  const arrangeOverlayShapes = (action: OverlayArrangeAction) => {
    if (canArrangeOverlayShapes) {
      requestOverlayAction({ type: "arrange", action });
    }
  };

  const handleOverlaySelectionSummaryChange = useCallback((summary: OverlaySelectionSummary) => {
    // state はシェルの見た目が変わるときだけ進める。図形そのものが要る素材化は ref を読む。
    overlaySelectionRef.current = summary;
    setOverlaySelection((current) => sameOverlaySelectionSummary(current, summary) ? current : summary);
    if (summary.selectedCount === 0 || !summary.canStyleLine) {
      setLineDashMenuOpen(false);
      setLineWidthMenuOpen(false);
    }
    if (summary.selectedCount === 0 || !summary.canStyleFill) {
      // Closing the panel unmounts the palette, and the palette drops its own preview on unmount —
      // so this is also what stops an unconfirmed preview from outliving the selection it was
      // started on.
      setColorStylePanel((current) => (current === "fill" ? null : current));
    }
  }, [setColorStylePanel, setLineDashMenuOpen, setLineWidthMenuOpen]);

  const applyInlineFormat = (command: "color" | "backgroundColor" | "fontFamily" | "fontSize" | "fontSizeStep" | "lineHeight" | "boxedPaddingY" | "boxedVariant" | "boxedRoundness", value: string, options?: { restoreFocus?: boolean; focusOnly?: boolean }) => {
    if (!canUseTextToolbar) {
      return false;
    }
    if (options?.focusOnly && textToolbar.target !== "document") return false;
    if (command === "fontFamily") saveEditorFontFamilyPreference(value);
    // 数式の入力欄で範囲を選んでいれば、フォントはその範囲だけに付ける (数式の外側の本文には付けない)。
    if (command === "fontFamily" && applyFontToInlineMathSelection(value, inlineMathFontTargetRef.current)) {
      return true;
    }

    const detail = { command, value, target: textToolbar.target, ...options, focusBlockId: null as string | null };
    window.dispatchEvent(new CustomEvent(FORMAT_TEXT_EVENT, { detail }));
    return textToolbar.target !== "document" || detail.focusBlockId !== null;
  };

  const applyLineHeight = (value: string, { updateInput = true }: { updateInput?: boolean } = {}): boolean => {
    if (!canUseLineHeight) {
      return false;
    }
    const nextLineHeight = normalizeLineHeight(value);
    if (!nextLineHeight) {
      setLineHeightInputError(t("format.lineHeight.inputError", { min: MIN_LINE_HEIGHT, max: MAX_LINE_HEIGHT }));
      return false;
    }
    setLineHeight(nextLineHeight);
    if (updateInput) setLineHeightInput(nextLineHeight);
    setLineHeightInputError(null);
    applyInlineFormat("lineHeight", nextLineHeight);
    return true;
  };

  const applyBoxedTextPaddingY = (paddingY: number) => {
    const nextPaddingY = clampBoxedTextPaddingY(paddingY);
    setBoxedTextPaddingY(nextPaddingY);
    rememberBoxedFormat({ paddingY: nextPaddingY });
    applyInlineFormat("boxedPaddingY", String(nextPaddingY));
  };

  const applyBoxedTextRoundness = (roundness: number) => {
    const nextRoundness = clampBoxedTextRoundness(roundness);
    setBoxedTextRoundness(nextRoundness);
    rememberBoxedFormat({ roundness: nextRoundness });
    applyInlineFormat("boxedRoundness", String(nextRoundness));
  };

  const toggleBoxedText = () => {
    if (!canUseTextToolbar) {
      return;
    }

    if (boxedTextActive) {
      runEditCommand("boxed");
    } else {
      // Insert reusing the last applied format + padding (not a reset to a plain 0pt
      // frame). boxedVariant/boxedPaddingY both use "set" mode, which adds the boxed
      // mark and merges the attrs, so the new box matches the previous insert.
      const variant = normalizeBoxedTextVariant(getLastBoxedFormat().variant) ?? "frame";
      if (variant !== "frame") {
        applyInlineFormat("boxedVariant", variant);
      }
      if (variant === "oval") {
        applyInlineFormat("boxedRoundness", String(clampBoxedTextRoundness(getLastBoxedFormat().roundness)));
      }
      applyInlineFormat("boxedPaddingY", String(clampBoxedTextPaddingY(getLastBoxedFormat().paddingY)));
    }
    setBoxedTextMenuOpen(false);
  };

  const selectBoxedTextVariant = (variant: BoxedVariant) => {
    if (!canUseTextToolbar) {
      return;
    }

    const nextVariant = normalizeBoxedTextVariant(variant) ?? "frame";
    setBoxedTextVariant(nextVariant);
    if (boxedTextActive && boxedTextVariant === nextVariant) {
      runEditCommand("boxed");
      setBoxedTextMenuOpen(false);
      return;
    }

    rememberBoxedFormat({ variant: nextVariant });
    applyInlineFormat("boxedVariant", nextVariant);
  };

  const noteSearch: NoteSearch = {
    words: searchWords, change: changeSearchWords, looking: setSearching, doc: shownDocument, selected: selectedId, select: setSelectedId,
    hidden: { blocks: problemDisplayEditing.hiddenBlockIds, shapes: problemDisplayEditing.hiddenShapeIds, before: aiResultOnlyTargets },
    handwriting: embeddedHost?.handwriting,
  };
  const replaceTextFlow = useCallback((
    previousIds: string[],
    nextBlocks: TextFlowBlock[],
    context?: TextFlowChangeContext,
    options?: TextFlowReplaceOptions,
  ) => {
    commitDocumentChange((current) => {
      const content = replaceTopLevelTextFlowBlocks(current.content, previousIds, nextBlocks);
      if (content === current.content) {
        return current;
      }

      return {
        ...current,
        content,
        updatedAt: new Date().toISOString(),
      };
    }, {
      // ページを跨いで分割されたブロックへの編集だけは遅らせない (`PageCanvasEditor` が
      // 同じタスクの中でページ割りを取り直す)。
      deferRender: options?.immediateRender !== true,
      ...(context?.historyGroup ? { historyGroup: context.historyGroup } : {}),
    });
  }, [commitDocumentChange]);

  const reportIssue = () => {
    window.open(REPORT_ISSUE_FORM_URL, "_blank", "noopener,noreferrer");
  };

  const {
    openWorkspaceScreen,
    openCreatedDocument,
    createDocumentTab,
    createDocumentTabInWorkspace,
    createWhiteboardDocumentTab,
    createDocumentTabFromTemplate,
    newlyCreatedFileId,
    duplicateActiveDocument,
    openDocumentListDialog,
    closeDocumentTab,
    openDocumentFromList,
    duplicateDocumentFromList,
    deleteDocumentFromList,
    deleteActiveDocument
  } = useWorkspaceDocumentCommands({
    recordUnsupportedFile,
    confirmDuplicate: async fileId => {
      if (isUnsupportedFile(fileId)) return confirmIncompleteCopy();
      if (fileId === activeFileIdRef.current) return true;
      const loaded = await loadDocumentByFileIdWithRecovery(fileId);
      return loaded.ok && loaded.readOnlyReason ? confirmIncompleteCopy() : true;
    },
    deleteAiDataForDocument,
    openFileIds,
    activeFileId,
    documentMetadatas,
    workspaceReady,
    embeddedHostRef,
    documentRef,
    activeFileIdRef,
    openFileIdsRef,
    untouchedNewDocumentsRef,
    mcpPreviewBusyRef,
    workspaceReadyRef,
    editorTabViewStateByFileIdRef,
    textSelectionBookmarkRef,
    cancelPendingAutosaveRef,
    flushOverlayChanges,
    saveCurrentDocumentBeforeReplacement,
    saveCurrentDocumentRecord,
    runDocumentReplacement,
    rememberLeavingEditorTabViewState,
    prepareIncomingEditorTabViewState,
    openDocumentInWorkspace,
    saveWorkspaceState,
    refreshDocumentMetadatas,
    setOpenFileIds,
    setActiveFileId,
    setWorkspaceReady,
    setActiveMenu,
    setDocumentListOpen,
    setSaveState,
    setStatusMessage,
    showCreatedMaterialLocation: setCreatedMaterialNotice,
    t,
    tEditor
  });
  // 「新規教材」のメニュー (Word風は Backstage の「新規」) を開いている間だけ、作成先に選べるワークスペースを読む。
  const newMaterialTargets = useNewMaterialTargets(
    !isEmbedded && workspaceReady && (newDocMenuOpen || (ribbonBackstageOpen && ribbonBackstageState.section === "new")),
    documentMetadatas.find((item) => item.fileId === activeFileId),
  );

  /** The document as a copy needs it: the pictures of a shared one are in it. */
  const exportWholeDocument = async () => documentSessionRef.current?.exportDocument?.() ?? documentRef.current;
  const {
    importNotice,
    extensionImportBusy, folderProgress, folderResult, setFolderResult,
    setImportNotice,
    runExtensionItem,
    documentTextCopyFallback,
    setDocumentTextCopyFallback,
    exportJson,
    copyDocumentText,
    importFile,
    openExternalDocument,
    importDocumentFileWithResult,
  } = useDocumentFileCommands({
    recordUnsupportedFile,
    confirmIncompleteCopy: figureWarning ? confirmIncompleteCopy : undefined,
    documentRef,
    exportDocument: exportWholeDocument,
    embeddedHostRef,
    workspaceReady,
    activeFileId,
    flushOverlayChanges,
    openCreatedDocument,
    runDocumentReplacement,
    setOpenFileIds,
    setActiveFileId,
    setActiveMenu,
    setSaveState,
    setStatusMessage,
    announceRecovery,
    insertIntoDocument: (source) => problemLibraryInsert.insert(source, problemLibraryInsert.destination?.defaultPosition ?? { at: "end" }, { includeSolution: true }),
    showCreatedMaterialLocation: setCreatedMaterialNotice,
    showMaterialLinkFailure: setMaterialLinkFailure,
    DOCUMENT_BLOCK_OPERATION_PORTS,
    tEditor,
    tChrome: t,
  });
  const importFiles = async (request: ImportRequest, report: (progress: string) => void, signal: AbortSignal): Promise<ImportOutcome> => {
    const { kind, place, files } = request;
    if (place === "fresh" && embeddedHost?.imports) return embeddedHost.imports.importFresh(request, report, signal);
    if (kind !== "image") return importFile(files[0], place, report, signal);
    // The tools of a note place the pictures, as they do those which are dropped on it.
    if (notebookActive && embeddedHost?.notebook) window.dispatchEvent(new CustomEvent("sigma-photo-files", { detail: files }));
    else requestOverlayImages(files);
    return "imported";
  };

  useLayoutEffect(() => { workspaceDocumentActionsRef.current = { open: openDocumentInWorkspace, close: closeDocumentTab }; }, [closeDocumentTab, openDocumentInWorkspace]);
  useExternalDocumentOpen(isDesktopApp && workspaceReady && paneFocused, openExternalDocument, (error) => {
    setStatusMessage(error instanceof Error ? error.message : tEditor("status.fileOpenFailed"));
  });

  useDesktopMenuActions({
    isDesktopApp: isDesktopApp && paneFocused,
    isModalSurfaceOpen,
    isImeCompositionActive,
    runShortcutCommandRef,
    createDocumentTab,
    openImport,
    openOutput: openPrintPreview,
    setDesktopSettingsUpdateCheckRequest,
    setDesktopSettingsOpen
  });

  useEffect(() => {
    if (isEmbedded) {
      return;
    }

    return registerDocumentStorageSynchronization({
      activeFileIdRef,
      documentRef,
      lastSyncedDocumentRef,
      documentObservedRevisionRef,
      selectedIdRef,
      openFileIdsRef,
      workspaceReadyRef,
      externalChangeFileIdsRef,
      pendingAutoAppliedWritesByFileRef,
      inFlightSavePromiseRef,
      successfulDocumentSavesRef,
      documentStorageChangeProcessorRef,
      blockOperationPorts: DOCUMENT_BLOCK_OPERATION_PORTS,
      refreshDocumentMetadatas,
      refreshMcpEditProposals,
      switchAwayFromDeletedFile,
      loadWorkspaceDocument,
      isCurrentDocumentDirty,
      runDocumentReplacement,
      applyAutoApprovedExternalDocument,
      applyMergedExternalDocument,
      setOpenFileIds,
      setActiveFileId,
      saveWorkspaceState,
      setSaveState,
      setStatusMessage,
      addUnopenedBackup,
      setDegradedWatcherScopes,
      dispatchDocumentStorageChange,
      tEditor,
    });
  }, [
    applyAutoApprovedExternalDocument,
    applyMergedExternalDocument,
    dispatchDocumentStorageChange,
    isCurrentDocumentDirty,
    isEmbedded,
    loadWorkspaceDocument,
    refreshDocumentMetadatas,
    refreshMcpEditProposals,
    runDocumentReplacement,
    saveWorkspaceState,
    setSaveState,
    setStatusMessage,
    addUnopenedBackup,
    switchAwayFromDeletedFile,
  ]);
  useForgetOpenedBackups(activeFileId, openFileIds);

  const titleBeforeEditRef = useRef<{ fileId: string; title: string } | null>(null);
  const updateMetadata = (metadata: SigmaDocument["metadata"]) => {
    commitDocumentChange((current) => ({
      ...current,
      metadata,
      updatedAt: new Date().toISOString(),
    }));
  };

  const updateDocumentTitle = (title: string) => {
    const fileId = activeFileIdRef.current;
    const { metadata } = documentRef.current;
    if (titleBeforeEditRef.current?.fileId !== fileId) titleBeforeEditRef.current = { fileId, title: metadata.title };
    updateMetadata({ ...metadata, title });
  };

  const commitDocumentTitle = async () => {
    const fileId = activeFileIdRef.current;
    const current = documentRef.current;
    const file = documentMetadatas.find((item) => item.fileId === fileId);
    const before = titleBeforeEditRef.current;
    titleBeforeEditRef.current = null;
    const renamed = before?.fileId === fileId && before.title !== current.metadata.title;
    // Renamed in the library, a shared material is listed under another name than its title. Leaving the field with
    // the title as it was must not number it: the catalog takes every change of the title as a rename.
    if (file && (renamed || !file.sharing) && current.metadata.title !== file.title && isDocumentTitleExplicit(current.metadata.title)) {
      const title = availableDocumentTitle(current.metadata.title, documentMetadatas, { ...file, excludeFileId: fileId });
      if (title !== current.metadata.title) updateMetadata({ ...current.metadata, title });
    }
    // Renaming is a completed user action. Persist it, including any in-flight
    // autosave, before a workspace refresh can display the previous ledger title.
    if (workspaceReady && await saveCurrentDocumentBeforeReplacement()) {
      await refreshDocumentMetadatas();
    }
  };

  const updatePageLayoutAndMetadata = (pageLayout: PageLayout, metadata: SigmaDocument["metadata"]) => {
    const normalizedLayout = expandMarginsForRunningRegions(normalizePageLayout(pageLayout));
    const issues = getPageLayoutIssues(normalizedLayout);
    if (issues.length > 0) {
      // コードで返るので、表示は `shape` 辞書で行う。
      setStatusMessage(formatSigmaValidationCode(issues[0], { min: MIN_PAGE_BODY_HEIGHT_MM }, tShape));
      return;
    }

    commitDocumentChange((current) => {
      const withLayout = ensurePageLayout(current);
      const switchingToWhiteboard = isWhiteboardPageLayout(normalizedLayout)
        && !isWhiteboardPageLayout(withLayout.pageLayout);
      // 絞り込み中の実測は隠した領域を抜いた紙面のもの。図形の座標は、ふだんの紙面の推定でそろえる。
      const preparedDocument = switchingToWhiteboard
        ? convertOverlayToWhiteboard(withLayout, problemDisplayActive ? undefined : measuredBodyBlockRectsRef.current)
        : ensureOverlayAnchorOffsets(withLayout, aiLockedTargetsRef.current.resultOnlyShapeIds);
      const overlay = preparedDocument.pageLayout?.overlay ?? normalizedLayout.overlay;
      return {
        ...preparedDocument,
        pageLayout: {
          ...normalizedLayout,
          overlay,
        },
        metadata,
        updatedAt: new Date().toISOString(),
      };
    });
    if (!commentsInRail && isWhiteboardPageLayout(normalizedLayout) && !isWhiteboardDocument) {
      setCommentsPanelOpen(false);
    }
  };

  const handleCanvasHeadingCommand = useStableCallback((request: TextFlowHeadingCommandRequest): boolean =>
    handleHeadingCommandAutoNumbering(documentRef.current, updatePageLayoutAndMetadata, request));

  const {
    aiApplyAnimation,
    aiEditPreviewClearRequest,
    clearAiEditPreview,
    applyAiEditPreviewGroup,
    forceApplyStaleProposals,
    applyAllAiEditPreviewGroups,
    dismissAiEditPreviewGroup,
    discardStaleProposals,
    rebaseStaleProposals,
    restoreProposalFromHistory,
    revertAppliedProposals,
  } = useAiProposalActions({
    document,
    getDocument: getCurrentSessionDocument,
    activeFileId,
    activeDocumentRevision,
    activeFileIdRef,
    selectedIdRef,
    lastSyncedDocumentRef,
    metadataByFileId,
    aiEditPreviewGroups,
    staleProposalGroups,
    aiProposalPresentation,
    mcpProposalCitations,
    locallyResolvedProposalIdsRef,
    mcpPreviewBusyRef,
    setMcpPreviewBusy,
    finishMcpPreviewBusy,
    beginDocumentWrite: beginAiDocumentWrite,
    endDocumentWrite: endAiDocumentWrite,
    subscribeSessionApprovals: (listener) => documentSessionRef.current?.subscribeApprovals?.(listener),
    flushOverlayChanges,
    inFlightSavePromiseRef,
    isCurrentDocumentDirty,
    saveCurrentDocumentRecord,
    setSaveState,
    setStatusMessage,
    refreshDocumentMetadatas,
    refreshMcpEditProposals,
    dispatchDocumentStorageChange,
    updateVersionHistoryCaptureStatus,
    applyAiApprovedDocument,
    revertSessionProposals: async (ids: string[]) => {
      const session = documentSessionRef.current;
      if (!session) return undefined;
      flushOverlayChanges();
      return (await session.restoreOperations?.(ids)) ?? false;
    },
    resetEditorDocument,
    scheduleAutosaveRetry,
    announceRecovery,
    t,
  });

  useLayoutEffect(() => { surfacePreviewClearRef.current = clearAiEditPreview; }, [clearAiEditPreview]);
  const openVersionHistory = () => {
    if (versionHistoryRestoring) return;
    if (versionHistoryOpen) {
      setVersionHistoryOpen(false);
      setVersionHistoryPreviewState(null);
      return;
    }
    applyAiSurface({ displayMode: "sidebar", aiSidebarOpen: false, aiInlineOpen: false });
    setRightDock(closeRightDock);
    setCommentsPanelOpen(false);
    setVersionHistoryOpen(true);
  };

  const handleVersionHistoryPreviewChange = useCallback((version: VersionHistorySelection | null) => {
    // 版を見ている間は編集面を外す。教材を離れるときと同じく、待っている図形の編集と 3D 図の絵を先に片付ける。
    // 隣に並ぶ教材は編集が続いているので、この教材の紙面だけに知らせる。
    if (version) settleOwnSurfaces(ownSurfaces);
    setVersionHistoryRestoreError(null);
    setVersionHistoryConfirmingSharedRestore(false);
    setVersionHistoryPreviewState(version
      ? { fileId: activeFileIdRef.current, version }
      : null);
  }, [ownSurfaces, setVersionHistoryRestoreError, setVersionHistoryPreviewState]);

  // R2: clicking an in-body AI run-anchor widget for a background room should
  // bring that room's log into view — promote to the docked sidebar (works
  // regardless of whichever surface/room is currently showing) and tell
  // AiEditPanel which room to select once it (re)mounts in sidebar mode.
  const [aiFocusRoomRequest, setAiFocusRoomRequest] = useState<{ roomId: string; seq: number } | null>(null);
  const focusAiSession = useCallback((roomId: string) => {
    setVersionHistoryOpen(false);
    setAiFocusRoomRequest({ roomId, seq: Date.now() });
    applyAiSurface(promoteToSidebar());
  }, [applyAiSurface, promoteToSidebar, setVersionHistoryOpen]);

  // AIタスクDockの「他のドキュメント」行: その教材へ移り、部屋があればAIチャットでも開く。
  // 移動に失敗した (保存できない・読み込めない) ときは、元の教材でチャットを開かない。
  const openAiTaskDocument = useCallback(async (fileId: string, roomId: string | null) => {
    await openDocumentInWorkspace(fileId);
    if (roomId && activeFileIdRef.current === fileId) {
      focusAiSession(roomId);
    }
  }, [focusAiSession, openDocumentInWorkspace]);
  const otherDocumentsForAiTasks = useMemo(() => ({
    pendingProposals: mcpEditProposals,
    resolveDocumentTitle: (fileId: string) => metadataByFileId.get(fileId)?.title || tE("shell.untitledDocument"),
    onOpen: (fileId: string, roomId: string | null) => { void openAiTaskDocument(fileId, roomId); },
  }), [mcpEditProposals, metadataByFileId, openAiTaskDocument, tE]);

  // AIパネル(inline/sidebar)が参照ハイライトを表示すべき状態か。
  const aiReferenceHighlightActive = useMemo(
    () =>
      (aiDisplayMode === "inline" && (aiInlineOpen || aiInlineRunAnchor !== null)) ||
      (aiDisplayMode === "sidebar" && aiSidebarOpen),
    [aiDisplayMode, aiInlineOpen, aiInlineRunAnchor, aiSidebarOpen],
  );

  const pinAiTextSelectionReference = useMemo(
    () => aiEditReference?.kind === "textSelection" &&
      !!aiEditReference.textRange &&
      aiReferenceHighlightActive,
    [aiEditReference, aiReferenceHighlightActive],
  );

  useEffect(() => {
    // 永続ハイライトが必要な pinned textSelection だけを通知する。暗黙のライブ選択は
    // ブラウザの通常の青い selection が示すため、Decoration を重ねない。
    const anchors: SigmaTextRangeCommentAnchor[] = [];
    if (aiReferenceHighlightActive) {
      for (const pinned of aiEditPinnedReferences) {
        if (pinned.kind === "textSelection" && pinned.textRange) {
          anchors.push(pinned.textRange);
        }
      }
    }
    window.dispatchEvent(new CustomEvent(AI_REFERENCE_TEXT_RANGE_EVENT, { detail: { anchors } }));
    return () => {
      window.dispatchEvent(new CustomEvent(AI_REFERENCE_TEXT_RANGE_EVENT, { detail: { anchors: [] } }));
    };
  }, [AI_REFERENCE_TEXT_RANGE_EVENT, aiEditPinnedReferences, aiReferenceHighlightActive]);

  // ピン留めした textSelection の textRange は、pinした時点のブロック内容に対する文字
  // オフセットのスナップショット。このコードベースには、編集トランザクションに合わせて
  // コメントの textRange オフセットを追従させる仕組みは存在しない (コメント自体も
  // isCommentAnchorOrphan でブロックの有無だけを見ており、オフセットのズレは検出しない
  // — 再利用できる「リマップ機構」はない)。そのため、pin後にブロック内容が変わって
  // オフセットの意味が変わってしまった場合は、ハイライト/送信内容がズレたまま古い
  // textRange を使い続けるより安全側に倒し、その textRange だけを破棄する
  // (selectedText/mathTexはpin時点の内容としてそのまま送り続けられる)。
  useEffect(() => {
    reconcileAiEditPinnedReferenceTextRanges(document, aiEditPinnedReferences);
  }, [
    aiEditPinnedReferences,
    document,
    reconcileAiEditPinnedReferenceTextRanges,
  ]);

  // useCallback 必須。素の関数だと毎描画で identity が変わり、PageCanvasEditor へ渡る
  // selection 拡張が作り直され、その選択 effect の state 更新がまた EditorShell を描画する
  // — 何もしていなくても回り続けるループの起点になる (WI-2)。
  const requestAiEditWithReference = useCallback((
    reference: AiEditReference,
    anchor?: { left: number; top: number } | null,
    overlayPreview?: AiEditShapeOnlyPreview,
  ) => {
    const pinResult = pinAiEditPinnedReference(reference, overlayPreview);
    const requestPlan = deriveAiReferenceRequestPlan({
      reference,
      pinOutcome: pinResult.outcome,
      displayMode: aiDisplayMode,
      inlineOpen: aiInlineOpen,
      sidebarOpen: aiSidebarOpen,
      anchor,
      selectedId: selectedIdRef.current,
      t: tAi,
    });
    // 既にAI面 (inline/sidebarのどちらか) が開いていれば、そこへ追加pinするだけに留める。
    // openAiInline は毎回 aiInlineSessionId をbumpしてAiEditPanelを作り直す(=composerが
    // 消える)ため、2件目以降のピン留めでこれを呼ぶと「入力中の指示文が消える」事故になる。
    // 面がまだ何も開いていないときだけ、新規セッションとして inline を開く。
    if (requestPlan.surfaceAction === "openInline") {
      openAiInline(requestPlan.inlineAnchor);
    }
    // 図形参照をpinしたときはoverlay選択を維持する。本文ブロックを選択し直すと
    // overlay snapshotの元になった図形選択が解除され、直後の追加操作も失われる。
    if (requestPlan.selectionAction.type === "selectBlock") {
      selectedIdRef.current = requestPlan.selectionAction.targetId;
      setSelectedId(requestPlan.selectionAction.targetId);
    }
    setStatusMessage(requestPlan.statusMessage);
  }, [aiDisplayMode, aiInlineOpen, aiSidebarOpen, deriveAiReferenceRequestPlan, openAiInline, pinAiEditPinnedReference, setSelectedId, setStatusMessage]);

  // 範囲スクリーンショットの「AIに聞く」。撮った画像を入力欄へ添え、AI面がまだ無ければ
  // 選んだ範囲のそばにインラインで開く。開いていれば添えるだけにして、打ちかけの指示文を消さない
  // (openAiInline は会話の入力欄を作り直す)。
  const requestAiEditWithScreenshot = useCallback((
    attachment: AiEditAttachment,
    anchor: { left: number; top: number },
  ) => {
    addAiPendingAttachment(attachment);
    const activeSurfaceOpen = (aiDisplayMode === "inline" && aiInlineOpen)
      || (aiDisplayMode === "sidebar" && aiSidebarOpen);
    if (!activeSurfaceOpen) {
      openAiInline(anchor);
    }
  }, [addAiPendingAttachment, aiDisplayMode, aiInlineOpen, aiSidebarOpen, openAiInline]);

  const updateAiEditReferenceCandidate = useCallback((reference: AiEditReference | null) => {
    if (!reference && pinAiTextSelectionReference) {
      return;
    }
    setAiEditReference(reference);
  }, [pinAiTextSelectionReference]);

  const updatePageLayout = (pageLayout: PageLayout, options?: PageLayoutChangeOptions) => {
    const normalizedLayout = expandMarginsForRunningRegions(normalizePageLayout(pageLayout));
    const issues = getPageLayoutIssues(normalizedLayout);
    if (issues.length > 0) {
      // コードで返るので、表示は `shape` 辞書で行う。
      setStatusMessage(formatSigmaValidationCode(issues[0], { min: MIN_PAGE_BODY_HEIGHT_MM }, tShape));
      return;
    }

    commitDocumentChange((current) => {
      const withLayout = ensurePageLayout(current);
      const switchingToWhiteboard = isWhiteboardPageLayout(normalizedLayout) && !isWhiteboardPageLayout(normalizePageLayout(withLayout.pageLayout));
      // 絞り込み中の実測は隠した領域を抜いた紙面のもの。図形の座標は、ふだんの紙面の推定でそろえる。
      const preparedDocument = switchingToWhiteboard
        ? convertOverlayToWhiteboard(withLayout, problemDisplayActive ? undefined : measuredBodyBlockRectsRef.current)
        : ensureOverlayAnchorOffsets(withLayout, aiLockedTargetsRef.current.resultOnlyShapeIds);
      const overlay = preparedDocument.pageLayout?.overlay ?? normalizedLayout.overlay;
      return {
        ...preparedDocument,
        pageLayout: {
          ...normalizedLayout,
          overlay,
        },
        updatedAt: new Date().toISOString(),
      };
      // running region (ヘッダ / フッタ) の overlay もここを通る。`writeOverlay` と
      // 同じ解決を使わないと、そちらに属する図形を含む混在操作だけ 2 エントリになる。
    }, resolveOverlayCommitOptions(options));
    if (!commentsInRail && isWhiteboardPageLayout(normalizedLayout) && !isWhiteboardDocument) {
      setCommentsPanelOpen(false);
    }
    if (options?.silent) {
      return;
    }
    setStatusMessage(tEditor("status.pageSetupUpdated"));
  };

  const resizeOutline = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setOutlineOpen(true);

    const startX = event.clientX;
    const startWidth = outlineWidth;

    const clampWidth = (width: number) => {
      const reservedWidth = MIN_EDITOR_WIDTH_WHILE_RESIZING_OUTLINE
        + (rightDock.open ? rightDockWidth : 0);
      const availableWidth = window.innerWidth - reservedWidth;
      const maxWidth = Math.min(MAX_OUTLINE_WIDTH, Math.max(MIN_OUTLINE_WIDTH, availableWidth));
      return Math.min(maxWidth, Math.max(MIN_OUTLINE_WIDTH, width));
    };

    const handleMouseMove = (moveEvent: globalThis.MouseEvent) => {
      setOutlineWidth(clampWidth(startWidth + moveEvent.clientX - startX));
    };

    const handleMouseUp = () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
      window.document.body.classList.remove("is-resizing-outline");
    };

    window.document.body.classList.add("is-resizing-outline");
    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  };

  useEditorCommandRouting({
    configuration: { customCommands: runtimeCommands, shortcutOverrides, commandSettingsLoaded, commandSettingsError },
    keyboard: {
      whiteboard: isWhiteboardDocument,
      isModalSurfaceOpen,
      uiLayoutMode: uiLayoutPreference.mode,
      hasOverlaySelection,
      overlaySelectionLocked: overlaySelection.locked,
      blockedOverlaySelection: aiLockedOverlaySelection,
      overlayModeStatus,
    },
    runShortcutCommandRef,
    toggleRibbonCollapseRef,
    actions: {
      text: {
        runEditCommand, toggleBoxedText, applyTextStyle, applyBlockStructure, applyTextAlign, applyLineHeight,
        applyInlineFormat, getActiveTextTarget, insertInlineMath, setFontFamily,
        setTextFontSize, setTextColor, setTextBackgroundColor,
      },
      overlay: {
        runOverlayCommand, requestOverlayAction, applyOverlayStyle, fillColorPatch,
        setStrokeColor, imageInputRef,
      },
      menus: {
        closeTransientCommandSurfaces, setFontFamilyMenuOpen, setLineHeightMenuOpen,
        setLineHeightCustomOpen, setTextAlignMenuOpen, setLineDashMenuOpen,
        setLineWidthMenuOpen, setLineEndpointMenu,
      },
      application: {
        undoDocumentChange, redoDocumentChange, createDocumentTab, openDocumentListDialog,
        duplicateActiveDocument, openImport, addBlock, setSearchOpen, setOutlineOpen, applyZoom,
        resetZoom, setSettingsFocusEntryId, setCommandPaletteOpen, openPrintPreview,
        toggleCommentsPanel, openOutlineDock, promoteAiToSidebar, setAiSettingsOpen,
        setPageSettingsOpen, openCommandSettings, setMaterialLibraryOpen, setStatusMessage,
        tEditor,
      },
    },
  });

  useEffect(() => {
    const handleInlineShortcut = (event: KeyboardEvent) => {
      if (!ownsWorkspaceInput()) return;
      if (!isInlineToggleShortcut(event) || event.repeat) {
        return;
      }
      if (
        commandSettingsOpen ||
        texCommandReferenceOpen ||
        !commandSettingsLoaded ||
        commandSettingsError ||
        pageSettingsOpen ||
        documentListOpen ||
        previewOpen ||
        importWanted ||
        aiSettingsOpen ||
        desktopSettingsOpen ||
        materialLibraryOpen ||
        ribbonBackstageOpen ||
        commandPaletteOpen
      ) {
        return;
      }
      // Defer to a user-rebound command on ⌘K/Ctrl+K: the command-shortcut listener
      // shares this capture phase and stopPropagation won't stop a sibling listener,
      // so without this the same keystroke would both run the command and toggle.
      if (findCommandByShortcut(event, shortcutOverrides, runtimeCommands)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const next = toggleSurface({ displayMode: aiDisplayMode, aiSidebarOpen, aiInlineOpen });
      if (!next.aiInlineOpen && !next.aiSidebarOpen) {
        closeAiSurface();
      } else if (next.displayMode === "inline") {
        openAiInline(null);
      } else {
        setVersionHistoryOpen(false);
        applyAiSurface(next);
      }
    };
    window.addEventListener("keydown", handleInlineShortcut, true);
    return () => window.removeEventListener("keydown", handleInlineShortcut, true);
  }, [ownsWorkspaceInput, aiDisplayMode, aiSidebarOpen, aiInlineOpen, applyAiSurface, closeAiSurface, openAiInline, commandSettingsOpen, texCommandReferenceOpen, commandSettingsError, commandSettingsLoaded, pageSettingsOpen, documentListOpen, previewOpen, importWanted, aiSettingsOpen, desktopSettingsOpen, materialLibraryOpen, ribbonBackstageOpen, commandPaletteOpen, runtimeCommands, shortcutOverrides, isInlineToggleShortcut, toggleSurface]);

  // 導出は毎回新しい配列を作るので、useMemo の中で 1 回だけ呼ぶ。裸で呼ぶと本文と無関係な
  // 再レンダー (メニュー・選択・フォーカス) のたびに nodes の参照が変わり、タイトル・タブ・
  // アウトラインの DocumentTitleText の memo が全部外れる。
  const documentTitle = useMemo(() => resolveDocumentTitleContent(document), [document]);
  const resolvedDocumentTitle = documentTitle.text;
  // 問題ライブラリの問題を、いま開いている教材の選んだ位置へ入れる (新しい教材として開く経路は従来どおり)。
  const problemLibraryInsert = useProblemLibraryInsert({
    active: problemLibraryOpen || importWanted !== null, document, title: resolvedDocumentTitle, selectedId: importWanted?.below ?? selectedId, writable: sessionWritable,
    commitDocumentChange, selectedIdRef, setSelectedId, setSelectedInlineMath, setStatusMessage,
    clock: DOCUMENT_BLOCK_OPERATION_PORTS, tRender: tE, tEditor,
  });
  const [titleInputFocused, setTitleInputFocused] = useState(false);
  // A field disabled while it has the focus is left without a blur event.
  const titleSession = titleInputFocused && !documentWriteBlocked ? documentSession : undefined;
  useEffect(() => titleSession?.editTitle?.(), [titleSession]);
  const titleInputValue = titleInputFocused ? documentTitleInputValue(document.metadata.title) : documentTitleInputValue(document.metadata.title) || resolvedDocumentTitle;
  // 数式を含むタイトルは、非フォーカス時だけリッチ表示を入力欄に重ねる。この state は JSX でしか
  // 読まない — effect の依存に入力まわりの state を置くと「1 文字しか打てない」事故を再発させる。
  // 明示タイトルの入力欄には保存値がそのまま出る (正規化前) ので、重ねる側も同じ文字列から
  // 読む。派生タイトルは入力欄の値が導出結果そのものなので、潰していないノード列を使う。
  // 条件を 2 箇所に書くと必ずずれるので 1 変数に畳んでいる。
  const titleRichNodes = isDocumentTitleExplicit(document.metadata.title)
    ? parseDocumentTitleInlineNodes(titleInputValue)
    : documentTitle.nodes;
  const showRichTitle = !titleInputFocused && titleRichNodes !== null;

  // 記録済みの失敗は、その教材がアクティブな間だけ画面に出す (他の教材を開いている
  // 間は残っていても無害。次にその教材を開こうとした時点で読み直して更新される)。
  const activeDocumentOpenFailure = documentOpenFailure?.fileId === activeFileId ? documentOpenFailure : null;
  // 新しい教材は、直前に開いていた教材の用紙設定で作る (読み込み前・開けなかった教材は元にしない)。
  useRememberNewDocumentPageSetup(document, workspaceReady && !isEmbedded && !activeDocumentOpenFailure);
  // ページ編集面が実際に描かれる条件。ステータスバーのページ数もこれを見る
  // （描かれていないのに前の教材のページ数を出さないため。onPageCountChange は
  // アンマウントでは呼ばれない）。
  // 差し替えの間もペンの画面は閉じない。閉じると、その間に書いた線を受け取れない (MISS.md R41)。
  const notebookActive = writing && (!isWhiteboardDocument || !!embeddedHost?.notebook) && (sessionEditable || !!embeddedHost?.waiting)
    && !versionHistoryPreviewActive;
  const pageEditorMounted = workspaceReady && !activeDocumentOpenFailure && !versionHistoryPreviewActive;
  // 次の白紙が出てくるのは、iPad のノートのページだけ。書けない共有の教材と、一部だけを見せている間は出さない。
  const addsSheets = notebookActive && !!embeddedHost?.notebook && !isWhiteboardDocument && !problemDisplayActive && sessionWritable;
  useEffect(() => { if (!addsSheets) nextSheets.clear(); }, [addsSheets, nextSheets]);
  const renderNextSheet = useCallback((paper: PaperBelow) => <NextSheet sheets={nextSheets} {...paper}/>, [nextSheets]);
  /** 手書きの道具とページの操作は、縦に1列に並んだ紙で働く。2列で見ていたら、開いている間は1列にして、同じページを見せる。 */
  const openInkTools = (open: boolean) => {
    flushSync(() => setWriting(open));
    if (pageArrangementPreference === "spread") scrollToPage(activePageNumber, "instant");
  };
  const releaseFigures = useCallback(() => requestOverlayAction({ type: "selectShapesForBlocks", blockIds: [] }), [requestOverlayAction]);
  useRequestedDocumentLocation({
    ready: pageEditorMounted, fileId: activeFileId, document, root: editorCanvasElement,
    selectBlock: id => { setSelectedInlineMath(null); setSelectedId(id); },
    revealRegion: bounds => {
      const viewport = editorCanvasElement?.querySelector<HTMLElement>(".whiteboard-page-canvas");
      if (!viewport) return;
      const store = editorStore.getState(), scale = store.zoom / 100;
      store.setWhiteboardPan({ panX: viewport.clientWidth / 2 - (bounds.x + bounds.w / 2) * scale,
        panY: viewport.clientHeight / 2 - (bounds.y + bounds.h / 2) * scale });
    },
    unavailable: () => setStatusMessage(t("collaboration.locationUnavailable")),
  });

  const reloadFailedDocument = useCallback(async () => {
    const failure = documentOpenFailureRef.current;
    if (!failure) {
      return;
    }
    await openDocumentInWorkspace(failure.fileId, {
      saveCurrent: false,
      status: tEditor("status.reopened"),
    });
  }, [documentOpenFailureRef, openDocumentInWorkspace]);

  const openDocumentTabs = useMemo(() => {
    return openFileIds.map((fileId) => {
      const metadata = metadataByFileId.get(fileId);
      if (fileId === activeFileId) {
        return {
          fileId,
          title: resolvedDocumentTitle,
          updatedAt: document.updatedAt ?? metadata?.updatedAt ?? "",
        };
      }

      return {
        fileId,
        title: metadata?.title || tE("shell.untitledDocument"),
        updatedAt: metadata?.updatedAt ?? "",
      };
    });
  }, [activeFileId, document, metadataByFileId, openFileIds, resolvedDocumentTitle, tE]);

  const readPaneZoom = useCallback((fileId: string) => cameraByFileIdRef.current.get(fileId)?.zoom ?? 100, []);
  const readPaneScroll = useCallback((fileId: string) => editorTabViewStateByFileIdRef.current.get(fileId), []);
  const workspacePaneView = useMemo<WorkspacePaneView>(() => ({
    zoom,
    showComments: commentsPanelOpen,
    commentsInRail: isDesktopApp && !isEmbedded,
    commentView,
    commentUserId,
    commentAuthor,
    scrollFor: readPaneScroll,
    zoomFor: readPaneZoom,
  }), [commentAuthor, commentUserId, commentView, commentsPanelOpen, isDesktopApp, isEmbedded, readPaneScroll, readPaneZoom, zoom]);

  usePersistentPaneLifecycle(activeFileId, workspaceReady, {
    save: attemptBoundarySave, dirty: isCurrentDocumentDirty, cleanup: cleanupUntouchedDraftsBeforeClose, close: closeDocumentTab,
  });
  const aiRoomTitles = useAiWorkspaceTabTitles();
  const workspaceTabsRow = isEmbedded ? null : (
    <WorkspaceTabStrip
      newlyCreatedFileId={newlyCreatedFileId}
      aiRoomTitles={aiRoomTitles}
      layout={workspaceLayout}
      metadata={documentMetadatas}
      activeFileId={activeFileId}
      loadingFileId={loadingFileId}
      activeDocumentTitle={resolvedDocumentTitle}
      activeDocumentTitleNodes={documentTitle.nodes}
      onActivateTab={activateWorkspaceGroupTab}
      onCloseTab={closeWorkspaceGroupTab}
      onMoveTab={moveWorkspaceGroupTab}
      onSplitTab={splitWorkspaceGroupTab}
      onFocusGroup={focusWorkspaceGroup}
    />
  );

  const pageNavigatorScale = Math.min(
    PAGE_NAVIGATOR_MAX_SCALE,
    Math.max(
      PAGE_NAVIGATOR_MIN_SCALE,
      (outlineWidth - PAGE_NAVIGATOR_SCALE_GUTTER_PX) / PAGE_NAVIGATOR_PRINT_PAGE_WIDTH_PX,
    ),
  );
  const pageNavigatorViewportHeight = Math.round(PAGE_NAVIGATOR_PRINT_PAGE_HEIGHT_PX * pageNavigatorScale) + 8;
  const pageNavigatorItemHeight = pageNavigatorViewportHeight + 4;
  const pageNavigatorStyle = {
    "--page-nav-thumbnail-scale": String(pageNavigatorScale),
    "--page-nav-viewport-height": `${pageNavigatorViewportHeight}px`,
    "--page-nav-item-height": `${pageNavigatorItemHeight}px`,
  } as CSSProperties;
  const aiSurface = resolveAiSurface({ displayMode: aiDisplayMode, aiSidebarOpen, aiInlineOpen });

  // ポケットは Backstage が全画面で覆っている間と、埋め込みでは出さない。紙面の高さは
  // `.app-shell[data-pocket]` が `--editor-pocket-height` として全画面の計算へ配る。
  const pocketVisible = !isEmbedded && !ribbonBackstageOpen;
  const pocketPhase = usePocketPhase();

  const workspaceClassName = [
    "workspace",
    showPageNavigator ? "" : "outline-hidden",
    outlineOpen ? "" : "outline-collapsed",
    // 版履歴だけが右の列を使う。右サイドバーは .app-shell の右の列で、本文の列には入らない。
    versionHistoryOpen ? "ai-sidebar-open" : "",
  ].filter(Boolean).join(" ");

  const {
    renderMenuShortcut,
    fontFamilyShortcut,
    paletteEntries,
    runPaletteEntry,
    commandTooltip,
    overlayArrangeShortcutLabels,
  } = useCommandPalette({
    commandPaletteOpen,
    catalog: { customCommands: runtimeCommands, fontLabel: commandFontLabel, shortcutOverrides, shortcutPlatform, isEmbedded, tCommand, tSettings },
    surfaces: {
      setCommandPaletteOpen, setSettingsFocusEntryId, setDesktopSettingsOpen, setExtensionsOpen, setAiSettingsOpen,
      setPageSettingsOpen, setTexEnvironmentSettingsOpen, openCommandSettings,
    },
    runShortcutCommandRef,
  });
  // AI 提案の適用/破棄は文書・提案・実行状態を跨いで書き換える処理なので、依存を全部
  // useCallback へ畳み込むのは現実的でない。呼び出し口だけ identity を固定する
  // (紙面の AI 拡張オブジェクトがこの 2 つを掴んでおり、動くと紙面が毎打鍵で描き直される)。
  // キャンバスへ渡すコールバックは全て安定させる。本文ユニット (memo 済み) の props に
  // そのまま流れるので、ここでインライン arrow を書くと打鍵のたびに全ユニットが描き直される。
  const applyVisibleAiEditPreviewGroup = async (proposalIds: string[]): Promise<AiProposalApplyOutcome> => {
    const webMcpOutcome = await webMcpBridgeRef.current?.applyProposalIds(proposalIds);
    if (webMcpOutcome) {
      return webMcpOutcome;
    }
    return applyAiEditPreviewGroup(proposalIds);
  };
  const dismissVisibleAiEditPreviewGroup = async (proposalIds: string[], reason?: string) => {
    if (webMcpBridgeRef.current?.dismissProposalIds(proposalIds)) {
      return;
    }
    await dismissAiEditPreviewGroup(proposalIds, reason);
  };
  const stableApplyVisibleAiEditPreviewGroup = useStableCallback(applyVisibleAiEditPreviewGroup);
  const stableDismissVisibleAiEditPreviewGroup = useStableCallback(dismissVisibleAiEditPreviewGroup);
  const handleCanvasSelect = useCallback((blockId: string | null) => {
    setSelectedInlineMath(null);
    if (blockId !== selectedIdRef.current) {
      setAiEditReference(null);
    }
    selectedIdRef.current = blockId;
    if (blockId) {
      materialBlockSelectionRef.current = blockId;
    }
    setSelectedId(blockId);
  }, [setAiEditReference, setSelectedId, setSelectedInlineMath]);
  const getWebMcpDocument = useCallback(() => documentRef.current, []);
  const getWebMcpRevision = useCallback(() => documentDirtyRevisionRef.current, []);
  const getWebMcpSelectedBlockId = useCallback(() => selectedIdRef.current, []);
  const webMcpSelectionRef = useRef({ selectedInlineMath, overlaySelection });
  useLayoutEffect(() => {
    webMcpSelectionRef.current = { selectedInlineMath, overlaySelection };
  }, [overlaySelection, selectedInlineMath]);
  const getWebMcpSelection = useCallback(() => {
    const selection = webMcpSelectionRef.current;
    const bookmark = textSelectionBookmarkRef.current;
    const textRange = bookmark
      && bookmark.anchor.kind === "text"
      && bookmark.head.kind === "text"
      && bookmark.anchor.blockId === bookmark.head.blockId
      ? (() => {
          const block = findBlock(documentRef.current, bookmark.anchor.blockId);
          if (!block || (block.type !== "paragraph" && block.type !== "heading")) {
            return null;
          }
          const from = Math.min(bookmark.anchor.offset, bookmark.head.offset);
          const to = Math.max(bookmark.anchor.offset, bookmark.head.offset);
          const text = inlineNodesToPlainText(block.children);
          if (to > text.length) {
            return null;
          }
          return { blockId: block.id, from, to, quote: text.slice(from, to) };
        })()
      : null;
    return {
      blockId: selectedIdRef.current,
      textRange,
      inlineMath: selection.selectedInlineMath
        ? {
            id: selection.selectedInlineMath.id,
            tex: selection.selectedInlineMath.getCanonicalTex?.() ?? selection.selectedInlineMath.tex,
            ...(selection.selectedInlineMath.blockId ? { blockId: selection.selectedInlineMath.blockId } : {}),
          }
        : null,
      overlayShapes: selection.overlaySelection.selectedShapes.map((shape) => ({
        id: shape.id,
        type: shape.type,
        shape,
      })),
    };
  }, []);
  const navigateToWebMcpTarget = useCallback((target: { kind: "block" | "shape"; id: string }) => {
    if (target.kind === "block") {
      handleCanvasSelect(target.id);
      scheduleEditorBlockFocus(target.id);
      return;
    }
    window.requestAnimationFrame(() => {
      const element = window.document.querySelector<HTMLElement>(
        `[data-overlay-shape-id="${CSS.escape(target.id)}"]`,
      );
      element?.scrollIntoView({ block: "center", inline: "center" });
    });
  }, [handleCanvasSelect]);
  const handleDuplicateBlock = useCallback((blockId: string) => {
    commitDocumentChange((current) => duplicateTopLevelBlock(current, blockId));
  }, [commitDocumentChange]);
  const handleMoveBlock = useCallback((blockId: string, direction: "up" | "down") => {
    commitDocumentChange((current) => moveTopLevelBlock(current, blockId, direction));
  }, [commitDocumentChange]);
  const handleAddProblemBlock = useCallback((
    problemId: string,
    area: ProblemAreaKind,
    blockToAdd: RichBlock,
  ) => {
    commitDocumentChange((current) => addRichBlockToProblem(current, problemId, area, blockToAdd));
  }, [commitDocumentChange]);
  const handleCanvasMaterialInsert = useCallback((request: TextFlowMaterialInsertRequest & { origin: OverlayPoint }) => {
    insertMaterialAt(request.material, request.triggerBlockId, request.origin);
  }, [insertMaterialAt]);
  const handleSelectionMaterialSaveRequest = useCallback((blockIds: string[]) => {
    openMaterialAddDialog(null, blockIds);
  }, [openMaterialAddDialog]);
  const handleCanvasProblemCommand = useCallback(({ triggerBlockId }: TextFlowProblemCommandRequest) => (
    insertProblemFromTextFlowCommand(triggerBlockId)
  ), [insertProblemFromTextFlowCommand]);
  /**
   * `/引用` `/コード` `/区切り線`。作るのは ProseMirror のコマンドなので、ここはツールバーの
   * ブロックボタンと**同じ関数**へ渡すだけ — 押した後にキャレットをどこへ戻すかの規則
   * (`applyBlockStructure`) を 1 箇所に保つ。
   *
   * ボタンが押せない状態 (`canUseBlockStructure` が false) では受けない。false を返すと
   * エディタが自分でコマンドだけ実行するので、`/` から何も起きないことにはならない。
   *
   * 識別子は memo 済みのキャンバスへ渡るので固定し、そのときの関数と可否は ref から読む。
   */
  const handleCanvasBodyBlockCommand = useCallback(({ kind }: TextFlowBodyBlockCommandRequest) => {
    const { canUse, apply } = blockStructureCommandRef.current;
    if (!canUse) {
      return false;
    }
    apply(kind === "quote" ? "quote" : kind === "codeBlock" ? "code" : "divider");
    return true;
  }, []);
  const handleOverlayCommandHandled = useCallback((requestId: number) => {
    setOverlayCommandRequest((current) => current?.id === requestId ? null : current);
  }, []);
  const handleOverlayImageHandled = useCallback((requestId: number) => {
    setOverlayImageRequest((current) => current?.id === requestId ? null : current);
  }, []);
  const handleOverlayActionHandled = useCallback((requestId: number) => {
    setOverlayActionRequest((current) => current?.id === requestId ? null : current);
  }, []);
  const handleOverlayEditingChange = useCallback((editing: boolean) => {
    setOverlayEditing(editing);
    if (!editing) {
      setOverlaySelection(EMPTY_OVERLAY_SELECTION);
      setLineDashMenuOpen(false);
      setLineWidthMenuOpen(false);
      setActiveOverlayTool({ kind: "select" });
    }
  }, [setOverlayEditing, setOverlaySelection, setLineDashMenuOpen, setLineWidthMenuOpen, setActiveOverlayTool]);
  const handleReloadFailedDocument = useCallback(() => {
    void reloadFailedDocument();
  }, [reloadFailedDocument]);

  const loadMentionCandidates = useMemo(() => loadCommentMentionCandidates
    ? () => loadCommentMentionCandidates(activeFileId)
    : undefined, [activeFileId, loadCommentMentionCandidates]);
  const commentPanelBaseProps = useMemo(() => ({
    activeThreadId: activeCommentThreadId,
    author: commentAuthor,
    candidateAnchor: currentCommentAnchor,
    // 浮かべた入力欄で書いている間は、欄に同じカードを並べない。
    pendingAnchor: pendingCommentPlacement ? null : pendingCommentAnchor,
    pendingDraft: pendingCommentDraft,
    replyDrafts: commentReplyDrafts,
    view: commentView,
    threads: visibleCommentThreadsForPanel,
    onAddThread: addPendingCommentThread,
    onCancelPending: () => {
      setPendingCommentAnchor(null);
      setPendingCommentDraft([]);
    },
    onDeleteMessage: deleteCommentMessage,
    onDeleteThread: deleteCommentThread,
    onEditMessage: editCommentMessage,
    onEditThread: editCommentThread,
    onPendingDraftChange: setPendingCommentDraft,
    onReply: replyToCommentThread,
    onReplyDraftChange: setCommentReplyDraft,
    onResolveThread: (threadId: string) => updateCommentResolved(threadId, true),
    onReopenThread: (threadId: string) => updateCommentResolved(threadId, false),
    onSelectThread: selectCommentThread,
    onViewChange: (view: CommentView) => {
      setCommentView(view);
      // 選んでいるものはどの見せ方でも残るので、宛先のあるものだけにするときは選びなおす。
      if (view === "mentions") setActiveCommentThreadId(null);
    },
    onStartThread: openCommentComposer,
    onThreadHoverChange: setHighlightedCommentThreadId,
    onToggleReaction: toggleCommentReaction,
  }), [
    activeCommentThreadId,
    addPendingCommentThread,
    commentAuthor,
    commentReplyDrafts,
    currentCommentAnchor,
    deleteCommentMessage,
    deleteCommentThread,
    editCommentMessage,
    editCommentThread,
    openCommentComposer,
    pendingCommentAnchor,
    pendingCommentDraft,
    pendingCommentPlacement,
    replyToCommentThread,
    selectCommentThread,
    setActiveCommentThreadId,
    setCommentReplyDraft,
    setHighlightedCommentThreadId,
    setPendingCommentAnchor,
    setPendingCommentDraft,
    commentView,
    toggleCommentReaction,
    updateCommentResolved,
    visibleCommentThreadsForPanel,
  ]);

  const commentPanelProps = { ...commentPanelBaseProps, loadMentionCandidates, loadCommentPeople, currentUserId: commentUserId };

  if (ledgerFailure) {
    return (
      <div className="app-shell">
        <LedgerSchemaFailurePanel
          failure={ledgerFailure}
          onReload={() => {
            setLedgerFailure(null);
            setWorkspaceReady(false);
            setWorkspaceReloadNonce((current) => current + 1);
          }}
        />
      </div>
    );
  }

  // 書体メニューの中身。上部ツールバーと選択カードが同じものを開く。
  const fontFamilyMenu: FontFamilyMenuModel = {
    value: fontFamily,
    label: activeFontFamilyLabel,
    mixed: fontFamilyIsMixed,
    isKnownOption: fontFamilyIsKnownOption,
    query: fontFamilyQuery,
    setQuery: setFontFamilyQuery,
    recentOptions: visibleRecentFontOptions,
    customOptions: visibleCustomFontOptions,
    groups: visibleFontFamilyGroups,
    browserFontAccess,
    requestSystemFonts,
    shortcut: fontFamilyShortcut,
    select: (value) => {
      setFontFamily(normalizeToolbarFontFamily(value));
      applyInlineFormat("fontFamily", fontFamilyFormatValue(value));
    },
  };

  // 選択の近くに出す操作バーへ渡す値。上部ツールバーと同じ状態・同じ操作の窓口で、
  // 別の書式実装は持たない (押せる/押せないの判定もツールバーと一致する)。
  const showWhiteboardStyles = isWhiteboardDocument && !isEmbedded && !versionHistoryPreviewActive && !documentWriteBlocked
    && !(activeOverlayTool.kind === "insert" && activeOverlayTool.command === "table");
  const selectionToolbarBinding: SelectionToolbarBinding = {
    text: {
      enabled: canUseTextToolbar,
      disabledReason: textToolbarDisabledReason,
      canBlockStyle: canUseTextBlockStyle,
      canBlockStructure: canUseBlockStructure,
      canAlign: canUseTextAlign,
      fontSize: activeTextFontSize,
      fontSizeMixed: activeTextFontSizeMixed,
      fontFamily: fontFamilyMenu,
      blockStyle: selectedTextStyle,
      blockStructure: blockStyleState,
      bold: boldActive,
      italic: italicActive,
      underline: underlineActive,
      boxed: boxedTextActive,
      boxedVariant: boxedTextVariant,
      boxedPaddingY: boxedTextPaddingY,
      boxedRoundness: boxedTextRoundness,
      textColor,
      textBackgroundColor,
      textAlign: selectedTextAlign,
      toggleInline: runEditCommand,
      applyBlockStyle: applyTextStyle,
      applyBlockStructure,
      setFontSize: (size) => {
        setTextFontSize(size);
        applyInlineFormat("fontSize", String(size));
      },
      stepFontSize: (direction) => {
        // 表示は先頭の大きさを 1 段動かした値。各部分はそれぞれの大きさから 1 段動く。
        if (activeTextFontSize !== null) setTextFontSize(stepFontSize(activeTextFontSize, direction));
        applyInlineFormat("fontSizeStep", String(direction));
      },
      toggleBoxed: toggleBoxedText,
      selectBoxedVariant: selectBoxedTextVariant,
      setBoxedPaddingY: applyBoxedTextPaddingY,
      setBoxedRoundness: applyBoxedTextRoundness,
      setTextColor: (color) => {
        setTextColor(color);
        applyInlineFormat("color", color);
      },
      setTextBackgroundColor: (color) => {
        setTextBackgroundColor(color);
        applyInlineFormat("backgroundColor", color ?? "");
      },
      applyTextAlign,
      insertBoxBlock: () => addBlock("boxBlock"),
    },
    shape: {
      enabled: !overlayToolbarLockedByAi,
      whiteboardStylesVisible: showWhiteboardStyles && !stylesCollapsed,
      selection: overlaySelection,
      strokeColor,
      fillColor: selectionFillColor,
      fillOpacity: selectionFillOpacity,
      applyStyle: applyOverlayStyle,
      fillColorPatch,
      request: requestOverlayAction,
      saveAsMaterial: () => openMaterialAddDialog(),
      exportPdf: exportSelectionPdf,
    },
  };

  // 右サイドバーの入口 (タイトル行の右端の開くボタン / 閉じている間にウェブのページを見せるカード)。
  // どちらも、本文を操作できる状態のときだけ出す。
  const rightDockAvailable = !versionHistoryPreviewActive && workspaceReady && isDesktopApp && !isEmbedded && !activeDocumentOpenFailure;
  // 版履歴は同じ右端を使うので、見ている間はカードを出さない。コメントは同じ並びの中でカードの下に積む。
  const rightDockPeekEnabled = rightDockAvailable && !versionHistoryOpen;

  // クロームへ渡す値。**useMemo は使わない**: 依存配列が200個近くになり、1つ漏らすだけで
  // 「押しても光らないボタン」という無音の腐敗になる。EditorShell はもともと毎レンダー全体が
  // 再構築されるので、素の object literal なら挙動は現行と厳密に同一。同じ理由でグループ部品に
  // React.memo も付けない（参照が毎回変わるので無意味なうえ、付け方次第で腐敗を招く）。
  const chrome: EditorChromeValue = {
    commands: {
      commandTooltip, renderMenuShortcut, fontFamilyShortcut,
    },
    toolbarMenus: {
      setActiveMenu, setBoxedTextMenuOpen, setColorStylePanel, setFontFamilyMenuOpen,
      setBlockStyleMenuOpen,
      setLineDashMenuOpen, setLineEndpointMenu, setLineHeightMenuOpen, setLineToolMenuOpen,
      setLineWidthMenuOpen, setShapeMenuOpen, setTextAlignMenuOpen,
    },
    shared: {
      documentActions: renderDocumentActions ? <DocumentActionsSlot render={renderDocumentActions} context={{ fileId: activeFileId, document, getDocument: getCurrentSessionDocument, flush: saveCurrentDocumentRecord }} /> : null,
      accountAction,
      rightDockToggle: rightDockAvailable && !rightDock.open ? <RightDockToggle onOpen={openRightDockSurface} /> : undefined,
      hasDocumentSession: Boolean(documentSession),
      activeMenu, aiDocumentWriteInProgress: documentWriteBlocked, colorStylePanel, document, getActiveTextTarget,
      imageInputRef, insertInlineMath, isDesktopApp, isEmbedded, hostMark: embeddedHost?.mark, runEditCommand, runOverlayCommand,
      openChemicalStructure: chemicalInsertionEnabled ? () => setChemicalFileId(activeFileId) : undefined,
      // `saveState` / `statusMessage` は渡さない。打鍵のたびに動く値なので、
      // 購読は葉 (`SaveStatusIndicators`) に閉じ込めてある。
      setStatusMessage, shapeGallerySections, lineToolItems, t, toggleMenu,
      versionHistoryPreviewActive,
    },
    editing: {
      openMaterialSearch: name => {
        materialLibrary.setApparatusCategory(name);
        setMaterialSearch("");
      },
      setMaterialLibraryOpen,
    },
    format: {
      activeFontFamilyLabel, activeTextAlignOption,
      activeTextFontSize, activeTextFontSizeMixed, applyBoxedTextPaddingY, applyBoxedTextRoundness, applyInlineFormat, applyLineHeight,
      applyBlockStructure, applyTextAlign, applyTextStyle, blockStyleState, boldActive, boxedTextActive, boxedTextButtonRef,
      canUseBlockStructure,
      moreBlocksMenuButtonRef, moreBlocksMenuOpen, setMoreBlocksMenuOpen,
      orderedListMenuButtonRef, orderedListMenuOpen, setOrderedListMenuOpen,
      boxedTextMenuOpen, boxedTextPaddingY, boxedTextRoundness, boxedTextVariant, canUseLineHeight, canUseTextAlign,
      blockStyleButtonRef, blockStyleMenuOpen,
      canUseTextBlockStyle, canUseTextToolbar, textToolbarDisabledReason, fontFamily, fontFamilyButtonRef,
      fontFamilyIsKnownOption, fontFamilyIsMixed, fontFamilyMenuOpen, fontFamilyQuery,
      browserFontAccess, requestSystemFonts,
      fontSizeInputRef, fontSizeSkipBlurRef, fontSizeInput, setFontSizeInput,
      italicActive, lineHeight, lineHeightButtonRef,
      lineHeightCustomOpen, lineHeightInput, lineHeightInputError, lineHeightMenuOpen,
      selectBoxedTextVariant, selectedTextAlign, selectedTextStyle,
      setFontFamily, setFontFamilyQuery, setLineHeightCustomOpen, setLineHeightInput,
      setLineHeightInputError, setTextBackgroundColor, setTextColor, setTextFontSize,
      textAlignButtonRef, textAlignMenuOpen,
      textBackgroundColor, textBackgroundColorButtonRef, textColor, textColorButtonRef,
      toggleBoxedText, underlineActive, visibleRecentFontOptions, visibleCustomFontOptions, visibleFontFamilyGroups,
      fontFamilyMenu,
    },
    insert: {
      activeLineToolItem, activeOverlayTool, bodyToolbarLockedByAi,
      cancelInlineMathMenuClose, inlineMathButtonRef, inlineMathMenuOpen, lineToolMenuButtonRef,
      lineToolMenuOpen, openInlineMathMenu, scheduleInlineMathMenuClose, selectedInlineMath,
      selectedInlineMathDetails, setInlineMathMenuOpen, shapeMenuButtonRef, shapeMenuOpen,
      startInlineMathFromToolbar,
    },
    shapeStyle: {
      applyOverlayStyle, arrangeOverlayShapes, changeOverlayShapeType,
      canChangeOverlayShapeType: canChangeOverlayShapeTypeNow, canArrangeOverlayShapes, canUseFillStyleControls, canUseLineEndpointControls,
      canUseLineStyleControls, canUseStrokeStyleControls, effectiveLineDashMenuOpen,
      effectiveLineEndpointMenu, effectiveLineWidthMenuOpen, fillColorButtonRef, fillColorPatch,
      lineDashButtonRef, lineWidthButtonRef, overlaySelection, selectedOverlayLineDash,
      selectedOverlayLineSize, selectionFill, selectionFillColor, selectionFillOpacity,
      setStrokeColor, strokeColor, strokeColorButtonRef,
    },
    search: {
      overlayEditing, searchButtonRef, searchOpen, setSearchOpen,
      searchPanel: {
        ...noteSearch, surface: editorCanvasElement, commit: commitDocumentChange,
        replaced: (matches) => setStatusMessage(tEditor("status.replacedMany", { matches })),
      },
    },
    view: {
      activePageNumber,
      applyZoom,
      // ページ編集面が描かれていない間 (ワークスペース再読込中・教材が開けなかったとき)
      // は、直前の教材のページ数が残らないようにする。onPageCountChange は
      // アンマウントでは呼ばれないので、ここで «描かれているか» を見て畳む。
      pageCount: pageEditorMounted ? editorPageCount : 1,
      zoom,
      zoomOptions,
      // ホワイトボードにページは無いので並びの切り替えも出さない。
      pageArrangement: isWhiteboardDocument ? null : pageArrangementPreference,
      setPageArrangement: changePageArrangement,
    },
    appMenu: {
      openProblemLibrary: () => setProblemLibraryOpen(true),
      activeDocumentOpenFailure, activeFileId, addBlock, aiMenuButtonRef, appUpdateState,
      closeDocumentTab, commentsPanelOpen, problemDisplay, problemDisplayAvailable, toggleProblemDisplayPart: toggleProblemDisplay, commitDocumentTitle, createDocumentTab, createDocumentTabInWorkspace, createWhiteboardDocumentTab, degradedWatcherScopes,
      deleteActiveDocument, documentMetadatas, documentTitle, duplicateActiveDocument,
      fileMenuButtonRef, handleTitleUpdateAction,
      insertMenuButtonRef, loadingFileId,
      newDocButtonRef, newDocMenuOpen, newMaterialTargets, openCommandSettings, openDocumentInWorkspace,
      openDocumentListDialog, openDocumentTabs, openImport, openNewDocMenu,
      openOutput: openPrintPreview,
      openVersionHistory, openWorkspaceScreen, promoteAiToSidebar, reportIssue, requestOverlayImages,
      resolvedDocumentTitle, scheduleCloseNewDocMenu,
      setAiSettingsOpen, setDesktopSettingsOpen: openDesktopSettingsFromChrome, setExtensionsOpen, setNewDocMenuOpen,
      setOverlayEditing, setPageSettingsOpen, setTemplateGalleryMode,
      setTexCommandReferenceOpen, setTexEnvironmentSettingsOpen, setTitleInputFocused,
      settingsMenuButtonRef, showRichTitle,
      showTitleUpdateButton, titleInputValue, titleRichNodes, workspaceTabsRow,
      titleUpdateButtonDisabled, toggleCommentsPanel, uiLayoutPreference, updateDocumentTitle,
      updateUiLayoutPreference, versionHistoryOpen,
    },
    ribbon: {
      applyColumnCommand,
      backstage: ribbonBackstageState,
      closeBackstage: closeRibbonBackstage,
      columnCommand: ribbonColumnCommand,
      contextualTabVisible: ribbonContextualTabVisible,
      ribbonIdPrefix,
      ribbonTabState,
      ribbonCollapse,
      selectBackstageSection: selectRibbonBackstageSection,
      selectRibbonTab,
      toggleBackstage: toggleRibbonBackstage,
      toggleRibbonCollapse,
    },
  };

  const aiEditPanelElement = (
    <AiEditPanel
      document={document}
      documentIdentityKey={activeFileId}
      documentWorkspaceId={activeDocumentMetadata?.workspaceId ?? null}
      selectedId={selectedId}
      selectedBlock={selectedBlock}
      reference={aiEditReference}
      pinnedReferences={aiEditPinnedReferences}
      pinnedReferencePreviews={aiEditPinnedReferencePreviews}
      onRemovePinnedReference={removeAiPinnedReference}
      pendingAttachments={aiPendingAttachments}
      onRemovePendingAttachment={removeAiPendingAttachment}
      onSetPendingAttachmentAnnotations={setAiPendingAttachmentAnnotations}
      onPendingAttachmentsSent={clearAiPendingAttachments}
      overlaySelection={overlaySelection}
      variant={aiDisplayMode}
      inlineSessionId={aiInlineSessionId}
      inlineOpen={aiInlineOpen}
      inlineAnchor={aiInlineAnchor}
      inlineRunAnchor={aiInlineRunAnchor}
      inlineRunAnchorCanvas={aiInlineRunAnchorCanvas}
      inlineRunPortalTarget={aiInlineRunPortal}
      previewClearRequest={aiEditPreviewClearRequest}
      previewGroups={aiEditPreviewGroups}
      busy={mcpPreviewBusy}
      onApplyGroup={applyAiEditPreviewGroup}
      onDismissGroup={dismissAiEditPreviewGroup}
      onInlineDecisionShownChange={handleInlineDecisionShownChange}
      staleProposalGroups={staleProposalGroups}
      sourceReferencesByTurnId={sourceReferencesByTurnId}
      insertedShapePreviewsByTurnId={insertedShapePreviewsByTurnId}
      appliedChangesByTurnId={appliedChangesByTurnId}
      onRevertAppliedChange={revertAppliedProposals}
      restorableProposalsByTurnId={restorableProposalsByTurnId}
      onRestoreProposal={restoreProposalFromHistory}
      onOpenSourceDocument={openSourceReferenceDocument}
      onDiscardStaleProposals={discardStaleProposals}
      onRebaseStaleProposals={rebaseStaleProposals}
      onForceApplyStaleProposals={forceApplyStaleProposals}
      onOpenAiSettings={() => setAiSettingsOpen(true)}
      onOpenAiUsageSettings={() => {
        // 設定パレットと同じ道: 項目の id を渡すと、AI設定がその項目のセクションから開く。
        setSettingsFocusEntryId(AI_USAGE_SETTINGS_ENTRY_ID);
        setAiSettingsOpen(true);
      }}
      onCloseInline={closeAiSurface}
      onPromoteToSidebar={promoteAiToSidebar}
      onInlineRunAnchorChange={handleInlineRunAnchorChange}
      focusRoomRequest={aiFocusRoomRequest}
    />
  );

  return (
    <EditorInputContext.Provider value={ownsWorkspaceInput}>
    <OwnSurfacesContext.Provider value={ownSurfaces}>
    <PreferredFontContext.Provider value={preferredFont}>
    <DocumentSessionContext.Provider value={documentSession}>
    <DocumentWritableContext.Provider value={sessionEditable}>
    <DocumentWriteReportContext.Provider value={documentWriteReport}>
    <MathEnvironmentProvider
      mathFractionSizing={document.metadata.mathFractionSizing}
      preamble={document.metadata.texPreamble}
    >
    {/* ribbon-chrome.css のセレクタはすべてこの属性から始まる。docs では "docs"。 */}
    <div
      ref={appShellRef}
      className="app-shell"
      hidden={!paneFocused}
      data-notebook={notebookActive || undefined}
      data-workspace-editor-file={activeFileId}
      data-ui-layout={uiLayoutPreference.mode}
      data-backstage-open={ribbonBackstageOpen ? "true" : undefined}
      data-ribbon-collapsed={ribbonCollapse.collapsed ? "true" : undefined}
      data-pocket={pocketVisible && pocketPhase !== "hidden" ? pocketPhase : undefined}
      data-problem-display={problemDisplayActive && pageEditorMounted ? "filtered" : undefined}
      data-ai-sidebar-open={aiDisplayMode === "sidebar" && aiSidebarOpen ? "true" : undefined}
      data-right-dock-open={isDesktopApp && !isEmbedded && rightDock.open ? "true" : undefined}
      data-tab-groups={!isEmbedded ? "true" : undefined}
      style={{ "--ai-sidebar-width": `${rightDockWidth}px` } as CSSProperties}
    >
      <WebMcpBridge
        ref={webMcpBridgeRef}
        enabled={webMcpEnabled}
        figureWarning={figureWarning}
        instructionScopeId={document.docId}
        getDocument={getWebMcpDocument}
        getRevision={getWebMcpRevision}
        getSelectedBlockId={getWebMcpSelectedBlockId}
        getSelection={getWebMcpSelection}
        commitDocumentChange={commitDocumentChange}
        navigateToTarget={navigateToWebMcpTarget}
        onPreviewGroupsChange={setWebMcpPreviewGroups}
        onHistoryChange={setWebMcpHistory}
      />
      {/* 図形を選んでいる間、フォーカスを失った本文の選択を描き直す帯。
          「本文も図形も同時に選ばれている」ことが画面から読めないと混在コピーは事故になる。 */}
      <HeldBodySelectionOverlay active={paneFocused && overlaySelection.selectedCount > 0} heldEditor={chromeHeldBodyEditor} />
      <CommandPalette
        open={commandPaletteOpen}
        entries={paletteEntries}
        onClose={() => setCommandPaletteOpen(false)}
        onSelect={runPaletteEntry}
      />

      <DesktopSettingsModal
        open={desktopSettingsOpen}
        onClose={() => {
          setDesktopSettingsOpen(false);
          setDesktopSettingsUpdateCheckRequest(0);
          setSettingsFocusEntryId(undefined);
        }}
        requestUpdateCheck={desktopSettingsUpdateCheckRequest}
        focusEntryId={settingsFocusEntryId}
        defaultFont={isEmbedded ? undefined : defaultFontSetting}
      />
      {!isEmbedded && (
        <ExtensionsDialog
          open={extensionsOpen}
          onClose={() => {
            setExtensionsOpen(false);
            setSettingsFocusEntryId(undefined);
          }}
          onFontsChanged={reloadCustomFonts}
          focusEntryId={settingsFocusEntryId}
        />
      )}
      {!isEmbedded && (
        <AiSettingsDialog
          open={aiSettingsOpen}
          onClose={() => {
            setAiSettingsOpen(false);
            setSettingsFocusEntryId(undefined);
          }}
          activeWorkspaceId={documentMetadatas.find((meta) => meta.fileId === activeFileId)?.workspaceId ?? null}
          focusEntryId={settingsFocusEntryId}
        />
      )}
      {/* 複数runの編集案がたまっているとき、1操作でまとめて承認できる一括ボタン (Issue 4)。
          衝突するrunがあればそれだけ stale notice に残り、他は適用される。 */}
      {isDesktopApp && workspaceReady && aiEditPreviewGroups.length >= 2 && (
        <div className="ai-apply-all-bar" role="region" aria-label={tE("aria.applyAllAiEdits")}>
          <span className="ai-apply-all-count">{tE("aiApplyAll.count", { edits: aiEditPreviewGroups.length })}</span>
          <button
            type="button"
            className="ai-apply-all-button"
            disabled={mcpPreviewBusy}
            onClick={() => void applyAllAiEditPreviewGroups()}
          >
            {tE("aiApplyAll.applyAll")}
          </button>
        </div>
      )}
      {/* ヘッダーはリボン UI (`editor-shell/chrome`) が描く。保存状態のバッジとタブの点は
          リボンの中で葉が購読するので、ここで saveState を読む必要はない。 */}
      {paneFocused && (notebookActive ?
        <NotebookTools surface={editorCanvasElement} doc={shownDocument} commit={commitDocumentChange} nextSheets={addsSheets ? nextSheets : undefined}
          discussion={commentPanelProps}
          search={noteSearch}
          tablet={!!embeddedHost?.notebook} file={embeddedHost} board={isWhiteboardDocument ? notebookBoard : undefined} textBoxes={isWhiteboardDocument ? undefined : notebookTextBoxes} undo={undoDocumentChange} redo={redoDocumentChange} nextStep={nextHistoryStep} undoStep={undoStep}
          currentPage={activePageNumber} pageCount={editorPageCount} selectedId={selectedId}
          figureSelected={overlaySelection.selectedCount > 0} releaseFigures={releaseFigures}
          go={scrollToPage} zoom={zoom} magnify={applyZoom}
          openImport={(below) => openImport({ below })} openOutput={() => openPrintPreview()} ask={requestAiEditWithScreenshot}
          close={() => openInkTools(false)} openFile={openDocumentInWorkspace} addBlock={addBlock} outline={embeddedHost?.notebook ? outlineItems : undefined} materials={embeddedHost?.notebook ? materialLibrary : undefined}
          parts={problemDisplayAvailable ? { filter: problemDisplay, toggle: toggleProblemDisplay, hidden: problemDisplayEditing.hiddenShapeIds, blocks: measuredBlocksNow } : undefined}
          textTools={{ text: selectionToolbarBinding.text, lineHeight, setLineHeight: canUseLineHeight ? applyLineHeight : undefined,
            written: { fontSize: textFontSize, fontSizeMixed: textFontSizeMixed }, fontUsed: saveEditorFontFamilyPreference,
            math: (tex = "") => insertInlineMath(tex, getActiveTextTarget()) }} />
        : <EditorChromeSlot chrome={chrome} shellRef={appShellRef} />)}
      {paneFocused && pageEditorMounted && !notebookActive && !documentWriteBlocked
        && (embeddedHost?.notebook || (!isEmbedded && !isWhiteboardDocument)) &&
        <NotebookButton className="notebook-activate" iconOnly aria-label={tE("notebook.openInk")} title={tE("notebook.openInk")}
          onClick={() => openInkTools(true)}><Icon name="pen" size={18}/></NotebookButton>}

      {pageEditorMounted && embeddedHost?.found && <FoundPlace surface={editorCanvasElement} doc={shownDocument} found={embeddedHost.found}
        handwriting={embeddedHost.handwriting} hidden={problemDisplayEditing.hiddenShapeIds} pan={isWhiteboardDocument ? panWhiteboardBy : undefined}/>}

      <KeptPagesNotice key={activeFileId}/>

      {paneFocused && pocketVisible && <PocketBar addShortcut={commandTooltip("", "edit.pocketAdd").shortcut} />}
      {paneFocused && notebookActive && renderInkNotice?.(activeFileId)}

      <main
        className={workspaceClassName}
        // Backstage は本文を覆うので、覆っている間は本文を丸ごと不活性にする。
        // capture の keydown ガードだけでは Tab で裏へ抜けられ、beforeinput 経由で
        // 見えない本文を編集できてしまう（inert はフォーカスも入力もまとめて塞ぐ）。
        inert={ribbonBackstageOpen}
        style={{
          "--outline-width": `${outlineWidth}px`,
          // .workspace 自身が狭い画面用の幅を宣言するので、ドラッグで決めた幅はここで上書きする。
          "--ai-sidebar-width": `${rightDockWidth}px`,
        } as CSSProperties}
      >
        {showPageNavigator && (
          <aside className="outline-panel page-navigator-panel" aria-label={tE("aria.pagePreview")}>
          <div className="panel-header page-navigator-panel-header">
            <Tooltip {...commandTooltip(outlineOpen ? tE("aria.closePageList") : tE("aria.openPageList"), "view.toggleOutline")}>
              <button
                type="button"
                className="panel-icon-button outline-rail-toggle"
                aria-label={outlineOpen ? tE("aria.closePagePreview") : tE("aria.openPagePreview")}
                aria-pressed={outlineOpen}
                onClick={() => setOutlineOpen((current) => !current)}
              >
                <Icon name="pages" />
              </button>
            </Tooltip>
            <button type="button" className="panel-icon-button outline-close-button" title={tE("common.close")} aria-label={tE("aria.closePagePreview")} onClick={() => setOutlineOpen(false)}>
              <Icon name="close" size={14} />
            </button>
          </div>
          <div className="page-navigator-body">
            {!workspaceReady && (
              <div className="page-navigator-skeleton" aria-hidden="true">
                {[1, 2, 3].map((item) => (
                  <div key={item} className="page-navigator-skeleton-item">
                    <span className="shimmer-line" />
                    <span className="shimmer-block" />
                  </div>
                ))}
              </div>
            )}
            {workspaceReady && (
              <PrintPreviewPageNavigator
                // ページナビゲータは常に非表示 (showPageNavigator)。復活させるときは、
                // 打鍵ごとの再描画を避けるためここでデバウンスし直すこと。
                document={document}
                profile="teacher"
                activePageNumber={activePageNumber}
                onPageSelect={scrollToPage}
                style={pageNavigatorStyle}
              />
            )}
          </div>
          {outlineOpen && (
            <button
              type="button"
              className="outline-resize-handle"
              aria-label={tE("aria.resizeLeftSidebar")}
              title={tE("aria.resizeLeftSidebar")}
              onMouseDown={resizeOutline}
              onDoubleClick={() => setOutlineWidth(DEFAULT_OUTLINE_WIDTH)}
            />
          )}
          </aside>
        )}

        <PersistentWorkspaceCanvas
          enabled={!isEmbedded}
          layout={workspaceLayout}
          metadata={documentMetadatas}
          activeFileId={activeFileId}
          sessionHost={sessionHost}
          paneView={workspacePaneView}
          onFocusGroup={focusWorkspaceGroup}
          onMoveTab={moveWorkspaceGroupTab}
          onSplitTab={splitWorkspaceGroupTab}
          onResizeSplit={resizeWorkspaceGroupSplit}
          onOpenAiSettings={() => setAiSettingsOpen(true)}
        >
        <section
          className={`editor-canvas ${loadingFileId ? "is-switching" : ""}`}
          data-whiteboard={isWhiteboardDocument ? "true" : undefined}
          ref={attachEditorCanvas}
          onClick={(event) => {
            if (isTextPointerSelectionClick(event.nativeEvent)) return;
            if (versionHistoryPreviewActive) return;
            const target = event.target instanceof Element ? event.target : null;
            // 選択バーとそこから開くメニュー (ポータル) は選択に対する操作なので、選択を解除しない。
            if (target?.closest("[data-sigma-doc-id], [data-overlay-shape-id], .overlay-canvas-bleed-surface, .overlay-canvas-editor, .page-overlay-preview, [data-problem-area], .selection-action-popover, [data-toolbar-popover]")) {
              return;
            }
            setSelectedInlineMath(null);
            selectedIdRef.current = null;
            materialBlockSelectionRef.current = null;
            setSelectedId(null);
          }}
        >
          {/* 「AIが今何をやっているか」を常時確認できるcockpitの入口。折りたたみ時は
              canvas左上のアイコン1つだけ (バッジで実行中/要対応を示す)。開閉はUIローカル
              stateなので、旧: メニューの開閉トグルは廃止した (redundant)。 */}
          {!versionHistoryPreviewActive && (isDesktopApp || webMcpEnabled) && workspaceReady && !activeDocumentOpenFailure && (
            <AiTaskDock
              documentIdentityKey={isDesktopApp ? activeFileId : document.docId}
              document={document}
              previewGroups={visibleAiEditPreviewGroups}
              staleGroups={staleProposalGroups}
              activeDocumentRevision={activeDocumentRevision}
              busy={mcpPreviewBusy}
              onApplyGroup={stableApplyVisibleAiEditPreviewGroup}
              onDismissGroup={stableDismissVisibleAiEditPreviewGroup}
              onRebaseGroup={rebaseStaleProposals}
              onForceApplyGroup={forceApplyStaleProposals}
              onRevertProposal={revertAppliedProposals}
              onRestoreProposal={restoreProposalFromHistory}
              onFocusSession={focusAiSession}
              otherDocuments={isDesktopApp ? otherDocumentsForAiTasks : undefined}
              resolvedProposals={resolvedMcpEditProposals}
              webMcpInstructionScopeId={webMcpEnabled ? document.docId : null}
              webMcpHistory={webMcpEnabled ? webMcpHistory : undefined}
            />
          )}
          {/* 見出し・節・問題の一覧。AI タスクの入口の真下に同じ作法で置く (畳んだ間はアイコンだけ)。
              見出しも問題も無い教材と、本文を持たないホワイトボードでは出さない。 */}
          {!versionHistoryPreviewActive && workspaceReady && !activeDocumentOpenFailure && !isWhiteboardDocument && outlineItems.length > 0
            // iPad のノートでは、指で押せるページ一覧の中に同じ行を出す (`NotebookOutline`)。
            && !(notebookActive && embeddedHost?.notebook) && (
            <OutlineDock
              items={outlineItems}
              selectedId={selectedId}
              onSelectItem={selectOutlineItem}
              openRequest={outlineDockRequest}
            />
          )}
          {problemDisplayActive && pageEditorMounted && (
            // 高さを持たない sticky の台に、紙面の上部中央へ重ねる小さなチップを載せる (紙面を押し下げない。
            // ポケットの畳んだチップと同じ見た目)。隠している領域があることを、ホバーを待たず常に示す。
            <div className="problem-display-chip-root" data-problem-display-chip="true" data-notebook-control="">
              <div className="problem-display-chip">
                <Icon name="problemParts" size={14} />
                <span className="problem-display-chip-text" role="status">{t("problemDisplay.viewing", {
                  parts: PROBLEM_DISPLAY_PARTS
                    .filter((part) => problemDisplay[part])
                    .map((part) => (part === "problem"
                      ? t("appMenu.settings.displayProblem")
                      : part === "solution"
                        ? t("appMenu.settings.displaySolution")
                        : t("appMenu.settings.displayHints")))
                    .join(t("problemDisplay.separator")),
                })}</span>
                <button type="button" className="problem-display-chip-action" onClick={showAllProblemParts}>
                  {t("problemDisplay.showAll")}
                </button>
              </div>
            </div>
          )}
          {!versionHistoryPreviewActive && workspaceReady && isWhiteboardDocument && !commentsInRail && !notebookActive && (
            <CommentDock
              document={document}
              open={commentsPanelOpen}
              panel={commentPanelProps}
              onOpenChange={setCommentsPanelOpen}
            />
          )}
          {!workspaceReady && (
            <div className="editor-canvas-skeleton" aria-hidden="true">
              <div className="editor-canvas-skeleton-page">
                <span className="shimmer-line" style={{ width: "42%", height: "18px" }} />
                {[88, 96, 72, 90, 64, 84, 92, 58].map((width, index) => (
                  <span key={index} className="shimmer-line" style={{ width: `${width}%` }} />
                ))}
              </div>
            </div>
          )}
          {workspaceReady && activeDocumentOpenFailure && (
            <DocumentOpenFailurePanel
              failure={activeDocumentOpenFailure}
              reloading={loadingFileId === activeDocumentOpenFailure.fileId}
              onReload={handleReloadFailedDocument}
            />
          )}
          {pageEditorMounted && <SelectionToolbarProvider value={selectionToolbarBinding}><OverlayImagePreviewContext.Provider value={tikzEditor.preview}><AiPageCanvasEditor
            key={`${activeFileId}:${documentInstanceRevision}`}
            publishesSessionPresence={paneFocused}
            aiEnabled={!isEmbedded}
            readingNote={!!embeddedHost?.notebook && notebookActive && !searching && !searchWords.query}
            progressiveOpen={!isEmbedded && !searching && !previewOpen && !visibleAiEditPreviewGroups.length}
            onPageCountChange={showPageCounts}
            onMeasuredBlockRectsChange={captureMeasuredBodyBlockRects}
            // Backstage は本文を覆うので、その間は本文側の window ショートカットも降ろす。
            // capture の stopPropagation も <main inert> も window リスナーには効かない
            // （どちらも「window より下」しか止められない）ので、フラグで渡すしかない。
            shortcutsSuppressed={ribbonBackstageOpen || !paneFocused}
            document={shownDocument}
            getDocument={getShownDocument}
            renderBelowPages={addsSheets ? renderNextSheet : undefined}
            selectedId={selectedId}
            selectedInlineMath={selectedInlineMath}
            commentThreads={commentThreads}
            activeCommentThreadId={activeCommentThreadId}
            highlightedCommentThreadId={highlightedCommentThreadId}
            showComments={commentsPanelOpen}
            commentPanel={isWhiteboardDocument || commentsInRail || (embeddedHost?.notebook && notebookActive) ? undefined : commentPanelProps}
            overlaySelection={overlaySelection}
            overlayCommentAnchor={currentOverlayCommentAnchor}
            aiDocumentWriteInProgress={documentReplacementLock === "aiEdit"}
            onAiResultOnlyTargetsChange={setAiResultOnlyTargets}
            aiPanelDecisionProposalIds={aiPanelDecisionProposalIds}
            editorExtensions={pageEditorExtensions}
            problemDisplay={problemDisplayActive ? problemDisplay : undefined}
            aiEditPreviewGroups={visibleAiEditPreviewGroups}
            aiEditPreviewApplying={mcpPreviewBusy}
            aiApplyAnimation={aiApplyAnimation}
            fontSize={BASE_EDITOR_FONT_SIZE}
            zoom={zoom}
            pageArrangement={notebookActive ? "single" : pageArrangementPreference}
            whiteboardStyleCard={showWhiteboardStyles ? (
              <WhiteboardStyleCard binding={selectionToolbarBinding} tool={activeOverlayTool}
                collapsed={stylesCollapsed} toggle={() => setStylesCollapsed(value => !value)}
                zoom={zoom} pan={whiteboardPan} />
            ) : undefined}
            whiteboardPanX={whiteboardPan.panX}
            whiteboardPanY={whiteboardPan.panY}
            onWhiteboardViewportChange={handleWhiteboardViewportChange}
            onWhiteboardPanBy={panWhiteboardBy}
            onWhiteboardZoomRequest={applyZoom}
            onWhiteboardCameraReset={resetZoom}
            historyRevision={historyRevision}
            onSelect={handleCanvasSelect}
            onChange={updateBlock}
            onDelete={removeBlock}
            onDeleteBlocks={removeBlocks}
            onInsertBodyBlock={insertBodyBlockAt}
            onMoveBlocks={moveBlocksByDragRequest}
            onMoveBlocksByStep={moveBlocksByStepRequest}
            onCopyBlock={copyBlockToClipboard}
            onPasteBlock={pasteBlockFromClipboard}
            canPasteProblem={canPasteProblem}
            onWrapBlockInColumns={wrapBlockInColumns}
            onUnwrapColumns={unwrapColumns}
            onUnwrapBox={(boxId) => {
              if (activeFileShared || documentSessionRef.current) {
                setSharedBoxNoticeOpen(true);
                return false;
              }
              return unwrapBox(boxId);
            }}
            onResizeLayoutColumns={resizeLayoutColumns}
            onBlockSpaceAfterChange={updateBlockSpaceAfter}
            onDuplicate={handleDuplicateBlock}
            onMove={handleMoveBlock}
            onAddProblemBlock={handleAddProblemBlock}
            onReplaceTextFlow={replaceTextFlow}
            onPageLayoutChange={updatePageLayout}
            onOverlayChange={updateOverlay}
            onGraph3DPicture={documentReplacementLock ? undefined : updateGraph3DPicture}
            onOverlayImagesRequest={requestOverlayImages}
            materials={materials}
            onMaterialInsert={handleCanvasMaterialInsert}
            onMaterialSaveRequest={openMaterialAddDialog}
            onSelectionMaterialSaveRequest={handleSelectionMaterialSaveRequest}
            onSelectionPdfExport={exportSelectionPdf}
            onProblemCommand={handleCanvasProblemCommand}
            onBodyBlockCommand={handleCanvasBodyBlockCommand}
            onHeadingCommand={handleCanvasHeadingCommand}
            pendingDeletion={pendingDeletion}
            onReanchorOverlay={reanchorOverlay}
            overlayCommandRequest={overlayCommandRequest}
            overlayImageRequest={overlayImageRequest}
            overlayActionRequest={overlayActionRequest}
            overlayArrangeShortcutLabels={overlayArrangeShortcutLabels}
            onOverlayCommandHandled={handleOverlayCommandHandled}
            onOverlayImageHandled={handleOverlayImageHandled}
            onOverlayActionHandled={handleOverlayActionHandled}
            onOverlayEditingChange={handleOverlayEditingChange}
            onOverlayModeStatusChange={setOverlayModeStatus}
            onOverlaySelectionSummaryChange={handleOverlaySelectionSummaryChange}
            onOverlayActiveToolChange={setActiveOverlayTool}
            onRunningRegionEditingChange={setRunningRegionEditingKind}
            onCommentAnchorRequest={openCommentComposer}
            onCommentAnchorCandidateChange={setCommentAnchorCandidate}
            onCommentThreadSelect={selectCommentThread}
            onAiReferenceRequest={isDesktopApp ? requestAiEditWithReference : undefined}
            onAiReferenceCandidateChange={isDesktopApp ? updateAiEditReferenceCandidate : undefined}
            onAiScreenshotRequest={isDesktopApp ? requestAiEditWithScreenshot : undefined}
            onAiEditPreviewApply={stableApplyVisibleAiEditPreviewGroup}
            onAiEditPreviewDismiss={stableDismissVisibleAiEditPreviewGroup}
            onOpenSourceDocument={openSourceReferenceDocument}
            // AI・コメントの入力欄を選んだところに浮かべている間は、その下で出る選択の操作を隠す
            // (コメントの入力欄に焦点が移ると本文の選択がカーソル扱いになり、右下のチップが重なる)。
            suppressSelectionActions={!paneFocused || (notebookActive && !!embeddedHost?.notebook) || (aiDisplayMode === "inline" && aiInlineOpen) || Boolean(pendingCommentAnchor && pendingCommentPlacement)}
            renderSelectionActions={renderSelectionActions ? anchor => renderSelectionActions({ fileId: activeFileId, document, metadata: activeDocumentMetadata ?? undefined, anchor }) : undefined}
            selectionTools={selectionToolbarExtension}
            externalDrop={POCKET_PAGE_DROP}
            pinAiTextSelectionReference={isDesktopApp && pinAiTextSelectionReference}
            onInlineRunPortalReady={handleInlineRunPortalReady}
            documentIdentityKey={activeFileId}
            documentWorkspaceId={activeDocumentMetadata?.workspaceId ?? null}
            onFocusAiSession={focusAiSession}
          /></OverlayImagePreviewContext.Provider></SelectionToolbarProvider>}
          {versionHistoryPreview && (
            <div className="version-history-preview" data-version-history-preview="true">
              {/* 表示中の版の帯: 左にいつの何の版か、右に戻る操作。共有教材を戻す確かめは帯の下に1段足して聞く。 */}
              <div className="version-history-preview-banner" role="status" aria-label={t("versionHistory.viewingVersion", { date: versionHistoryPreviewDate })}>
                <span className="version-history-preview-icon" aria-hidden="true"><History size={14} /></span>
                <div className="version-history-preview-heading">
                  <strong>{versionHistoryPreviewDate}</strong>
                  <span className="version-history-preview-meta">
                    <span>{versionHistoryPreview.label}</span>
                    <span>{t("versionHistory.readOnly")}</span>
                    {!versionHistoryCanRestore && <span className="version-history-preview-note">{figureWarning ?? t("versionHistory.sharedRestoreNotAllowed")}</span>}
                  </span>
                </div>
                <div className="version-history-preview-actions">
                  <Button
                    tone="secondary"
                    size="sm"
                    disabled={versionHistoryRestoring}
                    onClick={() => handleVersionHistoryPreviewChange(null)}
                  >
                    {t("versionHistory.returnToCurrent")}
                  </Button>
                  {versionHistoryCanRestore && <Button
                    tone="primary"
                    size="sm"
                    disabled={versionHistoryRestoring || versionHistoryConfirmingSharedRestore}
                    onClick={() => {
                      if (versionHistoryPreview.shared && !versionHistoryConfirmingSharedRestore) {
                        setVersionHistoryConfirmingSharedRestore(true);
                        return;
                      }
                      // 確かめの段は、戻し終わるまで残して進み具合をそこで見せる。
                      setVersionHistoryRestoring(true);
                      setVersionHistoryRestoreError(null);
                      void restoreDocumentVersion(versionHistoryPreview)
                        .then((result) => {
                          if (result.ok) setVersionHistoryPreviewState(null);
                          else setVersionHistoryRestoreError(result.error);
                        })
                        .catch(() => setVersionHistoryRestoreError(t("versionHistory.restoreFailed")))
                        .finally(() => {
                          setVersionHistoryRestoring(false);
                          setVersionHistoryConfirmingSharedRestore(false);
                        });
                    }}
                  >
                    {versionHistoryRestoring && !versionHistoryConfirmingSharedRestore ? <Icon name="loading" className="save-state-spinner" size={14} /> : <RotateCcw size={14} aria-hidden="true" />}
                    {t("versionHistory.restore")}
                  </Button>}
                </div>
              </div>
              {versionHistoryConfirmingSharedRestore && (
                <Inset className="version-history-preview-confirm" role="alert" space="sm">
                  <Inline className="version-history-preview-confirm-content" gap="sm">
                  <TriangleAlert size={14} aria-hidden="true" />
                  <span>{t("versionHistory.sharedRestoreConfirm")}</span>
                  <div className="version-history-preview-actions">
                    <Button
                      tone="secondary"
                      size="sm"
                      disabled={versionHistoryRestoring}
                      onClick={() => setVersionHistoryConfirmingSharedRestore(false)}
                    >
                      {t("versionHistory.cancelRestore")}
                    </Button>
                    <Button
                      tone="primary"
                      size="sm"
                      disabled={versionHistoryRestoring}
                      onClick={() => {
                      if (versionHistoryPreview.shared && !versionHistoryConfirmingSharedRestore) {
                        setVersionHistoryConfirmingSharedRestore(true);
                        return;
                      }
                      // 確かめの段は、戻し終わるまで残して進み具合をそこで見せる。
                      setVersionHistoryRestoring(true);
                      setVersionHistoryRestoreError(null);
                      void restoreDocumentVersion(versionHistoryPreview)
                        .then((result) => {
                          if (result.ok) setVersionHistoryPreviewState(null);
                          else setVersionHistoryRestoreError(result.error);
                        })
                        .catch(() => setVersionHistoryRestoreError(t("versionHistory.restoreFailed")))
                        .finally(() => {
                          setVersionHistoryRestoring(false);
                          setVersionHistoryConfirmingSharedRestore(false);
                        });
                    }}
                    >
                      {versionHistoryRestoring ? <Icon name="loading" className="save-state-spinner" size={14} /> : <RotateCcw size={14} aria-hidden="true" />}
                      {t("versionHistory.sharedRestoreConfirmAction")}
                    </Button>
                  </div>
                  </Inline>
                </Inset>
              )}
              {versionHistoryRestoreError && <p className="version-history-preview-error" role="alert">{versionHistoryRestoreError}</p>}
              <div className="version-history-preview-scroll">
                <PagedRenderSurface document={versionHistoryPreview.document} profile="teacher" />
              </div>
            </div>
          )}
        </section>
        </PersistentWorkspaceCanvas>

        {/* インラインのAI入力。サイドチャットは右のサイドバー(下)に載る。パネルは常に1か所だけに描き、
            どちらの面でも実行中の状態を失わない。 */}
        <AiEditorHost
          enabled={!isEmbedded && isDesktopApp && aiDisplayMode === "inline"}
          displayMode={aiDisplayMode}
          surface={aiSurface}
          inlineOpen={aiInlineOpen}
          inlineClosing={aiInlineClosing}
          inlineAnchor={aiInlineAnchor}
          inlineRunAnchor={aiInlineRunAnchor}
          inlineSessionId={aiInlineSessionId}
          editorCanvasRef={editorCanvasRef}
          onClose={closeAiSurface}
        >
          {aiEditPanelElement}
        </AiEditorHost>
        {versionHistoryOpen && (
          <VersionHistoryPanel
            key={activeFileId}
            busy={versionHistoryRestoring}
            source={documentSession?.versionHistory
              ? { kind: "shared", fileId: activeFileId, history: documentSession.versionHistory }
              : { kind: "local", fileId: activeFileId }}
            historyWarning={versionHistoryWarning}
            onClose={() => {
              setVersionHistoryOpen(false);
              setVersionHistoryPreviewState(null);
              setVersionHistoryRestoreError(null);
            }}
            onPreviewChange={handleVersionHistoryPreviewChange}
            selectedVersionId={versionHistoryPreview?.versionId ?? null}
          />
        )}
      </main>

      {/* 右サイドバーは本文の列ではなく .app-shell の右の列に置く。ウィンドウの最上端から最下端まで、
          タイトル・メニュー・本文・ステータスバーの縦の並びと横に並ぶ。 */}
      {!isEmbedded && isDesktopApp && (
        <RightDockHost
          state={rightDock}
          onStateChange={setRightDock}
          width={rightDockWidth}
          onResize={setRightDockWidth}
          files={(
            <FilesPanel
              documents={documentMetadatas}
              activeFileId={activeFileId}
              openFileIds={workspaceLayoutOpenFileIds(workspaceLayout)}
              onOpenFile={(fileId) => void openDocumentInWorkspace(fileId)}
              onOpenWorkspaces={openWorkspaceScreen}
            />
          )}
          chat={aiDisplayMode === "sidebar" ? aiEditPanelElement : null}
          onOpenChat={promoteAiToSidebar}
          onCloseChat={closeRightDockChat}
          onCollapse={collapseRightDock}
          onOpen={openRightDockSurface}
          peekEnabled={rightDockPeekEnabled}
          peekHost={rightDockPeekHost}
          peekCompact={commentRailCompact}
        />
      )}
      {commentsInRail && (
        <CommentRail
          document={document}
          panel={commentPanelProps}
          open={commentsPanelOpen && rightDockAvailable && !versionHistoryOpen}
          canvas={editorCanvasElement}
          whiteboard={isWhiteboardDocument}
          expanded={commentCardsExpanded}
          onExpandedChange={setCommentCardsExpanded}
          onPeekHostChange={setRightDockPeekHost}
          onCompactChange={setCommentRailCompact}
        />
      )}
      {pendingCommentAnchor && pendingCommentPlacement && !versionHistoryPreviewActive && (
        <FloatingCommentComposer
          placement={pendingCommentPlacement}
          author={commentAuthor}
          anchor={pendingCommentAnchor}
          draft={pendingCommentDraft}
          document={document}
          loadMentionCandidates={loadMentionCandidates}
          onDraftChange={setPendingCommentDraft}
          onSubmit={() => {
            addPendingCommentThread();
            setPendingCommentPlacement(null);
          }}
          onCancel={() => {
            setPendingCommentAnchor(null);
            setPendingCommentDraft([]);
            setPendingCommentPlacement(null);
          }}
          onDock={() => {
            setPendingCommentPlacement(null);
            setCommentsPanelOpen(true);
          }}
        />
      )}

      {windowCloseSaveDialog && (
        <WindowCloseSaveDialog
          error={windowCloseSaveDialog.error}
          saving={windowCloseSaveDialog.saving}
          onRetry={() => void attemptWindowCloseSave()}
          onCloseWithoutSaving={() => void finishWindowCloseSave("ready")}
          onCancel={() => void finishWindowCloseSave("cancel")}
        />
      )}

      {overlayGraphSettingsDialog}
      {overlayChartSettingsDialog}
      {overlayGraph3DSettingsDialog}

      {!(paneFocused && notebookActive && embeddedHost?.notebook) && <MaterialLibraryDialogs controller={{
        ...materialLibrary,
        insertMaterialFromDialog: material => {
          if (!isApparatusMaterial(material)) return materialLibrary.insertMaterialFromDialog(material);
          setMaterialLibraryOpen(false);
          setMaterialActionMenu(null);
          setMaterialSearch("");
          const snapshot = material.content.overlaySnapshot;
          pasteFigure(createOverlayClipboardPayload(snapshot.shapes, snapshot.assets));
        },
      }} />}

      <TemplateGallery
        open={templateGalleryMode !== null}
        onClose={closeTemplateGallery}
        mode={templateGalleryMode ?? "use"}
        activeWorkspaceId={documentMetadatas.find((meta) => meta.fileId === activeFileId)?.workspaceId ?? null}
        currentDocument={document}
        onInsert={insertTemplate}
        onUse={createDocumentTabFromTemplate}
      />

      {problemLibraryOpen && (
        <ProblemLibraryDialog onImport={async file => (await importDocumentFileWithResult(file)) === "imported"}
          destination={problemLibraryInsert.destination} onInsert={problemLibraryInsert.insert} onClose={() => setProblemLibraryOpen(false)} />
      )}
      {problemLibraryInsert.probe}
      {importWanted && (
        <ImportDialog
          kinds={listImportKinds({
            readsPdf: Boolean(getDesktopBridge()?.file.importPdf || embeddedHost?.imports),
            drawPdf: embeddedHost?.imports?.drawPdf ?? drawPdfFirstPage,
            isEmbedded,
            notebook: embeddedHost?.imports,
            here: { content: Boolean(problemLibraryInsert.destination), image: sessionWritable },
            extensions: extensionMenu,
            runExtension: runExtensionItem,
          }, t)}
          wanted={importWanted}
          // 埋め込み先に教材の一覧は無い。取り込むと、いまの教材と入れ替わる。ノートの器は一覧を持つ。
          placeLabels={embeddedHost?.imports ? { here: t("transfer.import.note.here"), fresh: t("transfer.import.note.fresh") }
            : isEmbedded ? { fresh: t("transfer.import.replace") } : undefined}
          pickFile={embeddedHost?.imports?.pickFile ?? pickImportFile}
          onImport={importFiles}
          onClose={() => setImportWanted(null)}
        />
      )}

      {extensionImportBusy && !folderProgress && <ExtensionImportLoading />}
      {(folderProgress || folderResult) && <FolderImportDialog progress={folderProgress} result={folderResult} onClose={() => setFolderResult(null)} />}

      {figureNotice}
      {sharedBoxNoticeOpen && (
        <ModalFrame open size="sm" onDismiss={() => setSharedBoxNoticeOpen(false)}>
          <ModalHeader title={tE("pageMenu.boxUnwrap")} onClose={() => setSharedBoxNoticeOpen(false)} />
          <ModalBody padding="lg">{tE("status.boxUnwrapSharedUnsupported")}</ModalBody>
        </ModalFrame>
      )}
      {!extensionImportBusy && importNotice !== null && (
        <ImportResultNotice issues={importNotice} onClose={() => setImportNotice(null)} />
      )}

      {documentTextCopyFallback !== null && (
        <DocumentTextCopyDialog
          text={documentTextCopyFallback}
          onClose={() => setDocumentTextCopyFallback(null)}
        />
      )}

      {previewOpen && (
        <OutputDialog
          document={document}
          fileName={sigmaFileName(document, embeddedHost?.name)}
          formats={outputFormats}
          format={outputFormat}
          onFormatChange={setOutputFormat}
          problemDisplay={problemDisplayActive ? problemDisplay : undefined}
          withoutTape={withoutTape}
          onWithoutTapeChange={setWithoutTape}
          renderState={printPreviewRenderState}
          onRenderStateChange={setPrintPreviewRenderState}
          busy={pdfExporting}
          error={pdfExportError}
          onOutput={() => void output((format) => format === "sigma" ? exportJson() : copyDocumentText())}
          onClose={() => setPreviewOpen(false)}
        />
      )}

      {selectionPdfExport}
      {exportedFile && <PdfExportSuccessDialog file={exportedFile} onClose={() => setExportedFile(null)} />}

      <NewMaterialCreatedDialog notice={createdMaterialNotice} onClose={() => setCreatedMaterialNotice(null)} />
      <MaterialLinkFailureDialog failure={materialLinkFailure} onClose={() => setMaterialLinkFailure(null)} />
      <ReferenceFailureDialog failure={referenceFailure} onClose={dismissReferenceFailure} />

      <DocumentLibraryDialog
        open={documentListOpen}
        documents={documentMetadatas}
        activeFileId={activeFileId}
        activeDocumentTitle={resolvedDocumentTitle}
        openFileIds={openFileIds}
        onClose={() => setDocumentListOpen(false)}
        onCreate={createDocumentTab}
        onOpen={openDocumentFromList}
        onDuplicate={duplicateDocumentFromList}
        onDelete={deleteDocumentFromList}
      />

      {pageSettingsOpen && (
        <PageSettingsDialog
          layout={document.pageLayout}
          headingNumbering={document.metadata.headingNumbering}
          focusEntryId={settingsFocusEntryId}
          hasContent={hasMeaningfulBodyContent(document.content)}
          onClose={() => {
            setPageSettingsOpen(false);
            setSettingsFocusEntryId(undefined);
          }}
          onChange={(layout, headingNumbering) => {
            updatePageLayoutAndMetadata(layout, {
              ...document.metadata,
              headingNumbering,
            });
          }}
        />
      )}

      {commandSettingsOpen && (
        <CommandSettingsDialog
          overrides={shortcutOverrides}
          customCommands={customCommands}
          addedFontCommands={addedFontCommands}
          fontFamilyOptions={commandFontFamilyOptions}
          fontLabel={commandFontLabel}
          platform={shortcutPlatform}
          onChange={setShortcutOverrides}
          onCustomCommandsChange={setCustomCommands}
          onClose={() => {
            setCommandSettingsOpen(false);
            setSettingsFocusEntryId(undefined);
          }}
          focusEntryId={settingsFocusEntryId}
        />
      )}

      {texCommandReferenceOpen && (
        <TexCommandReferenceDialog onClose={() => setTexCommandReferenceOpen(false)} />
      )}
      {tikzEditor.dialog}
      {chemicalFileId === activeFileId && chemicalInsertionEnabled && !documentWriteBlocked && (
        <Suspense fallback={null}>
          <ChemicalStructureDialog touch={embeddedHost?.notebook}
            onClose={() => setChemicalFileId(null)}
            onInsert={spec => {
              setChemicalFileId(null);
              pasteFigure(chemicalPayload(spec));
            }}
          />
        </Suspense>
      )}
      {texEnvironmentSettingsOpen && (
        <TexEnvironmentSettingsDialog
          preamble={document.metadata.texPreamble}
          tikzEnvironment={document.metadata.tikzEnvironment}
          focusEntryId={settingsFocusEntryId}
          onTikzChange={(tikzEnvironment) => updateMetadata({ ...document.metadata, tikzEnvironment })}
          onChange={(texPreamble) => {
            updateMetadata({ ...document.metadata, texPreamble });
            setStatusMessage(tE("status.texEnvUpdated"));
          }}
          onClose={() => { setTexEnvironmentSettingsOpen(false); setSettingsFocusEntryId(undefined); }}
        />
      )}
    </div>
    </MathEnvironmentProvider>
    </DocumentWriteReportContext.Provider>
    </DocumentWritableContext.Provider>
    </DocumentSessionContext.Provider>
    </PreferredFontContext.Provider>
    </OwnSurfacesContext.Provider>
    </EditorInputContext.Provider>
  );
}

function hasMeaningfulBodyContent(content: SigmaBlock[]): boolean {
  if (content.length !== 1) {
    return content.length > 0;
  }
  const only = content[0];
  return only.type !== "paragraph"
    || only.children.some((child) => child.type === "mathInline" || child.text.trim().length > 0);
}

function getInlineMathBlockIdFromDom(mathInlineId: string): string | undefined {
  if (typeof window === "undefined" || !mathInlineId) {
    return undefined;
  }

  const element = window.document.querySelector<HTMLElement>(
    `.inline-math-node[data-id="${CSS.escape(mathInlineId)}"]`,
  );
  const blockElement = element?.closest<HTMLElement>("[data-sigma-doc-id], .editor-block[id], [data-page-block]");
  const dataId = blockElement?.getAttribute("data-sigma-doc-id");
  return dataId || blockElement?.id || undefined;
}

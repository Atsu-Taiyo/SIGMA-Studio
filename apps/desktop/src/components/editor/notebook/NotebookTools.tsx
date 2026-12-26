"use client";

import { useT } from "@/lib/i18n/react";
import { lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import { INWARD, type Dock } from "./island-dock";
import { islandsRoom } from "./bottom-room";
import { ISLANDS_REACH } from "./island-room";
import { Islands, type IslandsControl } from "./Islands";
import { PenBar } from "./PenBar";
import { ProblemParts } from "./ProblemParts";
import { hangPlaced, seenNote, type ShownParts } from "./shown-parts";
import { collectProblemDisplayParts, isProblemDisplayFiltered } from "@/features/rendering/core";
import { PencilPalette, type PencilPaletteControl, type PencilPose } from "./PencilPalette";
import type { SqueezePhase } from "./pencil-palette";
import { ColorSheet, type SheetView } from "./ColorSheet";
import { putAwaySheet, takeOutSheet, useSheetOut, useWholeSheet } from "./sheet-preferences";
import { SheetButtons, SheetSettings } from "./SheetControls";
import { sheetSight, useSheetTouch } from "./use-sheet-touch";
import { INSERT_ITEMS, newFormula, underText, withoutBlankFormula, type InsertContext } from "./insert-items";
import { NotebookChartSettings } from "./NotebookChartSettings";
import { NotebookGraph3DSettings } from "./NotebookGraph3DSettings";
import { chemicalFormula } from "../chemistry/formula-label";
import { isWritten, NotebookShapeEditor } from "./NotebookShapeEditor";
import { NotebookGraphCrop } from "./NotebookGraphCrop";
import { NotebookGraphSettings } from "./NotebookGraphSettings";
import { figuresForMaterial, NotebookMaterials } from "./NotebookMaterials";
import { CommentDockPanel, type CommentDockProps } from "../CommentDock";
import { commentPlace, peopleInNotebook } from "./comments";
import { countCommentThreads, type CommentView } from "@/lib/comments";
import { isComposingKeyboardEvent } from "@/lib/composing-key";
import { useFlushRequests } from "../editor-input-context";
import type { FlushOverlayChangesDetail } from "../page-overlay-types";
import { ToolbarPopover } from "../ToolbarPopover";
import { SwitchField } from "@/components/ui/settings";
import { Toast } from "@/components/ui/Toast";
import { Button } from "@/components/ui/Button";
import { Icon, useIconName } from "@/components/ui/Icon";
import type { IconName, NamedIcon } from "@/components/ui/icons";
import { insertTopLevelDocumentBlocks, type InkPin, type OverlayPoint, type OverlayShape, type PageBackground, type SigmaCommentAnchor, type SigmaDocument } from "@/features/document";
import { pageTopInset } from "../editor-shell/page-navigation";
import type { ZoomAnchor } from "../editor-shell/paper-zoom";
import { getDefaultPageLayout, getPageMetrics } from "@/features/document/application/page-layout";
import { getShapeBounds, hitsInk, inkParts, inkPoint, isInk, isTape, type InkLine, type InkPoint } from "@/features/drawing";
import { overlayStrokeWidth } from "@/features/rendering/core";
import { createInkLine, inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { storedNote } from "@/lib/notebook-next-sheets";
import { downloadGeneratedFile } from "@/lib/download-file";
import { findBlockElement } from "../page-canvas/comment-geometry";
import { glassOver } from "../page-canvas/paper-glass";
import { convertToSections, insertInk, notebookSections, setSheetBackground, splitSheet } from "@/lib/notebook";
import { addShapes, addSheet, addStroke, carryFigures, editSelectedPages, findRoom, insertFigures, joinSheet, moveSheets, ownSheets, sheetLengths, type PaperBox, type SheetPlaces } from "@/lib/notebook-pages";
import { sectionOfBlocks } from "@/features/document/model/page-section";
import { createId } from "@/lib/id";
import { cloneMaterialContentForInsert } from "@/lib/materials";
import type { MaterialContent } from "@/types/material";
import { addVideo, embedUrl, parseVideoUrl, videoFrame, videoOf, watchUrl, LINK_FRAME, VIDEO_FRAME, type VideoSource } from "@/lib/notebook-video";
import { createOverlayDragHistoryGroup } from "../overlay-canvas/drag-history-group";
import { createTextShapeFromBlocks } from "../overlay-canvas/clipboard-overlay-payload";
import { prepareOverlayShapesForPaste, type PrepareOverlayShapesForPasteInput } from "../overlay-canvas/paste-shapes";
import { parseMarkdownToTextFlowBlocks } from "@/lib/markdown-to-text-flow";
import { anchorInk, canvasSpace, inkOnScreen, isMarker, justWritten, locateSheets, pinFrames, resolveCanvasInk, sameLetter, seenPaper, sheetPlaces, strokesAround, type WrittenStroke } from "./ink-geometry";
import { PendingInk, type PendingStroke } from "./pending-ink";
import { journalFor, receiveKept } from "./ink-journal";
import type { LiveInk } from "./live-ink";
import { EraserOnPaper } from "./EraserOnPaper";
import { EraserOptions, type PageEraser } from "./EraserSettings";
import { SHAPE_DELAY, erasesOf, figureSize, pencilAction, useInkPreferences, widthOf, type InkKey, type InkPreferences, type PencilAction, type PencilGesture } from "./ink-preferences";
import { BAR_TOOLS, barOf, brushOf, inputMode, isDrawingTool, isWriteKind, toolStore, type BarTool, type Hand, type ToolEvent } from "./tool-state";
import { BAR_END, barTools, isNarrow, type BarEnd } from "./bar-items";
import { BarTabs } from "./bar-tabs";
import { sightOf, ToolRow, useBarWidth, type NotebookText } from "./ToolRow";
import { useBodyMenu, type BodyBlock } from "./use-body-menu";
import { bookmarkOn, useBookmarks } from "./use-bookmarks";
import { useFigureFiles } from "./use-figure-files";
import { useFingerScroll } from "./use-finger-scroll";
import { useFingerText } from "./use-finger-text";
import { useInputMode } from "./use-input-mode";
import type { TextPage } from "./TextFormatRows";
import { WrittenFormat, type LetterActions } from "./TextIsland";
import { clipSelection, pagesUnder, pictureWidth } from "./lasso";
import { requestNotebookRegion } from "./use-notebook-regions";
import { NotebookPreferences } from "./NotebookPreferences";
import { NotebookSettings } from "./NotebookSettings";
import { clearRecords, exportRecords, recordUndo } from "./ink-record";
import { NoteCover, type CoverSize } from "./NoteCover";
import { notebookHost, sendToTablet } from "./host";
import { PageSidebar, type PageEdit } from "./PageSidebar";
import { paperPressed, showPages, usePagePanel } from "./page-panel";
import { holdSheet, whenLaidOut } from "./hold-sheet";
import type { NextSheets } from "./next-sheets";
import { PaperChoice } from "./PaperPicture";
import { pageKey } from "./page-pictures";
import { MovingLines, type MovingView } from "./DragLines";
import { FigureSketch } from "./FigureSketch";
import { GraphOrigin } from "./GraphOrigin";
import { LassoMark, type LassoView } from "./LassoMark";
import { coversText, figureArea, isDrawn, surrounds } from "./figures";
import { fingerTap } from "./finger-tap";
import { mainPiece, withPieces, type FigureRest } from "./cut-figure";
import { eraseAll, kindsOn, pageOf } from "./page-eraser";
import { isGraph } from "./graph-crop";
import { RubbedFigures, type RubbedFiguresView } from "./RubbedFigures";
import { CropActions, PasteAction, SelectionActions, type PhotoActions } from "./SelectionActions";
import { preparePhoto } from "./prepare-photo";
import { cropped, isPhoto, photoShapes, placePhotos, sheetStarts, uncropped, wholePicture, type Photo } from "./photos";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Inline, Stack } from "@/components/ui/layout";
import type { Area } from "./figures";
import { placeLabel, ReferenceMarks, ReferencesDialog } from "./References";
import { areaOfPlace, copiedPlaceFor, copyPlace, hereNow, openNote, openWebPage, scrollBack, scrollToArea, takeWaitingPlace, type BackPoint } from "./reference-places";
import { addReference, findPlace, followShapes, followStrokes, ownerOfChoice, referencesOf, removeReference, withInkGroup, type Reference, type ReferenceOwner, type ReferencePlace } from "@/lib/object-references";
import { addBookmark, removeBookmarks } from "@/lib/page-bookmarks";
import { NO_WORDS } from "../SearchPanel";
import { NoteSearchPanel, type NoteSearch } from "./NoteSearchPanel";
import { SelectionFrame } from "./SelectionFrame";
import { framePasted, siteName, VideoDialog, VideoFrames, type ScreenRect, type VideoPlaying } from "./Videos";
import { stepName, type Direction, type Step } from "./next-step";
import { useFigureTool, type SketchView } from "./use-figure-tool";
import { hasCopied, useSelection } from "./use-selection";
import { useSnapping } from "./use-snapping";
import { shapePoints } from "./held-shape";
import { FigureList } from "./ToolOptions";
import { ToolHints } from "./ToolHints";
import { useBoardView, type Board } from "./use-board-view";
import { useHeldMenu } from "./use-held-menu";
import { GRADE_MARK, openProblemMenu, pressableButtons, PROBLEM_BUTTON, problemSign, sizeProblemButtons } from "./problem-signs";
import { inkMark, useHoverMark } from "./use-hover-mark";
import { PointerOnPaper } from "./PointerOnPaper";
import { pointerOn } from "./red-pointer";
import { useInkGestures, type StrokeRequest } from "./use-ink-gestures";
import { onlyThePage } from "./only-the-page";
import { useNotebookView } from "./use-notebook-view";
import { usePlacement } from "./use-placement";
import { useRemoved } from "./use-removed";
import { useWrittenFormulas } from "./use-written-formulas";
import { useGrading } from "./use-grading";
import { linesEndAt } from "./use-box-sizes";
import { usePaper } from "./use-paper";
import { endWriting, insertFormula, useTextBoxes, type ChosenByTools, type TextBoxes } from "./use-text-boxes";
import { selectedArea } from "./written-text";
import { useTwoFingers } from "./use-two-fingers";
import type { ScreenPoint } from "./views";
import { captureRegionImage, waitForNextPaint } from "../region-capture/region-capture-client";
import { dismissPageMenu, isPageMenuOpen } from "../page-canvas/page-menu-request";
import type { AiEditAttachment } from "../editor-shell/editor-host-contracts";
import type { EmbeddedEditorHost } from "../editor-shell/document-lifecycle-types";
import { DOCUMENT_BLOCK_OPERATION_PORTS } from "../editor-shell/document-operation-ports";
import type { MaterialLibraryController } from "../editor-shell/use-material-library-controller";
import { SaveStatusBadge, SetAsideStatus } from "../editor-shell/SaveStatusIndicators";

const NotebookChemistry = lazy(() => import("./NotebookChemistry"));

type Menu = "options" | "eraser" | "more" | "search" | "comments" | "insert" | "parts" | "sheet";
type Change = (change: (doc: SigmaDocument) => SigmaDocument, options?: { historyGroup?: string; coalesce?: boolean; settled?: boolean; stored?: boolean; pages?: number }) => boolean;

/** The parts whose settings open from the paper, as a double click opens them in the editor of the material. */
const SETTINGS = new Set<string>(["graph2dShape", "graph3dShape", "chartShape", "tableShape", "text", "callout", "chemicalStructureShape"]);

interface Props {
  /**
   * The editor's own canvas (`.editor-canvas`). A desktop workspace mounts it outside the editor's shell and moves it
   * when the tabs are split, so the page and the notebook styles are found from it, not from the shell.
   */
  surface: HTMLElement | null;
  doc: SigmaDocument;
  commit: Change;
  /** The blank sheets below the last page, which `doc` is shown with and the note does not have. */
  nextSheets?: NextSheets;
  /** The page in sight, which can be one of those, and how many the note has. */
  currentPage: number;
  pageCount: number;
  selectedId: string | null;
  /** A figure or a box of the page is selected. */
  figureSelected: boolean;
  releaseFigures(): void;
  tablet: boolean;
  /** The file the document is kept in, where the host has one. */
  file?: Pick<EmbeddedEditorHost, "name" | "rename" | "share" | "inkSession" | "mark" | "formulas" | "grader">;
  /** A whiteboard: one surface without pages or edges, whose strokes stay where they are drawn. */
  board?: Board;
  /** The text boxes on the pages of a note (`use-text-boxes.ts`). */
  textBoxes?: TextBoxes;
  discussion: CommentDockProps["panel"];
  search: NoteSearch;
  zoom: number;
  /** `covered`: how far down something floats over the paper. */
  go(page: number, behavior?: ScrollBehavior, covered?: number): void;
  magnify(zoom: number, at?: ZoomAnchor): void;
  undo(): void;
  redo(): void;
  /** What the next step of undo or redo changes in the note which is shown. */
  nextStep(direction: Direction, doc: SigmaDocument): Step | undefined;
  /** Another number as soon as an undo would take back something else. */
  undoStep(): number;
  close(): void;
  /** Puts a block into the body, below the one which is selected. `writeOver`: its first words are selected, to be written over. */
  addBlock?(block: BodyBlock, options: { writeOver: boolean }): void;
  /** Which parts of its problems are shown. */
  parts?: ShownParts;
  /** The size, color and other formats of the text, for the row of the text tool. */
  textTools?: Omit<NotebookText, "ribbon">;
  /** The shelf of materials, whose dialogs are shown here (`NotebookMaterials`). */
  materials?: MaterialLibraryController;
  openFile(fileId: string): Promise<void>;
  /** The dialogs behind 「取り込む」 and 「出力する」. A file goes into the body under the block `below`. */
  openImport(below: string | null): void;
  openOutput(): void;
  ask(attachment: AiEditAttachment, anchor: { left: number; top: number }): void;
}

const HINT_KEY = "sigma-notebook-pencil-hint";
const DOUBLE_TAP_MS = 350;
/** A finger which taps is gone within this time. */
const TAP_MS = 500;
/** An answer is never put in a box narrower than this, even under a narrow area. */
const ANSWER_MIN_WIDTH = 240;

interface ToolButtonOptions {
  active?: boolean; disabled?: boolean; expanded?: boolean;
  /** What the tip says of it (`notebook.hints`), where its name does not stay the same. */
  hint?: string;
  /** Its picture is filled in (`Icon`). */
  filled?: boolean;
}
/** The color and width "write" leaves, as a dot at its corner. `switched` is set when the tool was not chosen on the bar. */
interface ToolInk { color: string; width: number }
function ToolButton({ label, title = label, icon, action, active, disabled, expanded, hint, filled, ref, ink, switched }: ToolButtonOptions & {
  label: string; title?: string; icon: IconName; action(): void; ref?: RefObject<HTMLButtonElement | null>; ink?: ToolInk; switched?: number;
}) {
  return <Button tone="ghost" iconOnly aria-label={label} title={title} disabled={disabled} ref={ref} key={switched}
    aria-pressed={active} aria-expanded={expanded} onClick={action} data-hint={hint} data-switched={switched ? "" : undefined}>
    <Icon name={icon} size={18} filled={filled}/>
    {ink && <span className="notebook-tool-ink" data-tool-ink={ink.color + " " + ink.width} style={{ background: ink.color }}/>}
  </Button>;
}
/** One whose name changes keeps its place by `hint`: made anew between the touch and the click, it would lose the press. */
const toolButton = (label: string, icon: IconName, action: () => void, options: ToolButtonOptions = {}) =>
  <ToolButton key={options.hint ?? label} label={label} icon={icon} action={action} {...options}/>;

const PLACE_FIELDS = ["note", "shapeId", "blockId", "sectionId", "ink"] as const;
const samePlace = (a: object, b: object) => (a as { kind?: string }).kind === "place" && (b as { kind?: string }).kind === "place"
  && PLACE_FIELDS.every(field => (a as Record<string, unknown>)[field] === (b as Record<string, unknown>)[field]);

/** The block of the body in the middle of `area`, for references on a problem or a formula. */
function blockAt(canvas: HTMLElement, doc: SigmaDocument, area: { left: number; top: number; width: number; height: number }): string | undefined {
  const { screen } = canvasSpace(canvas), middle = screen({ x: area.left + area.width / 2, y: area.top + area.height / 2 });
  return doc.content.find(block => {
    const box = findBlockElement(canvas, block.id)?.getBoundingClientRect();
    return box && box.height > 0 && middle.x >= box.left && middle.x <= box.right && middle.y >= box.top && middle.y <= box.bottom;
  })?.id;
}

export function NotebookTools({ surface, doc, commit: commitNow, nextSheets, tablet, file, board, textBoxes, discussion, search, go: goToPage, currentPage, pageCount, selectedId, figureSelected, releaseFigures, magnify, zoom, undo, redo, close, openFile, openImport, openOutput, ask, addBlock, parts, textTools, materials, nextStep, undoStep }: Props) {
  const t=useT("editor");
  const chrome=useT("chrome"), common=useT("common");
  const renderSettings = useContext(NotebookPreferences);
  const [settingsOpen, showSettings] = useState(false);
  const [preferences, setPreferences] = useInkPreferences();
  const { paperOnly } = preferences;
  const store = toolStore();
  const { tool, hand, kind, visit, placing } = useSyncExternalStore(store.subscribe, store.get, store.get);
  /** An area is pulled for a part of the list "挿入". One finger pulls it as well as the pencil, whatever it does otherwise. */
  const pulling = !!placing && !placing.origin, finger = preferences.finger || pulling;
  /** The tool of the bar which is in hand. While a part of that list goes to the paper it is none of them. */
  const shownTool = placing?.listed ? undefined : barOf(hand);
  const barWidth = useBarWidth(), narrow = isNarrow(barWidth);
  /** A button of the bar which has no room there. It is in "…" instead. */
  const folded = (name: BarEnd) => tablet && !BAR_END[barWidth].includes(name);
  const toolsInSight = tablet ? barTools(barWidth) : BAR_TOOLS, awayTool = shownTool && !toolsInSight.includes(shownTool);
  const tabs = useContext(BarTabs);
  const nameOf = useIconName();
  const mode = inputMode(tool);
  /** Set when the tool changed without the bar, from the pencil or after erasing, so that the bar shows it. */
  const [switched, setSwitched] = useState(0);
  /** The list of all figures opens from the last of the figures in sight, or from the tool while its settings are folded away. */
  const figuresAnchor = useRef<HTMLButtonElement>(null), shapeAnchor = useRef<HTMLButtonElement>(null);
  /** The settings of the eraser open from their button in the island, or beside the place `eraserAt` where the arc had them. */
  const eraserAnchor = useRef<HTMLButtonElement>(null), eraserSpot = useRef<HTMLSpanElement>(null);
  const [eraserAt, setEraserAt] = useState<ScreenPoint>();
  /** Where the slider is which sets the size of the eraser, while that is seen on the paper. */
  const [sizing, setSizing] = useState<DOMRect>();
  const searchAnchor = useRef<HTMLButtonElement>(null);
  const pagePanel = usePagePanel();
  const moreAnchor = useRef<HTMLButtonElement>(null);
  /** Scanned pages which wait for the choice where they go. */
  const [scans, setScans] = useState<Photo[]>();
  /** The photo or the graph whose frame is being cropped. */
  const [cropping, setCropping] = useState<string>();
  const insertAnchor = useRef<HTMLButtonElement>(null);
  /** The part whose settings are open. */
  const [editing, setEditing] = useState<string>();
  /** Where on the screen the menu of what is chosen was opened. */
  const [menuAt, setMenuAt] = useState<OverlayPoint>();
  /** What is open of the settings of the text being written. */
  const [textPage, setTextPage] = useState<TextPage>();
  /** What was just put on the paper, to be chosen once it is in the note. */
  const placed = useRef<readonly string[]>(undefined);
  /** A box which was put on the paper to be written in. */
  const begun = useRef<string>(undefined);
  /** The templates of structural formulas are open. */
  const [structures, setStructures] = useState(false);
  /** The six tools of the bar. "write" shows the kind written with, and its color. */
  const barLooks: Record<BarTool, [string, IconName]> = {
    write: [t("notebook.write"), kind],
    eraser: [nameOf("eraser"), "eraser"], lasso: [nameOf("lasso"), "lasso"], shape: [nameOf("shape"), "shape"], text: [t("notebook.text"), "text"], pointer: [nameOf("pointer"), "pointer"],
  };
  /** The light of the red pointer on this note, and its trails, of which some lie there until they are cleared. */
  const light = pointerOn(doc.docId), trails = { last: useSyncExternalStore(light.subscribe, light.lasts, () => false), clear: light.clear };
  const [menu, setMenu] = useState<Menu | null>(null);
  /** The eraser went over the paper while it takes nothing. On the PC the bar shows that all is off. */
  const [spared, setSpared] = useState(false);
  const counts = useMemo(()=>countCommentThreads(doc.comments,discussion.currentUserId),[doc.comments,discussion.currentUserId]);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  /** Where the lasso tapped on free paper: what was copied can be put there. */
  const [pasteAt, setPasteAt] = useState<OverlayPoint>();
  const canvas = usePaper(surface);
  const [status, setStatus] = useState("");
  const { removed, canComeBack, letGo } = useRemoved(doc, undoStep);
  const pageRemoved = () => tablet ? canComeBack(t("notebook.pageGone"), t("notebook.bringPageBack")) : setStatus(t("notebook.pageRemoved"));
  const [hint, setHint] = useState(false);
  /** The colored sheet: whether it is out on this note, what is done with it while a hand does it, and the button of its settings. */
  const sheetOut = useSheetOut(doc.docId), wholeSheet = useWholeSheet(doc.docId), sheetView = useRef<SheetView>(null), sheetAnchor = useRef<HTMLButtonElement>(null);
  const [rename, setRename] = useState(false);
  const [cover, setCover] = useState<(size: CoverSize) => void>();
  /** The address of a video is being asked for. */
  const [askVideo, setAskVideo] = useState(false);
  const [video, setVideo] = useState<VideoPlaying>();
  const loop = useRef<LassoView>(null), ring = useRef<HTMLDivElement>(null), rubbed = useRef<RubbedFiguresView>(null);
  const bar = useRef<HTMLDivElement>(null);
  /** Where the bar over the page ends. */
  const barBottom = () => bar.current?.getBoundingClientRect().bottom ?? 0;
  const sections = notebookSections(doc);
  /** The note without the blank sheets below it: what is done to pages is done to this one (`commitPages`). */
  const note = storedNote(doc);
  /** The sheets as page operations see them. A material without sections gets them with the first operation. */
  const paged = useMemo(() => convertToSections(note), [note]), sheets = notebookSections(paged);
  const drawing = isDrawingTool(tool) ? tool : undefined;
  const brush = isWriteKind(hand) ? brushOf(hand) : drawing;
  /** The colors and widths of the kind in hand, of the figures, or else of the kind last written with. */
  const inkKey: InkKey = isWriteKind(hand) ? hand : tool === "shape" ? "shape" : kind;
  const { color } = preferences[inkKey], width = widthOf(preferences[inkKey]);
  const writeInk = { color: preferences[kind].color, width: widthOf(preferences[kind]) };
  /** The note without what is hidden with some parts of its problems. The tools neither see nor take that. */
  const seen = useMemo(() => seenNote(doc, parts?.hidden), [doc, parts?.hidden]);
  /** The paper has only a part of the note. Where its pages begin and end is then not known. */
  const partial = !board && !!parts && isProblemDisplayFiltered(parts.filter);
  /** With the solutions hidden, to solve the problems, a page can still be put at the end: there is nothing behind it that would have to move. */
  const addsPages = !board && (!partial || !!parts?.filter.problem);
  const tapes = useMemo(()=>inkShapes(seen).filter(isTape),[seen]);
  /** Strokes on the page which are not in the material yet (`pending-ink.ts`). */
  const pendingRef = useRef<PendingInk>(null);
  const takeInRef = useRef<(strokes: PendingStroke[]) => void>(() => {});
  /** Only read in handlers and effects. */
  const pending = () => pendingRef.current ??= new PendingInk(strokes => takeInRef.current(strokes));
  /** Every change of the material from here comes after the strokes written before it. */
  const commit: Change = (change, options) => {
    pending().flush();
    return commitNow(canvas && partial ? d => hangPlaced(d, change(d), parts!, canvasSpace(canvas).stride) : change, options);
  };
  const commitPages: Change = (change, options) => commit(change, { ...options, stored: true });
  /** Points of a figure which are being placed go back one by one. */
  const undoNow = () => { if (figure.back()) return; pending().flush(); clear({ stay: tablet && selection.stay() }); recordUndo(); undo(); };
  const redoNow = () => { figure.finish(); pending().flush(); clear({ stay: tablet && selection.stay() }); redo(); };
  const toggle = (name: Menu) => { pending().flush(); setMenu(menu === name ? null : name); };
  const clear = ({ stay = false } = {}) => { if (!stay) selection.clear(); setPasteAt(undefined); setCropping(undefined); setEditing(undefined); setStructures(false); setMenuAt(undefined); };
  /** A figure whose points are being placed ends as it is before the tool draws another one, and a graph keeps its origin in the middle. */
  const prefer = (next: Partial<InkPreferences>) => {
    if (next.shape) figure.finish();
    if (placing && next.shape && next.shape.command !== preferences.shape.command) act({ type: "placed" });
    // The record is kept only while it is on.
    if (next.recordInk === false) void clearRecords();
    setPreferences(next);
  };
  /** The record goes to the share sheet of the iPad, or is downloaded in a browser. */
  const exportRecord = async () => {
    const json = await exportRecords();
    if (notebookHost()) { sendToTablet({ action: "inkLog", json }); return; }
    try { await downloadGeneratedFile(new Blob([json], { type: "application/json" }), "ink-record.json"); } catch { /* The user closed the dialog. */ }
  };
  /** Every change of the tool goes through the table of `tool-state.ts`. */
  const act = (event: ToolEvent) => {
    const before = store.get();
    const effect = store.dispatch(event);
    if (effect === "palette") return effect;
    // The body is written in with the text tool as well, and lets go of what was chosen over it.
    if (store.get().hand === before.hand && store.get().placing === before.placing) { if (event.type === "edit") clear(); return; }
    figure.finish(); pending().flush(); clear(); setMenu(null); setTextPage(undefined); setStatus("");
    if (event.type === "pencil" || event.type === "erased") setSwitched(n => n+1); else setSwitched(0);
  };
  const choose = (next: BarTool) => {
    // The tool in hand, pressed once more, shows its settings again.
    if (next === shownTool && preferences.folded) setPreferences({ folded: false });
    act({ type: "choose", tool: next });
  };
  const takeHand = (next: Hand) => act({ type: "hand", hand: next });
  /** The settings of the eraser, with the eraser in hand: beside a place on the screen, or from their button in the island. */
  const openEraser = (at?: ScreenPoint) => { if (at) act({ type: "choose", tool: "eraser" }); else choose("eraser"); setSpared(false); setEraserAt(at); setMenu("eraser"); };
  /** Once the eraser has taken something, someone who only borrowed it has the tool before it again. */
  const erased = () => { if (preferences.eraserReturns) act({ type: "erased" }); };
  // Opening the tools, or coming back to them from the editor of the material, starts with a tool of the pencil.
  useLayoutEffect(() => { toolStore().dispatch({ type: "resume" }); }, []);
  useInputMode(surface, mode, finger && !notebookHost());
  // A tool that works on the paper lets go of the figures. Their handles would lie over the strokes, and ⌫ would delete them.
  useEffect(() => { if (figureSelected && tool !== "text") releaseFigures(); }, [figureSelected, tool, releaseFigures]);
  const changeWords = search.change;
  useEffect(()=>{
    if (menu === "search") return ()=>changeWords(NO_WORDS);
  },[menu, changeWords]);

  const showHint = () => {
    if (!tablet || finger || !drawing) return;
    try {
      if (localStorage.getItem(HINT_KEY)) return;
      localStorage.setItem(HINT_KEY,"shown");
    } catch { return; }
    setHint(true);
  };
  const go = (page: number, behavior?: ScrollBehavior) => goToPage(page, behavior, tablet ? ISLANDS_REACH : 0);
  const pageView = useNotebookView({ canvas, docId: doc.docId, zoom, magnify, enabled: tablet && !board, inset: scale => pageTopInset(doc, scale, ISLANDS_REACH) });
  /** The text tool shares the choice with the others. */
  const byTools: ChosenByTools = { any: () => !!selection.area, clear: () => clear(), take: (id, byFinger) => { clear(); selection.choose([id], undefined, byFinger); } };
  const boardView = useBoardView({ board, canvas, docId: doc.docId, background: doc.pageLayout?.background, shapes: () => inkShapes(doc), tool, finger, chosen: byTools, moved: showHint });
  useFingerScroll(canvas, !!tablet && !board, finger);
  useTwoFingers(canvas);
  useSheetTouch({ canvas, note: doc.docId, view: sheetView, pressed: () => { setMenu(null); setPasteAt(undefined); } });
  const view = board ? boardView : pageView;
  const togglePages = () => {
    setMenu(null);
    const change = () => flushSync(() => showPages(!pagePanel.open));
    // Over the paper the list takes nothing from it.
    if (pageView && pagePanel.form === "beside") pageView.makeRoom(change); else change();
  };
  /** The settings of the tool go to another edge of the screen. The paper gives them the room it has there, and takes back what it had given. */
  const dockAt = (dock: Dock) => {
    const change = () => flushSync(() => setPreferences({ dock }));
    if (pageView) pageView.makeRoom(change);
    // A board has no edge to lie beside. What floats there beside a figure or a text goes out of the way, as after moving it.
    else { change(); canvas?.closest(".editor-canvas")?.dispatchEvent(new Event("scroll")); }
  };
  const arc = useRef<PencilPaletteControl>(null), islands = useRef<IslandsControl>(null);
  const lastTap = useRef<ScreenPoint & { time: number }>(undefined);
  /** When a press outside put the list over the paper away. */
  const putAway = useRef(-Infinity);

  /** The strokes at the place where the editor draws them now. */
  const resolved = () => canvas ? resolveCanvasInk(canvas,inkShapes(seen),sections) : inkShapes(seen);
  const update = (change: (all: OverlayShape[]) => OverlayShape[], { place = false, then = (d: SigmaDocument) => d } = {}) =>
    commit(d => then(withInkShapes(d, change(place && canvas ? resolveCanvasInk(canvas, inkShapes(d), notebookSections(d)) : inkShapes(d)),
      canvas ? pinFrames(canvas) : undefined)));
  /** What an eraser has left of strokes and figures. What belonged to a figure goes on with the largest of its pieces. */
  const erase = (rest: ReadonlyMap<string, InkLine[]>, cuts: readonly FigureRest[]) => {
    const renamed = new Map(cuts.flatMap(cut => { const main = cut.base ? undefined : mainPiece(cut); return main ? [[cut.figure.id, main.id]] : []; }));
    return update(all => withPieces(all.flatMap(s => rest.get(s.id) ?? [s]), cuts), { place: true, then: d => followShapes(followStrokes(d, rest), renamed) });
  };
  /** Strokes taken in a moment ago, which the page does not draw yet. */
  const fresh = useRef<InkLine[]>([]);
  /** This screen of the note: what it sends keeps going to its note while the note is read again. */
  const [journal] = useState(() => journalFor(file?.inkSession ?? ""));
  /** Strokes taken in which the app still keeps, because no saved file has them yet (`ink-journal.ts`). */
  const taken = useRef(journal.held);
  useLayoutEffect(() => {
    // The material changes at once, so this render has every stroke taken in before it. One which is not in it was
    // undone or erased already, even in the same moment as it was taken in.
    fresh.current = [];
    const known = new Set(inkShapes(doc).map(s => s.id));
    // Gone before the file had them: they must not come back after a crash.
    const gone = [...taken.current].filter(id => !known.has(id));
    for (const id of gone) taken.current.delete(id);
    journal.dropped(gone);
  }, [doc, journal]);
  /** All the ink there is, the strokes just written included, where it is drawn now. */
  const allInk = (): InkLine[] => {
    pending().flush();
    const ink = resolved().filter(isInk), known = new Set(ink.map(s => s.id));
    return [...ink, ...fresh.current.filter(s => !known.has(s.id))];
  };

  /** The pages on the paper, and the one of them in sight. */
  const pagesLaidOut = () => Math.max(pageCount, Number(canvas?.dataset.pageCount) || 0);
  const pageInSight = () => Math.min(currentPage, pagesLaidOut());
  /** Whether what lies there is on the page in sight. A board is one page. */
  const inSight = ({ stride } = canvasSpace(canvas!), count = pagesLaidOut(), page = pageInSight() - 1) => (area: Area) => !!board || pageOf(area, stride, count) === page;
  const fingerText = useFingerText({ canvas, doc, enabled: tablet, body: !board, act });
  /** The signs of the problems, with the buttons which are seen now. There is none where something is chosen or a figure lies on it. */
  const signs = (byFinger: boolean) => {
    const buttons = canvas && !board && !placing ? pressableButtons(canvas) : undefined;
    return (at: ScreenPoint) => {
      const sign = buttons && problemSign(canvas!, at, byFinger, buttons);
      return sign && !document.elementFromPoint(at.x, at.y)?.closest(".notebook-selection") && !selection.at(canvasSpace(canvas!).point(at.x, at.y), "pen") ? sign : undefined;
    };
  };
  const writing = useTextBoxes({ canvas, doc, active: tablet && tool === "text", finger, boxes: textBoxes, chosen: byTools, commit,
    forMenu: (at, byFinger) => isPageMenuOpen() || !!signs(byFinger)(at), leave: visit && (() => act({ type: "edited" })) });
  const selection = useSelection({ canvas, doc: seen, board: !!board, paperOnly, commit, allInk, photos: tablet });
  const { area, region } = selection;
  /** What the eraser goes over besides handwriting. The frame of a video is a box in the material, and a picture on the paper. */
  const erasableFigures = () => selection.figures().filter(s => !videoOf(doc, s.id));
  /** What of that is on the page in sight. Looked up once while the settings of the eraser are open, not with every choice made in them: a note can have thousands of strokes. */
  const onPage = useMemo(() => {
    if (menu !== "eraser" || !canvas) return;
    const here = inSight();
    return { kinds: kindsOn(resolved().filter(isInk), erasableFigures(), here), locked: selection.takeable()[1].some(s => isDrawn(s) && here(figureArea(s))) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the note and the page in sight change it
  }, [menu, canvas, seen, currentPage, pageCount]);
  /** Everything of the page at once. What it says and what it does come from the same kinds. */
  const pageEraser = ({ kinds, locked }: NonNullable<typeof onPage>): PageEraser => {
    const { on, takes } = erasesOf(preferences.erases), all = takes === "all", names = on.map(nameOf).join(t("notebook.listComma"));
    const where = board ? t("notebook.clearing.board") : t("notebook.clearing.page", { page: pageInSight() }), nothing = !on.some(kind => kinds.has(kind));
    return {
      name: t(board ? all ? "notebook.clearing.clearBoard" : "notebook.clearing.clearBoardSome" : all ? "notebook.clearing.clearPage" : "notebook.clearing.clearPageSome"),
      says: takes === "none" ? [t("notebook.clearing.noKindHint")] : nothing ? [t(all ? "notebook.clearing.emptyHint" : "notebook.clearing.emptySomeHint", { where })] : [
        t(all ? "notebook.clearing.allHint" : "notebook.clearing.someHint", { where, names }), t(all ? "notebook.clearing.allStayHint" : "notebook.clearing.someStayHint"),
        ...(locked && preferences.erases.shape ? [t("notebook.clearing.lockedHint")] : []), ...(partial ? [t("notebook.clearing.hiddenHint")] : [])],
      disabled: nothing,
      erase() {
        const { rest, cuts } = eraseAll(allInk(), erasableFigures(), preferences.erases, inSight());
        if (!erase(rest, cuts)) return;
        clear(); setMenu(null); erased();
        canComeBack(t(all ? "notebook.clearing.gone" : "notebook.clearing.goneSome"), t("notebook.clearing.back"));
      },
    };
  };
  /** What a question, a picture and a comment are about: all that the lasso went around, and else what is chosen. */
  const about = region ?? area;
  /** The editor always has a paragraph at hand for a comment, also when nobody writes in it. */
  const placeForComment = () => commentPlace({ region, area, chosen: selection.chosen, ids: selection.chosenIds, writing: tool === "text" ? discussion.candidateAnchor : null }, t);
  const startComment = (anchor: SigmaCommentAnchor | null) => { discussion.onStartThread(anchor); clear(); };
  /** The last look may have been at the mentions alone, from the list of notes. */
  const openComments = () => { pending().flush(); if (discussion.view === "mentions") discussion.onViewChange("open"); setMenu("comments"); };
  /** Writes a comment about what is chosen, or about the letters which are selected. One at a time. */
  const commentHere = tablet && !discussion.pendingAnchor ? () => { startComment(placeForComment()); openComments(); } : undefined;
  const scale = zoom / 100;
  useLayoutEffect(() => tablet && canvas ? sizeProblemButtons(canvas, scale) : undefined, [canvas, scale, tablet]);
  const sketch = useRef<SketchView>(null);
  /** The references of what is chosen, open in their dialog. `strokes`: handwriting which becomes a group with its first row. */
  const [linking, setLinking] = useState<{ owner: ReferenceOwner; strokes?: string[] }>();
  /** Where the page was before going to a reference. */
  const [back, setBack] = useState<BackPoint>();
  /** What is chosen, as one thing with references: a figure, handwriting, or the block of the body the lasso went around. */
  const chosenOwner = (): { owner: ReferenceOwner; strokes?: string[]; label: string } | undefined => {
    const { chosen } = selection;
    if (chosen.length) {
      const made = ownerOfChoice(doc, chosen);
      if (!made) return;
      return { owner: made.owner, ...(made.doc !== doc && { strokes: chosen.filter(isInk).map(s => s.id) }), label: t(`notebook.referencePlace.${placeLabel(chosen)}`) };
    }
    const blockId = canvas && area ? blockAt(canvas, doc, area) : undefined;
    return blockId ? { owner: { type: "block", blockId }, label: t("notebook.referencePlace.block") } : undefined;
  };
  const withOwner = (d: SigmaDocument, { owner, strokes }: { owner: ReferenceOwner; strokes?: string[] }) =>
    owner.type === "ink" && strokes ? withInkGroup(d, owner.key, strokes) : d;
  const placeOf = (owner: ReferenceOwner): ReferencePlace =>
    owner.type === "shape" ? { shapeId: owner.shapeId } : owner.type === "ink" ? { ink: owner.key } : { blockId: owner.blockId };
  const copiedPlace = copiedPlaceFor(doc);
  const owned = area ? chosenOwner() : undefined;
  /** The copied place is the thing itself, or one of its references already. */
  const pointsHere = (owner: ReferenceOwner) => !!copiedPlace && (
    (copiedPlace.docId === doc.docId && JSON.stringify(copiedPlace.place) === JSON.stringify(placeOf(owner)))
    || referencesOf(doc, owner).some(row => samePlace(row, copiedPlace.row)));
  const referenceActions = owned && {
    open: () => setLinking(owned),
    copyPlace: () => {
      if (owned.strokes) commit(d => withOwner(d, owned));
      copyPlace(doc, placeOf(owned.owner), owned.label);
      setStatus(t("notebook.placeCopied"));
    },
    ...(copiedPlace && !pointsHere(owned.owner) && { paste: () => {
      commit(d => addReference(withOwner(d, owned), owned.owner, copiedPlace.row));
      setStatus(t("notebook.referenceAdded"));
    } }),
  };
  /** Show a place of this note: it comes to the middle of the screen and is chosen. */
  const show = (place: ReferencePlace, from?: BackPoint) => {
    const found = canvas && areaOfPlace(canvas, seen, place);
    if (!canvas || !found) { setStatus(t(partial && findPlace(doc, place) === "found" ? "notebook.referenceHidden" : "notebook.referenceMissing")); return; }
    if (from) setBack(from);
    scrollToArea(canvas, found.area);
    if (found.shapeIds.length) selection.choose(found.shapeIds); else clear();
  };
  const goTo = (reference: Reference) => {
    if (reference.kind === "url") { openWebPage(reference.url); return; }
    if (reference.kind !== "place" || !canvas) return;
    const here = hereNow(canvas, doc);
    if (reference.note && reference.note !== doc.docId) openNote(reference.note, { place: reference }, here);
    else show(reference, here);
  };
  const goBack = () => {
    if (!back || !canvas) return;
    if (back.docId === doc.docId) scrollBack(canvas, back); else openNote(back.docId, { scroll: back });
    setBack(undefined);
  };
  // A note opened for a reference shows its place, or the place it was left at.
  useEffect(() => {
    if (!canvas) return;
    const waiting = takeWaitingPlace(doc);
    if (!waiting) return;
    const frame = requestAnimationFrame(() => {
      if ("scroll" in waiting.target) scrollBack(canvas, waiting.target.scroll); else show(waiting.target.place, waiting.back);
    });
    return () => cancelAnimationFrame(frame);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each note that opens
  }, [canvas, doc.docId]);

  const addFigure = (shape: OverlayShape) => commit(d => withInkShapes(d, [...inkShapes(d), shape]));
  const movingLines = useRef<MovingView>(null);
  const snaps = useSnapping({ canvas, doc: seen, board: !!board, selection, view: movingLines, enabled: tablet });
  const figure = useFigureTool({ view: sketch, command: preferences.shape.command, scale, add: addFigure, snap: snaps.line,
    style: { color, size: figureSize(preferences.shape), dash: preferences.shape.dash }, tap: point => selection.tap(point, finger ? "touch" : "pen") });
  const placement = usePlacement({ placing, doc, canvas, view: sketch, commit, act,
    // As in the editor of the material the part is chosen, and the cells of a table or the settings of a 3D figure open at
    // once. A graph drawn with the figures is not, so that the next figure can be drawn over it.
    done(shape) {
      if (!placing?.listed) return;
      placed.current = [shape.id];
      if (shape.type !== "graph2dShape") setEditing(shape.id);
    } });
  /** The graph which is asked for its origin, where it is drawn now. */
  const waiting = placing?.origin ? selection.figures().find(s => s.id === placing.origin) : undefined;

  useLayoutEffect(() => {
    if (!canvas) return;
    const TAPE = '[data-ink-brush="tape"]';
    const updateTapes = () => {
      for (const el of canvas.querySelectorAll<HTMLElement>(TAPE)) {
        el.toggleAttribute("data-revealed", revealed.has(el.dataset.overlayShapeId!));
      }
    };
    updateTapes();
    // Only new tape needs it: looking through every stroke at each change of the page slows a full page down.
    const tapeIn = (node: Node) => node instanceof Element && (node.matches(TAPE) || !!node.querySelector(TAPE));
    const observer = new MutationObserver(records => {
      if (records.some(r => Array.from(r.addedNodes).some(tapeIn))) updateTapes();
    });
    observer.observe(canvas, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [canvas, revealed]);
  const flip = (id: string) => setRevealed(prev => {
    const result = new Set(prev);
    if (result.has(id)) result.delete(id); else result.add(id);
    return result;
  });
  const tapeAt = (p: InkPoint) => tapes.length ? resolved().findLast(s => isInk(s) && isTape(s) && hitsInk(s,p)) : undefined;

  /** The middle of the paper in sight, under the bar, in the space of the canvas. */
  function seenMiddle(): OverlayPoint | undefined {
    if (!canvas) return;
    const { left, right, top, bottom } = seenPaper(canvas, barBottom());
    return canvasSpace(canvas).point((left + right) / 2, (top + bottom) / 2);
  }
  const inserting: InsertContext = {
    board: !!board,
    // The app brings photos from there, made ready, back to `sigma-photos`.
    photo: source => sendToTablet({ action: "photo", source }),
    video: () => setAskVideo(true),
    chemistry() { clear(); setStructures(true); },
    materials(part) {
      if (!materials) return;
      setMenu(null);
      // Another note may have put something on the shelf since this one was opened.
      void materials.refreshMaterials();
      materials.setMaterialSearch("");
      if (part) { clear(); materials.setApparatusCategory(chrome("insert.apparatus")); } else materials.setMaterialLibraryOpen(true);
    },
    chooseShape() { choose("shape"); setMenu("options"); },
    place(shapes) {
      const middle = seenMiddle(), first = shapes[0];
      if (!middle || !first) return;
      const { w, h } = getShapeBounds(first), x = Math.max(0, middle.x - w / 2), y = Math.max(0, middle.y - h / 2);
      setMenu(null);
      // What is open closes first: a box for a formula which was left empty goes in the step which made it.
      flushSync(() => clear());
      if (!commit(d => insertFigures(d, shapes, {}, { x, y: underText(inkShapes(d), { x, y, w, h }) }))) return;
      placed.current = [first.id];
      if (SETTINGS.has(first.type)) setEditing(first.id);
      begun.current = first.type === "text" ? first.id : undefined;
    },
    pull: part => { act({ type: "place", part }); },
  };
  useEffect(() => {
    const ids = placed.current;
    if (!ids || !inkShapes(doc).some(s => ids.includes(s.id))) return;
    placed.current = undefined;
    selection.choose(ids);
  }, [doc, selection]);
  // Left without a formula it goes away, in its own step of undo. What was being written is in the note by now.
  useLayoutEffect(() => {
    const id = begun.current;
    if (!id || id === editing) return;
    begun.current = undefined;
    if (commit(d => withoutBlankFormula(d, id), { coalesce: true }) && selection.chosenIds.has(id)) selection.clear();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it is left
  }, [editing]);
  /** Figures as the editor of the material lays out what it inserts: around the middle of what is seen, inside the page there. */
  function lay(payload: PrepareOverlayShapesForPasteInput["payload"]) {
    const middle = seenMiddle();
    if (!canvas || !middle) return;
    const canvasWidth = canvas.offsetWidth, canvasHeight = canvas.offsetHeight, pageHeightPx = getPageMetrics(doc.pageLayout).page.heightPx;
    return prepareOverlayShapesForPaste({ payload, canvasWidth, canvasHeight, ...(board ? { centerAt: middle, unbounded: true }
      : { pointerPlacement: { point: middle, layout: { canvasWidth, canvasHeight, pageHeightPx, pageGapPx: canvasSpace(canvas).stride - pageHeightPx } } }) });
  }
  /** Puts them on the paper and chooses them: one step of undo. */
  function put(payload: Parameters<typeof lay>[0]) {
    const made = lay(payload);
    clear();
    if (made && selection.insert(made)) placed.current = made.selectedIds;
  }
  /** The last block of the body which begins above `y`, in the space of the canvas. */
  const blockAbove = (canvas: HTMLElement, y: number) => {
    const space = canvasSpace(canvas);
    return doc.content.filter(b => {
      const el = findBlockElement(canvas, b.id);
      return el && space.box(el.getBoundingClientRect()).y <= y;
    }).at(-1) ?? doc.content[0];
  };
  /** What goes into the body comes below what is being written there, or in the middle of what is seen. */
  function bodyPlace(): string | null {
    const middle = seenMiddle();
    return (tool === "text" ? selectedId : undefined) ?? (canvas && middle ? blockAbove(canvas, middle.y)?.id : undefined) ?? null;
  }
  /** Text goes into the body with its figures: one step of undo. */
  function putText(content: MaterialContent) {
    const middle = seenMiddle();
    if (!canvas || !middle) return;
    const below = bodyPlace();
    const made = cloneMaterialContentForInsert(content, { origin: middle });
    clear();
    commit(d => addShapes(insertTopLevelDocumentBlocks(d, below, made.blocks, DOCUMENT_BLOCK_OPERATION_PORTS), made.overlaySnapshot.shapes, made.overlaySnapshot.assets));
  }
  /** What is chosen goes on the shelf of materials. The frame of a video is only a box there. */
  const keepable = materials && selection.chosen.length && !selection.chosen.some(s => videoOf(doc, s.id))
    ? () => materials.openMaterialAddDialog(null, undefined, { selectedShapes: figuresForMaterial(selection.chosen), selectedAssets: selection.assets }) : undefined;
  const formulas = useWrittenFormulas({ reader: file?.formulas, canvas, allInk, commit, say: setStatus, became(box, strokes) {
    // Chosen as the handwriting was, unless something else has been chosen meanwhile.
    if ([...strokes].every(id => selection.chosenIds.has(id))) placed.current = [box];
    canComeBack(t("notebook.converting.done"), t("notebook.converting.back"));
  } });
  const grading = useGrading({ grader: file?.grader, canvas, doc, parts, board: !!board, scale, ink: resolved, takeIn: allInk, makeRoom: pageView?.makeRoom, begin: () => clear(), circle: () => choose("lasso"), say: setStatus });
  const notice = formulas.notice ?? grading.notice;
  /** The letters among what is chosen. A marker or a tape lies over what is there already, and says nothing by itself. */
  const letters = (formulas.convert || grading.gradeLassoed) && !selection.locked ? selection.chosen.filter(s => isInk(s) && !isMarker(s.props.ink.brush)) : [];
  /** The settings of what is chosen, as a double click opens them in the editor of the material. */
  const editable = !selection.locked && selection.chosen.length === 1 && SETTINGS.has(selection.chosen[0].type) ? selection.chosen[0].id : undefined;
  const editingType = editing && inkShapes(doc).find(s => s.id === editing)?.type;

  const inline = editing ? selection.figures().filter(isWritten).find(s => s.id === editing) : undefined;

  function insert() {
    const { area, chosenIds } = selection;
    if (!area || !canvas) return;
    const target=blockAbove(canvas,area.top+5);
    if (!target) return;
    commit(d=>insertInk(d,chosenIds,target.id,getPageMetrics(d.pageLayout).flow.columnWidthPx));
    clear();
    setStatus(t("notebook.inserted"));
  }

  function activeSection(among = sheets) {
    return canvas ? locateSheets(canvas, among).reverse().find(s => s.page !== undefined && s.page < currentPage) : undefined;
  }
  function addPage() {
    // The blank sheet in sight becomes the page.
    if (currentPage > pageCount && commitPages(d => d, { pages: currentPage })) { setMenu(null); return; }
    const section = partial ? undefined : activeSection();
    const next = section && sheets[sheets.findIndex(s => s.id === section.id)+1];
    const nextPage = canvas && next && locateSheets(canvas,sheets).find(s => s.id === next.id)?.page;
    const places = canvas && sheetPlaces(canvas,paged,pageCount);
    const owned = !partial && places && ownSheets(paged,places);
    commitPages(d => owned && d === note ? carryFigures(addSheet(owned,section?.id),owned,places) : addSheet(d,section?.id));
    setMenu(null);
    // 移動中に現在ページが元の紙へ戻ると、追加直後の削除が元の紙に作用する。
    const page = (nextPage ?? pageCount)+1;
    if (canvas) whenLaidOut(canvas,page,() => go(page,"instant"));
  }
  /** What is seen of the page now, and the paper of that page: where photos go. */
  function photoPlace(): { seen: Area; paper: Area; page: number } | undefined {
    if (!canvas) return;
    const space = canvasSpace(canvas), shown = seenPaper(canvas, barBottom());
    const a = space.point(shown.left, shown.top), b = space.point(shown.right, shown.bottom);
    const seen = { left: a.x, top: a.y, width: Math.max(1, b.x - a.x), height: Math.max(1, b.y - a.y) };
    if (board) return { seen, paper: seen, page: 0 };
    const count = Number(canvas.dataset.pageCount) || pageCount;
    const page = Math.min(count - 1, Math.max(0, Math.floor((seen.top + seen.height / 2) / space.stride)));
    const paper = paperOf(page, space.stride);
    // What is seen of that page alone.
    const top = Math.max(seen.top, page * space.stride), bottom = Math.min(seen.top + seen.height, page * space.stride + getPageMetrics(doc.pageLayout).page.heightPx);
    return { seen: { ...seen, top, height: Math.max(1, bottom - top) }, paper, page };
  }
  function paperOf(page: number, stride: number): Area {
    const { page: size, margins } = getPageMetrics(doc.pageLayout);
    return { left: margins.leftPx, top: page * stride + margins.topPx,
      width: size.widthPx - margins.leftPx - margins.rightPx, height: size.heightPx - margins.topPx - margins.bottomPx };
  }
  /** Photos on the page seen now, around its middle: one step of undo. */
  function insertPhotos(photos: readonly Photo[]) {
    const place = photoPlace();
    if (!place || !photos.length) return;
    const { shapes, assets } = photoShapes(photos, placePhotos(photos, place));
    clear(); setMenu(null);
    commit(d => addShapes(d, shapes, assets));
  }
  /** Scanned pages, each on a new page of its own after the one seen now. */
  function photoPages(photos: readonly Photo[]) {
    if (!canvas || board || partial) { insertPhotos(photos); return; }
    const section = activeSection(), places = sheetPlaces(canvas, paged, pageCount), stride = places.stride;
    let first: number | undefined;
    clear();
    commitPages(d => {
      if (d !== note) return d;
      const owned = ownSheets(paged, places);
      let next = owned, after = section?.id;
      const added: string[] = [];
      for (let i = 0; i < photos.length; i++) {
        const before = new Set(notebookSections(next).map(s => s.id));
        next = addSheet(next, after);
        const fresh = notebookSections(next).find(s => !before.has(s.id));
        if (!fresh) return d;
        added.push(after = fresh.id);
      }
      next = carryFigures(next, owned, places);
      const starts = sheetStarts(notebookSections(next), places);
      const pages = added.map(id => starts.get(id)!);
      first = pages[0];
      const placed = photos.map((photo, i) => { const paper = paperOf(pages[i], stride); return photoShapes([photo], placePhotos([photo], { seen: paper, paper })); });
      return addShapes(next, placed.flatMap(p => p.shapes), Object.assign({}, ...placed.map(p => p.assets)));
    });
    if (first !== undefined) { const page = first + 1; whenLaidOut(canvas,page,() => go(page,"instant")); }
  }
  const photoActions: PhotoActions = {
    // Only the photo or the graph stays chosen while it is cropped.
    crop: id => { selection.choose([id]); setCropping(id); },
    whole: id => selection.change(s => s.id === id && isPhoto(s) ? uncropped(s, selection.assets[s.props.assetId] as Parameters<typeof uncropped>[1]) : s, { move: true }),
  };
  const paperSize = paperOf(0, 0);
  const { element: fileParts, ...files } = useFigureFiles({ doc, selection, room: board ? { w: Infinity, h: Infinity } : { w: paperSize.width, h: paperSize.height }, say: setStatus });
  /** A frame for the video, in the middle of what is seen of the page: one step of undo. */
  function insertVideo(source: VideoSource) {
    if (!canvas) return;
    const space = canvasSpace(canvas), shown = seenPaper(canvas, barBottom());
    const a = space.point(shown.left, shown.top), b = space.point(shown.right, shown.bottom);
    const size = source.provider === "link" ? LINK_FRAME : VIDEO_FRAME;
    let x = (a.x + b.x) / 2 - size.width / 2, y = (a.y + b.y) / 2 - size.height / 2;
    if (!board) {
      // On the paper of the page whose middle is seen, inside its edges.
      const { page: paper, margins } = getPageMetrics(doc.pageLayout), page = Math.max(0, Math.floor((a.y + b.y) / 2 / space.stride));
      const clamp = (v: number, low: number, high: number) => high < low ? low : Math.min(high, Math.max(low, v));
      x = clamp(x, margins.leftPx, paper.widthPx - margins.rightPx - size.width);
      y = clamp(y, page * space.stride + margins.topPx, page * space.stride + paper.heightPx - margins.bottomPx - size.height);
    }
    const frame = videoFrame(source, { x, y }, createId("overlay_shape"), siteName(source));
    clear(); setMenu(null); setAskVideo(false);
    commit(d => addVideo(d, frame, source));
  }
  /** Plays over its frame, in a player of the app of its own; in a browser, on the site. */
  function playVideo(id: string, source: VideoSource, rect: ScreenRect) {
    const url = embedUrl(source);
    if (!url) { openVideo(source); return; }
    if (!notebookHost()) { openVideo(source); return; }
    pending().flush();
    setVideo({ id, state: "playing" });
    sendToTablet({ action: "video", operation: "play", id, url, link: watchUrl(source), rect });
  }
  function stopVideo() {
    setVideo(undefined);
    sendToTablet({ action: "video", operation: "stop" });
  }
  function openVideo(source: VideoSource) {
    const link = watchUrl(source);
    // What could not be played is offered again once it was opened on its site.
    setVideo(now => now?.state === "failed" ? undefined : now);
    if (notebookHost()) sendToTablet({ action: "video", operation: "open", link });
    else window.open(link, "_blank", "noopener,noreferrer");
  }
  function actOnPage(edit: PageEdit): boolean | void {
    if (!canvas) return;
    const places = sheetPlaces(canvas,paged,pageCount);
    // Recheck against the current layout, including after a remote edit during a long press.
    if (!sheetLengths(paged, places)) return;
    const live = locateSheets(canvas, sheets);
    const gone = edit.kind === "remove" ? edit.ids : undefined, seenPage = Math.min(currentPage,pageCount) - 1;
    /** The sheet seen, or the one which takes its place. */
    const on = live.findLastIndex(s => s.page! <= seenPage);
    const seen = live.slice(on).find(s => !gone?.has(s.id)) ?? live.slice(0,on).findLast(s => !gone?.has(s.id));
    const commitHere: Change = change => {
      let changed = false;
      const run = () => changed = commitPages(change);
      if (seen) holdSheet(canvas,seen,seen === live[on] ? seen.page! : seenPage,run); else run();
      return changed;
    };
    // What is fixed to a page goes with it. Nothing changes when the page cannot be edited so.
    const change = (next: (d: SigmaDocument) => SigmaDocument, options?: Parameters<typeof carryFigures>[3]) => commitHere(d => {
      const owned = ownSheets(d === note ? paged : convertToSections(d), places), after = next(owned);
      return after === owned ? d : carryFigures(after, owned, places, options);
    });
    if (edit.kind === "paper") {
      commitPages(d => [...edit.ids].reduce((next, id) => setSheetBackground(next, id, edit.background), d === note ? paged : convertToSections(d)));
      return;
    }
    if (edit.kind === "move") return change(d => moveSheets(d, edit.ids, edit.before));
    if (edit.kind === "split") { if (selectedId) splitAt(selectedId, places); return; }
    if ("id" in edit) {
      const at = sheets.findIndex(s => s.id === edit.id);
      // It may have gone while its menu was open.
      if (at < 0) return;
      if (edit.kind === "insert") return change(d => addSheet(d, edit.id));
      return at > 0 && change(d => joinSheet(d, edit.id, places.pages.get(edit.id)! - places.pages.get(sheets[at-1].id)!), { joined: edit.id });
    }
    const changed = commitHere(d => {
      const before = d === note ? paged : convertToSections(d), after = editSelectedPages(before, places, edit.ids, edit.kind);
      return after === before ? d : after;
    });
    if (changed && edit.kind === "remove") {
      clear();
      pageRemoved();
    }
  }
  /** A block of the body opens a new page. What is written on the pages after the one it is on goes with it. */
  function splitAt(blockId: string, places: SheetPlaces) {
    const el = canvas && findBlockElement(canvas, blockId), first = places.pages.get(sectionOfBlocks(paged.content).get(blockId) ?? "");
    const leaf = el && first !== undefined ? Math.max(0, Math.floor((canvasSpace(canvas).box(el.getBoundingClientRect()).y + .5) / places.stride) - first) : undefined;
    commitPages(d => splitSheet(d, blockId, leaf));
  }
  /** The sheet in which the block that is written in can begin a new one. */
  function partedAt() {
    const id = pagePanel.open && selectedId ? sectionOfBlocks(paged.content).get(selectedId) : undefined;
    return sheets.find(s => s.id === id)?.firstBlockId === selectedId ? undefined : id;
  }
  /** With the blank sheets below them. */
  const shownSheets = doc === note ? sheets : sections;
  /** The sheet seen now. A board is one sheet. */
  const sheetSeen = board ? undefined : activeSection(shownSheets);
  /** The page of the note in sight, or its last one while a blank sheet below that is. */
  const pageSeen = Math.min(currentPage,pageCount), blankSeen = sheetSeen && currentPage > pageCount && !sheets.some(s => s.id === sheetSeen.id) ? sheetSeen : undefined;
  const bookmarks = useBookmarks(board ? undefined : canvas, { doc: note, paged, count: pageCount, partial });
  /** What is seen now, as the list of pages names it. */
  const pageName = partial ? String(pageSeen - 1) : sheetSeen && pageKey(sheetSeen.id, blankSeen ? 0 : pageSeen - 1 - sheetSeen.page!), bookmarked = !!pageName && bookmarks.has(pageName);
  /** Puts a bookmark on a page of the list, or takes it away. */
  function turnBookmark(name: string) {
    const rows = bookmarks.get(name);
    if (rows) { commitPages(d => removeBookmarks(d, rows)); return; }
    const made = canvas && bookmarkOn(name, canvas, { paged, count: pageCount, partial });
    if (made) commitPages(d => addBookmark(d, made));
  }
  function turnBookmarkHere() {
    // The blank sheet in sight becomes a page with it.
    if (blankSeen) commitPages(d => addBookmark(d, { key: blankSeen.id, blocks: blankSeen.firstBlockId ? [blankSeen.firstBlockId] : [] }), { pages: currentPage });
    else if (pageName) turnBookmark(pageName);
  }
  /** The paper of the sheet seen now. */
  function setPaper(background: PageBackground) {
    const section=board ? undefined : activeSection(shownSheets)?.id ?? sheets[0]?.id;
    commit(d => section ? setSheetBackground(d === note ? paged : convertToSections(d),section,background)
      : {...d,pageLayout:{...(d.pageLayout ?? getDefaultPageLayout()),background}});
  }

  const last = useRef<WrittenStroke>(undefined);
  const isDot = ([start,...others]: readonly InkPoint[]) => others.every(p => Math.hypot(p.x-start.x,p.y-start.y) < 4);
  function strokeOf({ points, held, over }: StrokeRequest) {
    if (!points.length || !brush) return;
    const start = points[0];
    const shape = createInkLine(held ? shapePoints(held.shape) : isDot(points) ? [start,{...start,x:start.x+.2}] : points,brush,color,width);
    // A marker lies under the letters. Only over a picture or a filled box it has to stay on top to be seen.
    if (brush === "highlighter" && !board && !over) shape.stackLayer = "background";
    return shape;
  }
  /** Shapes which strokes in waiting become, by the ID of the stroke as the hand drew it. */
  const formedRef = useRef(new Map<string, InkLine>());
  /** The pencil left the glass. The stroke stays on the page as it was drawn and is taken into the material later. */
  function write(request: StrokeRequest, live?: LiveInk, formed?: InkLine): string | undefined {
    const { held } = request;
    // The hand-drawn stroke goes in first and then becomes the shape: undoing once brings the hand-drawn one back.
    if (held) return write({ ...request, held: undefined, points: request.points.slice(0, held.drawn) }, live, strokeOf(request));
    if (request.pen) try { localStorage.setItem(HINT_KEY,"shown"); } catch { /* The hint may show once more. */ }
    const drawn = strokeOf(request);
    if (!canvas || !drawn) return;
    const start = request.points[0], tap = isDot(request.points);
    const covered = tap && tapeAt(start);
    if (covered) { flip(covered.id); return; }
    // A marker which has not gone anywhere leaves nothing behind.
    if (!inkParts(drawn.props.ink, drawn.props.points).length) return;
    if (formed) formedRef.current.set(drawn.id, formed);
    // After a crash it comes back as it was on the page: as the shape, when it had become one.
    journal.stroke(formed ? { ...formed, id: drawn.id } : drawn);
    pending().add(drawn, live);
    return drawn.id;
  }
  /** Strokes written one after another become part of the material together: one step of undo each, in order. */
  function takeIn(written: PendingStroke[]) {
    const there = inkShapes(doc), drawnInk = canvas && !board && !paperOnly ? inkOnScreen(canvas) : [];
    // A stroke kept by the app may be in the file already, when the app ended between saving and letting it go.
    const known = new Set([...there, ...fresh.current].map(s => s.id));
    const placed: InkLine[] = [], before: string[] = [];
    for (const { stroke, at, live } of written) {
      if (known.has(stroke.id)) { live?.remove(); taken.current.add(stroke.id); before.push(stroke.id); continue; }
      const shape = place(stroke, at, { there, drawn: drawnInk, fresh: placed });
      const formed = formedRef.current.get(stroke.id);
      formedRef.current.delete(stroke.id);
      // A document which cannot take it does not show it either.
      if (!shape) { live?.remove(); journal.refused(formed ? { ...formed, id: stroke.id } : stroke); continue; }
      const form = (s: InkLine): InkLine => !formed ? s : { ...s, props: { ...s.props,
        points: formed.props.points.map(p => ({ x: p.x + formed.x - stroke.x, y: p.y + formed.y - stroke.y })),
        ink: { ...s.props.ink, samples: formed.props.ink.samples, roll: formed.props.ink.roll } } };
      if (formed) commitNow(d => withInkShapes(d, inkShapes(d).map(s => s.id === shape.id && isInk(s) ? form(s) : s)));
      placed.push(form(shape));
      fresh.current.push(form(shape));
      taken.current.add(shape.id);
      live?.handOver(shape.id);
    }
    // Those from before are let go as well, or they would come back once they are erased.
    journal.taken([...before, ...placed.map(s => s.id)]);
  }
  /** The next sheet is written on while it still comes up, before the pages are laid out with it. */
  function pinToNextSheet({ x, y }: OverlayPoint): InkPin | undefined {
    const { stride } = canvasSpace(canvas!), page = Math.floor(y / stride), sheet = page >= pagesLaidOut() ? nextSheets?.at(page) : undefined;
    return sheet && { type: "sheet", sectionId: sheet.section, leaf: 0, dx: x, dy: y - page * stride };
  }
  function place(drawn: InkLine, at: number, { there, ...seen }: { there: OverlayShape[]; drawn: ReturnType<typeof inkOnScreen>; fresh: InkLine[] }): InkLine | undefined {
    if (board || !canvas) return commitNow(d => addStroke(d, drawn), { settled: true }) ? drawn : undefined;
    const coords = drawn.props.points.map(p => inkPoint(drawn,p));
    const { ink } = drawn.props, marker = isMarker(ink.brush);
    const pin = pinToNextSheet(coords[0]) ?? anchorInk(canvas,coords,sections,{ fixed:paperOnly, marker, beside:marker ? undefined : sameLetter(last.current,coords,at),
      around:paperOnly ? [] : strokesAround(canvas,coords,there,sections,seen) });
    const shape = pin ? {...drawn,props:{...drawn.props,ink:{...ink,pin}}} : drawn;
    if (!commitNow(d => addStroke(d, shape), { settled: true })) return;
    last.current = justWritten(shape, at);
    return shape;
  }
  const finishRef = useRef<() => void>(() => {});
  useLayoutEffect(() => { takeInRef.current = takeIn; finishRef.current = figure.finish; });
  // The strokes in waiting go in with the figures of the paper (`useFlushRequests`), or the last one would miss the file.
  useFlushRequests(useCallback((request: Event) => { if (!(request as CustomEvent<FlushOverlayChangesDetail>).detail?.strokesWait) pendingRef.current?.flush(); }, []));
  // The pencil on the glass holds the strokes back. When the tools go away, what was written is taken in.
  useEffect(() => {
    const writing = (e: Event) => pending().writing((e as CustomEvent<boolean>).detail);
    // The app is going away: what was written goes into the material and out to the file before this returns.
    const leave = () => { if (pending().size) flushSync(() => pending().flush()); };
    const gone = () => { flushSync(() => { finishRef.current(); }); leave(); };
    const hidden = () => { if (document.visibilityState === "hidden") gone(); };
    // A button acts on the note and on the page as they are drawn. By the time it is pressed they have every stroke.
    const press = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest(".editor-canvas") || e.target.closest("[data-notebook-control]")) leave();
    };
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("sigma-writing", writing);
    window.addEventListener("sigma-flush", gone);
    window.addEventListener("pagehide", gone);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("sigma-writing", writing);
      window.removeEventListener("sigma-flush", gone);
      window.removeEventListener("pagehide", gone);
      document.removeEventListener("visibilitychange", hidden);
      pending().flush();
    };
  }, []);

  // Strokes the app kept go back where they were written, in order, once the pages are laid out: those kept through a
  // crash, and those which left the screen before this one while the note was read again.
  const late = useRef<{ take(strokes: InkLine[]): void; drop(ids: string[]): void }>({ take: () => {}, drop: () => {} });
  // Undone on the screen before, perhaps before this one has taken them in.
  const undone = useRef(new Set<string>());
  useLayoutEffect(() => {
    late.current = {
      take: strokes => {
        const waiting = new Set(pending().strokes.map(s => s.id));
        for (const stroke of strokes) if (!waiting.has(stroke.id) && !undone.current.has(stroke.id)) pending().add(stroke);
        pending().flush();
      },
      drop: ids => {
        const gone = new Set(ids);
        for (const id of ids) undone.current.add(id);
        if (inkShapes(doc).some(s => gone.has(s.id))) update(all => all.filter(s => !gone.has(s.id)));
      },
    };
  });
  useEffect(() => {
    if (!canvas) return;
    return receiveKept(journal.session,
      strokes => requestAnimationFrame(() => requestAnimationFrame(() => late.current.take(strokes))),
      ids => late.current.drop(ids));
  }, [canvas, journal]);

  /** The tool works on the paper wherever it lands there. The other two choose, and write in the text. */
  const works = isDrawingTool(tool) || tool === "shape" || tool === "eraser" || tool === "pointer";
  /** The tool draws over the buttons on the paper. */
  const drawsOver = pulling || (!finger && works);
  /** With these tools a tap of the pencil takes a figure. A finger takes one with any tool. */
  const takesFigures = tool === "shape" || tool === "lasso";
  /** What a finger chose is not in the way of the pencil, which goes on writing, erasing or pointing there. */
  const loose = selection.byFinger && !cropping && (isDrawingTool(tool) || tool === "eraser" || tool === "pointer");
  const pressed = (point: OverlayPoint, element: Element, at: ScreenPoint, inside: boolean) => fingerTap({ point, at, element }, {
    selection, text: fingerText, inside, seen: photoPlace()?.seen,
    tape: p => { const tape = tapeAt(p); if (!tape) return false; if (!inside) clear(); flip(tape.id); return true; },
    open: editable ? () => setEditing(editable) : undefined,
    take: figure => { clear(); selection.choose([figure.id], undefined, true); },
  });
  const tapChosen = (point: OverlayPoint, element: Element, at: ScreenPoint, byFinger: boolean) => {
    // The tap which puts the list of pages away does nothing else. The pencil goes on with its work.
    if (byFinger && performance.now() - putAway.current < TAP_MS) return;
    // What the lasso took stays together, and a photo stays while it is cropped.
    const fixed = !!region || !!cropping || selection.chosen.some(isInk);
    if (!fixed && !selection.locked && selection.chosen.length > 1) {
      const label = selection.at(point, byFinger ? "touch" : "pen", undefined,
        s => selection.chosenIds.has(s.id) && !!s.parentId && !!chemicalFormula(s));
      if (label) { setEditing(label.id); return; }
    }
    if (byFinger && !finger && !fixed) {
      const seen = photoPlace()?.seen;
      // Its edges are out of sight, so that there is no place beside it.
      if (!pressed(point, element, at, true) && area && seen && surrounds(area, seen)) clear();
      return;
    }
    const hit = fixed ? undefined : selection.at(point, byFinger ? "touch" : "pen");
    if (hit && !selection.chosenIds.has(hit.id)) selection.choose([hit.id]);
    else if (!selection.takeEdge(point, byFinger ? "touch" : "pen") && editable) setEditing(editable);
  };
  const openBodyMenu = useBodyMenu(tablet && !board ? canvas : null, {
    format: at => { fingerText.edit(at); setTextPage("all"); },
    add: (block, at) => { fingerText.edit(at, false); addBlock?.(block, { writeOver: true }); },
  });
  useHeldMenu(tablet ? canvas : null, tool, { signs, dismiss: () => !!canvas && dismissPageMenu(canvas), open({ point, element, by, at, sign, tapped, closed }) {
    // The signs of a problem open its menu whatever is in hand. The pencil draws over the button, which comes and goes where it
    // writes, and with the pointer it only points.
    const meant = sign && !(by === "pen" && (tool === "pointer" || (drawsOver && sign.matches(PROBLEM_BUTTON))));
    // The tap which closes a menu does nothing else. The pencil goes on with its work.
    if (tapped && closed) return !!meant || by !== "pen" || !works;
    if (meant) {
      // The tap which stops the page or puts the list of pages away does nothing else.
      if (tapped && ((by === "touch" && !fingerText.still()) || performance.now() - putAway.current < TAP_MS)) return false;
      // The pencil which rests beside a problem has nothing graded, and the second button has no menu there.
      if (sign.matches(GRADE_MARK)) return (tapped || by === "touch") && grading.press(sign);
      const opened = openProblemMenu(sign);
      if (opened) clear();
      return opened;
    }
    if (tapped) return false;
    // A photo which is being cropped shows no menu.
    if (area && element.closest(".notebook-selection")) { if (cropping) return false; }
    else {
      // In the box which is written in, a long press is one of the iPad.
      if (element.closest("[data-overlay-shape-id] [contenteditable=true]")) return false;
      const under = selection.at(point, by === "pen" ? "pen" : "touch");
      // What draws with the other tool rests first at times. With a pen a hand rests there, and only a tap chooses.
      // With the text tool a tap writes, and what a finger is to move is chosen here. The second button does nothing else.
      const typing = tool === "text" && !visit && !(writing === "body" && under && !coversText(under, point));
      const held = tool === "lasso" || ((tool === "shape" || typing) && (by === "second" || (by === "touch" && !finger))) ? under : undefined;
      if (!held) {
        // The body lies under the figures. While it is being written in, a long press is one of the iPad.
        // What is written on with the text tool, and is not chosen here, has none either.
        const body = !pulling && (by === "second" || !works || (by === "touch" && !finger)) && writing !== "body" && !(under && (tool === "text" || coversText(under, point))) && openBodyMenu(at);
        if (body) { clear(); if (writing) textBoxes?.release(); }
        return body;
      }
      if (typing) (board ?? textBoxes)?.release();
      setCropping(undefined); selection.choose([held.id], undefined, by !== "pen");
    }
    setMenuAt(at);
    return true;
  } });
  const figureWidth = tool === "shape" ? overlayStrokeWidth(figureSize(preferences.shape)) : undefined;
  const mark = useMemo(() => brush ? inkMark(brush, color, width) : figureWidth ? inkMark("pen", color, figureWidth) : undefined, [brush, color, width, figureWidth]);
  useHoverMark({ canvas, enabled: tablet, ring, tool, ink: placing ? undefined : mark, eraser: tool === "eraser" ? widthOf(preferences.eraserSize) : undefined, figures: selection.takeable,
    takes: takesFigures && !placing ? (point, figures) => figure.busy() ? [] : selection.under(point, "pen", figures).filter(id => !selection.chosenIds.has(id)) : undefined,
    light: tool === "pointer" ? at => light.shine(at) : undefined, loose });
  useInkGestures({
    canvas, loop, ring, rubbed, tool, brush, eraser: preferences.eraser, eraserSize: widthOf(preferences.eraserSize), erases: preferences.erases, rectangle: preferences.rectangle, finger, selection: selection.moving, loose,
    scratchOut: preferences.scratchOut, shapeDelay: SHAPE_DELAY[preferences.shapeDelay], record: preferences.recordInk,
    note: doc.docId,
    strokes: allInk,
    figures: erasableFigures,
    begin: byFinger => {
      paperPressed(canvas);
      if (canvas) dismissPageMenu(canvas);
      if (loose && !byFinger) clear();
      if (menu) setMenu(null);
      if (pasteAt) setPasteAt(undefined);
      if (mode.kind !== "ink") pending().flush();
      if (tablet && tool === "eraser" && (finger || !byFinger)) setSpared(erasesOf(preferences.erases).takes === "none");
    },
    stroke: strokeOf,
    write,
    straightened: () => sendToTablet({ action:"straight" }),
    erase: (rest, cuts) => { const taken = erase(rest, cuts); if (taken) erased(); return taken; },
    sketch: (points, state, tapped) => {
      if (area && !tapped) clear();
      // The axes among the figures are the graph of the editor of the material, and go to the paper in its steps as well.
      if (placing || (preferences.shape.command === "graph" && !tapped)) placement.sketch(points, state, tapped); else figure.sketch(points, state, tapped);
    },
    lasso: (points, tapped) => {
      const start = points[0], end = points[points.length-1];
      if (tapped) { if (!selection.tap(start, finger ? "touch" : "pen") && hasCopied()) setPasteAt(start); return; }
      if (preferences.rectangle) selection.lasso([start,{x:end.x,y:start.y},end,{x:start.x,y:end.y}]);
      else selection.lasso(points, points);
    },
    moveSelection: selection.move, slide: snaps.slide,
    point: (on, state) => light.point(on, state, preferences.pointer),
    tapChosen,
    tap: (point, element, at) => {
      const before = lastTap.current;
      lastTap.current = undefined;
      // The tap which puts the list away does nothing else.
      if (at.time - putAway.current < TAP_MS) return;
      // A finger which stops the page means nothing there. The buttons on the paper (a video, a reference) hear it themselves.
      // What is chosen hears it as well (`tapChosen`), unless it is locked.
      const inside = !!element.closest(".notebook-selection");
      if ((tablet && (!fingerText.still() || view?.stopped?.())) || element.closest("button") || (inside && !selection.locked)) return;
      // Beside the graph which is asked for its origin a tap leaves it as it is, as a click does in the editor of the material.
      if (placing) { act({ type: "placed" }); return; }
      if (pasteAt) { setPasteAt(undefined); return; }
      if (region) { selection.tap(point, "touch"); return; }
      // Where a finger writes, two taps are two dots.
      if (finger || pressed(point, element, at, inside)) return;
      if (area) { clear(); return; }
      if (before && at.time - before.time < DOUBLE_TAP_MS && Math.hypot(at.x - before.x, at.y - before.y) < 40) view?.zoomIn(at);
      else lastTap.current = at;
    },
    fingerMoved: showHint,
    photoAt: point => { const hit = selection.at(point, "touch", [selection.figures()]); return hit && isPhoto(hit) ? hit.id : undefined; },
    heldPhoto: tablet ? id => { setCropping(undefined); selection.choose([id], undefined, true); } : undefined,
    works: at => islands.current?.draws(at),
  });

  const events = useRef<Record<string, (detail: unknown) => void>>({});
  /** The area last asked about (canvas space), where its answer is pasted. */
  const asked = useRef<PaperBox>(undefined);
  /**
   * Text from an answer, as one box under the area asked about: as wide as the area, or to the margin when the area
   * is narrow, where nothing is written or drawn yet. The body is left as it is.
   */
  const pasteBlocks = (blocks: SigmaDocument["content"], group = createOverlayDragHistoryGroup()): boolean => {
    const place = asked.current;
    if (!blocks.length || !place || !canvas || board) return false;
    const { page, margins } = getPageMetrics(doc.pageLayout);
    const left = Math.max(margins.leftPx, Math.min(place.x, page.widthPx - margins.rightPx - ANSWER_MIN_WIDTH));
    const width = Math.max(ANSWER_MIN_WIDTH, page.widthPx - margins.rightPx - left);
    const box = createTextShapeFromBlocks(blocks, width);
    if (!box) return false;
    return placeFigures([{ ...box, x: left, y: place.y + place.h }], {}, group);
  };
  /** Figures from an answer, near the area asked about, where nothing is written or drawn yet. */
  const placeFigures = (shapes: OverlayShape[], assets: Record<string, unknown>, group: string): boolean => {
    const place = asked.current;
    if (!shapes.length || !place || !canvas || board) return false;
    const space = canvasSpace(canvas);
    const ids = new Set(shapes.map(s => s.id));
    const roots = shapes.filter(s => !(s.anchor?.type === "shape" && ids.has(s.anchor.shapeId))).map(s => getShapeBounds(s));
    const left = Math.min(...roots.map(b => b.x)), top = Math.min(...roots.map(b => b.y));
    const size = { w: Math.max(...roots.map(b => b.x + b.w)) - left, h: Math.max(...roots.map(b => b.y + b.h)) - top };
    // What is on the paper: strokes and figures, and the lines of text (an empty line leaves its room free).
    const taken: PaperBox[] = resolved().flatMap(s => s.hidden ? [] : [getShapeBounds(s)]);
    for (const block of doc.content) {
      const el = findBlockElement(canvas, block.id);
      if (el?.textContent?.trim() || el?.querySelector("img,svg,.ML__latex")) taken.push(space.box(el.getBoundingClientRect()) as PaperBox);
    }
    const { page, margins } = getPageMetrics(doc.pageLayout);
    const room = findRoom(size, place, taken, { width: page.widthPx, height: page.heightPx, stride: space.stride,
      margin: { top: margins.topPx, right: margins.rightPx, bottom: margins.bottomPx, left: margins.leftPx } });
    return !!commit(d => insertFigures(d, shapes, assets, room), { historyGroup: group });
  };
  useLayoutEffect(()=>{
    events.current = {
      "sigma-notebook-answer": detail => {
        const markdown = (detail as { markdown?: string } | undefined)?.markdown;
        if (!markdown?.trim()) return;
        if (pasteBlocks(parseMarkdownToTextFlowBlocks(markdown, { requireMarkdownSyntax: false }) ?? [])) setStatus(t("notebook.inserted"));
      },
      // What an answer made with the tools (`apps/ipad/ai/insert.ts`): new blocks and figures only, in one step of undo.
      "sigma-notebook-insert": detail => {
        const part = detail as { blocks?: SigmaDocument["content"]; shapes?: OverlayShape[]; assets?: Record<string, unknown>; inserted?: boolean };
        const group = createOverlayDragHistoryGroup();
        const figures = placeFigures(part.shapes ?? [], part.assets ?? {}, group);
        const blocks = pasteBlocks(part.blocks ?? [], group);
        part.inserted = figures || blocks;
        if (part.inserted) setStatus(t("notebook.inserted"));
      },
      // The note as it is now, for the tools to make their parts from. Read only.
      "sigma-notebook-document": detail => Object.assign(detail as object, { doc: note, board: !!board }),
      "sigma-notebook-comments": detail => { discussion.onViewChange(detail as CommentView); setMenu("comments"); },
      "sigma-undo": undoNow,
      "sigma-redo": redoNow,
      "sigma-pencil-action": detail => {
        const { gesture, system, phase, ...pose } = detail as { gesture: PencilGesture; system: PencilAction; phase?: SqueezePhase } & PencilPose;
        const action = pencilAction(preferences[gesture], system, gesture);
        // The arc opens as the squeeze begins. Everything else happens once, when it ends.
        if (action !== "palette" && phase && phase !== "ended") return;
        if (act({ type: "pencil", action }) === "palette") arc.current?.gesture(phase, pose);
      },
      "sigma-cover": detail => {
        pending().flush();
        (detail as { done?: Promise<CoverSize> }).done = new Promise(resolve => setCover(() => resolve));
      },
      "sigma-cover-done": () => setCover(undefined),
      "sigma-rename-note": detail => renameTo(detail as string),
      // Photos made ready by the app (`Photos.swift`), or dropped or pasted on the page: all come in here.
      "sigma-photos": detail => {
        const { photos = [], scan = false } = detail as { photos?: Photo[]; scan?: boolean };
        if (scan && photos.length > 1 && !board) setScans(photos); else insertPhotos(photos);
      },
      // Pictures dropped on the page, pasted there or taken in as files. They are made ready as the app makes its photos.
      "sigma-photo-files": detail => {
        const files = detail as readonly File[];
        void Promise.all(files.map(file => preparePhoto(file).catch(() => undefined))).then(photos => {
          const ready = photos.filter(photo => photo !== undefined);
          insertPhotos(ready);
          if (ready.length < files.length) setStatus(t("notebook.pictureUnreadable"));
        });
      },
      // The player of the app (`VideoPlayer.swift`) plays, stopped or could not play.
      "sigma-video": detail => {
        const { id, state, reason } = detail as { id?: string; state?: string; reason?: string };
        setVideo(now => {
          if (!id || now?.id !== id) return now;
          if (state === "failed") return { id, state, reason: reason === "offline" || reason === "blocked" ? reason : "error" };
          return state === "stopped" ? undefined : now;
        });
      },
      // An address of a video for the note: with it, the frame goes in; without, it is asked for.
      "sigma-insert-video": detail => {
        const source = parseVideoUrl((detail as { url?: string } | null)?.url ?? "");
        if (source) insertVideo(source); else { setMenu(null); setAskVideo(true); }
      },
    };
  });
  useEffect(()=>{
    const names = ["sigma-notebook-answer","sigma-notebook-insert","sigma-notebook-document","sigma-notebook-comments","sigma-undo","sigma-redo","sigma-pencil-action","sigma-cover","sigma-cover-done","sigma-rename-note","sigma-photos","sigma-photo-files","sigma-video","sigma-insert-video"];
    const receive = (e:Event) => events.current[e.type]?.((e as CustomEvent).detail);
    for (const name of names) window.addEventListener(name,receive);
    return ()=>{ for (const name of names) window.removeEventListener(name,receive); };
  },[]);

  // An address pasted on the paper, not into text, becomes a frame: a video of a known site, or a link.
  const pasteRef = useRef<(source: VideoSource) => boolean>(() => false);
  useLayoutEffect(() => {
    pasteRef.current = source => {
      if (!canvas) return false;
      insertVideo(source);
      return true;
    };
  });
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      const source = event.defaultPrevented ? undefined : framePasted(event.target, event.clipboardData);
      if (source && pasteRef.current(source)) event.preventDefault();
    };
    window.addEventListener("paste", paste);
    return () => { window.removeEventListener("paste", paste); sendToTablet({ action: "video", operation: "stop" }); };
  }, []);

  // The app moves and zooms the page with fingers, and has to know where the page is.
  useEffect(() => {
    const view = canvas?.closest(".editor-canvas");
    if (!view || !tablet) return;
    const send = () => {
      const { x, y, width, height } = view.getBoundingClientRect();
      sendToTablet({ action:"tool", finger, scribble: mode.scribble && !visit, pages: !board, rect:{ x, y, width, height } });
    };
    send();
    const observer = new ResizeObserver(send);
    observer.observe(view);
    window.addEventListener("resize",send);
    return () => { observer.disconnect(); window.removeEventListener("resize",send); };
  }, [canvas, finger, tablet, mode.scribble, visit, board]);
  useEffect(() => () => sendToTablet({action:"tool"}), []);

  /** `typed`: where in the text being written letters are selected, when the question is about them. */
  async function query(typed?: Area) {
    const part = typed ?? about;
    if (!part || !canvas) return;
    const { screen, scale } = canvasSpace(canvas);
    const p = screen({ x:part.left, y:part.top });
    const rect = { x:p.x, y:p.y, width:part.width*scale, height:part.height*scale };
    const polygon = typed ? undefined : region?.polygon?.map(screen);
    asked.current = { x: part.left, y: part.top, w: part.width, h: part.height };
    setRevealed(new Set());
    const leave = () => { clear(); if (typed) endWriting(); if (typed && visit) act({ type: "edited" }); };
    // The text keeps the keyboard until it is in the picture: the paper may move when that goes.
    if (typed && notebookHost()) window.addEventListener("sigma-picture-taken", leave, { once: true });
    else leave();
    if (notebookHost()) {
      const alone = onlyThePage();
      // The iPad colors what is selected over the page, and that would be in the picture.
      if (typed) window.getSelection()?.collapseToEnd();
      await alone;
      sendToTablet({action:"question", rect, ...(polygon && {polygon})});
      return;
    }
    // What is not of the page is out of sight meanwhile, as in a picture of a part of the screen (`region-capture.css`).
    const root = document.documentElement;
    root.setAttribute("data-region-capturing", "true");
    const captured = await waitForNextPaint().then(() => captureRegionImage({ left: p.x, top:p.y, width:rect.width, height:rect.height }))
      .finally(() => root.removeAttribute("data-region-capturing"));
    const image = captured && polygon ? await clipSelection(captured, rect, polygon).catch(()=>null) : captured;
    if (!image) { setStatus(t("notebook.captureError")); return; }
    const reader = new FileReader();
    reader.onload = () => ask({ id:createId("attachment"), name:image.fileName, mimeType:"image/png", dataUrl:String(reader.result) },{left:p.x,top:p.y});
    reader.readAsDataURL(image.blob);
  }

  /**
   * Shares a picture of all that is seen in the lasso, at 300 dpi of paper. The app takes it the way it takes the part
   * asked about.
   */
  async function picture() {
    if (!about || !canvas) return;
    const { screen, scale } = canvasSpace(canvas);
    const p = screen({ x:about.left, y:about.top });
    const rect = { x:p.x, y:p.y, width:about.width*scale, height:about.height*scale };
    const polygon = region?.polygon?.map(screen);
    await onlyThePage();
    sendToTablet({ action:"picture", rect, ...(polygon && {polygon}), width:pictureWidth(about),
      pages:pagesUnder(about, Number(canvas.dataset.pageStride)) });
  }

  /** The last row of the card beside the text being written. The editor hears a moment later which letters are selected: until then a comment would go to all of the paragraph. */
  const letterActions: LetterActions = { ask: () => { const part = canvas && selectedArea(canvas); if (part) void query(part); },
    comment: (placeForComment() ?? { type: "block" }).type === "block" ? undefined : commentHere };

  const tapeSwitch = tapes.length ? { open: revealed.size > 0,
    toggle: () => setRevealed(revealed.size ? new Set() : new Set(tapes.map(s=>s.id))) } : undefined;
  // The arrows of the iPad say what comes back.
  const lastSteps = useMemo(() => tablet ? { undo: nextStep("undo", doc), redo: nextStep("redo", doc) } : undefined, [tablet, nextStep, doc]);
  const steps = !lastSteps ? { undo: t("notebook.undo"), redo: t("notebook.redo") } : {
    undo: figure.placing ? t("notebook.steps.undo.point") : stepName(t, "undo", lastSteps.undo),
    redo: stepName(t, "redo", lastSteps.redo),
  };
  const historyButtons = <>
    {toolButton(steps.undo,"undo",undoNow,{ hint: "undo" })}
    {toolButton(steps.redo,"redo",redoNow,{ hint: "redo" })}
    {tablet && preferences.finger && toolButton(nameOf("finger"),"finger",()=>{ prefer({ finger: false }); setHint(true); },{ active: true })}
  </>;
  // "Write" is always called so, and tells the kind in hand in its tip and by the face of the kind in the row below.
  const toolButtons = toolsInSight.map(id => <ToolButton key={id} label={barLooks[id][0]} icon={barLooks[id][1]}
    title={id === "write" ? barLooks.write[0] + " (" + nameOf(kind) + ")" : undefined} action={() => choose(id)}
    active={id === shownTool} ref={id === "shape" ? shapeAnchor : undefined}
    ink={id === "write" ? writeInk : undefined} switched={id === shownTool ? switched : undefined}/>);
  const small = tablet && narrow;
  const pagesButton = <Button className="notebook-count" tone="ghost" aria-label={nameOf("pages")} title={nameOf("pages")}
    aria-expanded={pagePanel.open} aria-pressed={pagePanel.open} onClick={togglePages}>
    {!small && <Icon name="pages" size={18}/>}
    <span>{!small ? `${pageSeen} / ${pageCount}` : pageCount < 100 ? `${pageSeen}/${pageCount}` : pageSeen}</span></Button>;
  const bookmarkLabel = t(bookmarked ? "notebook.bookmark.removeHere" : "notebook.bookmark.addHere");
  /** Beside the number of the page. Where the bar has no room for it, it is in "…". */
  const bookmarkButton = toolButton(bookmarkLabel, "bookmark", turnBookmarkHere, { active: bookmarked, filled: bookmarked, hint: "bookmark" });
  const tapeLabel = tapeSwitch?.open ? t("notebook.cover") : t("notebook.reveal");
  const tapeButton = tapeSwitch && (tablet
    ? { wide: 1, button: <Button tone="ghost" iconOnly className="notebook-kind-icon" aria-label={tapeLabel} title={tapeLabel} aria-pressed={tapeSwitch.open} onClick={tapeSwitch.toggle}><Icon name="openTapes" size={18}/></Button> }
    : { wide: 4, button: <Button tone="ghost" className="notebook-kind" onClick={tapeSwitch.toggle}>{tapeLabel}</Button> });
  /** "数式" on the tablet: in the box which is open, or in one of its own. In the body it is that of the PC, as in the boxes of a board. */
  const addFormula = tablet && (inline || !writing || (writing === "box" && !board))
    ? (tex = "") => { if (canvas && !insertFormula(canvas, tex)) inserting.place([newFormula(undefined, tex)]); } : undefined;
  /** What belongs to the tool in hand, as wide as `room`: in an island over the paper, or in the bar of the PC. */
  const settings = (room: number) => <ToolRow bar={!tablet} hand={hand} preferences={preferences} change={prefer} takeHand={takeHand} figures={{ anchor: figuresAnchor, open: menu === "options", toggle: () => toggle("options") }}
    room={room} text={tool === "text" && textTools ? { ...textTools, ribbon: close, ...(addFormula && { math: addFormula }) } : undefined} tapes={tapeButton}
    eraser={{ anchor: eraserAnchor, open: menu === "eraser" && !eraserAt, toggle: () => { setSpared(false); setEraserAt(undefined); toggle("eraser"); }, show: setSizing }} trails={trails}/>;
  /** How much wider the settings of "write" get with another of its kinds. */
  const spare = isWriteKind(hand) ? (room: number) => { const sight = sightOf(hand, preferences, room, tapeButton?.wide); return sight.widest - sight.width; } : undefined;
  /** Takes the sheet out. A part of it comes to where it is seen, if it is not there. */
  const showSheet = () => { if (canvas) takeOutSheet(doc.docId, ...sheetSight(canvas, barBottom() + (tablet ? ISLANDS_REACH : 0))); };
  const sheetControl = { out: sheetOut, view: sheetView, turn: () => { if (sheetOut) putAwaySheet(doc.docId); else showSheet(); },
    // What is set there is seen on the page.
    anchor: sheetAnchor, open: menu === "sheet", settings: () => { if (!sheetOut) showSheet(); toggle("sheet"); } };
  /** The buttons at the right end of the tools, in the order of `BAR_END` (`bar-items.ts`). */
  const inserts = INSERT_ITEMS.filter(entry => entry.shown?.(inserting) ?? true);
  const endButtons: Record<BarEnd, ReactNode> = {
    insert: inserts.length > 0 && <ToolButton key="insert" label={nameOf("insert")} icon="insert" action={()=>toggle("insert")}
      active={menu==="insert" || !!placing?.listed} expanded={menu==="insert"} ref={insertAnchor}/>,
    sheet: <SheetButtons key="sheet" {...sheetControl}/>,
    comments: counts.open>0 && <Button key="comments" className="notebook-discussions" tone="ghost" iconOnly aria-label={t("comment.toggle")}
      aria-expanded={menu==="comments"} aria-pressed={menu==="comments"} onClick={()=>menu==="comments" ? setMenu(null) : openComments()}>
      <Icon name="comments" size={18}/><span>{counts.mentions ? "@"+counts.mentions : counts.open}</span>
    </Button>,
  };
  /** A row of "…": its picture and its name, or another word for it. */
  const item = (name:NamedIcon, action:()=>void, label = nameOf(name), filled?: boolean) =>
    <Button key={label} tone="ghost" onClick={()=>{setMenu(null);action();}}><Icon name={name} filled={filled}/>{label}</Button>;
  const paper = sheetSeen?.background ?? doc.pageLayout?.background ?? "none";
  const menuTitle = menu==="eraser" ? nameOf("eraserSettings") : menu==="sheet" ? t("notebook.sheetSettings")
    : menu==="comments" ? t("comment.dockPanel") : nameOf(menu==="parts" ? "problemParts" : !menu || menu==="options" ? "more" : menu);

  const zoomTo = view?.zoomTo ?? magnify;
  const problemParts = () => collectProblemDisplayParts(doc.content);
  const fitLabel = board ? t("notebook.fitBoard") : t("notebook.fitWidth");

  const contents: Record<Exclude<Menu,"comments"|"options">, ()=>ReactNode> = {
    eraser: () => <><h2>{menuTitle}</h2><EraserOptions preferences={preferences} change={prefer} show={setSizing} page={onPage && pageEraser(onPage)}/></>,
    sheet: () => <><h2>{menuTitle}</h2><SheetSettings show={showSheet} view={sheetView}/></>,
    // A part which is on its way ends as it is once something else is chosen.
    insert: () => inserts.map(({ icon, run }) => item(icon, () => { if (placing) act({ type: "placed" }); run(inserting); })),
    search: () => <NoteSearchPanel {...search} surface={surface} commit={commit} bring={boardView?.bring}
      replaced={count => tablet ? canComeBack(t("notebook.replacedAll", { count }), t("notebook.bringWordsBack")) : setStatus(t("notebook.replacedAll", { count }))}/>,
    parts: () => parts && <ProblemParts filter={parts.filter} parts={problemParts()} toggle={part => { pending().flush(); clear(); parts.toggle(part); }}/>,
    more: () => <>
      {renderSettings && item("settings", () => showSettings(true))}
      {renderSettings
        ? <SwitchField label={t("notebook.finger")} checked={preferences.finger} onCheckedChange={finger => prefer({ finger })}/>
        : <NotebookSettings preferences={preferences} change={prefer} board={!!board} pencil={tablet} exportRecord={() => void exportRecord()}/>}
      <hr/>
      <PaperChoice label={nameOf("background")} value={paper} change={setPaper} board={!!board}/>
      <hr/>
      {!toolsInSight.includes("pointer") && item("pointer",()=>choose("pointer"))}
      {folded("insert") && inserts.length > 0 && item("insert",()=>setMenu("insert"))}
      {folded("sheet") && <SheetButtons named {...sheetControl} turn={() => { setMenu(null); sheetControl.turn(); }}/>}
      {tablet && !board && narrow && item("bookmark",turnBookmarkHere,bookmarkLabel,bookmarked)}
      {tablet && addsPages && item("addPage",()=>addPage())}
      {tablet && item("rename",()=>window.dispatchEvent(new CustomEvent("sigma-rename",{detail:name})))}
      {file?.share && item("share",()=>file.share!(name))}
      {tablet && item("newDocument",()=>window.dispatchEvent(new Event("sigma-create")),t("notebook.create"))}
      {!tablet && item("video",()=>setAskVideo(true))}
      {!tablet && item("search",()=>setMenu("search"))}
      {tablet && item("comments",openComments)}
      {tablet && parts && problemParts().size > 1 && item("problemParts",()=>setMenu("parts"))}
      <hr/>
      {item("import",()=>openImport(bodyPlace()),chrome("appMenu.file.import"))}
      {item("export",openOutput,chrome("appMenu.file.export"))}
      {tablet && item("location",()=>sendToTablet({action:"folder"}))}
      <div className="notebook-file">{toolButton(nameOf("zoomOut"),"zoomOut",()=>zoomTo(zoom-10))}
        <Button tone="ghost" aria-label={fitLabel} title={fitLabel} onClick={()=>view ? view.fit() : magnify(100)}>{Math.round(zoom)}%</Button>
        {toolButton(nameOf("zoomIn"),"zoomIn",()=>zoomTo(zoom+10))}</div>
    </>,
  };
  const name = file?.name ?? doc.metadata.title;
  const renameTo = (value: string) => {
    if (!value || value === name) return;
    commit(d => ({...d, metadata:{...d.metadata,title:value}}));
    file?.rename?.(value);
    if (tablet) window.dispatchEvent(new CustomEvent("sigma-renamed", { detail: { from: name, to: value } }));
  };
  const title = rename ? <input autoFocus defaultValue={name} aria-label={t("notebook.title")} onKeyDown={e => {
      if (isComposingKeyboardEvent(e.nativeEvent)) return;
      if (e.key === "Enter") e.currentTarget.blur();
      if (e.key === "Escape") setRename(false);
    }}
    onBlur={e => {
      renameTo(e.currentTarget.value.trim());
      setRename(false);
    }}/> : <Button tone="ghost" onClick={() => setRename(true)} className="notebook-title"><span>{name}</span></Button>;
  const addButton = toolButton(nameOf("addPage"),"addPage",()=>addPage());
  const moreButton = <ToolButton label={nameOf("more")} icon="more" action={()=>toggle("more")}
    active={menu==="more" || awayTool} expanded={menu==="more"} ref={moreAnchor}/>;
  /** The light of the pointer lies on the paper, and on the sheet which covers the screen: below that nothing is brighter than the sheet. */
  const pointed = canvas && <PointerOnPaper pointer={light} scale={scale} inHand={tool === "pointer"} above={wholeSheet && (tool === "pointer" || trails.last) ? canvas : undefined}/>;
  const cropped$ = cropping ? selection.chosen.find(s => s.id === cropping) : undefined;
  const photo = cropped$ && isPhoto(cropped$) ? cropped$ : undefined, plot = isGraph(cropped$) ? cropped$ : undefined;

  const settingsSheet = settingsOpen ? sheetSeen : undefined;
  const nextSheet = settingsSheet && shownSheets[shownSheets.findIndex(s => s.id === settingsSheet.id) + 1];
  const lastPage = nextSheet && canvas ? locateSheets(canvas, shownSheets).find(s => s.id === nextSheet.id)?.page : settingsSheet && pagesLaidOut();
  return <>
    {settingsOpen && renderSettings?.({ doc: note, commit: commitPages, close: () => showSettings(false),
      editRegion: kind => {
        if (!canvas) return;
        choose("text");
        showSettings(false);
        requestNotebookRegion(canvas, kind, currentPage);
      },
      exportRecord: () => void exportRecord(),
      preferences, change: prefer, showEraser: setSizing, zoom, zoomTo, fit: () => view ? view.fit() : magnify(100),
      paper, setPaper, firstPage: (settingsSheet?.page ?? 0) + 1, lastPage: lastPage ?? pageCount })}
    <div ref={bar} className="notebook-tools" data-tablet={tablet || undefined} data-dock={tablet ? preferences.dock : undefined} data-notebook-control="">
      {tablet ? <>
        <div className="notebook-top">
          <Button tone="ghost" iconOnly className="notebook-home" aria-label={t("notebook.home")} title={t("notebook.home")}
            onClick={()=>{setMenu(null); sendToTablet({action:"workspace"});}}>{file?.mark}</Button>
          {tabs}
          <ToolButton label={nameOf("search")} icon="search" action={()=>toggle("search")} active={menu==="search"} expanded={menu==="search"} ref={searchAnchor}/>
        </div>
        <div className="notebook-file" data-width={barWidth}>
          <div className="notebook-start">{!board && <>{pagesButton}{!narrow && bookmarkButton}</>}</div>
          <div className="notebook-primary-tools">{toolButtons}</div>
          <div className="notebook-end">
            {BAR_END[barWidth].map(name => endButtons[name])}
            {moreButton}
          </div>
        </div>
        <Islands control={islands} history={historyButtons}
          back={back && <Button tone="ghost" onClick={goBack}><Icon name="back" size={14}/>{t("notebook.goBack")}</Button>} open={!preferences.folded} setOpen={open => setPreferences({ folded: !open })}
          settings={placing?.listed || (tool === "text" && !textTools) ? undefined : settings}
          spare={spare} dock={preferences.dock} setDock={dockAt} pulled={() => setMenu(null)}/>
      </> : <>
        <div className="notebook-file">
          {pagesButton}{bookmarkButton}
          {title}
          {status && <span role="status">{status}</span>}
          <div className="notebook-spacer"/>
          <div className="save-state-wrap" aria-live="polite"><SaveStatusBadge errorsOnly/><SetAsideStatus open={openFile}/></div>
          {endButtons.sheet}{addButton}{moreButton}
          {toolButton(t("notebook.exit"),"close",close)}
        </div>
        <PenBar settings={settings} spare={spare}>{historyButtons}<i/>{toolButtons}<i/></PenBar>
      </>}
    </div>
    {tablet && <PencilPalette control={arc} hand={placing?.before.hand ?? hand} preferences={preferences} change={prefer} choose={choose} takeHand={takeHand} setEraser={openEraser}
      undo={undoNow} redo={redoNow} steps={steps} looks={barLooks} trails={trails}/>}
    {tablet && <ToolHints/>}
    {sheetOut && canvas && <ColorSheet ref={sheetView} note={doc.docId} canvas={canvas} board={!!board} scale={scale}>{wholeSheet && pointed}</ColorSheet>}
    {scans && <ModalFrame open size="sm" onDismiss={()=>setScans(undefined)}>
      <ModalHeader title={t("notebook.scanned",{count:scans.length})} onClose={()=>setScans(undefined)}/>
      <ModalBody><Stack gap="lg"><Inline justify="end">
        <Button tone="secondary" onClick={()=>{ const s=scans; setScans(undefined); insertPhotos(s); }}>{t("notebook.onPage")}</Button>
        <Button tone="primary" onClick={()=>{ const s=scans; setScans(undefined); photoPages(s); }}>{t("notebook.asPages")}</Button>
      </Inline></Stack></ModalBody>
    </ModalFrame>}
    {tablet && status && <Toast kind="info" onClose={()=>setStatus("")}>{status}</Toast>}
    {placing && !status && <Toast kind="info" action={<Button size="sm" onClick={()=>placement.pick()}>{placing.origin ? t("notebook.placing.middle") : common("actions.cancel")}</Button>}>
      {t(`notebook.placing.${placing.origin ? "origin" : placing.part}`)}</Toast>}
    {removed && !status && !placing && <Toast kind="success" onClose={letGo}
      action={<Button size="sm" onClick={()=>{ letGo(); undoNow(); }}>{removed.back}</Button>}>{removed.said}</Toast>}
    {!removed && !status && !placing && notice}
    {back && !tablet && <Button className="notebook-back" tone="secondary" data-notebook-control="" onClick={goBack}><Icon name="back" size={14}/>{t("notebook.goBack")}</Button>}
    {linking && <ReferencesDialog doc={doc} references={referencesOf(doc, linking.owner)}
      copied={copiedPlace && !pointsHere(linking.owner) ? copiedPlace : undefined}
      add={row => { commit(d => addReference(withOwner(d, linking), linking.owner, row)); setLinking({ owner: linking.owner }); }}
      remove={key => commit(d => removeReference(d, key))} close={() => setLinking(undefined)}/>}
    {hint && !status && !removed && !placing && !notice && <Toast kind="info" onClose={()=>setHint(false)}>{t("notebook.fingerHint")}</Toast>}
    {spared && tool === "eraser" && erasesOf(preferences.erases).takes === "none" && !status && !removed && !notice && <Toast kind="info" onClose={()=>setSpared(false)}
      action={<Button size="sm" onClick={()=>openEraser()}>{t("notebook.chooseErased")}</Button>}>{t("notebook.erasesNothing")}</Toast>}
    {tablet && fileParts}
    {askVideo && <VideoDialog insert={insertVideo} close={()=>setAskVideo(false)}/>}
    {cover && canvas && <NoteCover canvas={canvas} doc={doc} shapes={resolved()} hidden={parts?.hidden} board={!!board} ready={cover}
      background={(board ? undefined : sections[0]?.background) ?? doc.pageLayout?.background}/>}
    {!board && canvas && <PageSidebar panel={pagePanel} spent={()=>{ putAway.current = performance.now(); }} canvas={canvas} doc={note} paged={paged} count={pageCount}
      current={pageSeen} add={addsPages ? ()=>addPage() : undefined} edit={actOnPage} undo={undoNow}
      go={(page,behavior)=>{ go(page,behavior); if (narrow) showPages(false); }} went={()=>{ if (narrow) showPages(false); }}
      hidden={parts?.hidden} partial={partial} bookmarks={bookmarks} mark={turnBookmark} pc={tablet ? undefined : { splits: partedAt() }}/>}
    {menu==="eraser" && eraserAt && <span ref={eraserSpot} className="notebook-spot" style={{ left: eraserAt.x, top: eraserAt.y }}/>}
    {tool === "shape" && <FigureList preferences={preferences} change={prefer} open={menu === "options"} {...(tablet && preferences.folded ? { anchorRef: shapeAnchor } : { anchorRef: figuresAnchor, side: INWARD[preferences.dock] })}
      // By a finger it closes after the button which was pressed has opened its own menu.
      close={() => setMenu(now => now === "options" ? null : now)}/>}
    {menu && menu !== "options" && <ToolbarPopover key={menu} open anchorRef={menu==="eraser" ? eraserAt ? eraserSpot : eraserAnchor : menu==="insert" && !folded("insert") ? insertAnchor : menu==="sheet" && !folded("sheet") ? sheetAnchor : menu==="search" && tablet ? searchAnchor : moreAnchor} onClose={event=>{
        // A list which was opened from here lies outside of it.
        if (event?.target instanceof Element && event.target.closest(menu==="comments" ? "[data-comment-popover]" : ".ui-select-menu")) return;
        setMenu(null);
      }}
      {...(menu==="eraser" && (eraserAt ? { placement: "right", gap: 30 } : { placement: INWARD[preferences.dock], within: islandsRoom }))}
      align={menu==="eraser" ? "left" : "right"} ariaLabel={menuTitle} zIndex={menu==="comments" ? 130 : 250}>
      {menu==="comments" ? <CommentDockPanel className="notebook-comments" data-notebook-control="" document={doc} onClose={()=>setMenu(null)}
        note={!discussion.currentUserId && peopleInNotebook(doc.comments).length ? t("notebook.fileMentionsHint") : undefined}
        panel={{ ...discussion, candidateAnchor: placeForComment(), onStartThread: startComment, bareComposer: tablet }}/> : <div className="notebook-pop" data-menu={menu} data-notebook-control="">{contents[menu]()}</div>}
    </ToolbarPopover>}
    {/* The first of these: over one which has a surface of its own it would get one as well, with any tool. */}
    {canvas && createPortal(<>
      {!wholeSheet && pointed}
      <LassoMark ref={loop} scale={scale}/>
      <div ref={ring} className="notebook-ring" hidden/>
      {sizing && <EraserOnPaper canvas={canvas} size={widthOf(preferences.eraserSize)} scale={scale} top={barBottom() + ISLANDS_REACH} slider={sizing}/>}
    </>, glassOver(canvas))}
    {canvas && createPortal(<>
      <FigureSketch ref={sketch} canvas={canvas} scale={scale} finish={() => figure.finish()} table={pulling && placing.part === "table" ? placement.tool : undefined}/>
      {isGraph(waiting) && <GraphOrigin key={waiting.id} fresh graph={waiting} canvas={canvas} pick={placement.pick}/>}
      <MovingLines ref={movingLines} canvas={canvas}/>
      <RubbedFigures ref={rubbed} canvas={canvas}/>
      {photo && (() => {
        const asset = selection.assets[photo.props.assetId] as Parameters<typeof wholePicture>[1];
        // As a move: the photo is taken where it is drawn, and hangs on what is beside it afterwards.
        const crop = (frame: OverlayShape) => selection.change(s => isPhoto(s) ? cropped(s, asset, frame) : s, { move: true });
        return <>
          <div className="notebook-reshaped notebook-crop-whole"><OverlayShapeReadOnlyView shape={{ ...uncropped(photo, asset), id: "crop-whole" }} assets={selection.assets}/></div>
          <SelectionFrame key="crop" canvas={canvas} chosen={[photo]} assets={selection.assets} area={figureArea(photo)} scale={scale} free
            shown={frame => cropped(photo, asset, frame)} reshape={change => { if ("shapes" in change) crop(change.shapes[0]); }}/>
          <CropActions canvas={canvas} scale={scale} photo={photo} done={() => setCropping(undefined)}
            whole={() => selection.change(s => isPhoto(s) ? uncropped(s, asset) : s, { move: true })} cropped={!!photo.props.crop}/>
        </>;
      })()}
      {plot && <NotebookGraphCrop key={plot.id} graph={plot} canvas={canvas} scale={scale} drawn={() => selection.onPage().filter(s => selection.moving.includes(s.id))}
        crop={change => selection.act({ type: "graphCrop", ...change })} close={() => setCropping(undefined)}/>}
      {area && !photo && !plot && !inline && <SelectionFrame canvas={canvas} chosen={selection.chosen} assets={selection.assets} area={area}
        polygon={region?.polygon} scale={scale} reshape={selection.reshape} snap={snaps.grip} tap={at => tapChosen(canvasSpace(canvas).point(at.x, at.y), canvas, at, true)}
        locked={selection.locked} edge={selection.edge?.index} edgeUnder={loose ? undefined : selection.edgeUnder}/>}
      <VideoFrames canvas={canvas} doc={seen} scale={scale} writing={drawsOver}
        playing={video} play={playVideo} stop={stopVideo} open={openVideo}
        follow={rect => { if (rect) sendToTablet({ action: "video", operation: "move", rect }); else stopVideo(); }}/>
      <ReferenceMarks canvas={canvas} doc={doc} seen={seen} scale={scale} go={goTo} writing={drawsOver}/>
      {grading.marks(drawsOver)}
      {area && !photo && !plot && !inline && <SelectionActions selection={selection} canvas={canvas} scale={scale} tablet={tablet} inks={{ preferences, change: prefer }} board={!!board} toolbar={textTools} photos={tablet ? photoActions : undefined} files={files} references={referenceActions}
        menuAt={menuAt} openMenu={setMenuAt}
        ask={() => void query()} grade={letters.length && grading.gradeLassoed ? () => grading.gradeLassoed!(new Set(letters.map(s => s.id)), region) : undefined} toMath={letters.length && formulas.convert ? { act: () => { letGo(); formulas.convert!(new Set(letters.map(s => s.id))); }, busy: formulas.reads(letters) } : undefined} insert={insert} copied={() => setStatus(t("notebook.copiedParts"))}
        edit={editable ? () => setEditing(editable) : undefined}
        picture={notebookHost() ? () => void picture() : undefined}
        keep={keepable}
        comment={commentHere}/>}
      {pasteAt && <PasteAction canvas={canvas} scale={scale} at={pasteAt} paste={() => { selection.paste(pasteAt); setPasteAt(undefined); }}/>}
    </>,canvas)}
    {canvas && textTools && <WrittenFormat writing={inline || area ? undefined : writing} canvas={canvas} scale={scale} toolbar={textTools} letters={letterActions} page={textPage} open={setTextPage} paragraph={openBodyMenu}/>}
    {canvas && inline &&
      <NotebookShapeEditor key={inline.id} shape={inline} paper={linesEndAt(doc)} canvas={canvas} scale={scale} commit={commit} toolbar={textTools} letters={letterActions} chart={() => { setEditing(undefined); selection.chart(); }}
        close={() => { setEditing(undefined); selection.choose([inline.id]); }}/>}
    {editing && canvas && editingType === "graph2dShape" && <NotebookGraphSettings key={editing} doc={doc} shapeId={editing} canvas={canvas} commit={commit}
      drawn={() => selection.figures().find(s => s.id === editing)} close={() => setEditing(undefined)}/>}
    {editing && editingType === "chartShape" && <NotebookChartSettings key={editing} doc={doc} shapeId={editing} commit={commit} close={() => setEditing(undefined)}/>}
    {editing && canvas && editingType === "graph3dShape" && <NotebookGraph3DSettings key={editing} doc={doc} shapeId={editing} canvas={canvas}
      commit={commit} drawn={() => selection.figures().find(s => s.id === editing)} close={() => setEditing(undefined)} undo={undoNow} redo={redoNow} touch={tablet}
      chosen={id => { setEditing(undefined); placed.current = [id]; }}/>}
    {(structures || editingType === "chemicalStructureShape") && <Suspense fallback={null}>
      <NotebookChemistry key={editing} doc={doc} shapeId={editing} commit={commit} lay={lay} put={put}
        close={id => { setEditing(undefined); setStructures(false); if (id) placed.current = [id]; }}/>
    </Suspense>}
    {materials && <NotebookMaterials library={materials} board={!!board} keep={keepable} put={put} putText={putText} saved={() => setStatus(t("status.materialSaved"))}/>}
  </>;
}

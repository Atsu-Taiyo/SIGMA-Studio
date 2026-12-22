"use client";

import { useT } from "@/lib/i18n/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  ArrowDownToLine, ChevronLeft, ChevronRight, Copy, Eraser, FilePlus2, FileText, FolderOpen, Highlighter, Lasso, LayoutGrid,
  MessageSquare, MessageSquarePlus, Minus, MoreHorizontal, Move, PenLine, Pin, Plus, Redo2, Save, ScanLine, Search, Share,
  Sparkles, Trash2, Type, Undo2, X, type LucideIcon,
} from "lucide-react";
import { FloatingPalette, paletteMoved } from "./FloatingPalette";
import { CommentThreadsPanel } from "../CommentThreadsPanel";
import type { CommentDockProps } from "../CommentDock";
import { discussionCounts, hasMention, type NotebookDiscussion } from "./comments";
import { ToolbarPopover } from "../ToolbarPopover";
import { SearchField } from "@/components/ui/SearchField";
import { SwitchField } from "@/components/ui/settings";
import { Toast } from "@/components/ui/Toast";
import { Button } from "@/components/ui/Button";
import type { InkPin, OverlayShape, PageBackground, SigmaDocument } from "@/features/document";
import type { ZoomAnchor } from "../editor-shell/paper-zoom";
import { getDefaultPageLayout, getPageMetrics } from "@/features/document/application/page-layout";
import { getShapeBounds, hitsInk, inkPoint, inkShapes, isInk, isTape, scaleInk, type InkPoint, type InkStroke } from "@/features/drawing";
import { createInkStroke, withInkShapes } from "@/lib/notebook-ink";
import { downloadGeneratedFile } from "@/lib/download-file";
import { findBlockElement } from "../page-canvas/comment-geometry";
import { findRoom, insertAnswer, insertFigures, isRuledAt, padBlocks, ruledSpacing, type DrawnBlock, type PaperBox, insertInk, appendSheet, carryFigures, duplicateSheet, figuresOnPaper, mergeSheet, moveSheet, notebookSections, ownSheetInk, removeSheet, splitSheet } from "@/lib/notebook";
import { createId } from "@/lib/id";
import { normalizeLineHeight } from "@/features/document/application/line-height";
import { RULED_SPACING_PX } from "../page-canvas/paper-templates";
import { createOverlayDragHistoryGroup } from "../overlay-canvas/drag-history-group";
import { parseMarkdownToTextFlowBlocks } from "@/lib/markdown-to-text-flow";
import { anchorInk, canvasSpace, coversMarks, isMarker, justWritten, locateSheets, resolveCanvasInk, sameLetter, sheetPlaces, strokeBounds, strokesAround, type WrittenStroke } from "./ink-geometry";
import { useInkPreferences, type DrawingTool, type NotebookTool } from "./ink-preferences";
import { clipSelection, lassoHits } from "./lasso";
import { NextSheet } from "./NextSheet";
import { NoteCover, type CoverSize } from "./NoteCover";
import { notebookHost, sendToTablet } from "./host";
import { PageList, type PageAction } from "./PageList";
import { PaperChoice } from "./PaperPicture";
import { SelectionBar } from "./SelectionBar";
import { canStraighten, straightLine } from "./straight-stroke";
import { QuickChoices, ToolOptions } from "./ToolOptions";
import { useBoardView, type Board } from "./use-board-view";
import { useInkGestures, type StrokeRequest } from "./use-ink-gestures";
import { useNotebookView } from "./use-notebook-view";
import type { ScreenPoint } from "./views";
import { captureRegionImage, waitForNextPaint } from "../region-capture/region-capture-client";
import type { AiEditAttachment } from "../editor-shell/editor-host-contracts";
import type { EmbeddedEditorHost } from "../editor-shell/document-lifecycle-types";

type Menu = "options" | "pages" | "more" | "search" | "comments";
type Change = (change: (doc: SigmaDocument) => SigmaDocument, options?: { historyGroup?: string }) => unknown;
/** What the iPad app sends when the pencil leaves the glass. `painted` tells it when to take away its own picture of the stroke. */
interface NativeStroke { points: InkPoint[]; held?: boolean; painted?: Promise<void> }

interface Props {
  root: RefObject<HTMLDivElement | null>;
  doc: SigmaDocument;
  commit: Change;
  currentPage: number;
  pageCount: number;
  selectedId: string | null;
  tablet: boolean;
  /** The file the document is kept in, where the host has one. */
  file?: Pick<EmbeddedEditorHost, "name" | "rename" | "contents">;
  /** A whiteboard: one surface without pages or edges, whose strokes stay where they are drawn. */
  board?: Board;
  discussion: CommentDockProps["panel"];
  search: {query:string; change(value:string):void; previous():void; next():void; matches:number};
  zoom: number;
  go(page: number): void;
  magnify(zoom: number, at?: ZoomAnchor): void;
  undo(): void;
  redo(): void;
  close(): void;
  print(mode:"cover"|"omit"): void;
  ask(attachment: AiEditAttachment, anchor: { left: number; top: number }): void;
}

const HINT_KEY = "sigma-notebook-pencil-hint";
const DOUBLE_TAP_MS = 350;
const isDrawingTool = (tool: NotebookTool): tool is DrawingTool => tool === "pen" || tool === "highlighter" || tool === "tape";

interface ToolButtonOptions { active?: boolean; disabled?: boolean; expanded?: boolean }
function ToolButton({ label, icon: Icon, action, active, disabled, expanded, ref }: ToolButtonOptions & {
  label: string; icon: LucideIcon; action(): void; ref?: RefObject<HTMLButtonElement | null>;
}) {
  return <Button tone="ghost" iconOnly aria-label={label} title={label} disabled={disabled} ref={ref}
    aria-pressed={active} aria-expanded={expanded} onClick={action}><Icon size={21} strokeWidth={1.8}/></Button>;
}
const toolButton = (label: string, icon: LucideIcon, action: () => void, options: ToolButtonOptions = {}) =>
  <ToolButton key={label} label={label} icon={icon} action={action} {...options}/>;

function canvasIn(root: HTMLElement | null) {
  return root?.querySelector<HTMLElement>(".editor-canvas .whiteboard-canvas") ?? root?.querySelector<HTMLElement>(".editor-canvas .page-canvas") ?? null;
}

/** Resolves once the stroke is on the page, or after a moment when it is out of sight. */
async function painted(canvas: HTMLElement, id: string) {
  const until = performance.now() + 600;
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  while (!canvas.querySelector('[data-overlay-shape-id="' + CSS.escape(id) + '"]') && performance.now() < until) await frame();
  await frame();
  await frame();
}

export function NotebookTools({ root, doc, commit, tablet, file, board, discussion, search, go, currentPage, pageCount, selectedId, magnify, zoom, undo, redo, close, print, ask }: Props) {
  const t=useT("editor");
  const chrome=useT("chrome");
  const [preferences, prefer] = useInkPreferences();
  const { tool, finger, paperOnly } = preferences;
  const optionsAnchor = useRef<HTMLButtonElement>(null);
  const pagesAnchor = useRef<HTMLButtonElement>(null);
  const moreAnchor = useRef<HTMLButtonElement>(null);
  const tools: [NotebookTool, string, LucideIcon][] = [
    ["pen", t("notebook.pen"), PenLine], ["highlighter", t("notebook.highlighter"), Highlighter], ["tape", t("notebook.tape"), ScanLine],
    ["eraser", t("notebook.eraser"), Eraser], ["lasso", t("notebook.lasso"), Lasso], ["text", t("notebook.text"), Type],
  ];
  const [menu, setMenu] = useState<Menu | null>(null);
  const [filter, setFilter] = useState<NotebookDiscussion>("all");
  const counts = useMemo(()=>discussionCounts(doc.comments,discussion.currentUserId),[doc.comments,discussion.currentUserId]);
  const filteredThreads = useMemo(()=>filter==="all" ? discussion.threads :
    discussion.threads.filter(thread=>hasMention(thread,discussion.currentUserId)),[filter,discussion.threads,discussion.currentUserId]);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [selection, select] = useState<string[]>([]);
  const [region, setRegion] = useState<ReturnType<typeof strokeBounds> & { polygon?: InkPoint[] }>();
  const [canvas, setCanvas] = useState<HTMLElement | null>(null);
  const [status, setStatus] = useState("");
  const [hint, setHint] = useState(false);
  const [omitTape, setOmitTape] = useState(false);
  const [rename, setRename] = useState(false);
  const [cover, setCover] = useState<(size: CoverSize) => void>();
  const preview = useRef<SVGPathElement>(null);
  const leftovers = useRef<SVGGElement>(null);
  const sections = notebookSections(doc);
  const drawing = isDrawingTool(tool) ? tool : undefined;
  const brush = drawing === "pen" ? preferences.kind : drawing;
  const { colors, color: colorAt, widths, width: widthAt } = preferences[drawing ?? "pen"];
  const color = colors[colorAt], width = widths[widthAt];
  const selectionSet = useMemo(()=>new Set(selection),[selection]);
  const selected = useMemo(()=>selection.length ? inkShapes(doc).filter((s): s is InkStroke => isInk(s) && selectionSet.has(s.id)) : [],[doc,selectionSet,selection]);
  const area = region ?? (selected.length ? strokeBounds(selected) : undefined);
  const tapes = useMemo(()=>inkShapes(doc).filter(isTape),[doc]);
  const toggle = (name: Menu) => setMenu(menu === name ? null : name);
  const clear = () => { select([]); setRegion(undefined); };
  const [previousTool, setPreviousTool] = useState<NotebookTool>("pen");
  const choose = (next: NotebookTool) => {
    if (next === tool) { if (tool !== "text") toggle("options"); return; }
    setPreviousTool(tool);
    clear(); prefer({ tool: next }); setMenu(null); setStatus("");
    // Leaving the text puts the keyboard away.
    if (next !== "text" && document.activeElement instanceof HTMLElement && canvas?.contains(document.activeElement)) document.activeElement.blur();
  };
  const changeQuery = search.change;
  useEffect(()=>{
    if (menu === "search") return ()=>changeQuery("");
  },[menu, changeQuery]);

  const showHint = () => {
    if (!tablet || finger || !drawing) return;
    try {
      if (localStorage.getItem(HINT_KEY)) return;
      localStorage.setItem(HINT_KEY,"shown");
    } catch { return; }
    setHint(true);
  };
  const pageView = useNotebookView({ canvas, docId: doc.docId, zoom, magnify, enabled: tablet && !board });
  const boardView = useBoardView({ board, canvas, docId: doc.docId, background: doc.pageLayout?.background, shapes: () => inkShapes(doc), tool, finger, moved: showHint });
  const view = board ? boardView : pageView;
  const lastTap = useRef<ScreenPoint & { time: number }>(undefined);

  /** The strokes at the place where the editor draws them now. */
  const resolved = () => canvas ? resolveCanvasInk(canvas,inkShapes(doc),sections) : inkShapes(doc);
  const chosen = () => resolved().filter((s): s is InkStroke => isInk(s) && selectionSet.has(s.id));
  const update = (change: (all: OverlayShape[]) => OverlayShape[], { place = false } = {}) => {
    const shapes = place ? resolved() : undefined;
    return commit(d => withInkShapes(d, change(shapes && d === doc ? shapes : inkShapes(d))));
  };

  useEffect(() => {
    const shell = root.current;
    if (!shell) return;
    const sync = () => setCanvas(canvasIn(shell));
    sync();
    const observer = new MutationObserver(() => {
      if (!canvas?.isConnected) sync();
    });
    observer.observe(shell, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [root, canvas]);
  useLayoutEffect(() => {
    const shell = root.current;
    if (!shell) return;
    shell.setAttribute("data-notebook-tool", tool);
    // The app lets two fingers scroll while one writes. A browser has no such setting.
    shell.toggleAttribute("data-notebook-finger", finger && !notebookHost());
    return () => { shell.removeAttribute("data-notebook-tool"); shell.removeAttribute("data-notebook-finger"); };
  }, [root, tool, finger]);
  useLayoutEffect(() => {
    if (!canvas) return;
    const updateTapes = () => {
      for (const el of canvas.querySelectorAll<HTMLElement>('[data-ink-brush="tape"]')) {
        el.toggleAttribute("data-revealed", revealed.has(el.dataset.overlayShapeId!));
      }
    };
    updateTapes();
    const observer = new MutationObserver(updateTapes);
    observer.observe(canvas, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [canvas, revealed]);
  const flip = (id: string) => setRevealed(prev => {
    const result = new Set(prev);
    if (result.has(id)) result.delete(id); else result.add(id);
    return result;
  });
  const tapeAt = (p: InkPoint) => tapes.length ? resolved().findLast(s => isInk(s) && isTape(s) && hitsInk(s,p)) : undefined;

  /** Give strokes the owner of the place where they are now. The parts of one drawing get the same one. */
  function reposition(strokes:readonly InkStroke[],fixed=paperOnly):InkStroke[] {
    if (board) return strokes.slice();
    const others = inkShapes(doc).filter(s=>!selectionSet.has(s.id));
    const placed:InkStroke[] = [];
    for (const s of strokes) {
      const points = s.props.points.map(p=>inkPoint(s,p));
      const pin = canvas ? anchorInk(canvas,points,sections,{ fixed, marker:isMarker(s.props.ink.brush),
        around:fixed ? [] : [...placed,...strokesAround(canvas,points,others,sections)] }) : undefined;
      placed.push({...s,anchor:undefined,props:{...s.props,ink:{...s.props.ink,pin}}});
    }
    return placed;
  }
  /** Change the selected strokes together and give them the owner of their new place. */
  function changeSelected(change:(s:InkStroke)=>InkStroke,fixed?:boolean) {
    update(all=>{
      const changed = new Map(reposition(all.filter((s): s is InkStroke => isInk(s) && selectionSet.has(s.id)).map(change),fixed).map(s=>[s.id,s]));
      return all.map(s=>changed.get(s.id) ?? s);
    }, { place: true });
  }
  function resize(factor:number) {
    if (!area) return;
    setRegion(undefined);
    changeSelected(s=>scaleInk(s,factor,{x:area.left,y:area.top}));
  }
  function insert() {
    if (!area || !canvas) return;
    const space=canvasSpace(canvas);
    const target=doc.content.filter(b=>{
      const el=findBlockElement(canvas,b.id);
      return el && space.box(el.getBoundingClientRect()).y <= area.top+5;
    }).at(-1) ?? doc.content[0];
    if (!target) return;
    commit(d=>insertInk(d,selectionSet,target.id,getPageMetrics(d.pageLayout).flow.columnWidthPx));
    clear();
    setStatus(t("notebook.inserted"));
  }
  async function exportDocument() {
    setMenu(null);
    const json=file?.contents?.(doc) ?? JSON.stringify(doc);
    if (notebookHost()) sendToTablet({action:"export",json});
    else {
      try { await downloadGeneratedFile(new Blob([json],{type:"application/json"}),doc.metadata.title+".sigma"); }
      catch { setStatus(t("notebook.saveError")); }
    }
  }

  function activeSection() {
    return canvas ? locateSheets(canvas, sections).reverse().find(s => s.page !== undefined && s.page < currentPage) : undefined;
  }
  /** The page after the last one, once something was written there. The layout may not show it yet. */
  const newest = useRef<{ id: string; page: number }>(undefined);
  function addPage(atEnd = false) {
    const section = atEnd ? sections.at(-1) : activeSection();
    const next = section && sections[sections.findIndex(s => s.id === section.id)+1];
    const nextPage = canvas && next && locateSheets(canvas,sections).find(s => s.id === next.id)?.page;
    const places = canvas && sheetPlaces(canvas,doc,pageCount);
    commit(d => places && d === doc ? carryFigures(appendSheet(ownSheetInk(d,places),section?.id),d,places) : appendSheet(d,section?.id));
    setMenu(null);
    setTimeout(() => go((nextPage ?? pageCount)+1), 220);
  }
  function actOnPage(action: PageAction) {
    const section = activeSection();
    if (!canvas || !section) return;
    if (section.page === undefined) return;
    const places = sheetPlaces(canvas,doc,pageCount);
    const at = sections.findIndex(s=>s.id===section.id);
    const end = places.pages.get(sections[at+1]?.id) ?? pageCount;
    // What is fixed to the paper of this sheet, and hangs on nothing which already belongs to it.
    const there = new Set(Array.from(figuresOnPaper(doc,places)).flatMap(([id,page]) => page >= section.page! && page < end ? [id] : []));
    const change = (next: (d: SigmaDocument) => SigmaDocument, options?: Parameters<typeof carryFigures>[3]) =>
      commit(d => carryFigures(next(ownSheetInk(d,places)),d,places,options));
    if (action === "split") { if (selectedId) commit(d=>splitSheet(d,selectedId)); }
    else if (action === "duplicate") change(d=>duplicateSheet(d,section.id,there,(end-section.page!)*places.stride),{added:end-section.page});
    else if (action === "earlier" || action === "later") change(d=>moveSheet(d,section.id,action === "earlier" ? -1 : 1));
    else if (action === "merge") {
      const previous = places.pages.get(sections[at-1]?.id);
      if (previous === undefined) return;
      change(d=>mergeSheet(d,section.id,section.page!-previous),{joined:section.id});
    } else {
      change(d=>removeSheet(d,section.id,there));
      clear();
      setStatus(t("notebook.pageRemoved"));
    }
    setMenu(null);
  }
  function setPaper(background: PageBackground) {
    const section=activeSection()?.id ?? sections[0]?.id;
    if (board) { commit(d=>({...d,pageLayout:{...d.pageLayout!,background}})); return; }
    commit(d=>({...d,version:"2.1",pageLayout:{...(d.pageLayout ?? getDefaultPageLayout()),
      sections:notebookSections(d).map(s=>s.id===section ? {...s,background} : s)}}));
  }

  const last = useRef<WrittenStroke>(undefined);
  function write({ points, straight }: StrokeRequest): Promise<void> | undefined {
    if (!canvas || !points.length || !brush || !drawing) return;
    const start = points[0];
    const tap = points.every(p => Math.hypot(p.x-start.x,p.y-start.y) < 4);
    const covered = tap && tapeAt(start);
    if (covered) { flip(covered.id); return; }
    const coords = tap ? [start,{...start,x:start.x+.2}] : straight ? straightLine(points) : points;
    if (board) {
      const shape = createInkStroke(coords,brush,color,width);
      update(all => [...all,shape]);
      return painted(canvas,shape.id);
    }
    const { stride } = canvasSpace(canvas);
    const page = Math.floor(start.y/stride);
    const beyond = tablet && page >= (Number(canvas.dataset.pageCount) || pageCount);
    if (beyond && tap) { addPage(true); return; }
    const shape = createInkStroke(coords, brush, color, width,
      beyond ? undefined : anchorInk(canvas,coords,sections,{ fixed:paperOnly, marker:isMarker(brush), beside:brush && !isMarker(brush) ? sameLetter(last.current,coords) : undefined,
        around:paperOnly ? [] : strokesAround(canvas,coords,inkShapes(doc),sections) }));
    // A marker lies under the letters. Only over a picture or a filled box it has to stay on top to be seen.
    if (brush === "highlighter" && !coversMarks(canvas,coords)) shape.stackLayer = "background";
    if (beyond) commit(d => {
      const known = newest.current?.page === page ? newest.current.id : undefined;
      const added = known && notebookSections(d).some(s=>s.id===known) ? d : appendSheet(d);
      const sectionId = added === d ? known! : notebookSections(added).at(-1)!.id;
      newest.current = { id: sectionId, page };
      const pin: InkPin = { type:"sheet", sectionId, leaf:0, dx:shape.x, dy:shape.y-page*stride };
      return withInkShapes(added,[...inkShapes(added),{...shape,props:{...shape.props,ink:{...shape.props.ink,pin}}}]);
    });
    else update(all => [...all,shape]);
    last.current = justWritten(shape);
    return painted(canvas, shape.id);
  }

  useInkGestures({
    canvas, preview, leftovers, tool, brush, eraser: preferences.eraser, rectangle: preferences.rectangle, finger, selection,
    strokes: () => resolved().filter(isInk),
    begin: () => { if (menu) setMenu(null); },
    write,
    erase: rest => update(all => all.flatMap(s => rest.get(s.id) ?? [s]), { place: true }),
    lasso: points => {
      const start = points[0], end = points[points.length-1];
      const polygon = preferences.rectangle ? [start,{x:end.x,y:start.y},end,{x:start.x,y:end.y}] : points;
      if (points.length < 3) { clear(); return; }
      select(resolved().filter(s => isInk(s) && lassoHits(polygon,s)).map(s => s.id));
      setRegion({...strokeBounds([createInkStroke(polygon,"pen",color,1)]),polygon:preferences.rectangle ? undefined : polygon});
    },
    moveSelection: (dx, dy) => {
      setRegion(undefined);
      changeSelected(s => ({ ...s, x:s.x+dx, y:s.y+dy }));
    },
    tap: (point, element, at, byFinger) => {
      const before = lastTap.current;
      lastTap.current = undefined;
      if (selection.length || region) { if (!element.closest(".notebook-selection")) clear(); return; }
      const tape = tapeAt(point);
      if (tape) { flip(tape.id); return; }
      // Where a finger writes, two taps are two dots.
      if (!byFinger || finger) return;
      if (before && at.time - before.time < DOUBLE_TAP_MS && Math.hypot(at.x - before.x, at.y - before.y) < 40) view?.zoomIn(at);
      else lastTap.current = at;
    },
    fingerMoved: showHint,
  });

  const events = useRef<Record<string, (detail: unknown) => void>>({});
  /** The area last asked about (canvas space), where its answer is pasted. */
  const asked = useRef<PaperBox>(undefined);
  /**
   * Body blocks from an answer, under the area asked about. On ruled paper every line is one rule high, and starts
   * on a rule: the empty line above takes up the difference, and a block with a taller line (a fraction) is made two
   * rules high. That needs the answer drawn, so it is a second change, in the same step of undo (`group`).
   */
  const pasteBlocks = (blocks: SigmaDocument["content"], group = createOverlayDragHistoryGroup()): boolean => {
    const place = asked.current;
    if (!blocks.length || !place || !canvas || board) return false;
    const space = canvasSpace(canvas);
    const placed = doc.content.flatMap(b => {
      const el = findBlockElement(canvas, b.id);
      const box = el && space.box(el.getBoundingClientRect());
      return box ? [{ id: b.id, top: box.y, bottom: box.y + box.h }] : [];
    });
    const foot = place.y + place.h;
    // After the last block that starts above the selection's foot; a page keeps its first block first.
    const above = placed.filter(b => b.top <= foot).at(-1) ?? placed[0];
    // An empty line of the spacer is about one line high: the answer starts a little under the selection.
    const gap = Math.max(0, foot + 12 - (above?.bottom ?? 0) - 24);
    if (!isRuledAt(doc, above?.id)) return !!commit(d => insertAnswer(d, above?.id, blocks, gap), { historyGroup: group });
    // A line is a rule less the space between paragraphs, so that a paragraph of one line is one rule high.
    const style = getComputedStyle(canvas.querySelector(".ProseMirror p") ?? canvas);
    const margin = Math.max(parseFloat(style.marginTop) || 0, parseFloat(style.marginBottom) || 0);
    const lineHeight = normalizeLineHeight((RULED_SPACING_PX - margin) / (parseFloat(style.fontSize) || 16));
    const ruled = blocks.map(b => lineHeight && b.type === "paragraph" ? { ...b, lineHeight } : b);
    const spacerId = createId("p");
    const ids = [spacerId, ...ruled.map(b => b.id)];
    // What follows the answer: where it starts tells how high the answer's last block is.
    const next = doc.content[above ? doc.content.findIndex(b => b.id === above.id) + 1 : 0]?.id;
    if (!commit(d => insertAnswer(d, above?.id, ruled, gap, { spacer: true, spacerId }), { historyGroup: group })) return false;
    void waitForNextPaint().then(() => waitForNextPaint()).then(() => {
      const space = canvasSpace(canvas);
      const drawn = (id: string) => {
        const el = findBlockElement(canvas, id);
        if (!el) return undefined;
        const box = space.box(el.getBoundingClientRect());
        const tallest = Array.from(el.querySelectorAll(".ML__latex"), part => space.box(part.getBoundingClientRect()))
          .reduce<ReturnType<typeof space.box> | undefined>((most, part) => !most || part.h > most.h ? part : most, undefined);
        return { top: box.y, bottom: box.y + box.h, ...(tallest && { math: { top: tallest.y, bottom: tallest.y + tallest.h } }) };
      };
      const blocks = ids.map(drawn);
      if (blocks.some(b => !b)) return;
      const end = (next ? drawn(next)?.top : undefined) ?? blocks.at(-1)!.bottom;
      const extra = ruledSpacing(blocks as DrawnBlock[], end, space.stride, RULED_SPACING_PX);
      commit(d => padBlocks(d, new Map(ids.map((id, i) => [id, extra[i]]))), { historyGroup: group });
    });
    return true;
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
      "sigma-notebook-document": detail => Object.assign(detail as object, { doc, board: !!board }),
      "sigma-notebook-comments": detail => { setFilter(detail as NotebookDiscussion); setMenu("comments"); },
      "sigma-undo": () => { clear(); undo(); },
      "sigma-redo": () => { clear(); redo(); },
      "sigma-pencil-action": action => {
        if (action === "options") { if (tool === "text") choose(previousTool); else toggle("options"); return; }
        choose(action === "previous" || tool === "eraser" ? previousTool : "eraser");
      },
      "sigma-cover": detail => {
        (detail as { done?: Promise<CoverSize> }).done = new Promise(resolve => setCover(() => resolve));
      },
      "sigma-cover-done": () => setCover(undefined),
      "sigma-pencil": detail => {
        if (!canvas) return;
        const stroke = detail as NativeStroke;
        const space = canvasSpace(canvas);
        const points = stroke.points.map(p => ({...p, ...space.point(p.x,p.y)}));
        try { localStorage.setItem(HINT_KEY,"shown"); } catch { /* The hint may show once more. */ }
        stroke.painted = write({ points, straight: !!stroke.held && !!brush && canStraighten(points,brush) });
        if (stroke.held) {
          const cover = () => preview.current?.removeAttribute("d");
          if (stroke.painted) void stroke.painted.then(cover); else cover();
        }
      },
      // The pencil rests at the end of a stroke: the app sends the straight line while it is still on the glass.
      "sigma-line": detail => {
        const { points } = detail as { points: InkPoint[] };
        const space = canvas && canvasSpace(canvas);
        if (space && points.length > 1) {
          const line = straightLine(points.map(p => ({...p, ...space.point(p.x,p.y)})));
          preview.current?.setAttribute("d","M"+line.map(p=>p.x+","+p.y).join(" L"));
        } else preview.current?.removeAttribute("d");
      },
    };
  });
  useEffect(()=>{
    const names = ["sigma-notebook-answer","sigma-notebook-insert","sigma-notebook-document","sigma-notebook-comments","sigma-undo","sigma-redo","sigma-pencil-action","sigma-cover","sigma-cover-done","sigma-pencil","sigma-line"];
    const receive = (e:Event) => events.current[e.type]?.((e as CustomEvent).detail);
    for (const name of names) window.addEventListener(name,receive);
    return ()=>{ for (const name of names) window.removeEventListener(name,receive); };
  },[]);

  // Where PencilKit takes the pencil, and with what. The controls above the paper stay reachable with the pencil.
  useEffect(() => {
    if (!canvas || !tablet) return;
    const blocked = () => !!canvas.closest("[inert]") || Array.from(document.querySelectorAll('[role="dialog"],[role="menu"]'))
      .some(el => !el.querySelector(".notebook-pop") && !el.closest(".notebook-pop"));
    let frame = 0;
    const apply = () => {
      frame = 0;
      const view = canvas.closest(".editor-canvas")?.getBoundingClientRect();
      if (!view) return;
      const controls = Array.from(document.querySelectorAll(".notebook-palette,.notebook-pop"), element => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      });
      sendToTablet({ action:"tool", controls, finger, brush: brush && menu !== "comments" && !blocked() ? brush : "off",
        color, width:width*canvasSpace(canvas).scale, rect: { x:view.x, y:view.y, width:view.width, height:view.height } });
    };
    const later = () => { frame ||= requestAnimationFrame(apply); };
    const observer = new MutationObserver(later);
    observer.observe(document.body, {childList:true});
    const editor = canvas.closest(".tablet-editor");
    if (editor) observer.observe(editor, {attributes:true, attributeFilter:["inert"]});
    apply();
    later();
    window.addEventListener(paletteMoved,later);
    window.addEventListener("resize",later);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener(paletteMoved,later);
      window.removeEventListener("resize",later);
    };
  }, [canvas, brush, width, color, finger, menu, zoom, tablet]);
  useEffect(() => () => sendToTablet({action:"tool",brush:"off"}), []);

  async function query() {
    if (!area || !canvas) return;
    const { screen, scale } = canvasSpace(canvas);
    const p = screen({ x:area.left, y:area.top });
    const rect = { x:p.x, y:p.y, width:area.width*scale, height:area.height*scale };
    const polygon = region?.polygon?.map(screen);
    asked.current = { x: area.left, y: area.top, w: area.width, h: area.height };
    setRevealed(new Set());
    clear();
    if (tablet) window.dispatchEvent(new Event("sigma-dock-palette"));
    await waitForNextPaint();
    if (notebookHost()) { sendToTablet({action:"question", rect, ...(polygon && {polygon})}); return; }
    const captured = await captureRegionImage({ left: p.x, top:p.y, width:rect.width, height:rect.height });
    const image = captured && polygon ? await clipSelection(captured, rect, polygon).catch(()=>null) : captured;
    if (!image) { setStatus(t("notebook.captureError")); return; }
    const reader = new FileReader();
    reader.onload = () => ask({ id:createId("attachment"), name:image.fileName, mimeType:"image/png", dataUrl:String(reader.result) },{left:p.x,top:p.y});
    reader.readAsDataURL(image.blob);
  }

  const pinned = selected.length > 0 && selected.every(s=>s.props.ink.pin?.type === "sheet");
  const tapeSwitch = tapes.length ? { open: revealed.size > 0,
    toggle: () => setRevealed(revealed.size ? new Set() : new Set(tapes.map(s=>s.id))) } : undefined;
  const historyButtons = <>
    {toolButton(t("notebook.undo"),Undo2,undo)}
    {toolButton(t("notebook.redo"),Redo2,redo)}
  </>;
  const toolButtons = tools.map(([id,label,icon])=><ToolButton key={id} label={label} icon={icon} action={()=>choose(id)}
    active={id===tool} expanded={id===tool && menu==="options"} ref={id===tool ? optionsAnchor : undefined}/>);
  const pagesButton = <Button className="notebook-count" tone="ghost" ref={pagesAnchor} aria-label={t("notebook.panel")} title={t("notebook.panel")}
    aria-expanded={menu==="pages"} aria-pressed={menu==="pages"} onClick={()=>toggle("pages")}>{Math.min(currentPage,pageCount)} / {pageCount}</Button>;
  const ribbon = tool === "text" && <Button tone="ghost" onClick={close}>{t("notebook.ribbon")}</Button>;
  const item = (label:string, Icon:LucideIcon, action:()=>void) =>
    <Button tone="ghost" onClick={()=>{setMenu(null);action();}}><Icon size={18}/>{label}</Button>;
  const paper = (board ? undefined : activeSection()?.background) ?? doc.pageLayout?.background ?? "none";
  const menuTitle = menu==="options" ? tools.find(([id])=>id===tool)![1] : menu==="pages" ? t("notebook.pages")
    : menu==="comments" ? t("comment.dockPanel") : menu==="search" ? chrome("search.find") : t("notebook.more");

  const zoomTo = view?.zoomTo ?? magnify;
  const fitLabel = board ? t("notebook.fitBoard") : t("notebook.fitWidth");

  const contents: Record<Exclude<Menu,"comments">, ()=>ReactNode> = {
    options: () => tool !== "text" &&
      <ToolOptions tool={tool} preferences={preferences} change={prefer} tapes={tool==="tape" ? tapeSwitch : undefined}/>,
    pages: () => canvas && <PageList canvas={canvas} doc={doc} shapes={resolved()} pageCount={pageCount} currentPage={currentPage}
      backgrounds={pageBackgrounds(canvas)} go={page=>{go(page);setMenu(null);}} act={actOnPage}
      disabled={{ split:!selectedId, merge:sections.length<2 || activeSection()?.id===sections[0]?.id,
        earlier:activeSection()?.id===sections[0]?.id, later:activeSection()?.id===sections.at(-1)?.id }}/>,
    search: () => <>
      <SearchField data-popover-initial-focus autoFocus aria-label={chrome("search.find")} value={search.query}
        onChange={changeQuery} onKeyDown={e=>{ if (e.key==="Enter" && !e.nativeEvent.isComposing && search.matches)
          (e.shiftKey ? search.previous : search.next)(); }}/>
      <div className="notebook-file">
        <span role="status">{chrome("search.matchCount",{matches:search.matches})}</span>
        <div className="notebook-spacer"/>
        {toolButton(chrome("search.previous"),ChevronLeft,search.previous,{disabled:!search.matches})}
        {toolButton(chrome("search.next"),ChevronRight,search.next,{disabled:!search.matches})}
      </div>
    </>,
    more: () => <>
      <PaperChoice label={t("notebook.paper")} value={paper} change={setPaper} board={!!board}/>
      <SwitchField label={t("notebook.finger")} checked={finger} onCheckedChange={value=>prefer({finger:value})}/>
      {!board && <SwitchField label={t("notebook.pinAlways")} checked={paperOnly} onCheckedChange={value=>prefer({paperOnly:value})}/>}
      <hr/>
      {tablet && item(t("notebook.create"),FilePlus2,()=>window.dispatchEvent(new Event("sigma-create")))}
      {item(chrome("search.find"),Search,()=>setMenu("search"))}
      {tablet && item(t("comment.toggle"),MessageSquare,()=>{setFilter("all");setMenu("comments");})}
      <hr/>
      {tablet && item(t("notebook.share"),Share,()=>sendToTablet({action:"share",json:JSON.stringify(doc)}))}
      {item(t("notebook.pdf"),FileText,()=>print(omitTape?"omit":"cover"))}
      {tapes.length>0 && <SwitchField label={t("notebook.noTape")} checked={omitTape} onCheckedChange={setOmitTape}/>}
      {item(t("notebook.save"),Save,()=>void exportDocument())}
      {tablet && item(t("notebook.open"),FolderOpen,()=>sendToTablet({action:"open"}))}
      {tablet && item(t("notebook.location"),FolderOpen,()=>sendToTablet({action:"folder"}))}
      <div className="notebook-file">{toolButton(t("notebook.zoomOut"),Minus,()=>zoomTo(zoom-10))}
        <Button tone="ghost" aria-label={fitLabel} title={fitLabel} onClick={()=>view ? view.fit() : magnify(100)}>{Math.round(zoom)}%</Button>
        {toolButton(t("notebook.zoomIn"),Plus,()=>zoomTo(zoom+10))}</div>
    </>,
  };
  function pageBackgrounds(on: HTMLElement) {
    const sheets = locateSheets(on,sections);
    return Array.from({length:pageCount},(_,i)=>
      sheets.findLast(s=>s.page!==undefined && s.page<=i)?.background ?? doc.pageLayout?.background);
  }
  const name = file?.name ?? doc.metadata.title;
  const title = rename ? <input autoFocus defaultValue={name} aria-label={t("notebook.title")} onKeyDown={e => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Enter") e.currentTarget.blur();
      if (e.key === "Escape") setRename(false);
    }}
    onBlur={e => {
      const value = e.currentTarget.value.trim();
      if (value && value !== name) {
        commit(d => ({...d, metadata:{...d.metadata,title:value}}));
        file?.rename?.(value);
      }
      setRename(false);
    }}/> : <Button tone="ghost" onClick={() => setRename(true)} className="notebook-title"><span>{name}</span></Button>;
  const addButton = toolButton(t("notebook.add"),Plus,()=>addPage());
  const moreButton = <ToolButton label={t("notebook.more")} icon={MoreHorizontal} action={()=>toggle("more")}
    active={menu==="more"} expanded={menu==="more"} ref={moreAnchor}/>;
  const page = getPageMetrics(doc.pageLayout).page;

  return <>
    <div className="notebook-tools" data-tablet={tablet || undefined} data-notebook-control="">
      {tablet ? <>
        <div className="notebook-file">
          {toolButton(t("notebook.workspace"),LayoutGrid,()=>{setMenu(null); sendToTablet({action:"workspace"});})}
          {title}
          {historyButtons}
          <div className="notebook-spacer"/>
          <div className="notebook-primary-tools">{toolButtons}</div>
          <div className="notebook-spacer"/>
          {counts.all>0 && <Button className="notebook-discussions" tone="ghost" iconOnly aria-label={t("comment.toggle")}
            aria-expanded={menu==="comments"} aria-pressed={menu==="comments"} onClick={()=>{setFilter("all");toggle("comments");}}>
            <MessageSquare size={18}/><span>{counts.mentions ? "@"+counts.mentions : counts.all}</span>
          </Button>}
          {!board && <>{pagesButton}{addButton}</>}{moreButton}
        </div>
        <FloatingPalette hidden={!(drawing || ribbon) || menu === "options"}>
          {drawing && <QuickChoices tool={drawing} preferences={preferences} change={prefer}/>}{ribbon}
        </FloatingPalette>
      </> : <>
        <div className="notebook-file">
          {title}
          {status && <span role="status">{status}</span>}
          <div className="notebook-spacer"/>
          {pagesButton}{addButton}{moreButton}
          {toolButton(t("notebook.exit"),X,close)}
        </div>
        <div className="notebook-pens">
          {historyButtons}<i/>{toolButtons}{drawing && <><i/><QuickChoices tool={drawing} preferences={preferences} change={prefer}/></>}{ribbon}
        </div>
      </>}
    </div>
    {tablet && status && <Toast kind="info" onClose={()=>setStatus("")}>{status}</Toast>}
    {hint && !status && <Toast kind="info" onClose={()=>setHint(false)}
      action={<Button size="sm" onClick={()=>{prefer({finger:true});setHint(false);}}>{t("notebook.finger")}</Button>}>{t("notebook.fingerHint")}</Toast>}
    {cover && canvas && <NoteCover canvas={canvas} doc={doc} shapes={resolved()} board={!!board} ready={cover}
      background={(board ? undefined : sections[0]?.background) ?? doc.pageLayout?.background}/>}
    {menu && <ToolbarPopover key={menu} open anchorRef={menu==="options" ? optionsAnchor : menu==="pages" ? pagesAnchor : moreAnchor} onClose={event=>{
        if (menu==="comments" && event?.target instanceof Element && event.target.closest("[data-comment-popover]")) return;
        setMenu(null);
      }}
      align={menu==="options" ? "left" : "right"} ariaLabel={menuTitle} zIndex={menu==="comments" ? 130 : 250}>
      {menu==="comments" ? <section className="comment-dock notebook-comments" data-notebook-control="">
        <header className="comment-dock-header">
          <Button tone="ghost" aria-pressed={filter==="all"} onClick={()=>setFilter("all")}>{t("comment.toggle")} {counts.all}</Button>
          <Button tone="ghost" aria-pressed={filter==="mentions"} onClick={()=>setFilter("mentions")}>{t("notebook.mentions")} {counts.mentions}</Button>
          <div className="notebook-spacer"/>
          {toolButton(t("comment.addComment"),MessageSquarePlus,()=>{
            setFilter("all"); discussion.onStartThread(discussion.candidateAnchor);
          },{disabled:!!discussion.pendingAnchor})}
          {toolButton(t("comment.closeDock"),X,()=>setMenu(null))}
        </header>
        {!discussion.currentUserId && <p className="comment-dock-target-hint">{t("notebook.fileDiscussion")}</p>}
        {filter==="mentions" && !filteredThreads.length && !discussion.pendingAnchor &&
          !doc.comments?.some(thread=>hasMention(thread,discussion.currentUserId))
          ? <p className="comment-dock-target-hint">{t("notebook.noMentions")}</p>
          : <CommentThreadsPanel {...discussion} document={doc} threads={filteredThreads}/>}
      </section> : <div className="notebook-pop" data-menu={menu} data-notebook-control="">{contents[menu]()}</div>}
    </ToolbarPopover>}
    {canvas && createPortal(<>
      {tablet && !board && <NextSheet doc={doc} page={pageCount} width={page.widthPx} height={page.heightPx} stride={Number(canvas.dataset.pageStride)} add={()=>addPage(true)}/>}
      {area && <div className="notebook-selection" style={{left:area.left-4,top:area.top-4,width:area.width+8,height:area.height+8}}/>}
      <svg className="notebook-preview" width={board ? 1 : "100%"} height={board ? 1 : "100%"}>
        <g ref={leftovers}/>
        <path ref={preview} stroke={tool==="lasso" ? "var(--accent)" : tool==="eraser" ? "var(--text-muted)" : color}
          strokeOpacity={tool==="highlighter" ? .37 : 1} strokeWidth={tool==="lasso" ? 1.8 : tool==="eraser" ? 1 : width}
          strokeDasharray={tool==="lasso" ? "6 4" : undefined} fill="none" strokeLinecap="round" strokeLinejoin="round"/>
        {region?.polygon ? <polygon points={region.polygon.map(p=>p.x+","+p.y).join(" ")} stroke="var(--accent)"
          strokeWidth="1.5" strokeDasharray="5 3" fill="var(--primary-surface)" fillRule="evenodd" fillOpacity=".2"/> : area && <rect x={area.left-4} y={area.top-4} width={area.width+8} height={area.height+8} stroke="var(--accent)"
          strokeWidth="1.5" strokeDasharray="5 3" fill="var(--primary-surface)" fillOpacity=".2"/>}
      </svg>
      {area && <SelectionBar key={`${area.left} ${area.top}`} canvas={canvas} area={area} scale={zoom/100}>
        {selected.length>0 && <>
          {toolButton(t("notebook.duplicate"),Copy,()=>{ const clone=reposition(chosen().map(s=>({...s,id:createId("stroke"),x:s.x+24,y:s.y+24}))); update(all=>[...all,...clone]); setRegion(undefined); select(clone.map(s=>s.id)); })}
          {toolButton(t("notebook.smaller"),Minus,()=>resize(.85))}
          {toolButton(t("notebook.larger"),Plus,()=>resize(1/.85))}
          {!board && (pinned ? toolButton(t("notebook.follow"),Move,()=>{changeSelected(s=>s,false);clear();})
            : toolButton(t("notebook.pin"),Pin,()=>{changeSelected(s=>s,true);clear();}))}
          {!board && toolButton(t("notebook.insert"),ArrowDownToLine,insert)}
          {toolButton(t("notebook.delete"),Trash2,()=>{update(all=>all.filter(s=>!selectionSet.has(s.id)));clear();})}
        </>}
        {tablet && toolButton(t("notebook.discussRegion"),MessageSquarePlus,()=>{
          discussion.onStartThread({type:"canvasRegion",bounds:{x:area.left,y:area.top,w:area.width,h:area.height}});
          clear(); setFilter("all"); setMenu("comments");
        },{disabled:!!discussion.pendingAnchor})}
        <Button tone="ghost" onClick={()=>void query()}><Sparkles size={16}/>{t("notebook.ask")}</Button>
        {toolButton(t("notebook.clear"),X,clear)}
      </SelectionBar>}
    </>,canvas)}
  </>;
}

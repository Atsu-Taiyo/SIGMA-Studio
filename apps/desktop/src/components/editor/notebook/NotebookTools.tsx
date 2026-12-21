"use client";

import { useT } from "@/lib/i18n/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  ChevronLeft, ChevronRight, ChevronDown, Eraser, Eye, EyeOff, FilePlus2, FolderOpen, Highlighter, Lasso,
  Minus, Pencil, PenTool, Plus, Redo2, Undo2, Type, PenLine, PanelLeft, ScanLine, Move, Copy, Trash2,
  Hand, LayoutGrid, MessageSquare, MessageSquarePlus, Ruler, Search, Share, ArrowDownToLine, Sparkles, Pin, SquareDashed, FileText, Check, X, MoreHorizontal,
} from "lucide-react";
import { FloatingPalette, paletteMoved } from "./FloatingPalette";
import { CommentThreadsPanel } from "../CommentThreadsPanel";
import type { CommentDockProps } from "../CommentDock";
import { discussionCounts, hasMention, type NotebookDiscussion } from "./comments";
import { ToolbarPopover } from "../ToolbarPopover";
import { SearchField } from "@/components/ui/SearchField";
import { Toast } from "@/components/ui/Toast";
import { Button } from "@/components/ui/Button";
import type { InkStyle, OverlayShape, SigmaDocument } from "@/features/document";
import { getDefaultPageLayout, getPageMetrics } from "@/features/document/application/page-layout";
import { hitsInk, inkPoint, inkShapes, isInk, isTape, scaleInk, type InkPoint, type InkStroke } from "@/features/drawing";
import { createInkStroke, eraseInk, withInkShapes } from "@/lib/notebook-ink";
import { downloadGeneratedFile } from "@/lib/download-file";
import { WhiteboardBackgroundControl } from "../page-canvas/WhiteboardBackgroundControl";
import { findBlockElement } from "../page-canvas/comment-geometry";
import { insertInk, appendSheet, duplicateSheet, mergeSheet, moveSheet, notebookSections, splitSheet } from "@/lib/notebook";
import { createId } from "@/lib/id";
import { anchorInk, canvasSpace, locateSheets, resolveCanvasInk, strokeBounds } from "./ink-geometry";
import { clipSelection, lassoHits } from "./lasso";
import { notebookHost, sendToTablet } from "./host";
import { captureRegionImage, waitForNextPaint } from "../region-capture/region-capture-client";
import type { AiEditAttachment } from "../editor-shell/editor-host-contracts";

type Tool = InkStyle["brush"] | "eraser" | "lasso" | "text" | "hand";
type Mode = "partial" | "stroke" | "highlight";
type Change = (change: (doc: SigmaDocument) => SigmaDocument) => unknown;

interface Props {
  root: RefObject<HTMLDivElement | null>;
  doc: SigmaDocument;
  commit: Change;
  currentPage: number;
  pageCount: number;
  selectedId: string | null;
  tablet: boolean;
  discussion: CommentDockProps["panel"];
  search: {query:string; change(value:string):void; previous():void; next():void; matches:number};
  zoom: number;
  go(page: number): void;
  magnify(zoom: number): void;
  undo(): void;
  redo(): void;
  close(): void;
  print(mode:"cover"|"omit"): void;
  ask(attachment: AiEditAttachment, anchor: { left: number; top: number }): void;
}

const pigments = ["#1e263b", "#255fd7", "#ce4751", "#22836c", "#8a55bc"];
const lights = ["#ffcb16", "#5fddb4", "#68b4ff", "#fc849e", "#f8994e"];
const tapes = ["#139780", "#5284dc", "#dc7661", "#ca9749", "#58627c"];
const thick = [2, 3.5, 6];
const broad = [13, 21, 30];

function toolButton(label: string, Icon: typeof PenLine, action: () => void, active = false, disabled = false) {
  return <Button key={label} tone="ghost" iconOnly aria-label={label} title={label} disabled={disabled}
    aria-pressed={active} onClick={action}><Icon size={21} strokeWidth={1.8}/></Button>;
}

function canvasIn(root: HTMLElement | null) {
  return root?.querySelector<HTMLElement>(".editor-canvas .page-canvas") ?? null;
}
type Drag = { points: InkPoint[]; mode: "move" | "draw"; id: number };

export function NotebookTools({ root, doc, commit, tablet, discussion, search, go, currentPage, pageCount, selectedId, magnify, zoom, undo, redo, close, print, ask }: Props) {
  const t=useT("editor");
  const chrome=useT("chrome");
  const commentTrigger = useRef<HTMLButtonElement>(null);
  const triggers = {
    pages:useRef<HTMLButtonElement>(null),
    file:useRef<HTMLButtonElement>(null),
    tools:useRef<HTMLButtonElement>(null),
    search:useRef<HTMLButtonElement>(null),
  };
  const tools = [
  ["hand", t("notebook.hand"), Hand], ["pen", t("notebook.pen"), PenLine], ["fountain", t("notebook.fountain"), PenTool],
  ["pencil", t("notebook.pencil"), Pencil], ["highlighter", t("notebook.highlighter"), Highlighter], ["tape", t("notebook.tape"), ScanLine],
  ["eraser", t("notebook.eraser"), Eraser], ["lasso", t("notebook.lasso"), Lasso], ["text", t("notebook.text"), Type],
] as const;

  const [tool, setTool] = useState<Tool>("pen");
  const [shade, setShade] = useState({ pen: 1, highlighter: 0, tape: 0 });
  const [size, setSize] = useState(1);
  const [mode, setMode] = useState<Mode>("stroke");
  const [rectangle, setRectangle] = useState(false);
  const [straight, setStraight] = useState(false);
  const [paperOnly, setPaperOnly] = useState(false);
  const [finger, setFinger] = useState(false);
  const [menu, setMenu] = useState<keyof typeof triggers | "comments" | null>(null);
  const [filter, setFilter] = useState<NotebookDiscussion>("all");
  const counts = useMemo(()=>discussionCounts(doc.comments,discussion.currentUserId),[doc.comments,discussion.currentUserId]);
  const filteredThreads = useMemo(()=>filter==="all" ? discussion.threads :
    discussion.threads.filter(thread=>hasMention(thread,discussion.currentUserId)),[filter,discussion.threads,discussion.currentUserId]);
  useEffect(()=>{
    if (!tablet) return;
    const show = (e:Event)=>{
      setFilter((e as CustomEvent<NotebookDiscussion>).detail);
      setMenu("comments");
    };
    window.addEventListener("sigma-notebook-comments",show);
    return ()=>window.removeEventListener("sigma-notebook-comments",show);
  },[tablet]);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [selection, select] = useState<string[]>([]);
  const [region, setRegion] = useState<ReturnType<typeof strokeBounds> & { polygon?: InkPoint[] }>();
  const [canvas, setCanvas] = useState<HTMLElement | null>(null);
  const [status, setStatus] = useState("");
  const [saved, setSaved] = useState("");
  const [omitTape, setOmitTape] = useState(false);
  const [rename, setRename] = useState(false);
  const preview = useRef<SVGPathElement>(null);
  const gesture = useRef<Drag | null>(null);
  const sections = notebookSections(doc);
  const shapes = useMemo(()=>canvas ? resolveCanvasInk(canvas,inkShapes(doc),notebookSections(doc)) : inkShapes(doc),[canvas,doc]);
  const type = tool === "highlighter" || tool === "tape" ? tool : "pen";
  const colors = type === "highlighter" ? lights : type === "tape" ? tapes : pigments;
  const color = colors[shade[type]];
  const widths = type === "pen" ? thick : broad;
  const width = widths[size];
  const selectionSet = useMemo(()=>new Set(selection),[selection]);
  const selected = useMemo(()=>selection.length ? shapes.filter((s): s is InkStroke => isInk(s) && selectionSet.has(s.id)) : [],[shapes,selectionSet,selection]);
  const area = region ?? (selected.length ? strokeBounds(selected) : undefined);
  const drawing = tool !== "text" && tool !== "hand";
  const ink = drawing && tool !== "eraser" && tool !== "lasso";
  const toggle = (name: typeof menu) => setMenu(menu === name ? null : name);
  const menuButton = (name:keyof typeof triggers, label:string, Icon:typeof PenLine) =>
    <Button tone="ghost" iconOnly aria-label={label} title={label} aria-expanded={menu === name}
      aria-pressed={menu === name} ref={triggers[name]} onClick={()=>toggle(name)}><Icon size={21} strokeWidth={1.8}/></Button>;
  const menuTitle = menu==="tools" ? t("notebook.settings") : menu==="pages" ? t("notebook.pages")
    : menu==="comments" ? t("comment.dockPanel") : menu==="search" ? chrome("search.find") : t("notebook.note");
  const changeQuery = search.change;
  useEffect(()=>{
    if (menu === "search") return ()=>changeQuery("");
  },[menu, changeQuery]);
  const clear = () => { select([]); setRegion(undefined); };
  const [previousTool,setPreviousTool]=useState<Tool>("pen");
  const choose = (next: Tool) => {
    if (next!==tool) setPreviousTool(tool);
    clear(); setTool(next); setMenu(null); setStatus("");
  };
  useEffect(()=>{
    const pinch=(e:Event)=>{
      const factor=(e as CustomEvent<number>).detail;
      if (Number.isFinite(factor) && factor>0) magnify(Math.round(zoom*factor));
    };
    const pencil=(e:Event)=>{
      const action=(e as CustomEvent<string>).detail;
      if (action==="palette") { setMenu("tools"); return; }
      setPreviousTool(tool);
      setTool(action==="previous" || tool==="eraser" ? previousTool : "eraser");
      setMenu(null);
      select([]);
      setRegion(undefined);
    };
    window.addEventListener("sigma-zoom",pinch);
    window.addEventListener("sigma-pencil-toggle",pencil);
    return ()=>{
      window.removeEventListener("sigma-zoom",pinch);
      window.removeEventListener("sigma-pencil-toggle",pencil);
    };
  },[previousTool,tool,magnify,zoom]);
  const update = (change: (all: OverlayShape[]) => OverlayShape[]) =>
    commit(d => withInkShapes(d, change(d === doc ? shapes : inkShapes(d))));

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
  useEffect(() => {
    const message = (e: Event) => setSaved(String((e as CustomEvent).detail));
    window.addEventListener("sigma-saved", message);
    return () => window.removeEventListener("sigma-saved", message);
  }, []);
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

  function pinAt(points: readonly InkPoint[]) { return canvas ? anchorInk(canvas,points,sections,paperOnly) : undefined; }
  function reposition(s:InkStroke,fixed=paperOnly):InkStroke {
    const pin=canvas ? anchorInk(canvas,s.props.points.map(p=>inkPoint(s,p)),sections,fixed) : undefined;
    return {...s,anchor:undefined,props:{...s.props,ink:{...s.props.ink,pin}}};
  }
  function resize(factor:number) {
    if (!area) return;
    setRegion(undefined);
    update(all=>all.map(s=>isInk(s) && selectionSet.has(s.id) ?
      reposition(scaleInk(s,factor,{x:area.left,y:area.top})) : s));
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
    const json=JSON.stringify(doc);
    if (notebookHost()) sendToTablet({action:"export",json});
    else {
      try { await downloadGeneratedFile(new Blob([json],{type:"application/json"}),doc.metadata.title+".sigma"); }
      catch { setStatus(t("notebook.saveError")); }
    }
  }
  function merge() {
    const section=activeSection();
    if (!canvas || !section || section.page===undefined) return;
    const all=locateSheets(canvas,sections);
    const previous=all[all.findIndex(s=>s.id===section.id)-1];
    if (previous?.page===undefined) return;
    const count=section.page-previous.page;
    commit(d=>mergeSheet(d,section.id,count));
    setMenu(null);
  }
  function finish(points: InkPoint[], move = false) {
    if (!points.length || !canvas) return;
    const start = points[0], end = points[points.length-1];
    const dx = end.x-start.x, dy = end.y-start.y;
    if (move) {
      setRegion(undefined);
      const copies = new Map(selected.map(s => {
        const shifted = { ...s, x: s.x+dx, y: s.y+dy };
        return [s.id, reposition(shifted)];
      }));
      update(all => all.map(s => copies.get(s.id) ?? s));
    } else if (tool === "lasso") {
      const polygon = rectangle ? [start,{x:end.x,y:start.y},end,{x:start.x,y:end.y}] : points;
      if (polygon.length<3) { clear(); return; }
      const path = createInkStroke(polygon, "pen", color, 1);
      const matches = shapes.filter((s): s is InkStroke => isInk(s) && lassoHits(polygon,s));
      select(matches.map(s => s.id));
      setRegion({...strokeBounds([path]),polygon:rectangle ? undefined : polygon});
    } else if (tool === "eraser") {
      update(all => all.flatMap(s => {
        if (!isInk(s) || (mode === "highlight" && s.props.ink.brush !== "highlighter")) return [s];
        let rest = [s];
        for (const p of points) rest = rest.flatMap(stroke => eraseInk(stroke,p,8,mode !== "partial"));
        return rest;
      }));
    } else if (tool !== "text" && tool !== "hand") {
      const tap = points.every(p => Math.hypot(p.x-start.x,p.y-start.y) < 4);
      const covered = tap && shapes.findLast(s => isInk(s) && isTape(s) && hitsInk(s,start));
      if (covered) { flip(covered.id); return; }
      const coords = tap ? [start,{...start,x:start.x+.2}] : straight ? [start,end] : points;
      const shape = createInkStroke(coords, tool, color, width, pinAt(coords));
      update(all => [...all,shape]);
    }
  }

  const finishRef = useRef(finish);
  useLayoutEffect(()=>{ finishRef.current=finish; });
  useEffect(() => {
    if (!canvas) return;
    const blocked = () => !!(canvas.closest("[inert]") || document.querySelector('[role="dialog"],[role="menu"]'));
    const apply = () => {
      const view = canvas.closest(".editor-canvas")?.getBoundingClientRect();
      if (!view) return;
      const controls = Array.from(document.querySelectorAll(".notebook-palette"), element => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      });
      sendToTablet({ action:"tool", controls, brush: ink && !menu && !blocked() ? tool : "off", color, width:width*canvasSpace(canvas).scale,
        rect: { x:view.x, y:view.y, width:view.width, height:view.height } });
    };
    const nativeStroke = (e: Event) => {
      if (menu || blocked()) return;
      const coordinates = canvasSpace(canvas);
      const samples = (e as CustomEvent<InkPoint[]>).detail;
      finishRef.current(samples.map(p => ({...p, ...coordinates.point(p.x,p.y)})));
    };
    const observer = new MutationObserver(apply);
    if (tablet) {
      observer.observe(document.body, {childList:true});
      const editor = canvas.closest(".tablet-editor");
      if (editor) observer.observe(editor, {attributes:true, attributeFilter:["inert"]});
    }
    apply();
    window.addEventListener(paletteMoved,apply);
    window.addEventListener("sigma-pencil",nativeStroke);
    window.addEventListener("resize",apply);
    return () => {
      observer.disconnect();
      window.removeEventListener(paletteMoved,apply);
      window.removeEventListener("sigma-pencil",nativeStroke);
      window.removeEventListener("resize",apply);
      sendToTablet({action:"tool",brush:"off"});
    };
  }, [canvas, tool, width, color, ink, menu, zoom, tablet]);

  useEffect(() => {
    if (!canvas || tool === "text") return;
    const position = (e: PointerEvent): InkPoint => ({
      ...canvasSpace(canvas).point(e.clientX,e.clientY), pressure:e.pressure || .5, time:e.timeStamp,
    });
    const start = (e: PointerEvent) => {
      if (menu || canvas.closest("[inert]") || e.button !== 0 || (e.target as Element)?.closest("[data-notebook-control]")) return;
      const p = position(e);
      if (e.pointerType === "touch" && !finger && tool !== "lasso" && tool !== "eraser" || tool === "hand") {
        const s = shapes.findLast(s => isInk(s) && isTape(s) && hitsInk(s,p));
        if (s) {
          e.preventDefault(); e.stopImmediatePropagation(); flip(s.id);
        }
        return;
      }
      e.preventDefault(); e.stopImmediatePropagation();
      canvas.setPointerCapture(e.pointerId);
      const moving = tool === "lasso" && selection.length && area &&
        p.x >= area.left-6 && p.x <= area.left+area.width+6 && p.y >= area.top-6 && p.y <= area.top+area.height+6;
      gesture.current = { points: [p], mode: moving ? "move" : "draw", id:e.pointerId };
      if (!moving) clear();
    };
    const move = (e: PointerEvent) => {
      const drag = gesture.current;
      if (!drag || e.pointerId !== drag.id) return;
      e.preventDefault(); e.stopImmediatePropagation();
      const p = position(e);
      const last = drag.points[drag.points.length-1];
      if (Math.hypot(last.x-p.x,last.y-p.y) < .4) return;
      drag.points.push(p);
      const a = drag.points[0];
      if (drag.mode === "move") {
        for (const id of selection) {
          const el = canvas.querySelector<HTMLElement>('[data-overlay-shape-id="'+CSS.escape(id)+'"]');
          if (el) el.style.translate = (p.x-a.x)+"px "+(p.y-a.y)+"px";
        }
        return;
      }
      const list = tool === "lasso" && rectangle ? [a,{x:p.x,y:a.y},p,{x:a.x,y:p.y},a] : straight && ink ? [a,p] : drag.points;
      preview.current?.setAttribute("d","M"+list.map(v=>v.x+","+v.y).join(" L"));
    };
    const end = (e: PointerEvent) => {
      const drag = gesture.current;
      if (!drag || e.pointerId !== drag.id) return;
      gesture.current = null;
      preview.current?.removeAttribute("d");
      if (drag.mode === "move") for (const id of selection) {
        const el = canvas.querySelector<HTMLElement>('[data-overlay-shape-id="'+CSS.escape(id)+'"]');
        if (el) el.style.removeProperty("translate");
      }
      if (e.type === "pointerup") finishRef.current(drag.points, drag.mode === "move");
    };
    canvas.addEventListener("pointerdown",start,true);
    canvas.addEventListener("pointermove",move,true);
    canvas.addEventListener("pointerup",end,true);
    canvas.addEventListener("pointercancel",end,true);
    return () => {
      canvas.removeEventListener("pointerdown",start,true);
      canvas.removeEventListener("pointermove",move,true);
      canvas.removeEventListener("pointerup",end,true);
      canvas.removeEventListener("pointercancel",end,true);
    };
  }, [canvas, finger, tool, ink, straight, rectangle, selection, area, shapes, menu]);

  function activeSection() {
    return canvas ? locateSheets(canvas, sections).reverse().find(s => s.page !== undefined && s.page < currentPage) : undefined;
  }
  function addPage() {
    const section = activeSection();
    const next = section && sections[sections.findIndex(s => s.id === section.id)+1];
    const nextPage = canvas && next && locateSheets(canvas,sections).find(s => s.id === next.id)?.page;
    commit(d => appendSheet(d,section?.id));
    setMenu(null);
    setTimeout(() => go((nextPage ?? pageCount)+1), 220);
  }
  async function query() {
    if (!area || !canvas) return;
    const { screen, scale } = canvasSpace(canvas);
    const p = screen({ x:area.left, y:area.top });
    const rect = { x:p.x, y:p.y, width:area.width*scale, height:area.height*scale };
    const polygon = region?.polygon?.map(screen);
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

  const pen = tool === "pen" || tool === "fountain" || tool === "pencil";
  const historyButtons = <>
        {toolButton(t("notebook.undo"),Undo2,undo)}
        {toolButton(t("notebook.redo"),Redo2,redo)}
  </>;
  const rightButtons = <>
        {toolButton(revealed.size ? t("notebook.cover") : t("notebook.reveal"),revealed.size ? EyeOff : Eye,()=>setRevealed(revealed.size ? new Set() : new Set(shapes.filter(isTape).map(s=>s.id))))}
        {menuButton("tools",t("notebook.settings"),MoreHorizontal)}
  </>;
  const colorButtons = <>
        {ink && colors.map((value,i)=><Button tone="ghost" iconOnly key={value} aria-label={t("notebook.color",{value:i+1})} aria-pressed={value === color}
          className="notebook-color" onClick={()=>setShade({...shade,[type]:i})}><span style={{background:value,"--ink-color":value} as React.CSSProperties}/></Button>)}
  </>;
  const widthButtons = <>
        {ink && widths.map((n,i)=><Button tone="ghost" iconOnly key={n} className="notebook-size" aria-label={t("notebook.width",{value:n})} aria-pressed={i===size}
          onClick={()=>setSize(i)}><span style={tablet ? {height:1.5+i*1.7,width:20} : {height:4+i*4,width:4+i*4}}/></Button>)}
  </>;
  const extraButtons = <>
        {tool === "eraser" && ([["partial",t("notebook.partial")],["stroke",t("notebook.stroke")],["highlight",t("notebook.lightOnly")]] as const).map(([id,label]) =>
          <Button key={id} tone="ghost" aria-pressed={id === mode} onClick={()=>setMode(id)}>{label}</Button>)}
        {tablet && tool === "lasso" && toolButton(t("notebook.freehand"),Lasso,()=>setRectangle(false),!rectangle)}
        {tool === "lasso" && toolButton(t("notebook.rectangle"),SquareDashed,()=>setRectangle(tablet || !rectangle),rectangle)}
        {tool === "text" && <Button tone="ghost" onClick={close}>{t("notebook.ribbon")}</Button>}
  </>;
  return <>
    <div className="notebook-tools" data-tablet={tablet || undefined} data-notebook-control="">
      <div className="notebook-file">
        {tablet && toolButton(t("notebook.workspace"),LayoutGrid,()=>{setMenu(null); sendToTablet({action:"workspace"});})}
        {menuButton("pages",t("notebook.panel"),PanelLeft)}
        {tablet && menuButton("search",chrome("search.find"),Search)}
        {rename ? <input autoFocus defaultValue={doc.metadata.title} aria-label={t("notebook.title")} onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") setRename(false);
          }}
          onBlur={e => {
            const title = e.currentTarget.value.trim();
            if (title) commit(d => ({...d, metadata:{...d.metadata,title}}));
            setRename(false);
          }}/> : <Button tone="ghost" onClick={() => setRename(true)} className="notebook-title"><span>{doc.metadata.title}</span><ChevronDown size={14}/></Button>}
        {!tablet && status && <span role="status">{status}</span>}
        <div className="notebook-spacer"/>
        {tablet && <div className="notebook-primary-tools">
          {tools.filter(([id])=>id!=="fountain" && id!=="pencil").map(([id,label,Icon])=>
            toolButton(label,Icon,()=>choose(id),id==="pen" ? pen : id===tool))}
        </div>}
        {tablet && saved && <span className="notebook-saved" role="status" aria-label={saved} title={saved}><Check size={16}/></span>}
        {toolButton(t("notebook.previous"),ChevronLeft,()=>go(currentPage-1),false,currentPage <= 1)}
        <span className="notebook-count">{currentPage} / {pageCount}</span>
        {toolButton(t("notebook.next"),ChevronRight,()=>go(currentPage+1),false,currentPage >= pageCount)}
        {tablet && <Button className="notebook-discussions" ref={commentTrigger} tone="ghost" iconOnly
          aria-label={t("comment.toggle")} aria-expanded={menu==="comments"} aria-pressed={menu==="comments"}
          onClick={()=>{setFilter("all");toggle("comments");}}>
          <MessageSquare size={18}/>
          {counts.all>0 && <span>{counts.mentions ? "@"+counts.mentions : counts.all}</span>}
        </Button>}
        {toolButton(t("notebook.add"),FilePlus2,addPage)}
        {menuButton("file",t("notebook.file"),Share)}
        {!tablet && toolButton(t("notebook.exit"),X,close)}
      </div>
      {tablet ? <div className="notebook-islands">
        <div className="notebook-island">{historyButtons}</div>
        <FloatingPalette>
          {pen && <>{tools.slice(1,4).map(([id,label,Icon])=>toolButton(id==="pen" ? t("notebook.ballpoint") : label,Icon,()=>choose(id),tool===id))}</>}
          {ink && <>{toolButton(t("notebook.straight"),Ruler,()=>setStraight(!straight),straight)}<i/></>}
          {ink && <>{widthButtons}<i/>{colorButtons}</>}
          {extraButtons}
          {tool==="hand" && <>
            {toolButton(t("notebook.zoomOut"),Minus,()=>magnify(zoom-10))}{zoom}%
            {toolButton(t("notebook.zoomIn"),Plus,()=>magnify(zoom+10))}
          </>}
        </FloatingPalette>
        <div className="notebook-island">{rightButtons}</div>
      </div> : <div className="notebook-pens">
        {historyButtons}<i/>
        {tools.map(([id,label,Icon])=>toolButton(label,Icon,()=>choose(id),id === tool))}
        <i/>{colorButtons}{ink && <i/>}{widthButtons}{extraButtons}
        <div className="notebook-spacer"/>
        {rightButtons}
      </div>}
    </div>
    {tablet && status && <Toast kind="info" onClose={()=>setStatus("")}>{status}</Toast>}
    {menu && <ToolbarPopover key={menu} open anchorRef={menu==="comments" ? commentTrigger : triggers[menu]} onClose={event=>{
        if (menu==="comments" && event?.target instanceof Element && event.target.closest("[data-comment-popover]")) return;
        setMenu(null);
      }}
      align={menu==="file" || menu==="tools" || menu==="comments" ? "right" : "left"} ariaLabel={menuTitle} zIndex={menu==="comments" ? 130 : 250}>
      {menu==="comments" ? <section className="comment-dock notebook-comments" data-notebook-control="">
        <header className="comment-dock-header">
          <Button tone="ghost" aria-pressed={filter==="all"} onClick={()=>setFilter("all")}>{t("comment.toggle")} {counts.all}</Button>
          <Button tone="ghost" aria-pressed={filter==="mentions"} onClick={()=>setFilter("mentions")}>{t("notebook.mentions")} {counts.mentions}</Button>
          <div className="notebook-spacer"/>
          {toolButton(t("comment.addComment"),MessageSquarePlus,()=>{
            setFilter("all"); discussion.onStartThread(discussion.candidateAnchor);
          },false,!!discussion.pendingAnchor)}
          {toolButton(t("comment.closeDock"),X,()=>setMenu(null))}
        </header>
        {!discussion.currentUserId && <p className="comment-dock-target-hint">{t("notebook.fileDiscussion")}</p>}
        {filter==="mentions" && !filteredThreads.length && !discussion.pendingAnchor &&
          !doc.comments?.some(thread=>hasMention(thread,discussion.currentUserId))
          ? <p className="comment-dock-target-hint">{t("notebook.noMentions")}</p>
          : <CommentThreadsPanel {...discussion} document={doc} threads={filteredThreads}/>}
      </section> : <div className="notebook-pop" data-menu={menu} data-notebook-control="">
      <div className="notebook-file"><strong>{menuTitle}</strong>
        <div className="notebook-spacer"/>{toolButton(t("notebook.close"),X,()=>setMenu(null))}</div>
      {menu==="search" && <>
        <SearchField data-popover-initial-focus autoFocus aria-label={chrome("search.find")} value={search.query}
          onChange={changeQuery} onKeyDown={e=>{ if (e.key==="Enter" && !e.nativeEvent.isComposing && search.matches)
            (e.shiftKey ? search.previous : search.next)(); }}/>
        <div className="notebook-file">
          <span role="status">{chrome("search.matchCount",{matches:search.matches})}</span>
          <div className="notebook-spacer"/>
          {toolButton(chrome("search.previous"),ChevronLeft,search.previous,false,!search.matches)}
          {toolButton(chrome("search.next"),ChevronRight,search.next,false,!search.matches)}
        </div>
      </>}
      {menu==="tools" && <>
        <Button tone="ghost" onClick={()=>setStraight(!straight)}>{straight && <Check size={16}/>}{t("notebook.straight")}</Button>
        <Button tone="ghost" onClick={()=>setFinger(!finger)}>{finger && <Check size={16}/>}{t("notebook.finger")}</Button>
        <Button tone="ghost" onClick={()=>setPaperOnly(!paperOnly)}>{paperOnly && <Check size={16}/>}{t("notebook.pin")}</Button>
        <div className="notebook-file">{toolButton(t("notebook.zoomOut"),Minus,()=>magnify(zoom-10))}{zoom}%{toolButton(t("notebook.zoomIn"),Plus,()=>magnify(zoom+10))}</div>
      </>}
      {menu==="file" && <>
        {tablet && <Button tone="ghost" onClick={()=>{setMenu(null);sendToTablet({action:"open"});}}><FolderOpen size={18}/>{t("notebook.open")}</Button>}
        {tablet && <Button tone="ghost" onClick={()=>{setMenu(null);sendToTablet({action:"new"});}}><FilePlus2 size={18}/>{t("notebook.create")}</Button>}
        {tablet && <Button tone="ghost" onClick={()=>{setMenu(null);sendToTablet({action:"folder"});}}><FolderOpen size={18}/>{t("notebook.location")}</Button>}
        {tablet && <Button tone="ghost" onClick={()=>{setMenu(null);sendToTablet({action:"share",json:JSON.stringify(doc)});}}><Share size={18}/>{t("notebook.share")}</Button>}
        <Button tone="ghost" onClick={()=>void exportDocument()}><Share size={18}/>{t("notebook.save")}</Button>
        <Button tone="ghost" aria-pressed={omitTape} onClick={()=>setOmitTape(!omitTape)}>{omitTape && <Check size={16}/>}{t("notebook.noTape")}</Button>
        <Button tone="ghost" onClick={()=>{setMenu(null);print(omitTape?"omit":"cover");}}><FileText size={18}/>{t("notebook.pdf")}</Button>
      </>}
      {menu==="pages" && <>
        <WhiteboardBackgroundControl value={activeSection()?.background ?? doc.pageLayout?.background ?? "none"}
          onChange={background=>{
            const section=activeSection()?.id ?? sections[0]?.id;
            commit(d=>({...d,version:"2.1",pageLayout:{...(d.pageLayout ?? getDefaultPageLayout()),
              sections:notebookSections(d).map(s=>s.id===section ? {...s,background} : s)}}));
          }}/>
        {Array.from({length:pageCount},(_,i)=><Button tone="ghost" key={i} aria-pressed={i+1===currentPage}
          onClick={()=>{go(i+1);setMenu(null);}}><FileText size={16}/>{t("notebook.page",{value:i+1})}</Button>)}
        <Button tone="ghost" onClick={addPage}>{t("notebook.add")}</Button>
        <Button tone="ghost" disabled={!selectedId} onClick={()=>{ if (selectedId) commit(d=>splitSheet(d,selectedId)); setMenu(null); }}>{t("notebook.split")}</Button>
        <Button tone="ghost" onClick={()=>{ const s=activeSection(); if(s) commit(d=>duplicateSheet(d,s.id)); setMenu(null); }}>{t("notebook.duplicate")}</Button>
        {([-1,1] as const).map(delta=><Button key={delta} tone="ghost" onClick={()=>{ const s=activeSection(); if(s) commit(d=>moveSheet(d,s.id,delta)); setMenu(null); }}>{delta < 0 ? t("notebook.earlier") : t("notebook.later")}</Button>)}
        <Button tone="ghost" onClick={merge} disabled={activeSection()?.id===sections[0]?.id}>{t("notebook.merge")}</Button>
      </>}
      </div>}
    </ToolbarPopover>}
    {canvas && createPortal(<>
      <svg className="notebook-preview" width="100%" height="100%">
        <path ref={preview} stroke={tool==="lasso" ? "var(--accent)" : tool==="eraser" ? "var(--border-strong)" : color}
          strokeOpacity={tool==="highlighter" ? .37 : 1} strokeWidth={tool==="lasso" ? 1.8 : tool==="eraser" ? 16 : width}
          strokeDasharray={tool==="lasso" ? "6 4" : undefined} fill="none" strokeLinecap="round"/>
        {region?.polygon ? <polygon points={region.polygon.map(p=>p.x+","+p.y).join(" ")} stroke="var(--accent)"
          strokeWidth="1.5" strokeDasharray="5 3" fill="var(--primary-surface)" fillRule="evenodd" fillOpacity=".2"/> : area && <rect x={area.left-4} y={area.top-4} width={area.width+8} height={area.height+8} stroke="var(--accent)"
          strokeWidth="1.5" strokeDasharray="5 3" fill="var(--primary-surface)" fillOpacity=".2"/>}
      </svg>
      {area && <div className="notebook-actions" data-notebook-control="" style={{left:Math.max(8,Math.min(area.left,getPageMetrics(doc.pageLayout).page.widthPx-486)),top:Math.max(4,area.top-60)}}>
        {selected.length>0 && <>
          {toolButton(t("notebook.smaller"),Minus,()=>resize(.85))}
          {toolButton(t("notebook.larger"),Plus,()=>resize(1/.85))}
          {toolButton(t("notebook.duplicate"),Copy,()=>{ const clone=selected.map(s=>reposition({...s,id:createId("stroke"),x:s.x+24,y:s.y+24})); update(all=>[...all,...clone]); setRegion(undefined); select(clone.map(s=>s.id)); })}
          {toolButton(t("notebook.pin"),Pin,()=>{ update(all=>all.map(s=>selectionSet.has(s.id)&&isInk(s)?reposition(s,true):s));clear(); })}
          {toolButton(t("notebook.follow"),Move,()=>{update(all=>all.map(s=>selectionSet.has(s.id)&&isInk(s)?reposition(s,false):s));clear();})}
          {toolButton(t("notebook.insert"),ArrowDownToLine,insert)}
          {toolButton(t("notebook.delete"),Trash2,()=>{update(all=>all.filter(s=>!selectionSet.has(s.id)));clear();})}
        </>}
        {tablet && toolButton(t("notebook.discussRegion"),MessageSquarePlus,()=>{
          discussion.onStartThread({type:"canvasRegion",bounds:{x:area.left,y:area.top,w:area.width,h:area.height}});
          clear(); setFilter("all"); setMenu("comments");
        },false,!!discussion.pendingAnchor)}
        <Button tone="ghost" onClick={()=>void query()}><Sparkles size={16}/>{t("notebook.ask")}</Button>
        {toolButton(t("notebook.clear"),X,clear)}
      </div>}
    </>,canvas)}
    {canvas && drawing && (finger || tool==="eraser" || tool==="lasso") && createPortal(<div className="notebook-touch"/>,canvas)}
  </>;
}

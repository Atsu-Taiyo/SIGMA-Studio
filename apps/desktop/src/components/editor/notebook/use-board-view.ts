import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { flushSync } from "react-dom";
import type { OverlayShape, PageBackground } from "@/features/document";
import { getShapesVisualBounds } from "@/features/drawing";
import { MAX_ZOOM, MIN_ZOOM } from "../editor-shell/constants";
import { withGlass } from "../page-canvas/paper-glass";
import { getWhiteboardPanForZoom } from "../page-canvas/pointer-model";
import { getWhiteboardBackgroundStyle } from "../page-canvas/whiteboard-background";
import type { NotebookTool } from "./ink-preferences";
import { isCalledOff, isShiftFinger, TOGETHER_MS } from "./second-finger";
import { inMovingFrame } from "./use-ink-gestures";
import { landsOnSheet } from "./use-sheet-touch";
import { pullsFigure, tapWithText, type ChosenByTools } from "./use-text-boxes";
import { isOverPaper } from "./use-two-fingers";
import { passed, still, storedView, storeView, thrown, ZOOM_MS, type NotebookView, type Passed, type ScreenPoint } from "./views";

/** Zoom in percent. The pan is where the origin of the board lies in the visible part, in screen pixels. */
export interface BoardCamera { zoom: number; panX: number; panY: number }
export interface Board {
  camera(): BoardCamera;
  place(camera: BoardCamera): void;
  /** Something is selected, or a text box is being written in. */
  busy(): boolean;
  release(): void;
  write(point: { x: number; y: number }): void;
}

const clamp = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
const DRAG_PX = 6, PALM_MS = 500;
const FIT_MARGIN_PX = 48, LARGEST_FIT = 150;

function zoomedAt(camera: BoardCamera, zoom: number, at: ScreenPoint): BoardCamera {
  const pan = getWhiteboardPanForZoom({ ...camera, anchorX: at.x, anchorY: at.y, currentZoom: camera.zoom, nextZoom: zoom });
  return { zoom, panX: pan.x, panY: pan.y };
}

/**
 * One finger moves the board and two zoom it at the place between them, whatever lies under them. The picture follows the
 * fingers directly, and the editor learns the new place once, when they have left the glass.
 *
 * Its listeners have to be in place before those of the tools (`useInkGestures`), which keep the events
 * from everything behind them, and before those which keep two fingers from the tools (`useTwoFingers`).
 */
export function useBoardView({ board, canvas, docId, background, shapes, tool, finger, chosen, moved }: {
  board?: Board; canvas: HTMLElement | null; docId: string; background?: PageBackground; shapes(): OverlayShape[];
  tool: NotebookTool; finger: boolean; chosen: ChosenByTools; moved(): void;
}): NotebookView | undefined {
  const latest = useRef({ board, background, shapes, tool, finger, chosen, moved });
  useLayoutEffect(() => { latest.current = { board, background, shapes, tool, finger, chosen, moved }; });
  const active = !!board;
  const running = useRef(0);
  const stopped = useRef(false);
  /** The note whose board was put in its place last. */
  const opened = useRef<string>(undefined);

  const view = useMemo(() => {
    const viewport = canvas?.closest<HTMLElement>(".page-canvas");
    if (!active || !canvas || !viewport) return;
    /** Where it is drawn on its way. The editor only learns where it comes to rest. */
    let way: BoardCamera | undefined;
    const now = () => way ?? latest.current.board!.camera();
    const show = (transform: string) => { for (const { style } of withGlass(canvas)) style.transform = transform; };
    const paint = (camera: BoardCamera) => {
      way = camera;
      canvas.setAttribute("data-moving", "");
      show(`translate(${camera.panX}px, ${camera.panY}px) scale(${camera.zoom / 100})`);
      const paper = viewport.querySelector<HTMLElement>(".whiteboard-background");
      if (paper) Object.assign(paper.style, getWhiteboardBackgroundStyle({ background: latest.current.background, ...camera })
        ?? { backgroundImage: "none" });
    };
    const settle = (camera: BoardCamera) => {
      way = undefined;
      // Another note may have come to the screen while this one was on its way.
      if (opened.current === docId) flushSync(() => latest.current.board?.place(camera));
      show("");
      canvas.removeAttribute("data-moving");
      storeView(docId, { left: camera.panX, top: camera.panY, zoom: camera.zoom });
      // What floats beside a figure or a text follows, as on the pages (`useNotebookView`).
      viewport.closest(".editor-canvas")?.dispatchEvent(new Event("scroll"));
    };
    const stop = () => cancelAnimationFrame(running.current);
    const go = (to: BoardCamera) => {
      stop();
      const from = now();
      const began = performance.now();
      const step = () => {
        const part = still() ? 1 : Math.min(1, (performance.now() - began) / ZOOM_MS);
        if (part === 1) { settle(to); return; }
        const eased = 1 - (1 - part) ** 3;
        // The zoom grows by equal factors. The pan has to follow it, or the fixed point would swing.
        const zoom = from.zoom * (to.zoom / from.zoom) ** eased;
        const share = to.zoom === from.zoom ? eased : (zoom - from.zoom) / (to.zoom - from.zoom);
        paint({ zoom, panX: from.panX + (to.panX - from.panX) * share, panY: from.panY + (to.panY - from.panY) * share });
        running.current = requestAnimationFrame(step);
      };
      step();
    };
    const local = (at?: ScreenPoint) => {
      const rect = viewport.getBoundingClientRect();
      return at ? { x: at.x - rect.left, y: at.y - rect.top } : { x: rect.width / 2, y: rect.height / 2 };
    };
    const zoomTo = (zoom: number, at?: ScreenPoint) => go(zoomedAt(now(), clamp(zoom), local(at)));
    const everything = (): BoardCamera => {
      const all = latest.current.shapes();
      const box = getShapesVisualBounds(all, all);
      if (!box) return { zoom: 100, panX: 0, panY: 0 };
      const { width, height } = viewport.getBoundingClientRect();
      const zoom = clamp(Math.min(LARGEST_FIT, (width - FIT_MARGIN_PX * 2) / Math.max(1, box.w) * 100,
        (height - FIT_MARGIN_PX * 2) / Math.max(1, box.h) * 100));
      return { zoom, panX: width / 2 - (box.x + box.w / 2) * zoom / 100, panY: height / 2 - (box.y + box.h / 2) * zoom / 100 };
    };
    return {
      viewport, now, paint, settle, stop, everything, zoomTo, stopped: () => stopped.current,
      /** It stays where it is drawn. */
      rest: () => { if (way) settle(way); },
      fit: () => go(everything()),
      bring: ({ left, top, width, height }: DOMRect) => {
        const camera = now(), room = viewport.getBoundingClientRect();
        go({ ...camera, panX: camera.panX + room.left + room.width / 2 - left - width / 2, panY: camera.panY + room.top + room.height / 2 - top - height / 2 });
      },
      zoomIn: (at: ScreenPoint) => {
        const { zoom } = now();
        zoomTo(zoom < 95 ? 100 : zoom < 195 ? 200 : 100, at);
      },
    };
  }, [active, canvas, docId]);

  useLayoutEffect(() => {
    if (!view || opened.current === docId) return;
    opened.current = docId;
    const kept = storedView(docId);
    latest.current.board?.place(kept?.zoom ? { zoom: clamp(kept.zoom), panX: kept.left, panY: kept.top } : view.everything());
  }, [view, docId]);

  useEffect(() => {
    if (!view) return;
    const { viewport } = view;
    const fingers = new Map<number, ScreenPoint>();
    /** Fingers which landed on a bar while no other was on the board, and when. */
    const aside = new Map<number, ScreenPoint & { since: number }>();
    let basis: { camera: BoardCamera; center: ScreenPoint; spread: number } | undefined;
    let camera: BoardCamera | undefined, start: ScreenPoint = { x: 0, y: 0 };
    let trail: Passed[] = [];
    let several = 0, dragged = false, busy = false, penDown = false, penAt = -Infinity;
    /** One finger writes, or works on something which lies on the board. Only a second one moves the board. */
    let taken = false;
    /** What the first finger landed on. */
    let under: Element | undefined;

    const place = (e: PointerEvent): ScreenPoint => {
      const rect = viewport.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    /** The fingers now on the glass are the new starting point. Nothing jumps when one comes or goes. */
    const begin = () => {
      const all = Array.from(fingers.values());
      const center = { x: all.reduce((sum, p) => sum + p.x, 0) / all.length, y: all.reduce((sum, p) => sum + p.y, 0) / all.length };
      basis = all.length ? { camera: view.now(), center, spread: all.length > 1 ? Math.hypot(all[0].x - all[1].x, all[0].y - all[1].y) : 0 } : undefined;
      trail = [];
    };
    const finish = (leftAt: number) => {
      if (!camera) return;
      const last = camera;
      camera = undefined;
      // Fingers which leave after a zoom do not throw the board.
      const goesOn = performance.now() - several < 250 ? undefined : thrown(trail, leftAt);
      if (!goesOn) { view.settle(last); return; }
      const glide = () => {
        const { x, y, rests } = goesOn(), from = camera ?? last;
        camera = { ...from, panX: from.panX + x, panY: from.panY + y };
        if (rests) { const done = camera; camera = undefined; view.settle(done); return; }
        view.paint(camera);
        running.current = requestAnimationFrame(glide);
      };
      running.current = requestAnimationFrame(glide);
    };
    const release = () => {
      view.stop();
      if (!fingers.size) { camera = undefined; view.rest(); }
    };

    const down = (e: PointerEvent) => {
      const { tool, board, finger } = latest.current, touch = e.pointerType === "touch";
      const target = e.target instanceof Element ? e.target : undefined;
      if (!target || viewport.closest("[inert]")) return;
      const writing = tool === "text", framed = inMovingFrame(target) || landsOnSheet(e), control = !!target.closest("[data-notebook-control]:not(.notebook-grips)");
      const paper = viewport.contains(target) && !isOverPaper(target);
      // The page does not always hear how a finger has left the glass, but a primary one finds no other there.
      const first = !fingers.size || (touch && e.isPrimary);
      // A tool which lies on the board takes the press, and with the text tool the box which is written in and what the editor of the boxes
      // pulls do so. Anywhere else the board moves.
      const works = first && (control || (writing && (!!target.closest("button,input,textarea,[contenteditable=true]") || pullsFigure(target, touch && !finger))));
      if (!touch && (!paper || control || works)) return;
      if (!touch && !writing) { release(); return; }
      if (e.button !== 0 || (touch && (penDown || performance.now() - penAt < PALM_MS)) || isShiftFinger()) return;
      if (touch && e.isPrimary) aside.clear();
      if (first) fingers.clear();
      // A finger on a bar is for the bar, unless it is one of two: they do not land at once.
      if (first && !paper) { aside.set(e.pointerId, { ...place(e), since: e.timeStamp }); return; }
      if (first) stopped.current = !!camera;
      release();
      // The editor of the material hears nothing of it. The tools move what is chosen, and open a menu where a finger rests.
      if (writing && paper && !framed && !works) e.stopPropagation();
      if (first) {
        dragged = false;
        start = place(e);
        under = target;
        busy = !!board?.busy();
        taken = (finger && !writing) || framed || works;
        if (writing && !framed && !works && !busy) e.preventDefault();
        for (const [id, { x, y, since }] of aside) if (e.timeStamp - since < TOGETHER_MS) fingers.set(id, { x, y });
        aside.clear();
      }
      fingers.set(e.pointerId, place(e));
      if (fingers.size > 1) several = performance.now();
      begin();
    };
    const move = (e: PointerEvent) => {
      const beside = aside.get(e.pointerId);
      if (beside) Object.assign(beside, place(e));
      if (!fingers.has(e.pointerId) || !basis) return;
      const p = place(e);
      fingers.set(e.pointerId, p);
      const all = Array.from(fingers.values());
      if (all.length === 1 && !dragged && (taken || Math.hypot(p.x - start.x, p.y - start.y) < DRAG_PX)) return;
      if (!dragged) { dragged = true; if (all.length === 1) begin(); }
      const { camera: from, center, spread } = basis;
      const to = { x: all.reduce((sum, q) => sum + q.x, 0) / all.length, y: all.reduce((sum, q) => sum + q.y, 0) / all.length };
      const zoom = spread > 1 && all.length > 1
        ? clamp(from.zoom * Math.hypot(all[0].x - all[1].x, all[0].y - all[1].y) / spread) : from.zoom;
      const next = zoomedAt(from, zoom, center);
      camera = { zoom, panX: next.panX + to.x - center.x, panY: next.panY + to.y - center.y };
      if (all.length > 1) several = performance.now();
      trail = passed(trail, { ...to, time: e.timeStamp });
      view.paint(camera);
    };
    const up = (e: PointerEvent) => {
      if (e.pointerType === "pen") penAt = performance.now();
      // One which only the tools have to let go of is still there.
      if (isCalledOff(e)) return;
      aside.delete(e.pointerId);
      if (!fingers.delete(e.pointerId)) return;
      if (fingers.size) { several = performance.now(); begin(); return; }
      basis = undefined;
      if (dragged) { finish(e.timeStamp); latest.current.moved(); return; }
      const { board, tool, shapes, chosen } = latest.current;
      if (tool !== "text" || taken || e.type !== "pointerup" || !board || !under || performance.now() - several < 250) return;
      const at = board.camera();
      tapWithText({ target: under, point: { x: (start.x - at.panX) * 100 / at.zoom, y: (start.y - at.panY) * 100 / at.zoom }, shapes: shapes(),
        byFinger: e.pointerType === "touch", boxes: { ...board, busy: () => busy }, chosen });
    };
    const writing = (e: Event) => {
      penDown = (e as CustomEvent<boolean>).detail;
      penAt = performance.now();
      aside.clear();
      // A palm which has already begun to move the board lets go of it.
      if (penDown && fingers.size) { fingers.clear(); basis = undefined; release(); }
    };
    const events = [["pointerdown", down], ["pointermove", move], ["pointerup", up], ["pointercancel", up]] as const;
    for (const [type, handler] of events) window.addEventListener(type, handler, true);
    window.addEventListener("sigma-writing", writing);
    return () => {
      for (const [type, handler] of events) window.removeEventListener(type, handler, true);
      window.removeEventListener("sigma-writing", writing);
      fingers.clear();
      release();
    };
  }, [view]);
  // A mouse wheel moves the board through the editor itself.
  const { zoom, panX, panY } = board?.camera() ?? {};
  const soon = useRef<() => void>(undefined);
  useEffect(() => {
    if (!active || zoom === undefined) return;
    const remember = () => { soon.current = undefined; storeView(docId, { left: panX!, top: panY!, zoom }); };
    soon.current = remember;
    const timer = window.setTimeout(remember, 300);
    return () => window.clearTimeout(timer);
  }, [active, docId, zoom, panX, panY]);
  // Another tab comes to the front before that.
  useEffect(() => () => soon.current?.(), []);
  return view;
}

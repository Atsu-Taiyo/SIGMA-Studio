import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { flushSync } from "react-dom";
import type { OverlayShape, PageBackground } from "@/features/document";
import { getShapesVisualBounds } from "@/features/drawing";
import { MAX_ZOOM, MIN_ZOOM } from "../editor-shell/constants";
import { getWhiteboardPanForZoom } from "../page-canvas/pointer-model";
import { getWhiteboardBackgroundStyle } from "../page-canvas/whiteboard-background";
import type { NotebookTool } from "./ink-preferences";
import { isShiftFinger } from "./second-finger";
import { still, storedView, storeView, ZOOM_MS, type NotebookView, type ScreenPoint } from "./views";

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
/** The speed left after one millisecond, as in the scroll views of iPadOS. */
const FRICTION = .998;
const FIT_MARGIN_PX = 48, LARGEST_FIT = 150;

function zoomedAt(camera: BoardCamera, zoom: number, at: ScreenPoint): BoardCamera {
  const pan = getWhiteboardPanForZoom({ ...camera, anchorX: at.x, anchorY: at.y, currentZoom: camera.zoom, nextZoom: zoom });
  return { zoom, panX: pan.x, panY: pan.y };
}

/**
 * One finger moves the board and two zoom it at the place between them. The picture follows the
 * fingers directly, and the editor learns the new place once, when they have left the glass.
 *
 * Its listeners have to be in place before those of the tools (`useInkGestures`), which keep the events
 * from everything behind them.
 */
export function useBoardView({ board, canvas, docId, background, shapes, tool, finger, moved }: {
  board?: Board; canvas: HTMLElement | null; docId: string; background?: PageBackground; shapes(): OverlayShape[];
  tool: NotebookTool; finger: boolean; moved(): void;
}): NotebookView | undefined {
  const latest = useRef({ board, background, shapes, tool, finger, moved });
  useLayoutEffect(() => { latest.current = { board, background, shapes, tool, finger, moved }; });
  const active = !!board;
  const running = useRef(0);
  const stopped = useRef(false);

  const view = useMemo(() => {
    const viewport = canvas?.closest<HTMLElement>(".page-canvas");
    if (!active || !canvas || !viewport) return;
    const paint = (camera: BoardCamera) => {
      canvas.style.setProperty("transform", `translate(${camera.panX}px, ${camera.panY}px) scale(${camera.zoom / 100})`);
      const paper = viewport.querySelector<HTMLElement>(".whiteboard-background");
      if (paper) Object.assign(paper.style, getWhiteboardBackgroundStyle({ background: latest.current.background, ...camera })
        ?? { backgroundImage: "none" });
    };
    const settle = (camera: BoardCamera) => {
      flushSync(() => latest.current.board?.place(camera));
      canvas.style.removeProperty("transform");
      storeView(docId, { left: camera.panX, top: camera.panY, zoom: camera.zoom });
    };
    const stop = () => cancelAnimationFrame(running.current);
    const go = (to: BoardCamera) => {
      stop();
      const from = latest.current.board!.camera();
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
    const zoomTo = (zoom: number, at?: ScreenPoint) => go(zoomedAt(latest.current.board!.camera(), clamp(zoom), local(at)));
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
      viewport, paint, settle, stop, everything, zoomTo, stopped: () => stopped.current,
      fit: () => go(everything()),
      zoomIn: (at: ScreenPoint) => {
        const { zoom } = latest.current.board!.camera();
        zoomTo(zoom < 95 ? 100 : zoom < 195 ? 200 : 100, at);
      },
    };
  }, [active, canvas, docId]);

  const opened = useRef<string>(undefined);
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
    let basis: { camera: BoardCamera; center: ScreenPoint; spread: number } | undefined;
    let camera: BoardCamera | undefined, start: ScreenPoint = { x: 0, y: 0 };
    let trail: (ScreenPoint & { time: number })[] = [];
    let several = 0, dragged = false, busy = false, penDown = false, penAt = -Infinity;
    /** One finger writes or moves the selection. Only a second one moves the board. */
    let taken = false;

    const place = (e: PointerEvent): ScreenPoint => {
      const rect = viewport.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const now = () => camera ?? latest.current.board!.camera();
    /** The fingers now on the glass are the new starting point. Nothing jumps when one comes or goes. */
    const begin = () => {
      const all = Array.from(fingers.values());
      const center = { x: all.reduce((sum, p) => sum + p.x, 0) / all.length, y: all.reduce((sum, p) => sum + p.y, 0) / all.length };
      basis = all.length ? { camera: now(), center, spread: all.length > 1 ? Math.hypot(all[0].x - all[1].x, all[0].y - all[1].y) : 0 } : undefined;
      trail = [];
    };
    const finish = () => {
      if (!camera) return;
      const last = camera, first = trail[0], end = trail[trail.length - 1];
      camera = undefined;
      const time = end && first ? end.time - first.time : 0;
      const speed = { x: time ? (end.x - first.x) / time : 0, y: time ? (end.y - first.y) / time : 0 };
      // Fingers which leave after a zoom, or which rest before they leave, do not throw the board.
      if (still() || !end || performance.now() - end.time > 60 || performance.now() - several < 250 || Math.hypot(speed.x, speed.y) < .15) {
        view.settle(last);
        return;
      }
      let at = performance.now();
      const glide = () => {
        const time = performance.now() - at, before = (FRICTION ** time - 1) / Math.log(FRICTION);
        at += time;
        camera = { ...(camera ?? last), panX: (camera ?? last).panX + speed.x * before, panY: (camera ?? last).panY + speed.y * before };
        speed.x *= FRICTION ** time;
        speed.y *= FRICTION ** time;
        if (Math.hypot(speed.x, speed.y) < .02) { const done = camera; camera = undefined; view.settle(done); return; }
        view.paint(camera);
        running.current = requestAnimationFrame(glide);
      };
      running.current = requestAnimationFrame(glide);
    };
    const release = () => {
      view.stop();
      if (camera && !fingers.size) { const done = camera; camera = undefined; view.settle(done); }
    };

    const down = (e: PointerEvent) => {
      const { tool, board, finger } = latest.current;
      const target = e.target instanceof Element ? e.target : undefined;
      // A finger on a grip of what is chosen is one of two which zoom the board.
      if (!target || !viewport.contains(target) || viewport.closest("[inert]") || target.closest("[data-notebook-control]:not(.notebook-grips)")) return;
      const writing = tool === "text";
      // With the text tool the boxes take the touch. The free board between them moves, or takes a new box.
      if (writing && !fingers.size && target.closest("[data-overlay-shape-id],button,input,textarea,[contenteditable=true]")) return;
      if (writing && target.closest(".overlay-canvas-editor") && !target.closest(".overlay-canvas-bleed-surface")) return;
      if (e.pointerType !== "touch" && !writing) { release(); return; }
      if (e.button !== 0 || (e.pointerType === "touch" && (penDown || performance.now() - penAt < PALM_MS)) || isShiftFinger()) return;
      if (!fingers.size) stopped.current = !!camera;
      release();
      if (writing) e.stopImmediatePropagation();
      if (!fingers.size) {
        dragged = false;
        start = place(e);
        busy = !!board?.busy();
        taken = (finger && !writing) || !!target.closest(".notebook-selection");
        if (writing && !busy) e.preventDefault();
      }
      fingers.set(e.pointerId, place(e));
      if (fingers.size > 1) several = performance.now();
      begin();
    };
    const move = (e: PointerEvent) => {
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
      trail = [...trail.filter(q => e.timeStamp - q.time < 80), { ...to, time: e.timeStamp }];
      view.paint(camera);
    };
    const up = (e: PointerEvent) => {
      if (e.pointerType === "pen") penAt = performance.now();
      if (!fingers.delete(e.pointerId)) return;
      if (fingers.size) { several = performance.now(); begin(); return; }
      basis = undefined;
      if (dragged) { finish(); latest.current.moved(); return; }
      const { board, tool } = latest.current;
      if (tool !== "text" || e.type !== "pointerup" || !board || performance.now() - several < 250) return;
      if (busy) { board.release(); return; }
      const at = board.camera();
      board.write({ x: (start.x - at.panX) * 100 / at.zoom, y: (start.y - at.panY) * 100 / at.zoom });
    };
    const writing = (e: Event) => {
      penDown = (e as CustomEvent<boolean>).detail;
      penAt = performance.now();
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
  useEffect(() => {
    if (!active || zoom === undefined) return;
    const timer = window.setTimeout(() => storeView(docId, { left: panX!, top: panY!, zoom }), 300);
    return () => window.clearTimeout(timer);
  }, [active, docId, zoom, panX, panY]);
  return view;
}

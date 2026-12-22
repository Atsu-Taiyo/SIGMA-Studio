import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { hitsInk, inkPoint, strokeBounds, type InkPoint, type InkStroke } from "@/features/drawing";
import type { InkStyle } from "@/features/document";
import { eraseInk } from "@/lib/notebook-ink";
import { canvasSpace } from "./ink-geometry";
import type { EraserMode, NotebookTool } from "./ink-preferences";
import type { ScreenPoint } from "./views";
import { canStraighten, HOLD_MOVE_PX, HOLD_MS, straightLine } from "./straight-stroke";

/** A hand resting on the page after the pencil has left it does nothing for this long. */
const PALM_MS = 500;
const ERASER_RADIUS = 8;

export type StrokeRequest = { points: InkPoint[]; straight: boolean };
interface Gesture { id: number; type: string; mode: "move" | "draw"; heard: PointerEvent[]; points: InkPoint[]; straight: boolean; timer: number; erased?: Erased }
interface Erased { all: { stroke: InkStroke; box: ReturnType<typeof strokeBounds> }[]; rest: Map<string, InkStroke[]> }

/** WebKit sends the first points of a finger once more with its next event. Drawn again, they add a line back to the start. */
function unheard(heard: readonly PointerEvent[], events: PointerEvent[]) {
  for (let n = Math.min(heard.length, events.length); n > 0; n--) {
    const end = heard.slice(-n);
    if (end.every((e, i) => e.clientX === events[i].clientX && e.clientY === events[i].clientY)) return events.slice(n);
  }
  return events;
}

const path = (points: readonly { x: number; y: number }[]) => "M" + points.map(p => p.x + "," + p.y).join(" L");
const shapeElement = (canvas: HTMLElement, id: string) =>
  canvas.querySelector<HTMLElement>('[data-overlay-shape-id="' + CSS.escape(id) + '"]');

/**
 * The pencil (or a mouse) works with the tool. A finger moves the page, unless writing with a finger is on.
 * Strokes made in PencilKit arrive as events from the app; the other tools and fingers are handled here.
 */
export function useInkGestures(options: {
  canvas: HTMLElement | null;
  preview: RefObject<SVGPathElement | null>;
  leftovers: RefObject<SVGGElement | null>;
  tool: NotebookTool; brush?: InkStyle["brush"]; eraser: EraserMode; rectangle: boolean; finger: boolean;
  selection: readonly string[];
  /** Current strokes at the place where they are drawn. */
  strokes(): InkStroke[];
  begin(): void;
  write(request: StrokeRequest): void;
  erase(rest: ReadonlyMap<string, InkStroke[]>): void;
  lasso(points: InkPoint[]): void;
  moveSelection(dx: number, dy: number): void;
  tap(point: InkPoint, element: Element, screen: ScreenPoint & { time: number }, finger: boolean): void;
  fingerMoved(): void;
}) {
  const { canvas, tool } = options;
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  const penDown = useRef(false);

  useEffect(() => {
    if (!canvas || tool === "text") return;
    // A board goes on beyond the box which holds its figures.
    const surface = canvas.closest<HTMLElement>(".page-canvas") ?? canvas;
    let gesture: Gesture | undefined;
    let penAt = -Infinity, workedAt = -Infinity;
    const fingersDown = new Set<number>();
    let together = false, lastType = "";
    const position = (e: PointerEvent): InkPoint => ({ ...canvasSpace(canvas).point(e.clientX, e.clientY),
      pressure: e.pressure || .5, time: e.timeStamp });
    const draw = (d?: string) => {
      const line = latest.current.preview.current;
      if (d) line?.setAttribute("d", d); else line?.removeAttribute("d");
    };
    const onPage = (target: EventTarget | null): target is Element =>
      target instanceof Element && surface.contains(target) && !canvas.closest("[inert]") && !target.closest("[data-notebook-control]");
    const shift = (dx?: number, dy = 0) => {
      const region = canvas.querySelector<HTMLElement>(".notebook-selection");
      for (const el of [region, ...latest.current.selection.map(id => shapeElement(canvas, id))]) {
        if (dx === undefined) el?.style.removeProperty("translate"); else if (el) el.style.translate = dx + "px " + dy + "px";
      }
    };

    /** Show what the eraser has taken while it moves. The document changes once, when it is lifted. */
    const rub = (g: Gesture, points: InkPoint[]) => {
      const { eraser, leftovers, strokes } = latest.current;
      g.erased ??= { rest: new Map(), all: strokes().filter(s => eraser !== "highlight" || s.props.ink.brush === "highlighter")
        .map(stroke => ({ stroke, box: strokeBounds([stroke]) })) };
      const { all, rest } = g.erased;
      let changed = false;
      for (const p of points) for (const { stroke, box } of all) {
        if (p.x < box.left - ERASER_RADIUS || p.x > box.left + box.width + ERASER_RADIUS
          || p.y < box.top - ERASER_RADIUS || p.y > box.top + box.height + ERASER_RADIUS) continue;
        const before = rest.get(stroke.id) ?? [stroke];
        if (!before.some(s => hitsInk(s, p, ERASER_RADIUS))) continue;
        rest.set(stroke.id, before.flatMap(s => eraseInk(s, p, ERASER_RADIUS, eraser !== "partial")));
        const element = shapeElement(canvas, stroke.id);
        if (element) element.style.visibility = "hidden";
        changed = true;
      }
      if (changed) leftovers.current?.replaceChildren(...Array.from(rest.values()).flat().map(s => {
        const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
        for (const [name, value] of Object.entries({ d: path(s.props.points.map(p => inkPoint(s, p))), stroke: s.props.color,
          "stroke-width": s.props.ink.width, "stroke-opacity": s.props.strokeOpacity ?? 1, "stroke-linecap": "round",
          "stroke-linejoin": "round", fill: "none" })) line.setAttribute(name, String(value));
        return line;
      }));
      const p = points[points.length - 1];
      draw(`M${p.x - ERASER_RADIUS},${p.y} a${ERASER_RADIUS},${ERASER_RADIUS} 0 1,0 ${ERASER_RADIUS * 2},0 a${ERASER_RADIUS},${ERASER_RADIUS} 0 1,0 ${-ERASER_RADIUS * 2},0`);
    };
    const showErased = (erased: Erased) => {
      latest.current.leftovers.current?.replaceChildren();
      for (const id of erased.rest.keys()) shapeElement(canvas, id)?.style.removeProperty("visibility");
    };
    const cancel = () => {
      const g = gesture;
      if (!g) return;
      gesture = undefined;
      window.clearTimeout(g.timer);
      draw();
      if (g.mode === "move") shift();
      if (g.erased) showErased(g.erased);
    };
    const rest = (g: Gesture) => {
      window.clearTimeout(g.timer);
      const { brush } = latest.current;
      if (!brush) return;
      g.timer = window.setTimeout(() => {
        if (gesture !== g || !canStraighten(g.points, brush)) return;
        g.straight = true;
        draw(path(straightLine(g.points)));
      }, HOLD_MS);
    };

    const start = (e: PointerEvent) => {
      if (!onPage(e.target) || e.button !== 0) return;
      // The body under the paper is not being edited with this tool.
      e.stopImmediatePropagation();
      const { finger, selection, begin } = latest.current;
      const touch = e.pointerType === "touch";
      lastType = e.pointerType;
      if (touch) {
        fingersDown.add(e.pointerId);
        together = fingersDown.size > 1;
        // More fingers move or zoom the page or undo, and a palm beside the pencil is ignored.
        if (fingersDown.size > 1 || gesture) { if (gesture?.type === "touch") cancel(); return; }
        if (penDown.current || performance.now() - penAt < PALM_MS) return;
      } else { cancel(); penAt = performance.now(); }
      begin();
      const held = !!selection.length && !!e.target.closest(".notebook-selection");
      if (touch && !finger && !held) return;
      e.preventDefault();
      surface.setPointerCapture(e.pointerId);
      gesture = { id: e.pointerId, type: e.pointerType, mode: held ? "move" : "draw", heard: [e], points: [position(e)], straight: false, timer: 0 };
      if (tool === "eraser" && !held) rub(gesture, gesture.points); else if (!held) rest(gesture);
    };
    const move = (e: PointerEvent) => {
      const g = gesture;
      if (!g || e.pointerId !== g.id) return;
      e.preventDefault(); e.stopImmediatePropagation();
      const merged = e.getCoalescedEvents?.() ?? [];
      const events = unheard(g.heard, merged.length ? merged : [e]);
      g.heard.push(...events);
      const added: InkPoint[] = [];
      for (const p of events.map(position)) {
        const last = g.points[g.points.length - 1];
        if (Math.hypot(last.x - p.x, last.y - p.y) < .4) continue;
        g.points.push(p);
        added.push(p);
      }
      if (!added.length) return;
      const first = g.points[0], p = g.points[g.points.length - 1];
      if (g.mode === "move") { shift(p.x - first.x, p.y - first.y); return; }
      if (tool === "eraser") { rub(g, added); return; }
      if (g.straight) { draw(path(straightLine(g.points))); return; }
      const before = g.points[g.points.length - 1 - added.length];
      if (Math.hypot(before.x - p.x, before.y - p.y) > HOLD_MOVE_PX / 4) rest(g);
      draw(path(tool === "lasso" && latest.current.rectangle
        ? [first, { x: p.x, y: first.y }, p, { x: first.x, y: p.y }, first] : g.points));
    };
    const end = (e: PointerEvent) => {
      fingersDown.delete(e.pointerId);
      if (e.pointerType === "pen") penAt = performance.now();
      const g = gesture;
      if (e.type === "pointercancel" && e.pointerType === "touch" && !g && onPage(e.target)) latest.current.fingerMoved();
      if (!g || e.pointerId !== g.id) return;
      e.stopImmediatePropagation();
      workedAt = performance.now();
      if (e.type === "pointercancel") { cancel(); return; }
      gesture = undefined;
      window.clearTimeout(g.timer);
      draw();
      const first = g.points[0], p = g.points[g.points.length - 1];
      if (g.mode === "move") {
        shift();
        if (g.points.length > 1) latest.current.moveSelection(p.x - first.x, p.y - first.y);
      } else if (g.erased) {
        const { erased } = g;
        if (erased.rest.size) latest.current.erase(erased.rest);
        requestAnimationFrame(() => requestAnimationFrame(() => showErased(erased)));
      } else if (tool === "lasso") latest.current.lasso(g.points);
      else latest.current.write({ points: g.points, straight: g.straight });
    };
    // Mouse events follow a tap. They would select the body or a figure and bring up the keyboard.
    const quiet = (e: MouseEvent) => {
      if (!onPage(e.target)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      // Two fingers which zoom or undo end with a click as well.
      if (e.type === "click" && !together && performance.now() - workedAt > PALM_MS && !penDown.current && performance.now() - penAt > PALM_MS) {
        latest.current.tap(canvasSpace(canvas).point(e.clientX, e.clientY), e.target, { x: e.clientX, y: e.clientY, time: performance.now() }, lastType === "touch");
      }
    };
    const pointer = [["pointerdown", start], ["pointermove", move], ["pointerup", end], ["pointercancel", end]] as const;
    const mouse = ["mousedown", "mouseup", "click", "dblclick", "contextmenu"] as const;
    for (const [type, handler] of pointer) window.addEventListener(type, handler, true);
    for (const type of mouse) window.addEventListener(type, quiet, true);
    const writing = (e: Event) => {
      penDown.current = (e as CustomEvent<boolean>).detail;
      penAt = performance.now();
      if (penDown.current) { if (gesture?.type === "touch") cancel(); latest.current.begin(); }
    };
    window.addEventListener("sigma-writing", writing);
    return () => {
      cancel();
      for (const [type, handler] of pointer) window.removeEventListener(type, handler, true);
      for (const type of mouse) window.removeEventListener(type, quiet, true);
      window.removeEventListener("sigma-writing", writing);
    };
  }, [canvas, tool]);
}

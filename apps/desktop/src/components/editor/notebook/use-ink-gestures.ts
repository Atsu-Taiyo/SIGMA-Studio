import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { FINGER_SLACK_PX, FingerPull, hitsInk, readScratchOut, scratchOut, strokeBounds, type InkLine, type InkPoint } from "@/features/drawing";
import type { InkStyle } from "@/features/document";
import type { Area, Figure } from "./figures";
import { cutFigure, takeFigure, type FigureCut, type FigureRest } from "./cut-figure";
import type { LassoView } from "./LassoMark";
import type { RubbedFiguresView } from "./RubbedFigures";
import { createId } from "@/lib/id";
import { eraseInkLine } from "@/lib/notebook-ink";
import { canvasSpace, coversMarks } from "./ink-geometry";
import { erasableOf, type Erasable, type EraserMode, type NotebookTool } from "./ink-preferences";
import { Fading, LiveInk, Rubbed } from "./live-ink";
import type { ScreenPoint } from "./views";
import { recordStroke } from "./ink-record";
import { isCalledOff } from "./second-finger";
import { HOLD_MS, holdFor, recognizeShape, resizeShape, Stillness, STILL_MM, type HeldShape } from "./held-shape";
import { notebookHost } from "./host";

/** A hand resting on the page after the pencil has left it does nothing for this long. */
const PALM_MS = 500;
/** The eraser goes in steps, as long as they may be with no more than this left at its side between two of them, in points. */
const SCALLOP = .15;
const eraserStep = (radius: number) => 2 * Math.sqrt(2 * radius * SCALLOP - SCALLOP * SCALLOP);
/** What the eraser leaves of a line at the side of its circle can be a speck, which a wide brush would draw as a dot. */
const SLIVER = 2;
const sliver = (piece: InkLine) => {
  const points = piece.props.points;
  let length = 0;
  for (let i = 1; i < points.length && length < SLIVER; i++) length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  return length < SLIVER;
};
/** A pencil which stays within this many points of the screen has tapped. A finger rolls (`FINGER_SLACK_PX`). */
export const TAP_PX = 6;
/** How far a marker goes before the page is asked again whether a picture lies under it. */
const LOOK_PX = 12;
/** How often a stroke which may be a scribble asks what it would take away. */
const FADE_MS = 120;

export interface StrokeRequest {
  points: InkPoint[];
  /** The shape the stroke became while the pencil rested. The first `drawn` points are what the hand drew. */
  held?: { shape: HeldShape; drawn: number };
  /** It passes over a picture or a filled box. */
  over: boolean;
  pen: boolean;
}
interface Gesture extends StrokeRequest {
  id: number; type: string; mode: "move" | "draw"; heard: PointerEvent[]; felt: boolean; timer: number; live?: LiveInk; looked?: InkPoint; erased?: Erased;
  still: Stillness; fading?: Fading; fadedAt?: number;
  /** A finger which moves what is chosen. */
  pull?: FingerPull;
}
interface Erased {
  all: { stroke: InkLine; box: ReturnType<typeof strokeBounds> }[]; rest: Map<string, InkLine[]>; shown: Rubbed;
  /** The figures there are, and what is left of the ones the eraser has touched. */
  figures: FigureCut[]; cuts: Map<FigureCut, FigureRest>; rubbed: RubbedFiguresView | null;
}

/**
 * A note which is read again gets new paper on the desktop, and a new screen in the app. A stroke which is being drawn
 * then, and what the pencil does until the next one is there, go on in that one when it shows the same note.
 */
type Carried = { note: string; tool: NotebookTool; gesture?: Gesture; later: PointerEvent[]; stop(): void };
let carried: Carried | undefined;
const CARRY_MS = 1000;
function carry(note: string, tool: NotebookTool, gesture: Gesture | undefined, later: PointerEvent[] = []) {
  carried?.stop();
  const types = ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const;
  let timer = 0;
  const stop = () => {
    window.clearTimeout(timer);
    for (const type of types) window.removeEventListener(type, keep, true);
    if (carried === mine) carried = undefined;
  };
  const keep = (e: PointerEvent) => {
    if (e.pointerType !== "pen") return;
    later.push(e);
    window.clearTimeout(timer);
    timer = window.setTimeout(stop, CARRY_MS);
  };
  const mine: Carried = { note, tool, gesture, later, stop };
  for (const type of types) window.addEventListener(type, keep, true);
  timer = window.setTimeout(stop, CARRY_MS);
  carried = mine;
}

/** The pencil landed while the body was edited (`useFingerText`). `tool`, which comes back with this, draws from here on. */
export function carryPen(note: string, tool: NotebookTool, down: PointerEvent) {
  carry(note, tool, undefined);
  carried?.later.push(down);
}

/** WebKit sends the first points of a finger once more with its next event. Drawn again, they add a line back to the start. */
function unheard(heard: readonly PointerEvent[], events: PointerEvent[]) {
  for (let n = Math.min(heard.length, events.length); n > 0; n--) {
    const end = heard.slice(-n);
    if (end.every((e, i) => e.clientX === events[i].clientX && e.clientY === events[i].clientY)) return events.slice(n);
  }
  return events;
}

export const shapeElement = (canvas: HTMLElement, id: string) =>
  canvas.querySelector<HTMLElement>('[data-overlay-shape-id="' + CSS.escape(id) + '"]');
/** Where the pencil works. A board goes on beyond the box which holds its figures. */
export const surfaceOf = (canvas: HTMLElement) => canvas.closest<HTMLElement>(".page-canvas") ?? canvas;
/** The frame of what is chosen, where it moves with the hand. One which stays (`data-still`) is paper to every tool. */
export const inMovingFrame = (target: Element) => !!target.closest(".notebook-selection:not([data-still])");
/** On the paper itself: not on what is laid over it, and not while a dialog is open. */
export const isPaper = (canvas: HTMLElement, target: EventTarget | null): target is Element =>
  target instanceof Element && surfaceOf(canvas).contains(target) && !canvas.closest("[inert]") && !target.closest("[data-notebook-control]");
/** Where something lands on the paper: in the frame of what is chosen, on one of its grips, or beside it. */
export function landsOn(canvas: HTMLElement, { target, pointerType, clientX: x, clientY: y }: PointerEvent): "paper" | "frame" | "grip" | undefined {
  const grips = target instanceof Element && !canvas.closest("[inert]") ? target.closest(".notebook-grips") : undefined;
  if (!grips) return !isPaper(canvas, target) ? undefined : target.closest(".notebook-selection") ? "frame" : "paper";
  // A finger has a room around each of them. The tip of the pencil and a mouse take hold of the handle which is seen,
  // and go on beside it as if there were no room.
  const here = document.elementsFromPoint(x, y), own = here.filter((el): el is HTMLElement => grips.contains(el) && el !== grips);
  if (own.some(el => pointerType === "touch" ? el.matches("[data-room], [data-grip]:not([data-fine])") : el.matches("[data-grip]") && onHandle(el, x, y))) return "grip";
  return here.includes(grips.parentElement!) ? "frame" : "paper";
}
/** Whether the tip is on a handle. All but those along the sides are round, which WebKit looks up only to the next point of the screen. */
function onHandle(handle: HTMLElement, x: number, y: number) {
  const { left, top, width, height } = handle.getBoundingClientRect();
  return handle.dataset.kind === "side" || Math.hypot(x - left - width / 2, y - top - height / 2) <= handle.offsetWidth / 2;
}
/** The eraser at a place on the paper, as large as it is. Its edge and its pattern are as fine on the screen at every zoom. */
export function placeRing(ring: HTMLElement | null, { x, y }: { x: number; y: number }, radius: number, scale: number) {
  if (!ring) return;
  ring.hidden = false;
  ring.style.width = ring.style.height = radius * 2 * scale + "px";
  ring.style.transform = `translate(${x - radius}px, ${y - radius}px) scale(${1 / scale})`;
}

/** How the pencil is held. An iPad before iOS 18.2 only knows the tilt to the side and to the back. */
function hold({ altitudeAngle, azimuthAngle, tiltX, tiltY, pointerType }: PointerEvent) {
  if (pointerType !== "pen") return {};
  if (altitudeAngle !== undefined && azimuthAngle !== undefined) return { altitude: altitudeAngle, azimuth: azimuthAngle };
  if (!tiltX && !tiltY) return {};
  const x = Math.tan(tiltX * Math.PI / 180), y = Math.tan(tiltY * Math.PI / 180);
  return { altitude: Math.atan(1 / Math.hypot(x, y)), azimuth: Math.atan2(y, x) };
}

/**
 * The pencil (or a mouse) works with the tool. A finger moves the page, unless writing with a finger is on.
 * The app only says when the pencil is on the glass, so that a palm beside it does nothing.
 *
 * With the text tool the paper is left to the text (`useTextBoxes`), and only what is chosen is moved from here.
 */
export function useInkGestures(options: {
  canvas: HTMLElement | null;
  /** What the lasso goes around, and the size of the eraser at the tip. */
  loop: RefObject<LassoView | null>; ring: RefObject<HTMLElement | null>;
  /** Shows what the eraser has left of figures. */
  rubbed: RefObject<RubbedFiguresView | null>;
  tool: NotebookTool; brush?: InkStyle["brush"]; eraser: EraserMode; rectangle: boolean; finger: boolean;
  /** The radius of the eraser on the paper, and what it takes. */
  eraserSize: number; erases: Record<Erasable, boolean>;
  /** Scribbling over handwriting takes it away. */
  scratchOut: boolean;
  shapeDelay: number;
  /** Keep what became of each stroke (`ink-record.ts`). */
  record?: boolean;
  /** What moves when the selection is dragged. */
  selection: readonly string[];
  /** A finger chose it while the pencil writes or erases: the pencil goes on with that, also inside the frame. */
  loose: boolean;
  /** The note on the screen (its `docId`). A stroke goes on on the next paper, or in the next screen, of the same note. */
  note?: string;
  /** Current strokes at the place where they are drawn. */
  strokes(): InkLine[];
  /** Figures the eraser takes, where they are drawn. */
  figures(): Figure[];
  begin(finger: boolean): void;
  /** The stroke these points become. It is asked for on each move as well as at the end. */
  stroke(request: StrokeRequest): InkLine | undefined;
  /** Returns the ID the stroke will have on the page. `live` is its picture, which is then looked after there. */
  write(request: StrokeRequest, live?: LiveInk): string | undefined;
  straightened(): void;
  /** What is left of strokes and of figures. Tells whether the material has taken it. */
  erase(rest: ReadonlyMap<string, InkLine[]>, figures: readonly FigureRest[]): boolean;
  /** The line of a figure while it is drawn, when it is finished, and nothing when it was called off. */
  sketch(points: InkPoint[], state: "drawn" | "lifted" | "off", tapped: boolean): void;
  /** The red pointer: where it has gone on since the last time. Lifted, or called off, it goes nowhere. */
  point?(on: readonly InkPoint[], state: "drawn" | "lifted" | "off"): void;
  lasso(points: InkPoint[], tapped: boolean): void;
  moveSelection(dx: number, dy: number): void;
  /** Where the selection goes when it is dragged this far. It may come to lie on something. Without a way the drag is over. */
  slide(by?: { x: number; y: number }): { x: number; y: number } | undefined;
  /** The pencil or a finger went down on what is chosen and up again without moving it. */
  tapChosen(point: InkPoint, element: Element, screen: ScreenPoint, finger: boolean): void;
  /** A finger tapped the paper. */
  tap(point: InkPoint, element: Element, screen: ScreenPoint & { time: number }): void;
  fingerMoved(): void;
  /** The photo at a place on the page, which a finger resting there chooses. */
  photoAt?(point: InkPoint): string | undefined;
  /** A finger rested on a photo: it is chosen. The pencil never takes a photo but with the lasso. */
  heldPhoto?(id: string): void;
  /** Where on the screen the pencil works, as long as it is on the paper; nothing when it has left. */
  works?(at?: ScreenPoint): void;
}) {
  const { canvas, tool } = options;
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  const penDown = useRef(false);

  useEffect(() => {
    if (!canvas) return;
    const surface = surfaceOf(canvas), typing = tool === "text", shown = latest.current.note;
    let gesture: Gesture | undefined;
    /** What was heard after this paper was gone. */
    const later: PointerEvent[] = [];
    let penAt = -Infinity, workedAt = -Infinity;
    const fingersDown = new Set<number>();
    let together = false;
    /** A finger which rests on a photo, until it has rested long enough to choose it. */
    let resting: { id: number; x: number; y: number; timer: number } | undefined;
    /** The click which ends a hold does not take away what it chose. */
    let chose = false;
    const unrest = () => { if (resting) window.clearTimeout(resting.timer); resting = undefined; };
    const position = (e: PointerEvent): InkPoint => ({ ...canvasSpace(canvas).point(e.clientX, e.clientY),
      pressure: e.pressure || undefined, time: e.timeStamp, ...hold(e) });
    /** The pencil measures its pressure a moment after it has landed. Until then it is the first one which is felt. */
    const feel = (g: Gesture, added: readonly InkPoint[]) => {
      const first = g.felt ? undefined : added.find(p => p.pressure);
      if (first) { g.felt = true; for (const p of g.points) p.pressure ??= first.pressure; }
      if (g.felt) for (const p of added) p.pressure ??= 0;
    };
    const clean = () => {
      latest.current.loop.current?.show();
      if (latest.current.ring.current) latest.current.ring.current.hidden = true;
      latest.current.works?.();
    };
    const onPage = (target: EventTarget | null): target is Element => isPaper(canvas, target);
    const tapped = ({ type, points: [first, ...others] }: Gesture) => {
      const reach = (type === "touch" ? FINGER_SLACK_PX : TAP_PX) / canvasSpace(canvas).scale;
      return others.every(p => Math.hypot(p.x - first.x, p.y - first.y) < reach);
    };
    /**
     * How far the selection goes. A hand which has not moved yet pulls it nowhere. Nothing: a finger could still tap, or be the
     * first of two. `time` is left out when it leaves.
     */
    const way = (g: Gesture, e: PointerEvent, time?: number) => {
      const [first] = g.points, p = g.points[g.points.length - 1], part = g.pull?.part({ x: e.clientX, y: e.clientY }, time) ?? 1;
      if (!part) return;
      const by = { x: (p.x - first.x) * part, y: (p.y - first.y) * part };
      return tapped(g) ? by : latest.current.slide(by) ?? by;
    };
    const shift = (dx?: number, dy = 0) => {
      canvas.toggleAttribute("data-notebook-moving", dx !== undefined);
      const frame = canvas.querySelectorAll<HTMLElement>(".notebook-selection, .notebook-chrome");
      for (const el of [...frame, ...latest.current.selection.map(id => shapeElement(canvas, id))]) {
        if (dx === undefined) el?.style.removeProperty("translate"); else if (el) el.style.translate = dx + "px " + dy + "px";
      }
    };

    /** Show what the eraser has taken while it moves. The document changes once, when it is lifted. */
    const rub = (g: Gesture, added: InkPoint[]) => {
      const { eraser, eraserSize: radius, erases, strokes, figures } = latest.current, { scale } = canvasSpace(canvas);
      // Strokes and figures go whole or in part as chosen. Only the kinds chosen go.
      g.erased ??= { rest: new Map(), shown: new Rubbed(canvas), cuts: new Map(), rubbed: latest.current.rubbed.current,
        figures: erases.shape ? figures().flatMap(figure => (eraser === "partial" ? cutFigure(figure) : takeFigure(figure)) ?? []) : [],
        all: strokes().filter(s => erases[erasableOf(s.props.ink.brush)]).map(stroke => ({ stroke, box: strokeBounds([stroke]) })) };
      const { all, rest, shown, cuts } = g.erased;
      const near = (p: InkPoint, box: Area) => p.x >= box.left - radius && p.x <= box.left + box.width + radius && p.y >= box.top - radius && p.y <= box.top + box.height + radius;
      // A fast hand reports places which lie further apart than the eraser is wide.
      let last = g.points[g.points.length - added.length - 1] ?? added[0];
      const points = added.flatMap(p => {
        const steps = Math.max(1, Math.ceil(Math.hypot(p.x - last.x, p.y - last.y) / eraserStep(radius))), from = last;
        last = p;
        return Array.from({ length: steps }, (_, i) => ({ x: from.x + (p.x - from.x) * (i + 1) / steps, y: from.y + (p.y - from.y) * (i + 1) / steps }));
      });
      const changed = new Set<InkLine>();
      for (const p of points) for (const { stroke, box } of all) {
        if (!near(p, box)) continue;
        const before = rest.get(stroke.id) ?? [stroke];
        if (!before.some(s => hitsInk(s, p, radius))) continue;
        rest.set(stroke.id, before.flatMap(s => eraseInkLine(s, p, radius, eraser !== "partial")).filter(piece => !sliver(piece)));
        changed.add(stroke);
      }
      for (const stroke of changed) shown.show(stroke, rest.get(stroke.id)!);
      const touched = g.erased.figures.filter(figure => figure.rub(points, radius));
      for (const figure of touched) cuts.set(figure, figure.rest());
      if (touched.length) g.erased.rubbed?.show(cuts.values());
      placeRing(latest.current.ring.current, last, radius, scale);
    };
    /** The stroke so far, the way it is going to stay. */
    const trace = (g: Gesture) => {
      const at = g.points[g.points.length - 1];
      if (latest.current.brush === "highlighter" && !g.over && (!g.looked || Math.hypot(at.x - g.looked.x, at.y - g.looked.y) > LOOK_PX)) {
        g.over = coversMarks(canvas, [at]);
        g.looked = at;
      }
      const stroke = latest.current.stroke(g);
      if (stroke) (g.live ??= new LiveInk(canvas)).show(stroke);
    };
    const cancel = () => {
      const g = gesture;
      if (!g) return;
      gesture = undefined;
      window.clearTimeout(g.timer);
      clean();
      if (g.mode === "move") { shift(); latest.current.slide(); }
      g.live?.remove();
      g.fading?.clear();
      g.erased?.shown.restore();
      g.erased?.rubbed?.restore();
      // What was moved was not being drawn. To give up a drawing lets go of what is chosen.
      if (tool === "shape" && g.mode === "draw") latest.current.sketch(g.points, "off", tapped(g));
      if (tool === "pointer" && g.mode === "draw") latest.current.point?.([], "off");
    };
    /** What is left under a scribble. A marker and a tape go back and forth to cover, and a shape is meant to stay. */
    const scratched = (g: Gesture) => {
      const { brush, strokes } = latest.current;
      if (!latest.current.scratchOut || g.held || !brush || brush === "highlighter" || brush === "tape") return;
      const options = { scale: canvasSpace(canvas).scale, brush };
      // Most strokes are no scribble by their form alone. Only a scribble asks for the strokes under it,
      // which takes the strokes just written into the material.
      if (readScratchOut(g.points, [], options).no !== "blank") return;
      return scratchOut(g.points, strokes(), () => createId("stroke"), options);
    };
    /** A stroke which rests becomes the shape it was meant to be. Shapes other than a line wait longer, and a scribble stays one. */
    const rest = (g: Gesture, at = performance.now()) => {
      window.clearTimeout(g.timer);
      // The time of a pointer event and of the page are the same clock. Anything else counts from now.
      const since = Math.abs(performance.now() - at) < 1000 ? at : performance.now();
      const { brush, shapeDelay } = latest.current;
      if (!brush || !shapeDelay) return;
      const look = () => {
        const shape = gesture === g ? recognizeShape(g.points, brush, canvasSpace(canvas).scale) : undefined;
        if (!shape || scratched(g)) return;
        const left = holdFor(shape) * shapeDelay - (performance.now() - since);
        if (left > 1) { g.timer = window.setTimeout(look, left); return; }
        g.held = { shape, drawn: g.points.length };
        trace(g);
        latest.current.straightened();
      };
      g.timer = window.setTimeout(look, Math.max(0, HOLD_MS * shapeDelay - (performance.now() - since)));
    };

    const remember = (g: Gesture, brush: InkStyle["brush"], erased?: ReadonlyMap<string, InkLine[]>) => {
      const held = g.held, first = g.points[0]?.time;
      const heldAt = held && first !== undefined ? (g.points[held.drawn - 1]?.time ?? first) - first : undefined;
      recordStroke({ points: g.points, brush, scale: canvasSpace(canvas).scale, held: held?.shape, heldAt }, latest.current.strokes, erased);
    };
    const start = (e: PointerEvent) => {
      const place = landsOn(canvas, e), touch = e.pointerType === "touch";
      // No other finger is on the glass. The page does not always hear how one has left it.
      if (touch && e.isPrimary) fingersDown.clear();
      if (!place || e.button !== 0) return;
      if (place === "grip") {
        // The frame hears it, but not the second one of two fingers which zoom the page.
        if (touch) fingersDown.add(e.pointerId);
        if (touch && fingersDown.size > 1) { e.stopPropagation(); if (gesture?.type === "touch") cancel(); }
        return;
      }
      const { finger, selection, loose, begin } = latest.current;
      if (typing && (place === "paper" || !selection.length)) {
        // The click which comes now goes to the text. A second finger beside what is moved zooms the page.
        workedAt = -Infinity;
        if (touch) fingersDown.add(e.pointerId);
        if (fingersDown.size > 1 && gesture?.type === "touch") cancel();
        return;
      }
      // The body under the paper is not being edited with this tool.
      e.stopImmediatePropagation();
      if (touch) {
        fingersDown.add(e.pointerId);
        together = fingersDown.size > 1;
        unrest(); chose = false;
        // More fingers move or zoom the page or undo, and a palm beside the pencil is ignored.
        if (fingersDown.size > 1 || gesture) { if (gesture?.type === "touch") cancel(); return; }
        if (penDown.current || performance.now() - penAt < PALM_MS) return;
        // The click which comes now is of this finger, and no more the end of what it moved before.
        workedAt = -Infinity;
      } else { cancel(); penAt = performance.now(); }
      begin(touch);
      const held = !!selection.length && place === "frame" && (touch || !loose);
      if (touch && !finger && !held) {
        const photo = latest.current.heldPhoto && latest.current.photoAt?.(position(e));
        if (photo) resting = { id: e.pointerId, x: e.clientX, y: e.clientY, timer: window.setTimeout(() => {
          resting = undefined;
          if (fingersDown.size === 1 && !penDown.current) { chose = true; latest.current.heldPhoto?.(photo); }
        }, HOLD_MS) };
        return;
      }
      e.preventDefault();
      // A pencil carried over from the screen before may have left the glass already.
      try { surface.setPointerCapture(e.pointerId); } catch { /* nothing to capture */ }
      gesture = { id: e.pointerId, type: e.pointerType, mode: held ? "move" : "draw", heard: [e], points: [position(e)],
        felt: !!e.pressure, over: false, pen: e.pointerType === "pen", timer: 0, still: new Stillness(STILL_MM, canvasSpace(canvas).scale),
        pull: held && touch ? new FingerPull({ x: e.clientX, y: e.clientY }, e.timeStamp) : undefined };
      gesture.still.add(gesture.points);
      latest.current.works?.({ x: e.clientX, y: e.clientY });
      if (held) return;
      if (tool === "eraser") rub(gesture, gesture.points); else if (tool === "pointer") latest.current.point?.(gesture.points, "drawn"); else rest(gesture);
    };
    const move = (e: PointerEvent) => {
      // A finger which moves the page does not choose the photo under it.
      if (resting?.id === e.pointerId && Math.hypot(e.clientX - resting.x, e.clientY - resting.y) > TAP_PX) unrest();
      const g = gesture;
      if (!g || e.pointerId !== g.id) return;
      e.preventDefault(); e.stopImmediatePropagation();
      latest.current.works?.({ x: e.clientX, y: e.clientY });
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
      feel(g, added);
      const p = g.points[g.points.length - 1];
      if (g.mode === "move") { const by = way(g, e, e.timeStamp); if (by) shift(by.x, by.y); return; }
      if (tool === "eraser") { rub(g, added); return; }
      if (tool === "pointer") { latest.current.point?.(added, "drawn"); return; }
      if (tool === "shape") { latest.current.sketch(g.points, "drawn", tapped(g)); return; }
      // Moving on changes the size of the shape, or where a line ends.
      if (g.held) { g.held.shape = resizeShape(g.held.shape, p); trace(g); return; }
      // A trembling, creeping hand still rests. Only leaving the place where it rests starts the time anew.
      if (g.still.add(added)) rest(g, g.still.since);
      // What a scribble would take away turns faint before the pencil is lifted.
      if (tool !== "lasso" && performance.now() - (g.fadedAt ?? 0) > FADE_MS) {
        g.fadedAt = performance.now();
        const left = scratched(g);
        (g.fading ??= new Fading(canvas)).show(left ? [...left].filter(([, rest]) => !rest.length).map(([id]) => id) : []);
      }
      if (tool === "lasso") latest.current.loop.current?.show(g.points, latest.current.rectangle);
      else trace(g);
    };
    const end = (e: PointerEvent) => {
      fingersDown.delete(e.pointerId);
      if (resting?.id === e.pointerId) unrest();
      if (e.pointerType === "pen") penAt = performance.now();
      const g = gesture;
      if (e.type === "pointercancel" && e.pointerType === "touch" && !g && onPage(e.target) && !isCalledOff(e)) latest.current.fingerMoved();
      if (!g || e.pointerId !== g.id) return;
      e.stopImmediatePropagation();
      workedAt = performance.now();
      if (e.type === "pointercancel") { cancel(); return; }
      gesture = undefined;
      window.clearTimeout(g.timer);
      clean();
      if (g.mode === "move") {
        const by = way(g, e);
        shift(); latest.current.slide();
        if (!by || tapped(g)) latest.current.tapChosen(g.points[0], e.target as Element, { x: e.clientX, y: e.clientY }, g.type === "touch");
        else latest.current.moveSelection(by.x, by.y);
      } else if (g.erased) {
        const { rest, cuts, shown, rubbed } = g.erased;
        if (!rest.size && !cuts.size) return;
        // The page draws what is left anew, which takes away what was shown in its place.
        if (latest.current.erase(rest, Array.from(cuts.values()))) rubbed?.handOver(); else { shown.restore(); rubbed?.restore(); }
      } else if (tool === "lasso") latest.current.lasso(g.points, tapped(g));
      else if (tool === "shape") latest.current.sketch(g.points, "lifted", tapped(g));
      else if (tool === "pointer") latest.current.point?.([], "lifted");
      else {
        g.fading?.clear();
        const left = scratched(g);
        const { record, brush } = latest.current;
        if (record && brush) remember(g, brush, left);
        if (left) { latest.current.erase(left, []); g.live?.remove(); return; }
        // The stroke stays on the page as it is, until the page draws it from the material.
        if (!latest.current.write(g, g.live)) g.live?.remove();
      }
    };
    /** A key or a screen reader presses a button on the paper. A pointer, which is what the tools are for, makes a click that counts. */
    const pressedByKey = (e: MouseEvent) => e.type === "click" && e.isTrusted && e.detail === 0 && !!(e.target as Element).closest("button");
    // Mouse events follow a tap. They would select the body or a figure and bring up the keyboard.
    const quiet = (e: MouseEvent) => {
      if (!onPage(e.target) || pressedByKey(e)) return;
      if (typing && !inMovingFrame(e.target) && performance.now() - workedAt > PALM_MS) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (typing) return;
      // Two fingers which zoom or undo end with a click as well.
      if (e.type === "click" && chose) { chose = false; return; }
      if (e.type === "click" && !gesture && !together && performance.now() - workedAt > PALM_MS && !penDown.current && performance.now() - penAt > PALM_MS) {
        latest.current.tap(canvasSpace(canvas).point(e.clientX, e.clientY), e.target, { x: e.clientX, y: e.clientY, time: performance.now() });
      }
    };
    const handlers = { pointerdown: start, pointermove: move, pointerup: end, pointercancel: end };
    const hear = (e: PointerEvent) => {
      // This paper is gone already. Nothing can be measured on it.
      if (canvas.isConnected) handlers[e.type as keyof typeof handlers](e); else later.push(e);
    };
    const pointer = ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const;
    const mouse = ["mousedown", "mouseup", "click", "dblclick", "contextmenu"] as const;
    for (const type of pointer) window.addEventListener(type, hear, true);
    for (const type of mouse) window.addEventListener(type, quiet, true);
    const writing = (e: Event) => {
      penDown.current = (e as CustomEvent<boolean>).detail;
      penAt = performance.now();
      // It may land on a button as well. Only a pencil on the page closes what is open.
      if (penDown.current && gesture?.type === "touch") cancel();
    };
    window.addEventListener("sigma-writing", writing);
    const before = typing ? undefined : carried;
    if (before) {
      before.stop();
      if (before.note === latest.current.note && before.tool === tool) {
        gesture = before.gesture;
        if (gesture && tool !== "shape") { trace(gesture); if (!gesture.held) rest(gesture); }
        before.later.forEach(hear);
      }
    }
    return () => {
      unrest();
      const g = gesture, { canvas: next, tool: hand, note } = latest.current;
      // This screen goes on with new paper, whatever draws. In the app the next screen of the note does, with the pencil.
      const renewed = !!next && next !== canvas, goesOn = renewed ? hand === tool && note === shown : notebookHost();
      if (!typing && note && goesOn && (!g || ((renewed || g.pen) && g.mode === "draw" && tool !== "eraser" && tool !== "lasso"))) {
        gesture = undefined;
        if (g) { window.clearTimeout(g.timer); g.live?.remove(); g.live = undefined; g.fading?.clear(); g.fading = undefined; }
        clean();
        carry(note, tool, g, renewed ? later : later.filter(e => e.pointerType === "pen"));
      } else cancel();
      for (const type of pointer) window.removeEventListener(type, hear, true);
      for (const type of mouse) window.removeEventListener(type, quiet, true);
      window.removeEventListener("sigma-writing", writing);
    };
  }, [canvas, tool]);
}

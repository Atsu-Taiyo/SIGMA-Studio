import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { FingerPull } from "@/features/drawing";
import type { SheetView } from "./ColorSheet";
import { canvasSpace, seenPaper } from "./ink-geometry";
import { paperPressed } from "./page-panel";
import { besidePencil } from "./pencil-down";
import { isCalledOff, isShiftFinger, TOGETHER_MS } from "./second-finger";
import { dragSheet, edgeAt, leaveSheet, noteSheet, placeSheet, type SheetEdge, type SheetPaper, type SheetRect } from "./sheet-preferences";
import { surfaceOf } from "./use-ink-gestures";
import type { ScreenPoint } from "./views";

/** Held this long without moving, the sheet is lifted until it is let go. */
export const LIFT_MS = 280;
/** A hand which goes this far does not hold still. A mouse pulls the sheet from there on, and a finger a little later (`FingerPull`). */
const PULL_PX = 6;
/** How far a side of the sheet reaches out of it and into it: 44 across for a finger. A mouse takes hold of the side itself. */
const REACH_PX = { finger: 22, mouse: 8 };
const CURSORS: Record<SheetEdge, string> = { move: "grab", n: "ns-resize", s: "ns-resize", w: "ew-resize", e: "ew-resize",
  nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize" };

const TOUCH = "[data-sheet-touch]";
/** It lands on the part of the colored sheet which lies on the paper. The pencil goes through that. */
export const landsOnSheet = ({ target, pointerType }: PointerEvent) => pointerType !== "pen" && target instanceof Element && !!target.closest(TOUCH);

/** The paper as the sheet needs it. */
function paperOf(canvas: HTMLElement): SheetPaper {
  const { scale } = canvasSpace(canvas);
  return surfaceOf(canvas) === canvas ? { scale, edges: { width: canvas.offsetWidth, height: canvas.offsetHeight } } : { scale };
}
/** What is seen of the paper below `top`, and the paper: where a sheet can come out. */
export function sheetSight(canvas: HTMLElement, top: number): [sight: SheetRect, paper: SheetPaper] {
  const seen = seenPaper(surfaceOf(canvas), top), { point } = canvasSpace(canvas);
  const from = point(seen.left, seen.top), to = point(seen.right, seen.bottom);
  return [{ x: from.x, y: from.y, width: to.x - from.x, height: to.y - from.y }, paperOf(canvas)];
}

interface Hold {
  id: number; edge: SheetEdge; paper: SheetPaper; from: SheetRect; at?: SheetRect; start: ScreenPoint; point: ScreenPoint; finger?: FingerPull;
  since: number; timer: number; lifted?: boolean;
}

/**
 * A finger or a mouse on the part of the colored sheet which lies on the paper: pulled along, it moves the sheet, or the
 * sides it has hold of, and held still it lifts the sheet to look under it. It does nothing else there, whatever tool is in
 * hand, and also where a finger writes: a finger on the sheet is for the sheet. The pencil goes through it to the paper.
 * Two fingers move and zoom the page as everywhere (`useTwoFingers`).
 *
 * It has to be called before the hooks of the other tools, which hear nothing of what it takes, and it listens all the
 * while: else it would come after them once the sheet is out.
 */
export function useSheetTouch({ canvas, note, view, pressed }: {
  canvas: HTMLElement | null;
  /** The note on the paper (its `docId`). */
  note: string; view: RefObject<SheetView | null>;
  /** Something was pressed on the paper: what is open there closes. */
  pressed(): void;
}) {
  const latest = useRef({ note, pressed });
  useLayoutEffect(() => { latest.current = { note, pressed }; });
  useEffect(() => {
    const room = canvas?.closest<HTMLElement>(".editor-canvas");
    if (!canvas || !room) return;
    const surface = surfaceOf(canvas);
    /** The hand which has hold of the sheet. */
    let hold: Hold | undefined;
    /** The last press was taken here. The click after it is none on the paper. */
    let taken = false;

    /** The sheet stays where it was pulled, or goes `back`. */
    const letGo = (back = false) => {
      const held = hold;
      hold = undefined;
      if (!held) return;
      window.clearTimeout(held.timer);
      if (held.lifted) view.current?.lift(false);
      if (!held.at) return;
      if (back) view.current?.pull(held.from); else leaveSheet(latest.current.note, held.at);
    };
    /** What a hand has hold of there, of the sheet as it is seen on this paper. */
    const grasp = (e: PointerEvent): Pick<Hold, "edge" | "paper" | "from" | "point"> | undefined => {
      const { rect } = noteSheet(latest.current.note);
      if (!rect) return;
      const paper = paperOf(canvas), from = placeSheet(rect, paper), point = canvasSpace(canvas).point(e.clientX, e.clientY);
      const edge = edgeAt(from, point, (e.pointerType === "mouse" ? REACH_PX.mouse : REACH_PX.finger) / paper.scale);
      return edge && { edge, paper, from, point };
    };

    /** The sheet goes along with the hand. `time` is left out for one which leaves. */
    const drag = (held: Hold, e: PointerEvent, time?: number) => {
      // Once it is lifted, a trembling hand does not pull it away.
      if (held.lifted) return;
      const hand = { x: e.clientX, y: e.clientY }, pulls = !!held.at || Math.hypot(hand.x - held.start.x, hand.y - held.start.y) >= PULL_PX;
      if (pulls) window.clearTimeout(held.timer);
      const at = held.finger ? held.finger.to(hand, time) : pulls ? hand : undefined;
      if (!at) return;
      const to = canvasSpace(canvas).point(at.x, at.y);
      held.at = dragSheet(held.from, held.edge, to.x - held.point.x, to.y - held.point.y, held.paper);
      view.current?.pull(held.at);
    };

    const start = (e: PointerEvent) => {
      const { target } = e, touch = e.pointerType === "touch";
      taken = false;
      // No other finger is on the glass. The page does not always hear how one has left it.
      if (touch && e.isPrimary) letGo(true);
      if (hold || e.button !== 0 || !(target instanceof Element) || !room.contains(target) || target.closest("[data-notebook-control]") || !landsOnSheet(e)
        || (touch && (besidePencil() || isShiftFinger()))) return;
      const held = grasp(e);
      if (!held) return;
      taken = true;
      e.preventDefault();
      e.stopImmediatePropagation();
      // A mouse is heard outside of the window as well. A finger always is.
      if (!touch) try { target.setPointerCapture(e.pointerId); } catch { /* It has left already. */ }
      paperPressed(canvas);
      latest.current.pressed();
      const hand = { x: e.clientX, y: e.clientY };
      hold = { ...held, id: e.pointerId, start: hand, finger: touch ? new FingerPull(hand, e.timeStamp) : undefined, since: performance.now(),
        timer: held.edge !== "move" ? 0 : window.setTimeout(() => { if (hold) hold.lifted = true; view.current?.lift(true); }, LIFT_MS) };
    };
    const move = (e: PointerEvent) => {
      if (hold?.id === e.pointerId) { e.stopImmediatePropagation(); drag(hold, e, e.timeStamp); return; }
      // The mouse shows what it would take hold of.
      if (e.pointerType === "mouse" && landsOnSheet(e)) { const at = grasp(e); (e.target as HTMLElement).style.cursor = at ? CURSORS[at.edge] : ""; }
    };
    const end = (e: PointerEvent) => {
      if (hold?.id !== e.pointerId) return;
      e.stopImmediatePropagation();
      if (e.type === "pointerup") { drag(hold, e); letGo(); return; }
      // What a finger has pulled goes back when it was the first of two, but not what it has pulled for a while before the other came.
      letGo(!isCalledOff(e) || !hold.at || performance.now() - hold.since < TOGETHER_MS);
    };
    const quiet = (e: MouseEvent) => {
      if (!taken || !(e.target instanceof Node) || !surface.contains(e.target)) return;
      if (e.type === "click") taken = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    // A hand which came to the sheet before the pencil only rests there.
    const writing = (e: Event) => { if ((e as CustomEvent<boolean>).detail) letGo(true); };
    const pointer = [["pointerdown", start], ["pointermove", move], ["pointerup", end], ["pointercancel", end]] as const;
    const mouse = ["mousedown", "mouseup", "click", "dblclick", "contextmenu"] as const;
    for (const [type, handler] of pointer) window.addEventListener(type, handler, true);
    for (const type of mouse) window.addEventListener(type, quiet, true);
    window.addEventListener("sigma-writing", writing);
    return () => {
      letGo(true);
      for (const [type, handler] of pointer) window.removeEventListener(type, handler, true);
      for (const type of mouse) window.removeEventListener(type, quiet, true);
      window.removeEventListener("sigma-writing", writing);
    };
  }, [canvas, view]);
}

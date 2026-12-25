import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { SheetView } from "./ColorSheet";
import { canvasSpace, seenPaper } from "./ink-geometry";
import { paperPressed } from "./page-panel";
import { besidePencil } from "./pencil-down";
import { dragSheet, edgeAt, leaveSheet, noteSheet, placeSheet, type SheetEdge, type SheetPaper, type SheetRect } from "./sheet-preferences";
import { glide } from "./use-finger-scroll";
import { surfaceOf } from "./use-ink-gestures";
import { passed, type Passed, type ScreenPoint } from "./views";

/** Held this long without moving, the sheet is lifted until it is let go. */
export const LIFT_MS = 280;
/** A hand which goes this far pulls the sheet. */
const PULL_PX = 6;
/** How far a side of the sheet reaches out of it and into it: 44 across for a finger. A mouse takes hold of the side itself. */
const REACH_PX = { finger: 22, mouse: 8 };
/** Two fingers which come to move the page do not land at once. What the first has pulled by then goes back. */
const TOGETHER_MS = 300;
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

interface Hold { id: number; edge: SheetEdge; paper: SheetPaper; from: SheetRect; at?: SheetRect; start: ScreenPoint; point: ScreenPoint; since: number; timer: number; lifted?: boolean }
/** What is on the paper, and what it landed on. The other tools hear nothing more of what is `ours`. */
type Finger = ScreenPoint & { target: Element; ours?: boolean };

/**
 * A finger or a mouse on the part of the colored sheet which lies on the paper: pulled along, it moves the sheet, or the
 * sides it has hold of, and held still it lifts the sheet to look under it. It does nothing else there, whatever tool is in
 * hand, and also where a finger writes: a finger on the sheet is for the sheet. The pencil goes through it to the paper.
 *
 * Two fingers move and zoom the page as everywhere, also when one of them lands on the sheet. That one is kept from
 * iPadOS, which would scroll with it, so the pages follow the two from here until they zoom (`sigma-pinch`). A board hears
 * all fingers before this (`useBoardView`).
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
    const surface = surfaceOf(canvas), scroller = surface === canvas ? room : undefined;
    const down = new Map<number, Finger>();
    /** The hand which has hold of the sheet. */
    let hold: Hold | undefined;
    /** Two fingers move the pages: where they were at the beginning, and the pages with them. */
    let pan: { from: ScreenPoint; left: number; top: number; trail: Passed[] } | undefined;
    /** The last press was taken here. The click after it is none on the paper. */
    let taken = false, calling = false;
    let rest = () => {};

    const take = (e: PointerEvent) => {
      down.set(e.pointerId, { x: e.clientX, y: e.clientY, target: e.target as Element, ours: true });
      taken = true;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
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
    const middle = (): ScreenPoint => {
      const all = Array.from(down.values());
      return { x: all.reduce((sum, p) => sum + p.x, 0) / all.length, y: all.reduce((sum, p) => sum + p.y, 0) / all.length };
    };
    /** What a hand has hold of there, of the sheet as it is seen on this paper. */
    const grasp = (e: PointerEvent): Pick<Hold, "edge" | "paper" | "from" | "point"> | undefined => {
      const { rect } = noteSheet(latest.current.note);
      if (!rect) return;
      const paper = paperOf(canvas), from = placeSheet(rect, paper), point = canvasSpace(canvas).point(e.clientX, e.clientY);
      const edge = edgeAt(from, point, (e.pointerType === "mouse" ? REACH_PX.mouse : REACH_PX.finger) / paper.scale);
      return edge && { edge, paper, from, point };
    };

    const start = (e: PointerEvent) => {
      const { target } = e, touch = e.pointerType === "touch";
      rest();
      taken = false;
      // No other finger is on the glass. The page does not always hear how one has left it.
      if (touch && e.isPrimary) { letGo(true); down.clear(); pan = undefined; }
      if (!(target instanceof Element) || !room.contains(target) || target.closest("[data-notebook-control]") || (touch && besidePencil())) return;
      if (touch && down.size) {
        const others = Array.from(down);
        // Beside the sheet, and on a board, this is for the others alone.
        if (!others.some(([, other]) => other.ours) && !(scroller && landsOnSheet(e))) { down.set(e.pointerId, { x: e.clientX, y: e.clientY, target }); return; }
        letGo(!hold?.at || performance.now() - hold.since < TOGETHER_MS);
        // What the first one has begun beside the sheet is called off, as when iPadOS scrolls with it.
        calling = true;
        for (const [pointerId, other] of others) if (!other.ours) {
          other.ours = true;
          (other.target.isConnected ? other.target : canvas).dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId, pointerType: "touch", clientX: other.x, clientY: other.y }));
        }
        calling = false;
        take(e);
        if (scroller) pan = { from: middle(), left: scroller.scrollLeft, top: scroller.scrollTop, trail: [] };
        return;
      }
      const held = e.button === 0 && landsOnSheet(e) ? grasp(e) : undefined;
      if (!held) { if (touch) down.set(e.pointerId, { x: e.clientX, y: e.clientY, target }); return; }
      take(e);
      // A mouse is heard outside of the window as well. A finger always is.
      if (!touch) try { target.setPointerCapture(e.pointerId); } catch { /* It has left already. */ }
      paperPressed(canvas);
      latest.current.pressed();
      hold = { ...held, id: e.pointerId, start: { x: e.clientX, y: e.clientY }, since: performance.now(),
        timer: held.edge !== "move" ? 0 : window.setTimeout(() => { if (hold) hold.lifted = true; view.current?.lift(true); }, LIFT_MS) };
    };
    const move = (e: PointerEvent) => {
      const finger = down.get(e.pointerId);
      // The mouse shows what it would take hold of.
      if (!finger && e.pointerType === "mouse" && landsOnSheet(e)) { const at = grasp(e); (e.target as HTMLElement).style.cursor = at ? CURSORS[at.edge] : ""; }
      if (!finger) return;
      finger.x = e.clientX;
      finger.y = e.clientY;
      if (!finger.ours) return;
      e.stopImmediatePropagation();
      if (pan) {
        const to = middle();
        pan.trail = passed(pan.trail, { ...to, time: e.timeStamp });
        scroller!.scrollTo({ left: pan.left + pan.from.x - to.x, top: pan.top + pan.from.y - to.y, behavior: "instant" });
        return;
      }
      // Once it is lifted, a trembling hand does not pull it away.
      if (hold?.id !== e.pointerId || hold.lifted || (!hold.at && Math.hypot(finger.x - hold.start.x, finger.y - hold.start.y) < PULL_PX)) return;
      window.clearTimeout(hold.timer);
      const to = canvasSpace(canvas).point(finger.x, finger.y);
      hold.at = dragSheet(hold.from, hold.edge, to.x - hold.point.x, to.y - hold.point.y, hold.paper);
      view.current?.pull(hold.at);
    };
    const end = (e: PointerEvent) => {
      const finger = calling ? undefined : down.get(e.pointerId);
      if (!finger) return;
      down.delete(e.pointerId);
      if (!finger.ours) return;
      e.stopImmediatePropagation();
      if (hold?.id === e.pointerId) letGo(e.type === "pointercancel");
      // The first of two which leaves ends it: the pages go on as they were thrown.
      if (pan && e.type === "pointerup") rest = glide(scroller!, pan.trail, e.timeStamp);
      pan = undefined;
    };
    const quiet = (e: MouseEvent) => {
      if (!taken || !(e.target instanceof Node) || !surface.contains(e.target)) return;
      if (e.type === "click") taken = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    // A hand which came to the sheet before the pencil only rests there.
    const writing = (e: Event) => { if ((e as CustomEvent<boolean>).detail) { letGo(true); pan = undefined; rest(); } };
    // From here on the page follows the fingers in `useNotebookView`.
    const pinch = () => { pan = undefined; };
    const pointer = [["pointerdown", start], ["pointermove", move], ["pointerup", end], ["pointercancel", end]] as const;
    const mouse = ["mousedown", "mouseup", "click", "dblclick", "contextmenu"] as const;
    for (const [type, handler] of pointer) window.addEventListener(type, handler, true);
    for (const type of mouse) window.addEventListener(type, quiet, true);
    window.addEventListener("sigma-writing", writing);
    window.addEventListener("sigma-pinch", pinch);
    return () => {
      letGo(true);
      rest();
      for (const [type, handler] of pointer) window.removeEventListener(type, handler, true);
      for (const type of mouse) window.removeEventListener(type, quiet, true);
      window.removeEventListener("sigma-writing", writing);
      window.removeEventListener("sigma-pinch", pinch);
    };
  }, [canvas, view]);
}

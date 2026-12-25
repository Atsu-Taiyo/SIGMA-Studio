import { useEffect } from "react";
import { besidePencil } from "./pencil-down";
import { callOff, isCalledOff, isShiftFinger, TOGETHER_MS } from "./second-finger";
import { glide, keepsFinger } from "./use-finger-scroll";
import { surfaceOf } from "./use-ink-gestures";
import type { PinchDetail } from "./use-notebook-view";
import { passed, type Passed, type ScreenPoint } from "./views";

/** Tools which lie on the paper like what they work on. */
const ON_PAPER = ".notebook-grips, .notebook-graph-crop, .notebook-graph-pick, .notebook-shape-editor";
/** A bar, an island or a list has its fingers to itself, wherever it lies, and so has a solid in the view which turns it. */
export const isOverPaper = (target: Element) => !!target.closest("[data-notebook-control]") && !target.closest(ON_PAPER);

interface Finger extends ScreenPoint {
  /** What it landed on, and all around that. */
  path: EventTarget[];
  since: number;
  /** It landed on the paper, or on what lies there. */
  paper: boolean;
  /** iPadOS does not scroll as long as this one is on the glass. */
  kept: boolean;
  /** It is one of two. The tools hear nothing more of it. */
  ours?: boolean;
}

/**
 * Two fingers are for the paper, whatever lies under them: they move and zoom it, and a tap of the two undoes. They never land
 * at once, so the first one has often begun something by then: it moves what is chosen, pulls a handle or the colored sheet, or
 * writes. When the second one lands, wherever that is, all this is called off and lies again where it lay, and the tools hear
 * nothing more of either. Only beside a finger which has pulled a handle for a moment, another one is the Shift key.
 *
 * iPadOS zooms the pages (`sigma-pinch`). It scrolls them with two fingers as well, unless one of them landed on something
 * which keeps it: then the pages follow the two from here until they zoom. A board hears all fingers before this and moves and
 * zooms itself (`useBoardView`).
 *
 * It has to be called before the hooks of the tools, and it listens all the while: else it would come after them.
 */
export function useTwoFingers(canvas: HTMLElement | null) {
  useEffect(() => {
    const room = canvas?.closest<HTMLElement>(".editor-canvas");
    if (!canvas || !room) return;
    const surface = surfaceOf(canvas), scroller = surface === canvas ? room : undefined;
    const down = new Map<number, Finger>();
    /** The pages go with them: where the fingers were at the beginning, and the pages. */
    let pan: { from: ScreenPoint; left: number; top: number; trail: Passed[] } | undefined;
    /** The last fingers were two. A click after them is none on the paper. */
    let taken = false;
    let rest = () => {};

    const onPaper = (target: EventTarget | null): target is Element => target instanceof Element && room.contains(target) && !isOverPaper(target);
    const ours = () => Array.from(down.values()).filter(finger => finger.ours);
    const middle = (): ScreenPoint => {
      const all = ours();
      return { x: all.reduce((sum, p) => sum + p.x, 0) / all.length, y: all.reduce((sum, p) => sum + p.y, 0) / all.length };
    };
    /** From here on the fingers on the paper are for the paper alone. No tool has heard of the one which has just `landed`. */
    const take = (landed?: number) => {
      for (const [id, finger] of Array.from(down)) {
        if (finger.ours || !finger.paper) continue;
        finger.ours = taken = true;
        // Some of what it landed on can be gone: that was drawn anew when the finger took hold of it.
        if (id !== landed) callOff(finger.path.find(at => at instanceof Node && at.isConnected) ?? canvas, id, finger);
      }
    };
    const start = (e: PointerEvent) => {
      const touch = e.pointerType === "touch";
      rest();
      taken = false;
      // No other finger is on the glass. The page does not always hear how one has left it.
      if (touch && e.isPrimary) { down.clear(); pan = undefined; }
      // Beside the pencil there is only the palm.
      if (!touch || besidePencil() || isShiftFinger()) return;
      const paper = onPaper(e.target), others = Array.from(down.values());
      down.set(e.pointerId, { x: e.clientX, y: e.clientY, path: e.composedPath(), since: e.timeStamp, paper,
        kept: !!scroller && e.target instanceof Element && keepsFinger(e.target, scroller) });
      // A thumb which rests on a bar for longer is none of the two.
      if (!others.some(other => other.paper || (paper && e.timeStamp - other.since < TOGETHER_MS))) return;
      if (paper) { e.preventDefault(); e.stopImmediatePropagation(); }
      take(e.pointerId);
      if (scroller && Array.from(down.values()).some(finger => finger.kept)) pan = { from: middle(), left: scroller.scrollLeft, top: scroller.scrollTop, trail: [] };
    };
    const move = (e: PointerEvent) => {
      const finger = down.get(e.pointerId);
      if (!finger) return;
      finger.x = e.clientX;
      finger.y = e.clientY;
      if (!finger.ours) return;
      e.stopImmediatePropagation();
      if (!pan) return;
      const to = middle();
      pan.trail = passed(pan.trail, { ...to, time: e.timeStamp });
      scroller!.scrollTo({ left: pan.left + pan.from.x - to.x, top: pan.top + pan.from.y - to.y, behavior: "instant" });
    };
    const end = (e: PointerEvent) => {
      const finger = isCalledOff(e) ? undefined : down.get(e.pointerId);
      if (!finger) return;
      down.delete(e.pointerId);
      // The first which leaves ends it: the pages go on as they were thrown.
      if (pan && e.type === "pointerup") rest = glide(scroller!, pan.trail, e.timeStamp);
      pan = undefined;
      if (finger.ours) e.stopImmediatePropagation();
    };
    // iPadOS tells the page nothing more of a finger it scrolls with. One which lands beside that is the second of two as well.
    const joined = ({ touches }: TouchEvent) => {
      const fingers = Array.from(touches).filter(touch => (touch as Touch & { touchType?: string }).touchType !== "stylus" && onPaper(touch.target));
      if (scroller && fingers.length > 1 && !besidePencil() && !isShiftFinger()) take();
    };
    // From here on the page follows them in `useNotebookView`, also where one of them has rested on a bar.
    const pinch = (e: Event) => {
      pan = undefined;
      if ((e as CustomEvent<PinchDetail>).detail.phase === "began" && !isShiftFinger()) take();
    };
    // A hand which came before the pencil only rests there.
    const writing = (e: Event) => { if ((e as CustomEvent<boolean>).detail) { pan = undefined; rest(); } };
    const quiet = (e: MouseEvent) => {
      if (!taken || !onPaper(e.target) || !surface.contains(e.target)) return;
      if (e.type === "click") taken = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const pointer = [["pointerdown", start], ["pointermove", move], ["pointerup", end], ["pointercancel", end]] as const;
    const mouse = ["mousedown", "mouseup", "click", "dblclick", "contextmenu"] as const;
    for (const [type, handler] of pointer) window.addEventListener(type, handler, true);
    for (const type of mouse) window.addEventListener(type, quiet, true);
    window.addEventListener("touchstart", joined, { capture: true, passive: true });
    window.addEventListener("sigma-pinch", pinch);
    window.addEventListener("sigma-writing", writing);
    return () => {
      rest();
      for (const [type, handler] of pointer) window.removeEventListener(type, handler, true);
      for (const type of mouse) window.removeEventListener(type, quiet, true);
      window.removeEventListener("touchstart", joined, true);
      window.removeEventListener("sigma-pinch", pinch);
      window.removeEventListener("sigma-writing", writing);
    };
  }, [canvas]);
}

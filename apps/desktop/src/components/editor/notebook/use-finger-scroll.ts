import { useEffect, useLayoutEffect, useRef } from "react";
import { besidePencil } from "./pencil-down";
import { passed, thrown, type Passed } from "./views";

/** The scroll view of iPadOS takes hold of the page when a finger has gone this far. */
const PULL_PX = 10;
/** Then it cancels the pointer at once. When it has not done so after this long, it does not scroll with this finger. */
const WAIT_MS = 50;

/** What a finger landed on, or something around that, keeps it from iPadOS, which then scrolls the pages with no finger at all. */
export function keepsFinger(target: Element, scroller: Element) {
  for (let at: Element | null = target; at && at !== scroller; at = at.parentElement)
    if (!/auto|manipulation|pan-y/.test(getComputedStyle(at).touchAction)) return true;
  return false;
}
/** Nothing on the way to the scroller keeps the finger to itself, or scrolls on its own. */
function scrollsFrom(target: Element, scroller: Element) {
  if (keepsFinger(target, scroller)) return false;
  for (let at: Element | null = target; at && at !== scroller; at = at.parentElement)
    if (/auto|scroll/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight) return false;
  return true;
}

/** The pages go on as far as fingers have thrown them which left at `leftAt`. Returns what stops them. */
export function glide(scroller: HTMLElement, trail: readonly Passed[], leftAt: number): () => void {
  const goesOn = thrown(trail, leftAt);
  if (!goesOn) return () => {};
  // The scroller rounds where it is put.
  let { scrollLeft: left, scrollTop: top } = scroller, put = { left, top };
  const step = () => {
    // Something else has moved the page meanwhile.
    if (Math.hypot(scroller.scrollLeft - put.left, scroller.scrollTop - put.top) > 2) return;
    const { x, y, rests } = goesOn();
    left = Math.min(Math.max(left - x, 0), scroller.scrollWidth - scroller.clientWidth);
    top = Math.min(Math.max(top - y, 0), scroller.scrollHeight - scroller.clientHeight);
    scroller.scrollTo({ left, top, behavior: "instant" });
    put = { left: scroller.scrollLeft, top: scroller.scrollTop };
    if (!rests) running = window.requestAnimationFrame(step);
  };
  let running = window.requestAnimationFrame(step);
  return () => window.cancelAnimationFrame(running);
}

/**
 * One finger moves the pages of a note, wherever it starts. The scroll view of iPadOS does that, but for 0.35 s after
 * each tap it waits for what a second tap could be, and a finger which comes back in that time pulls at a page which
 * stands still until it leaves the glass. The page then follows the finger from here, and glides on like the scroll
 * view. Everyone else hears that the pointer was cancelled, as when iPadOS scrolls.
 *
 * What a finger moves by itself (what is chosen, and its handles) tells iPadOS so with `touch-action`, and is left
 * alone here as well. So is a finger which selects text, and one which writes (`writes`).
 *
 * It has to be called before the hooks of the tools, which hear nothing more of a finger the page follows. It listens
 * all the while, also when a finger writes: else it would come after them once that is turned off.
 */
export function useFingerScroll(canvas: HTMLElement | null, enabled: boolean, writes: boolean) {
  const latest = useRef(writes);
  useLayoutEffect(() => { latest.current = writes; });
  useEffect(() => {
    const scroller = enabled ? canvas?.closest<HTMLElement>(".editor-canvas") : undefined;
    if (!canvas || !scroller) return;
    /** `from`: where it had gone far enough. `follows`: the page goes with it. */
    let finger: { id: number; target: Element; trail: Passed[]; from?: Passed & { left: number; top: number }; follows?: boolean } | undefined;
    let rest = () => {}, cancelling = false;
    /** The page followed the last finger, which has tapped nothing. */
    let followed = false;
    const stop = () => { rest(); finger = undefined; };
    const place = (e: PointerEvent): Passed => ({ x: e.clientX, y: e.clientY, time: e.timeStamp });
    /** Only with the text tool a finger selects something on the paper (`useInputMode`). */
    const selects = () => scroller.dataset.notebookTool === "text" && getSelection()?.type === "Range";
    const follow = (e: PointerEvent) => {
      if (!finger?.from || selects()) { finger = undefined; return; }
      finger.follows = followed = true;
      cancelling = true;
      (finger.target.isConnected ? finger.target : canvas).dispatchEvent(new PointerEvent("pointercancel",
        { bubbles: true, pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: true, clientX: e.clientX, clientY: e.clientY }));
      cancelling = false;
    };
    const pull = ({ x, y }: Passed) => {
      const { from } = finger!;
      scroller.scrollTo({ left: from!.left + from!.x - x, top: from!.top + from!.y - y, behavior: "instant" });
    };
    const down = (e: PointerEvent) => {
      // A touch stops the page. Two fingers zoom it, and beside the pencil there is only the palm.
      stop();
      followed = false;
      if (latest.current || e.pointerType !== "touch" || !e.isPrimary || besidePencil() || !(e.target instanceof Element) || !scroller.contains(e.target)) return;
      // Asked now, as iPadOS does: what it landed on may go under the finger, as the layer of the boxes does once the body is written in.
      if (!scrollsFrom(e.target, scroller)) return;
      finger = { id: e.pointerId, target: e.target, trail: [place(e)] };
    };
    const move = (e: PointerEvent) => {
      if (finger?.id !== e.pointerId) return;
      const at = place(e), [first] = finger.trail;
      if (!finger.from && Math.hypot(at.x - first.x, at.y - first.y) >= PULL_PX) finger.from = { ...at, left: scroller.scrollLeft, top: scroller.scrollTop };
      if (finger.from) finger.trail = passed(finger.trail, at);
      if (!finger.follows && finger.from && at.time - finger.from.time >= WAIT_MS) follow(e);
      if (!finger?.follows) return;
      e.stopImmediatePropagation();
      pull(at);
    };
    const end = (e: PointerEvent) => {
      if (cancelling || finger?.id !== e.pointerId) return;
      // It was too quick to wait for, and iPadOS has not scrolled with it.
      if (finger.from && !finger.follows && e.type === "pointerup") { follow(e); if (finger) pull(finger.trail[finger.trail.length - 1]); }
      if (!finger?.follows) { finger = undefined; return; }
      const { trail } = finger;
      finger = undefined;
      e.stopImmediatePropagation();
      if (e.type === "pointerup") rest = glide(scroller, trail, e.timeStamp);
    };
    // A short pull can end with a click.
    const quiet = (e: MouseEvent) => {
      if (!followed || !(e.target instanceof Node) || !scroller.contains(e.target)) return;
      if (e.type === "click") followed = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const pointer = [["pointerdown", down], ["pointermove", move], ["pointerup", end], ["pointercancel", end]] as const;
    const mouse = ["mousedown", "mouseup", "click"] as const;
    for (const [type, handler] of pointer) window.addEventListener(type, handler, true);
    for (const type of mouse) window.addEventListener(type, quiet, true);
    // A hand which has begun to move the page before the pencil landed lets go of it.
    window.addEventListener("sigma-writing", stop);
    return () => {
      stop();
      for (const [type, handler] of pointer) window.removeEventListener(type, handler, true);
      for (const type of mouse) window.removeEventListener(type, quiet, true);
      window.removeEventListener("sigma-writing", stop);
    };
  }, [canvas, enabled]);
}

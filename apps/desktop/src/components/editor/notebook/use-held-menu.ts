import { useEffect, useRef } from "react";
import type { OverlayPoint } from "@/features/document";
import { canvasSpace } from "./ink-geometry";
import { TAP_PX } from "./use-ink-gestures";

/** As long as a press is held on the tablet until a menu opens. A photo is chosen a moment before (`HOLD_MS`). */
const HOLD_MS = 500;

/**
 * The menu of what lies under a long press, or under the second button of a trackpad. It listens before the tools do
 * (call it before `useInkGestures`), and ends what the press began there: it neither moves nor draws anything.
 * `open` tells whether there is a menu.
 */
export function useHeldMenu(canvas: HTMLElement | null, tool: string, open: (press: {
  point: OverlayPoint; element: Element; pencil: boolean;
  /** The place on the screen. */
  at: OverlayPoint;
}) => boolean) {
  const latest = useRef(open);
  useEffect(() => { latest.current = open; });
  useEffect(() => {
    const surface = canvas?.closest<HTMLElement>(".editor-canvas");
    if (!canvas || !surface) return;
    /** What is on the glass, and whether it is a finger. */
    const down = new Map<number, boolean>();
    let press: { id: number; x: number; y: number; timer: number } | undefined, opened = false;
    const opens = (e: MouseEvent, element: Element, pencil: boolean) =>
      latest.current({ point: canvasSpace(canvas).point(e.clientX, e.clientY), element, pencil, at: { x: e.clientX, y: e.clientY } });
    const onPage = (target: EventTarget | null): target is Element =>
      target instanceof Element && surface.contains(target) && !canvas.closest("[inert]") && !target.closest("[data-notebook-control]");
    const leave = () => { window.clearTimeout(press?.timer); press = undefined; };
    const start = (e: PointerEvent) => {
      opened = false;
      leave();
      const { target } = e, touch = e.pointerType === "touch";
      // No other finger is on the glass. The page does not always hear how one has left it.
      if (touch && e.isPrimary) for (const [id, finger] of down) if (finger) down.delete(id);
      down.set(e.pointerId, touch);
      // More fingers move the page.
      if (e.button !== 0 || down.size > 1 || e.pointerType === "mouse" || !onPage(target)) return;
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, timer: window.setTimeout(() => {
        press = undefined;
        if (!opens(e, target, e.pointerType === "pen")) return;
        opened = true;
        canvas.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: e.pointerId, pointerType: e.pointerType }));
      }, HOLD_MS) };
    };
    const move = (e: PointerEvent) => {
      if (press?.id === e.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) > TAP_PX) leave();
    };
    const end = (e: PointerEvent) => { down.delete(e.pointerId); if (press?.id === e.pointerId) leave(); };
    /** The click which follows the press is none on the page. */
    const click = (e: MouseEvent) => { if (opened) { opened = false; e.preventDefault(); e.stopImmediatePropagation(); } };
    const second = (e: MouseEvent) => { if (!opened && onPage(e.target) && opens(e, e.target, false)) e.preventDefault(); };
    const listeners = [["pointerdown", start], ["pointermove", move], ["pointerup", end], ["pointercancel", end], ["click", click], ["contextmenu", second]] as const;
    for (const [type, listener] of listeners) window.addEventListener(type, listener as EventListener, true);
    return () => { leave(); for (const [type, listener] of listeners) window.removeEventListener(type, listener as EventListener, true); };
  }, [canvas, tool]);
}

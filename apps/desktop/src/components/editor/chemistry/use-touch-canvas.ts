import { useEffect, useState } from "react";

/** As long as a press is held on the paper of the tablet until its menu opens, and so far as it may tremble. */
const HOLD_MS = 500, STILL_PX = 10;

/**
 * What fingers and the pencil miss on a drawing made for the mouse. A press which is held opens the menu of the second
 * button (WebKit sends no `contextmenu` for it), and a finger which pulls beside the parts moves what is zoomed in.
 * Returns the `ref` of the drawing.
 */
export function useTouchCanvas(enabled: boolean) {
  const [surface, setSurface] = useState<SVGSVGElement | null>(null);
  useEffect(() => {
    const view = surface?.parentElement;
    if (!enabled || !view) return;
    let press: { id: number; x: number; y: number; timer: number } | undefined, held = false;
    /** The finger which moves the drawing, and the place in it which stays below the finger. */
    let pull: { id: number; x: number; y: number } | undefined;
    const rest = () => { window.clearTimeout(press?.timer); press = undefined; };
    const down = (event: PointerEvent) => {
      const { target, pointerId: id, pointerType, clientX: x, clientY: y } = event, second = !!press || !!pull;
      rest();
      pull = undefined;
      held = false;
      if (second || pointerType === "mouse" || !(target instanceof Element)) return;
      if (target === surface) { pull = { id, x: view.scrollLeft + x, y: view.scrollTop + y }; return; }
      press = { id, x, y, timer: window.setTimeout(() => {
        press = undefined;
        // The part under the press answers with its menu, or lets the event pass.
        held = !target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y }));
        if (held) target.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: id, pointerType }));
      }, HOLD_MS) };
    };
    const move = ({ pointerId, clientX: x, clientY: y }: PointerEvent) => {
      if (press?.id === pointerId && Math.hypot(x - press.x, y - press.y) > STILL_PX) rest();
      if (pull?.id === pointerId) view.scrollTo(pull.x - x, pull.y - y);
    };
    const up = ({ pointerId }: PointerEvent) => {
      if (press?.id === pointerId) rest();
      if (pull?.id === pointerId) pull = undefined;
    };
    /** The click which ends a held press is none on the part. */
    const click = (event: MouseEvent) => { if (held) { held = false; event.preventDefault(); event.stopPropagation(); } };
    const listeners = [["pointerdown", down], ["pointermove", move], ["pointerup", up], ["pointercancel", up], ["click", click]] as const;
    for (const [type, listener] of listeners) surface.addEventListener(type, listener as EventListener, true);
    return () => { rest(); for (const [type, listener] of listeners) surface.removeEventListener(type, listener as EventListener, true); };
  }, [enabled, surface]);
  return setSurface;
}

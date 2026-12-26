import { useEffect, useRef } from "react";
import type { OverlayPoint } from "@/features/document";
import { canvasSpace } from "./ink-geometry";
import { besidePencil } from "./pencil-down";
import { callOff } from "./second-finger";
import { TAP_PX } from "./use-ink-gestures";

/** As long as a press is held on the tablet until a menu opens. A photo is chosen a moment before (`HOLD_MS`). */
const HOLD_MS = 500;

export interface MenuPress {
  point: OverlayPoint; element: Element;
  /** The place on the screen. */
  at: OverlayPoint;
  /** The pencil, a finger, the first button of a mouse or a trackpad, or the second one. */
  by: "pen" | "touch" | "mouse" | "second";
  /** It has left at once, and is no long press. */
  tapped: boolean;
  /** What it landed on that opens its menu as a button does. */
  sign?: HTMLElement;
  /** It has closed the menu which was open. */
  closed: boolean;
}

/**
 * The menu of what lies under a long press, or under the second button of a trackpad. What opens its menu as a button does
 * (`signs`) hears of a tap as well (`tapped`), and so does everything else while a menu is open: any press beside that closes
 * it (`dismiss`, which tells whether there was one). It listens before the tools do (call it before `useInkGestures`), and ends
 * what the press began there: it neither moves nor draws anything. `open` tells whether the press was for a menu.
 */
export function useHeldMenu(canvas: HTMLElement | null, tool: string, { signs, dismiss, open }: {
  /** Notes what is seen as a press lands. What it returns looks for one at a place on the screen. */
  signs(byFinger: boolean): (at: OverlayPoint) => HTMLElement | undefined;
  dismiss(): boolean;
  open(press: MenuPress): boolean;
}) {
  const latest = useRef({ signs, dismiss, open });
  useEffect(() => { latest.current = { signs, dismiss, open }; });
  useEffect(() => {
    const surface = canvas?.closest<HTMLElement>(".editor-canvas");
    if (!canvas || !surface) return;
    /** What is on the glass, and whether it is a finger. */
    const down = new Map<number, boolean>();
    let press: { id: number; x: number; y: number; target: Element; sign(): HTMLElement | undefined; closed: boolean; timer: number } | undefined, opened = false;
    const opens = (e: MouseEvent, element: Element, by: MenuPress["by"], { sign, closed = false, tapped = false }: Partial<MenuPress>) =>
      latest.current.open({ point: canvasSpace(canvas).point(e.clientX, e.clientY), element, at: { x: e.clientX, y: e.clientY }, by, sign, closed, tapped });
    const pressedBy = ({ pointerType }: PointerEvent) => pointerType === "pen" || pointerType === "touch" ? pointerType : "mouse";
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
      if (!onPage(target)) return;
      const closed = latest.current.dismiss();
      // More fingers move the page.
      if (e.button !== 0 || down.size > 1) return;
      // What is seen is noted at once: a button under the pointer goes as soon as a tool takes hold of that. As each stroke begins
      // here too, it is looked up only for a tap or a long press, and by the place on the paper, which may move when the keyboard goes.
      const landed = canvasSpace(canvas).point(e.clientX, e.clientY), find = latest.current.signs(touch), sign = () => find(canvasSpace(canvas).screen(landed));
      // A mouse has its second button for a long press.
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, target, sign, closed, timer: e.pointerType === "mouse" ? 0 : window.setTimeout(() => {
        press = undefined;
        if (!opens(e, target, pressedBy(e), { sign: sign() })) return;
        opened = true;
        canvas.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: e.pointerId, pointerType: e.pointerType }));
      }, HOLD_MS) };
    };
    const move = (e: PointerEvent) => {
      if (press?.id === e.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) > TAP_PX) leave();
    };
    const end = (e: PointerEvent) => {
      down.delete(e.pointerId);
      if (press?.id !== e.pointerId) return;
      const { target, sign: signUnder, closed } = press;
      leave();
      if (e.type === "pointercancel" || (e.pointerType === "touch" && besidePencil())) return;
      const sign = signUnder();
      if (!(sign || closed) || !opens(e, target, pressedBy(e), { sign, closed, tapped: true })) return;
      opened = true;
      // What draws with the tool in hand has begun a dot. A finger which has only tapped has not moved the page.
      if (e.pointerType === "touch") callOff(canvas, e.pointerId, { x: e.clientX, y: e.clientY });
      else canvas.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: e.pointerId, pointerType: e.pointerType }));
    };
    /**
     * The click which follows the press is none on the page. Before it the iPad presses there as a mouse does, also when nobody
     * let the press through: that would close the menu again, or put the caret into the text there.
     */
    const follows = (e: MouseEvent) => {
      if (!opened) return;
      if (e.type === "click") opened = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    // The page opens no other one there.
    const second = (e: MouseEvent) => { if (!opened && onPage(e.target) && opens(e, e.target, "second", { sign: latest.current.signs(false)({ x: e.clientX, y: e.clientY }) })) { e.preventDefault(); e.stopPropagation(); } };
    const listeners = [["pointerdown", start], ["pointermove", move], ["pointerup", end], ["pointercancel", end], ["mousedown", follows], ["click", follows], ["contextmenu", second]] as const;
    for (const [type, listener] of listeners) window.addEventListener(type, listener as EventListener, true);
    return () => { leave(); for (const [type, listener] of listeners) window.removeEventListener(type, listener as EventListener, true); };
  }, [canvas, tool]);
}

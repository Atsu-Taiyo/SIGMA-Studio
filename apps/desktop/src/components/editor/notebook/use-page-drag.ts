import { useLayoutEffect, type RefObject } from "react";
import { useStableCallback } from "@/lib/react/use-stable-callback";
import { besidePencil } from "./pencil-down";

/** Resting this long on a page lifts it. A shorter swipe scrolls the list. */
const LIFT_MS = 420;
/** Resting on without moving opens the menu of the page. Letting go before that opens it as well. */
const MENU_MS = 330;
const MOVE_PX = 10;
/** Close to the top and the bottom the list goes on, faster the closer the finger is to its edge. */
const EDGE_PX = 76, SPEED = 2.4;
/** Pulled this far out of the list, the page goes back to its place. */
const AWAY_PX = 44;

export interface PagePress {
  /** The pages can be moved, and have a menu. */
  enabled: boolean;
  /** Where the menu of the page opens, or nothing when a page is pulled away under it. */
  menu(id?: string, x?: number, y?: number): void;
  /** The sheets which go with the one that is held. */
  carried(id: string): ReadonlySet<string>;
  /** They go in front of the sheet `before`, or to the end. */
  drop(ids: ReadonlySet<string>, before?: string): void;
}

/**
 * The presses on a list of pages in columns, by a finger or the pencil: held, a page opens its menu, and pulled then, it
 * goes to another place, with the pages of the same sheet and with those chosen. A mouse has its wheel to scroll the list
 * and its second button for the menu: it pulls a page at once.
 */
export function usePageDrag(list: RefObject<HTMLElement | null>, press: PagePress) {
  const enabled = useStableCallback(() => press.enabled), menu = useStableCallback(press.menu);
  const carried = useStableCallback(press.carried), drop = useStableCallback(press.drop);
  useLayoutEffect(() => {
    const root = list.current;
    if (!root) return;
    let timer = 0, frame = 0, last = 0;
    let start: PointerEvent | undefined, source: HTMLElement | undefined, target: HTMLElement | undefined, ghost: HTMLElement | undefined;
    let ids: ReadonlySet<string> = new Set();
    let x = 0, y = 0, left = 0, top = 0, moved = false, open = false;
    /** The click which ends a hold, or comes from a hand beside the pencil, is not one on a page. */
    let swallow = false;
    const cellsOf = () => [...root.querySelectorAll<HTMLElement>("[data-sheet]")];
    const byMouse = () => start?.pointerType === "mouse";

    function reset() {
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      ghost?.remove();
      for (const cell of root!.querySelectorAll<HTMLElement>("[data-lifted]")) delete cell.dataset.lifted;
      delete target?.dataset.destination;
      ghost = source = target = start = undefined;
      moved = open = false;
    }
    /** All cells have one size and lie in rows: the place is found by the numbers, also between two of them. */
    function destination() {
      const cells = cellsOf(), bounds = root!.getBoundingClientRect();
      if (!source || !cells.length || x < bounds.left - AWAY_PX || x > bounds.right + AWAY_PX || y < bounds.top - AWAY_PX || y > bounds.bottom + AWAY_PX) return;
      const columns = getComputedStyle(root!).gridTemplateColumns.split(" ").length;
      const first = cells[0].getBoundingClientRect(), beside = cells[1]?.getBoundingClientRect(), below = cells[columns]?.getBoundingClientRect();
      const step = columns > 1 && beside ? beside.left - first.left : first.width, pitch = below ? below.top - first.top : first.height;
      const column = Math.min(columns - 1, Math.max(0, Math.floor((x - first.left + (step - first.width) / 2) / step)));
      const row = Math.max(0, Math.floor((y - first.top + (pitch - first.height) / 2) / pitch));
      const index = Math.min(cells.length - 1, row * columns + column), box = cells[index].getBoundingClientRect();
      let after = row * columns + column >= cells.length || x >= box.left + box.width / 2, slot = index + Number(after);
      const sheet = cells.map(cell => cell.dataset.sheet!);
      if (slot && sheet[slot - 1] === sheet[slot]) {
        // A sheet of several pages is not parted. They go to the end of it which is nearer.
        const from = sheet.indexOf(sheet[slot]), to = sheet.lastIndexOf(sheet[slot]) + 1;
        after = to - slot < slot - from;
        slot = after ? to : from;
      }
      // They lie there already, one after the other.
      const own = sheet.flatMap((id, i) => ids.has(id) ? [i] : []);
      if (own.length === own[own.length - 1] - own[0] + 1 && slot >= own[0] && slot <= own[own.length - 1] + 1) return;
      return { cell: cells[after ? slot - 1 : slot], after, before: sheet.slice(slot).find(id => !ids.has(id)) };
    }
    function track(now: number) {
      const bounds = root!.getBoundingClientRect(), passed = Math.min(50, now - (last || now));
      last = now;
      const up = Math.min(1, Math.max(0, (bounds.top + EDGE_PX - y) / EDGE_PX)), down = Math.min(1, Math.max(0, (y - bounds.bottom + EDGE_PX) / EDGE_PX));
      if (moved && (up || down)) root!.scrollTop += (down * down - up * up) * SPEED * passed;
      ghost!.style.translate = `${x - left}px ${y - top}px`;
      const next = moved ? destination() : undefined;
      if (target !== next?.cell) { delete target?.dataset.destination; target = next?.cell; }
      const side = next?.after ? "after" : "before";
      if (target && target.dataset.destination !== side) target.dataset.destination = side;
      frame = requestAnimationFrame(track);
    }
    function lift(): boolean {
      const cell = source!, paper = cell.querySelector<HTMLElement>(".notebook-thumb"), id = cell.dataset.sheet!, { pointerId, isTrusted } = start!;
      if (!paper || !cell.isConnected) { reset(); return false; }
      ids = carried(id);
      const own = cellsOf().filter(each => ids.has(each.dataset.sheet!));
      for (const each of own) each.dataset.lifted = "";
      const box = paper.getBoundingClientRect();
      left = x - box.left;
      top = y - box.top;
      ghost = document.createElement("div");
      ghost.className = "notebook-lift";
      ghost.append(paper.cloneNode(true));
      if (own.length > 1) ghost.dataset.count = String(own.length);
      ghost.style.transformOrigin = `${left}px ${top}px`;
      ghost.inert = true;
      (root!.closest(".app-shell") ?? document.body).append(ghost);
      if (isTrusted) try { cell.setPointerCapture(pointerId); } catch { /* It has left the glass already. */ }
      last = 0;
      track(performance.now());
      swallow = !byMouse();
      if (swallow) timer = window.setTimeout(() => { open = true; menu(id, x, y); }, MENU_MS);
      return true;
    }
    function down(event: PointerEvent) {
      // The hand which holds the pencil comes down beside a page as well, and does not make it fall.
      if (start && event.pointerId !== start.pointerId && (ghost || start.pointerType === "pen")) return;
      reset();
      swallow = event.pointerType === "touch" && besidePencil();
      if (swallow || !enabled() || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
      source = event.target.closest<HTMLElement>("[data-sheet]") ?? undefined;
      if (!source) return;
      start = event;
      x = event.clientX;
      y = event.clientY;
      timer = window.setTimeout(lift, LIFT_MS);
    }
    function move(event: PointerEvent) {
      if (!start || event.pointerId !== start.pointerId) return;
      const pulled = moved || Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > MOVE_PX;
      if (pulled && !ghost && !(byMouse() && lift())) { reset(); return; }
      x = event.clientX;
      y = event.clientY;
      if (moved || !pulled) return;
      moved = swallow = true;
      // Smaller on its way, it leaves the place it goes to in sight.
      ghost!.dataset.pulled = "";
      window.clearTimeout(timer);
      if (open) { open = false; menu(); }
    }
    function up(event: PointerEvent) {
      if (!start || event.pointerId !== start.pointerId) return;
      x = event.clientX;
      y = event.clientY;
      const id = source?.dataset.sheet, end = moved ? destination() : undefined, resting = ghost && !moved && !open && !byMouse();
      reset();
      if (resting) menu(id, x, y); else if (end) drop(ids, end.before);
    }
    function cancel(event: Event) { if (!(event instanceof PointerEvent) || event.pointerId === start?.pointerId) reset(); }
    /** Escape gives a pulled page back, as it does a block of the text. The button is let go of later, which is no press on a page. */
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || !moved) return;
      event.preventDefault();
      event.stopPropagation();
      reset();
    }
    function click(event: MouseEvent) {
      if (swallow && event.detail) { event.preventDefault(); event.stopPropagation(); }
      swallow = !!ghost;
    }
    /** The second button of a mouse or a trackpad opens the menu at once. A finger opens it by resting. */
    function context(event: MouseEvent) {
      event.preventDefault();
      const id = event.target instanceof Element && event.target.closest<HTMLElement>("[data-sheet]")?.dataset.sheet;
      if (id && enabled() && !start) menu(id, event.clientX, event.clientY);
    }
    /** The list does not scroll with a page which is pulled, nor under a hand beside the pencil. */
    const hold = (event: TouchEvent) => { if ((ghost || swallow) && event.cancelable) event.preventDefault(); };
    root.addEventListener("pointerdown", down);
    root.addEventListener("click", click, true);
    root.addEventListener("contextmenu", context);
    root.addEventListener("touchmove", hold, { passive: false });
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", escape, true);
    return () => {
      reset();
      root.removeEventListener("pointerdown", down);
      root.removeEventListener("click", click, true);
      root.removeEventListener("contextmenu", context);
      root.removeEventListener("touchmove", hold);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", escape, true);
    };
  }, [list, enabled, menu, carried, drop]);
}

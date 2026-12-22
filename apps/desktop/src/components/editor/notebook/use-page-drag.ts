import { useLayoutEffect, useRef, type RefObject } from "react";
import { useStableCallback } from "@/lib/react/use-stable-callback";

/** A short swipe still scrolls the native list. Only take it over after a stationary hold. */
export function usePageDrag(list: RefObject<HTMLDivElement | null>, enabled: boolean, drop: (from: string, to: string, after: boolean) => void) {
  const move = useStableCallback(drop);
  // The press which ends a drag arrives while the paper is laid out again, and nothing can be dragged. It is never one on a page.
  const suppressClick = useRef(false);
  useLayoutEffect(() => {
    const root = list.current;
    if (!root) return;
    function click(event: MouseEvent) {
      if (suppressClick.current && event.detail) { event.preventDefault(); event.stopPropagation(); }
      suppressClick.current = false;
    }
    root.addEventListener("click", click, true);
    return () => root.removeEventListener("click", click, true);
  }, [list]);
  useLayoutEffect(() => {
    const root = list.current;
    if (!root || !enabled) return;
    let timer = 0, frame = 0;
    let start: PointerEvent | undefined, source: HTMLElement | undefined, target: HTMLElement | null = null;
    let ghost: HTMLElement | undefined;
    let x = 0, y = 0, left = 0, top = 0;

    function reset() {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      ghost?.remove();
      delete source?.dataset.lifted;
      delete target?.dataset.destination;
      ghost = source = start = undefined;
      target = null;
    }
    // A gap may have two visual positions at a line break. Keep the side of the
    // actual cell under the pointer for both the marker and the eventual drop.
    function destination(px: number, py: number) {
      if (!root || !source) return;
      const bounds = root.getBoundingClientRect();
      if (px < bounds.left || px > bounds.right || py < bounds.top || py > bounds.bottom) return;
      const hit = (at: number) => document.elementFromPoint(at, py)?.closest<HTMLElement>("[data-sheet]");
      const gap = parseFloat(getComputedStyle(root).columnGap) || 0;
      const cell = hit(px) ?? hit(px - gap) ?? hit(px + gap);
      if (!cell || !root.contains(cell)) return;
      const box = cell.getBoundingClientRect();
      const after = px >= box.left + box.width / 2;
      const slot = Number(cell.dataset.index) + Number(after);
      const from = Number(source.dataset.index);
      if (slot === from || slot === from + 1) return;
      return { cell, after };
    }
    function track() {
      if (!ghost || !root) return;
      const bounds = root.getBoundingClientRect();
      const dy = y < bounds.top + 52 ? -12 : y > bounds.bottom - 52 ? 12 : 0;
      if (dy) root.scrollTop += dy;
      ghost.style.transform = `translate(${x-left}px, ${y-top}px) rotate(-3deg)`;
      const next = destination(x, y);
      if (target !== next?.cell) {
        delete target?.dataset.destination;
        target = next?.cell ?? null;
      }
      if (target) {
        const side = next?.after ? "after" : "before";
        if (target.dataset.destination !== side) target.dataset.destination = side;
      }
      frame = requestAnimationFrame(track);
    }
    function down(event: PointerEvent) {
      reset();
      suppressClick.current = false;
      if (!event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
      const cell = event.target.closest<HTMLElement>("[data-sheet]");
      if (!cell) return;
      start = event;
      x = event.clientX;
      y = event.clientY;
      timer = window.setTimeout(() => {
        const paper = cell.querySelector<HTMLElement>(".notebook-thumb");
        if (!paper || !cell.isConnected) return;
        source = cell;
        suppressClick.current = true;
        const box = paper.getBoundingClientRect();
        left = x - box.left;
        top = y - box.top;
        ghost = paper.cloneNode(true) as HTMLElement;
        ghost.classList.add("notebook-lift");
        ghost.inert = true;
        root?.parentElement?.append(ghost);
        cell.dataset.lifted = "true";
        if (event.isTrusted) cell.setPointerCapture(event.pointerId);
        track();
      }, 420);
    }
    function drag(event: PointerEvent) {
      if (!start || event.pointerId !== start.pointerId) return;
      x = event.clientX;
      y = event.clientY;
      if (!ghost && Math.hypot(x-start.clientX, y-start.clientY) > 10) reset();
    }
    function up(event: PointerEvent) {
      if (!start || event.pointerId !== start.pointerId) return;
      const from = source?.dataset.sheet;
      const end = destination(event.clientX, event.clientY);
      const to = end?.cell.dataset.sheet;
      reset();
      if (from && end && to && from !== to) {
        event.preventDefault();
        move(from, to, end.after);
      }
    }
    function touch(event: TouchEvent) { if (ghost && event.cancelable) event.preventDefault(); }
    root.addEventListener("pointerdown", down);
    root.addEventListener("touchmove", touch, { passive: false });
    window.addEventListener("pointermove", drag);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", reset);
    window.addEventListener("blur", reset);
    return () => {
      reset();
      root.removeEventListener("pointerdown", down);
      root.removeEventListener("touchmove", touch);
      window.removeEventListener("pointermove", drag);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", reset);
      window.removeEventListener("blur", reset);
    };
  }, [list, enabled, move]);
}

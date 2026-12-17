import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { getTextRunSurfaceByViewDom } from "../text-flow/caret-router";
import { selectEntireTextRun } from "../text-flow/text-run-span";
import type { RenderUnit } from "./types";

// Keep whole problems on both edges of the viewport.
const WINDOW_UNITS = 48;
const MIN_UNITS = 240;

export function openBoundary(units: readonly RenderUnit[], requested: number): number {
  let end = Math.min(units.length, requested);
  const last = units[end - 1];
  if (last && "problem" in last) {
    while (end < units.length) {
      const next = units[end];
      if (!("problem" in next) || next.problem.id !== last.problem.id) break;
      end++;
    }
  }
  return end;
}

export function problemWindow(units: readonly RenderUnit[], position: number) {
  const width = WINDOW_UNITS;
  const requested = Math.max(0, Math.min(units.length - width, Math.floor(position * units.length) - width / 2));
  let start = requested;
  const first = units[start];
  if (first && "problem" in first) {
    while (start > 0) {
      const previous = units[start - 1];
      if (!("problem" in previous) || previous.problem.id !== first.problem.id) break;
      start--;
    }
  }
  return { start, end: openBoundary(units, requested + width) };
}

export function useOpeningWindow(
  docId: string, units: RenderUnit[], enabled: boolean, flow: RefObject<HTMLDivElement | null>,
) {
  const [selectAll, setSelectAll] = useState<HTMLElement | null>(null);
  const [progress, setProgress] = useState({ docId, position: 0 });
  const position = progress.docId === docId ? progress.position : 0;
  const pending = enabled && units.length >= MIN_UNITS && units.some(unit => "problem" in unit)
    && position !== Infinity;
  if (progress.docId !== docId || (!pending && units.length && position !== Infinity)) {
    setProgress({ docId, position: pending || !units.length ? 0 : Infinity });
  }
  const { start, end } = pending ? problemWindow(units, position) : { start: 0, end: units.length };
  const composing = useRef(false);
  const edge = useRef<"start" | "end" | null>(null);
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const mountedUnits = useMemo(() => pending ? units.slice(start, end) : units, [start, end, pending, units]);
  // Cmd+A must include the last problem. Wait for Tiptap's editor registrations,
  // not just the React commit that inserted their shells.
  useEffect(() => {
    const root = flow.current;
    if (!selectAll || !root || pending) return;
    let frame = 0;
    const finish = () => {
      if (root.contains(selectAll) && selectAll === root.ownerDocument.activeElement) {
        const waiting = Array.from(root.querySelectorAll(".text-flow-shell"))
          .some(shell => !shell.querySelector(".ProseMirror"));
        if (waiting) {
          frame = window.requestAnimationFrame(finish);
          return;
        }
        const handle = getTextRunSurfaceByViewDom(selectAll);
        if (handle) selectEntireTextRun(handle.editor);
      }
      setSelectAll(null);
    };
    frame = window.requestAnimationFrame(finish);
    const cancel = () => {
      window.cancelAnimationFrame(frame);
      setSelectAll(null);
    };
    root.addEventListener("beforeinput", cancel, true);
    root.addEventListener("pointerdown", cancel, true);
    root.addEventListener("keydown", cancel, true);
    return () => {
      window.cancelAnimationFrame(frame);
      root.removeEventListener("beforeinput", cancel, true);
      root.removeEventListener("pointerdown", cancel, true);
      root.removeEventListener("keydown", cancel, true);
    };
  }, [flow, pending, selectAll]);


  useLayoutEffect(() => {
    const root = flow.current;
    const scroller = root?.closest<HTMLElement>(".editor-canvas");
    const canvas = root?.closest<HTMLElement>(".page-canvas");
    const mode = root?.closest<HTMLElement>(".page-mode");
    if (!root || !scroller || !canvas || !mode) return;
    const destination = edge.current;
    let focusFrame = 0;
    if (destination) {
      let attempts = 0;
      const focusEdge = () => {
        if (edge.current !== destination) return;
        const surfaces = root.querySelectorAll(".ProseMirror");
        const target = destination === "start" ? surfaces[0] : surfaces[surfaces.length - 1];
        const handle = target && getTextRunSurfaceByViewDom(target);
        if (handle && !root.querySelector(".text-flow-shell:not(:has(.ProseMirror))")) {
          edge.current = null;
          handle.editor.commands.focus(destination);
          // Focus can precede the first measured page breaks in the new window.
          focusFrame = requestAnimationFrame(() => {
            focusFrame = requestAnimationFrame(() => {
              if (target === root.ownerDocument.activeElement) target.scrollIntoView({ block: "nearest" });
            });
          });
        } else if (++attempts < 60) {
          focusFrame = requestAnimationFrame(focusEdge);
        } else {
          edge.current = null;
        }
      };
      focusFrame = requestAnimationFrame(focusEdge);
    }
    const previous = anchor.current;
    anchor.current = null;
    if (previous) {
      const same = root.querySelector<HTMLElement>(`[data-flow-unit-id="${CSS.escape(previous.id)}"]`);
      if (same) scroller.scrollTop += same.getBoundingClientRect().top - previous.top;
    }
    if (!pending) return () => cancelAnimationFrame(focusFrame);
    let frame = 0;

    const update = () => {
      frame = 0;
      if (composing.current || root.querySelector("[data-text-run-span]")) return;
      const viewport = scroller.getBoundingClientRect();
      const bounds = canvas.getBoundingClientRect();
      const center = viewport.top + scroller.clientHeight / 2;
      const nearTop = start > 0 && center < bounds.top + scroller.clientHeight;
      const nearBottom = end < units.length && center > bounds.bottom - scroller.clientHeight;
      if (!nearTop && !nearBottom) return;
      const box = mode.getBoundingClientRect();
      const target = Math.max(0, Math.min(1, (center - box.top) / box.height));
      const next = problemWindow(units, target);
      if (next.start === start && next.end === end) return;
      const current = Array.from(root.children).find(child => {
        const rect = child.getBoundingClientRect();
        return rect.bottom >= viewport.top && rect.top <= viewport.bottom;
      });
      const id = current?.getAttribute("data-flow-unit-id");
      if (current && id) anchor.current = { id, top: current.getBoundingClientRect().top };
      setProgress({ docId, position: target });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const begin = () => { composing.current = true; };
    const finish = () => { composing.current = false; schedule(); };
    const command = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const primary = e.metaKey || e.ctrlKey;
      if (primary && !e.shiftKey && (e.key === "End" || e.key === "Home" ||
        (e.metaKey && (e.key === "ArrowDown" || e.key === "ArrowUp")))) {
        e.preventDefault();
        e.stopPropagation();
        const last = e.key === "End" || e.key === "ArrowDown";
        const destination = last ? "end" : "start";
        if (last ? end === units.length : start === 0) {
          const surfaces = root.querySelectorAll(".ProseMirror");
          const target = surfaces[last ? surfaces.length - 1 : 0];
          if (target) getTextRunSurfaceByViewDom(target)?.editor.commands.focus(destination);
        } else {
          edge.current = destination;
          setProgress({ docId, position: last ? 1 : 0 });
        }
        scroller.scrollTop = last ? scroller.scrollHeight : 0;
        return;
      }
      if (primary && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "a"
        && e.target instanceof HTMLElement && e.target.matches(".ProseMirror")
        && getTextRunSurfaceByViewDom(e.target)) {
        e.preventDefault();
        e.stopPropagation();
        setSelectAll(e.target);
        setProgress({ docId, position: Infinity });
      }
    };
    scroller.addEventListener("scroll", schedule);
    root.addEventListener("compositionstart", begin, true);
    root.addEventListener("compositionend", finish, true);
    root.addEventListener("keydown", command, true);
    return () => {
      cancelAnimationFrame(focusFrame);
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", schedule);
      root.removeEventListener("compositionstart", begin, true);
      root.removeEventListener("compositionend", finish, true);
      root.removeEventListener("keydown", command, true);
    };
  }, [docId, end, flow, pending, start, units]);
  return { mountedUnits, start, remaining: units.length - end };
}

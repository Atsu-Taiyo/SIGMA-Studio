import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { getTextRunSurfaceByViewDom } from "../text-flow/caret-router";
import { selectEntireTextRun } from "../text-flow/text-run-span";
import type { RenderUnit } from "./types";

// Keep whole problems on both edges of the viewport.
const WINDOW_UNITS = 28;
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
  docId: string, units: RenderUnit[], enabled: boolean, flow: RefObject<HTMLDivElement | null>, notebook = false,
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
  // The persistent workspace attaches and sizes the paper in its first
  // commit. Mount the measurement DOM only once the host has that size.
  const [ready, setReady] = useState<string | null>(null);
  const preparing = pending && !notebook && ready !== docId;
  // Mount the notebook paragraphs alongside the first Tiptap content. Measuring only
  // the offscreen half first moves split lines by a WebKit layout rounding step.
  const mounting = pending && notebook && ready !== docId;
  useEffect(() => {
    if (mounting) queueMicrotask(() => setReady(docId));
  }, [docId, mounting]);
  useEffect(() => {
    if (!preparing) return;
    const frame = requestAnimationFrame(() => setReady(docId));
    return () => cancelAnimationFrame(frame);
  }, [docId, preparing]);
  const composing = useRef(false);
  const edge = useRef<"start" | "end" | null>(null);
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
    if (!root || !scroller) return;
    const destination = edge.current;
    let focusFrame = 0;
    if (destination) {
      let attempts = 0;
      const focusEdge = () => {
        if (edge.current !== destination) return;
        const surfaces = root.querySelectorAll('.ProseMirror[contenteditable="true"]');
        const target = destination === "start" ? surfaces[0] : surfaces[surfaces.length - 1];
        const handle = target && getTextRunSurfaceByViewDom(target);
        if (handle && !root.querySelector(".text-flow-shell:not([data-measured-text]):not(:has(.ProseMirror))")) {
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
    if (!pending) return () => cancelAnimationFrame(focusFrame);
    let frame = 0;

    const update = () => {
      frame = 0;
      if (composing.current || root.querySelector("[data-text-run-span]")) return;
      const viewport = scroller.getBoundingClientRect();
      // The entire flow remains measured. Find the unit at the actual viewport,
      // including the displacements that placeFlow applied across page gaps.
      const center = viewport.top + scroller.clientHeight / 2;
      const children = root.children;
      if (children.length !== units.length) return;
      let left = 0;
      let right = children.length;
      while (left < right) {
        const mid = (left + right) >> 1;
        if (children[mid].getBoundingClientRect().bottom < center) left = mid + 1;
        else right = mid;
      }
      if ((start === 0 || left >= start + 7) && (end === units.length || left < end - 7)) return;
      const target = left / units.length;
      const next = problemWindow(units, target);
      if (next.start !== start || next.end !== end) setProgress({ docId, position: target });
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
          const surfaces = root.querySelectorAll('.ProseMirror[contenteditable="true"]');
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
  return { start, end, pending, preparing, mounting };
}

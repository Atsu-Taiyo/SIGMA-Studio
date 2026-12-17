import { useEffect, useMemo, useState, type RefObject } from "react";
import { getTextRunSurfaceByViewDom } from "../text-flow/caret-router";
import { selectEntireTextRun } from "../text-flow/text-run-span";
import type { RenderUnit } from "./types";

// Open a complete prefix, never half a problem. Remaining units retain their
// canonical order and are mounted once. A focused editor must never be recycled.
const FIRST_UNITS = 48;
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

export function useOpeningWindow(
  docId: string, units: RenderUnit[], enabled: boolean, flow: RefObject<HTMLDivElement | null>, selectedId: string | null,
) {
  const [selectAll, setSelectAll] = useState<HTMLElement | null>(null);
  const [progress, setProgress] = useState(() => ({ docId, limit: FIRST_UNITS }));
  const limit = progress.docId === docId ? progress.limit : FIRST_UNITS;
  const candidate = enabled && units.length >= MIN_UNITS && units.some(unit => "problem" in unit)
    ? openBoundary(units, limit) : units.length;
  const end = candidate < units.length && selectedId && units.slice(candidate).some(unit =>
    unit.id === selectedId || ("problem" in unit && unit.problem.id === selectedId)
      || ("blocks" in unit && unit.blocks.some(block => block.id === selectedId)))
    ? units.length : candidate;
  const pending = end < units.length;
  // Once complete, even a large paste or leaving search must not recycle editors.
  if (progress.docId !== docId || (!pending && units.length && limit !== Infinity)) {
    setProgress({ docId, limit: pending || !units.length ? FIRST_UNITS : Infinity });
  }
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

  useEffect(() => {
    if (!pending) return;
    const root = flow.current;
    if (!root) return;
    let timer = 0;
    let cancelled = false;
    const advance = () => {
      if (cancelled) return;
      setProgress(current => current.docId === docId && current.limit <= end
        ? { docId, limit: end + FIRST_UNITS } : current);
    };
    const postpone = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(advance, 2500);
    };
    const complete = () => setProgress({ docId, limit: Infinity });
    const command = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const primary = e.metaKey || e.ctrlKey;
      if (primary && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "a"
        && e.target instanceof HTMLElement && e.target.matches(".ProseMirror")
        && getTextRunSurfaceByViewDom(e.target)) {
        e.preventDefault();
        e.stopPropagation();
        setSelectAll(e.target);
      }
      if ((primary && !["Control", "Meta"].includes(e.key)) || e.key === "End") complete();
    };
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) advance();
    }, { rootMargin: "50% 0px" });
    if (root.lastElementChild) observer.observe(root.lastElementChild);
    postpone();
    root.addEventListener("input", postpone, true);
    root.addEventListener("keydown", command, true);
    return () => {
      window.clearTimeout(timer);
      cancelled = true;
      observer.disconnect();
      root.removeEventListener("input", postpone, true);
      root.removeEventListener("keydown", command, true);
    };
  }, [docId, end, flow, limit, pending, progress.docId, units.length]);
  return useMemo(() => pending ? units.slice(0, end) : units, [end, pending, units]);
}

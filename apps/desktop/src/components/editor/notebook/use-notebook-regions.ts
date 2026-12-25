import { useContext, useLayoutEffect, useMemo, type RefObject } from "react";
import type { Editor } from "@tiptap/core";
import { commitInlineMathDrafts } from "@/components/tiptap/inline-math-draft-commit";
import { enablePageRunningRegion, type PageLayout, type PageMetrics } from "@/features/document";
import { useStableCallback } from "@/lib/react/use-stable-callback";
import { getPageDoubleTapHit } from "../page-canvas/pointer-model";
import { getPagePointerContext } from "../page-canvas/pointer-targets";
import type { RunningRegionKind } from "../page-canvas/types";
import { NotebookPreferences } from "./NotebookPreferences";
import { toolStore } from "./tool-state";

const EDIT_REGION = "notebook-edit-region";
/** A header or a footer has closed. The caret goes with it, and WebKit tells nobody (`focusout`) when what has the focus is taken out of the page. */
export const REGION_CLOSED = "notebook-region-closed";

export function notebookRegionAt(canvas: HTMLDivElement, { clientX, clientY }: { clientX: number; clientY: number }, layout: PageLayout, metrics: PageMetrics, pageCount: number) {
  const point = getPagePointerContext({ canvas, clientX, clientY, metrics, pageCount, pageHeightPx: metrics.page.heightPx });
  const hit = point && getPageDoubleTapHit(point, layout, metrics);
  return hit?.type === "runningRegion" ? hit : null;
}

export function requestNotebookRegion(canvas: HTMLElement, kind: RunningRegionKind, page: number) {
  canvas.dispatchEvent(new CustomEvent(EDIT_REGION, { detail: { kind, page } }));
}

/** Enter the ordinary page editor after a tap, never at the start of scrolling or drawing. */
export function useNotebookRegions({ canvasRef, writable, metrics, pageCount, layout, editing, edit, enable }: {
  canvasRef: RefObject<HTMLDivElement | null>;
  writable: boolean;
  metrics: PageMetrics;
  pageCount: number;
  layout: PageLayout;
  editing: RunningRegionKind | null;
  edit(kind: RunningRegionKind | null, page?: number): void;
  enable(kind: RunningRegionKind, page: number): void;
}) {
  const tablet = !!useContext(NotebookPreferences);
  const open = useStableCallback((kind: RunningRegionKind, page: number) => {
    if (layout[kind]?.enabled) edit(kind, page);
    else enable(kind, page);
  });
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!tablet || !writable || !canvas) return;
    const store = toolStore();
    // Body pointer-down unmounts the region before the MathLive blur can commit.
    const commitMath = () => {
      const editor = canvas.querySelector<HTMLElement & { editor?: Editor }>(".page-running-direct-flow .ProseMirror")?.editor;
      if (editor && !editor.isDestroyed) commitInlineMathDrafts(editor);
    };
    const beforeBody = (event: PointerEvent) => {
      if (event.target instanceof Element && surface?.contains(event.target) &&
        !event.target.closest(".page-running-editor-band.editing, .page-running-options")) commitMath();
    };
    const leave = editing && store.subscribe(() => {
      if (store.get().tool !== "text") {
        commitMath();
        edit(null);
      }
    });
    const request = (event: Event) => {
      const { kind, page } = (event as CustomEvent<{ kind: RunningRegionKind; page: number }>).detail;
      if (editing) commitMath();
      open(kind, page);
      requestAnimationFrame(() => canvas.querySelector(".page-running-editor-band.editing")?.scrollIntoView({ block: "center", inline: "nearest" }));
    };
    const surface = canvas.closest<HTMLElement>(".editor-canvas");
    if (editing) canvas.ownerDocument.addEventListener("pointerdown", beforeBody, true);
    canvas.addEventListener(EDIT_REGION, request);
    return () => {
      leave?.();
      canvas.ownerDocument.removeEventListener("pointerdown", beforeBody, true);
      canvas.removeEventListener(EDIT_REGION, request);
      if (editing) canvas.dispatchEvent(new Event(REGION_CLOSED));
    };
  }, [canvasRef, edit, editing, open, tablet, writable]);

  // Only the tapped page gets an empty editor. The first block change enables
  // the region through the normal text flow, without a separate undo entry.
  const draft = useMemo(() => {
    if (!tablet || !writable || !editing || layout[editing]?.enabled) return null;
    const region = enablePageRunningRegion(layout, editing)[editing];
    if (!region) return null;
    const first = region.blocks[0];
    const blocks = first?.type === "paragraph" ? [{ ...first, children: [] }] : [];
    return { ...layout, [editing]: { ...region, blocks, pageContents: undefined } };
  }, [tablet, writable, editing, layout]);

  if (!tablet || !writable) return { draft, tapNotebookRegion: undefined };
  const tapNotebookRegion = (event: React.MouseEvent<HTMLDivElement>) => {
    const canvas = event.currentTarget;
    const target = event.target;
    if (!canvas.closest('[data-notebook-tool="text"]') || !(target instanceof Element) || !canvas.contains(target)
      || target.closest("button, a, input, .page-running-options, .page-running-direct-editor, [data-notebook-control], [data-overlay-shape-id]")) return;
    const hit = notebookRegionAt(canvas, event, layout, metrics, pageCount);
    if (hit) edit(hit.kind, hit.pageNumber);
    else if (editing) edit(null);
  };
  return { draft, tapNotebookRegion };
}

import type { Editor } from "@tiptap/core";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { commitInlineMathDrafts } from "@/components/tiptap/inline-math-draft-commit";
import { requestInlineMathEdit } from "@/components/tiptap/inline-math-edit-request";
import { Button } from "@/components/ui/Button";
import type { OverlayShape, SigmaDocument } from "@/features/document";
import { getShapeBounds, getShapeRotation, getShapeRotationPivot } from "@/features/drawing";
import { useT } from "@/lib/i18n/react";
import { createId } from "@/lib/id";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { FloatingEditorToolbar } from "../overlay-canvas/floating-editor-toolbar";
import { composeShapeTransform } from "../overlay-canvas/shape-renderer";
import { OverlayTableShapeEditor } from "../overlay-canvas/table-shape-editor";
import { formatTextEditor } from "../overlay-canvas/text-format";
import { OverlayTextShapeEditor } from "../overlay-canvas/text-shape-editor";
import { findOverlayShapeElement } from "../page-canvas/comment-geometry";
import { reshaped } from "./figures";
import { TextFormatPanel } from "./TextFormatPanel";
import type { TextPage } from "./TextFormatRows";
import { textFormatFor, type TextFormat } from "./text-format";

type Part = Extract<OverlayShape, { type: "tableShape" | "text" }>;
type Change = (change: (doc: SigmaDocument) => SigmaDocument, options: { historyGroup: string } | { coalesce: true }) => boolean;

/** The paper and the live editor share the canvas transform. Only the editor receives touches. */
export function NotebookShapeEditor({ shape, canvas, commit, toolbar, close }: {
  shape: Part; canvas: HTMLElement; commit: Change; close(): void;
  /** What the toolbar of the editor knows of the text at the caret, which it hears of from here as well. */
  toolbar?: TextFormat;
}) {
  const t = useT("editor");
  const historyGroup = useMemo(() => createId("note_edit"), []);
  const layer = useRef<HTMLDivElement>(null);
  const active = useRef<Editor | undefined>(undefined);
  const opened = useRef(false);
  const composing = useRef(false);
  const id = shape.id;

  useLayoutEffect(() => {
    const paper = findOverlayShapeElement(canvas, id);
    paper?.setAttribute("data-notebook-editing", "");
    return () => paper?.removeAttribute("data-notebook-editing");
  }, [canvas, id]);

  useLayoutEffect(() => {
    const root = layer.current;
    const view = canvas.closest<HTMLElement>(".editor-canvas");
    if (!root || !view) return;
    const viewport = window.visualViewport;
    let frame = 0;
    const reveal = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const focused = document.activeElement;
        if (!focused || !root.contains(focused)) return;
        const cell = (focused.closest("td") ?? focused).getBoundingClientRect();
        const top = Math.max(viewport?.offsetTop ?? 0, view.getBoundingClientRect().top) + 80;
        const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight) - 24;
        if (cell.bottom > bottom) view.scrollTop += cell.bottom - bottom;
        else if (cell.top < top) view.scrollTop += cell.top - top;
      });
    };
    root.addEventListener("focusin", reveal);
    viewport?.addEventListener("resize", reveal);
    viewport?.addEventListener("scroll", reveal);
    return () => {
      cancelAnimationFrame(frame);
      root.removeEventListener("focusin", reveal);
      viewport?.removeEventListener("resize", reveal);
      viewport?.removeEventListener("scroll", reveal);
    };
  }, [canvas]);

  // A math input owns its draft until blur. Flush it before the cell disappears or the host takes a snapshot.
  useLayoutEffect(() => {
    const flush = () => {
      const editor = active.current;
      if (editor && !editor.isDestroyed && !editor.view.composing) flushSync(() => commitInlineMathDrafts(editor));
    };
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      const editor = active.current;
      if (!editor || editor.isDestroyed) return;
      // Switching cells unmounts the old editor on pointerdown, before WebKit would normally blur it.
      if (composing.current && event.target.closest(".notebook-shape-editor td") && !editor.view.dom.contains(event.target)) {
        editor.view.dom.blur();
        if (composing.current) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
      }
      if (event.target.closest(".ML__keyboard") || (editor.view.dom.contains(event.target) && event.target.closest(".inline-math-node"))) return;
      flush();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("sigma-flush", flush, true);
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("sigma-flush", flush, true);
      window.removeEventListener("pagehide", flush);
      // A press on the paper is taken by the pen before `outside` hears of it, and closes this editor.
      const editor = active.current;
      if (editor && !editor.isDestroyed) commitInlineMathDrafts(editor);
    };
  }, []);

  const change = (by: (current: Part) => Part, measured = false) => commit(doc => {
    const shapes = inkShapes(doc);
    const current = shapes.find(s => s.id === id);
    if (current?.type !== "tableShape" && current?.type !== "text") return doc;
    const next = by(current);
    return next === current ? doc : withInkShapes(doc, shapes.map(s => s === current ? next : s));
  }, measured ? { coalesce: true } : { historyGroup });
  const block = shape.type === "text" && shape.props.blocks.length === 1 ? shape.props.blocks[0] : undefined;
  const only = block?.type === "paragraph" && block.children.length === 1 ? block.children[0] : undefined;
  const formula = only?.type === "mathInline" ? only : undefined;
  const focus = (editor: Editor) => {
    active.current = editor;
    if (opened.current || shape.type !== "text") return;
    opened.current = true;
    if (!formula) return;
    // On an iPad the editor takes the focus at once and again in the next frame. The formula has to come after both.
    requestAnimationFrame(() => requestAnimationFrame(() => { if (!editor.isDestroyed) requestInlineMathEdit(editor, formula.id); }));
  };
  const finish = () => {
    if (composing.current) return;
    const selection = window.getSelection();
    if (selection && layer.current?.contains(selection.anchorNode)) selection.removeAllRanges();
    close();
  };
  const [page, setPage] = useState<TextPage>();
  /** The toolbar does not reach this editor: what is chosen in the panel goes to it straight. As there, a cell has neither lists nor a height of its lines. */
  const format = toolbar && textFormatFor(toolbar, (command, value) => {
    if (active.current && !active.current.isDestroyed) formatTextEditor(active.current, command, value);
  }, { canBlockStructure: shape.type === "text" });
  const box = getShapeBounds(shape), pivot = getShapeRotationPivot(shape);
  return <>{format && page && <TextFormatPanel canvas={canvas} format={shape.type === "text" ? format : { ...format, setLineHeight: undefined }} page={page} open={setPage} close={() => setPage(undefined)}/>}
    {createPortal(
    <div className="notebook-shape-editor" data-shape={formula ? "formula" : shape.type} data-notebook-control="" ref={layer}
      style={{ left: box.x, top: box.y, width: box.w, height: box.h,
        transform: composeShapeTransform(getShapeRotation(shape), null, shape.flipX, shape.flipY),
        transformOrigin: `${pivot.x - box.x}px ${pivot.y - box.y}px` }}
      onCompositionStartCapture={() => { composing.current = true; }}
      onCompositionEndCapture={() => { composing.current = false; }}>
      {shape.type === "tableShape" ? (
        <OverlayTableShapeEditor shape={shape} editing onFocus={focus}
          touchControls={{ finish: t("notebook.finish"), menu: t("notebook.tableActions"), close: finish, format: { label: t("notebook.format"), open: () => setPage("all") } }}
          onChange={(_, table) => change(s => s.type === "tableShape" ? { ...s, props: { ...s.props, table } } : s)}
          onResize={(_, { x, y, w, h, table }) => change(s => s.type === "tableShape" ? reshaped(s, {
            ...s, x: x === undefined ? s.x : s.x + x - shape.x, y: y === undefined ? s.y : s.y + y - shape.y,
            props: { ...s.props, w, h, table },
          }) : s)}/>
      ) : <>
        <svg className="notebook-outline" aria-hidden="true"><rect width="100%" height="100%"/></svg>
        <OverlayTextShapeEditor shape={shape} editing showSpaceHandle={false} externalRevision={0} onFocus={focus} onCancel={finish}
          onChange={(_, blocks) => change(s => s.type === "text" ? { ...s, props: { ...s.props, blocks } } : s)}
          onMeasuredHeight={(_, h, options) => {
            if (!options?.preview) change(s => s.type === "text" && s.props.h !== h ? { ...s, props: { ...s.props, h } } : s, true);
          }}/>
        <FloatingEditorToolbar className="overlay-table-floating-toolbar" anchorRef={layer} aboveAnchor position={{ x: 0, y: 0 }}>
          {!formula && <Button tone="ghost" onMouseDown={e => e.preventDefault()} onClick={() => setPage("all")}>{t("notebook.format")}</Button>}
          <Button tone="ghost" onClick={finish}>{t("notebook.finish")}</Button>
        </FloatingEditorToolbar>
      </>}
    </div>, canvas)}</>;
}

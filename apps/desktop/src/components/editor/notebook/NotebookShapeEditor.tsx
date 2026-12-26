import type { Editor } from "@tiptap/core";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { commitInlineMathDrafts } from "@/components/tiptap/inline-math-draft-commit";
import { requestInlineMathEdit } from "@/components/tiptap/inline-math-edit-request";
import { IconButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { normalizeOverlayGroups, syncChartDataSnapshots, type OverlayShape, type SigmaDocument } from "@/features/document";
import { getCalloutTextRect, getShapeBounds, getShapeRotation, getShapeRotationPivot, isOverlayRichTextShape, textBoxSpan, type TextBoxPaper } from "@/features/drawing";
import { useT } from "@/lib/i18n/react";
import { createId } from "@/lib/id";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { FloatingEditorToolbar } from "../overlay-canvas/floating-editor-toolbar";
import { composeShapeTransform } from "../overlay-canvas/shape-renderer";
import type { TablePull } from "../overlay-canvas/shape-editor-types";
import { OverlayTableShapeEditor } from "../overlay-canvas/table-shape-editor";
import { formatTextEditor } from "../overlay-canvas/text-format";
import { OverlayTextShapeEditor } from "../overlay-canvas/text-shape-editor";
import { measuredShapeHeight } from "../overlay-canvas/text-shape-measure";
import { findOverlayShapeElement } from "../page-canvas/comment-geometry";
import { seenLine } from "./bottom-room";
import { figureArea, reshaped } from "./figures";
import { onScreen } from "./SelectionBar";
import { SelectionChrome } from "./SelectionFrame";
import { TextFormatPanel } from "./TextFormatPanel";
import type { TextPage } from "./TextFormatRows";
import { TextIsland, type LetterActions } from "./TextIsland";
import type { SendFormat, TextBox, TextFormat } from "./text-format";
import { sizedBox, type BoxSize } from "./use-box-sizes";
import { onceConverted } from "./use-text-boxes";

type Part = Extract<OverlayShape, { type: "tableShape" | "text" | "callout" }>;
/** A figure with text to be written. */
export const isWritten = (shape?: OverlayShape): shape is Part => !!shape && ["tableShape", "text", "callout"].includes(shape.type);
/** Where the text lies. The bubble around it stays on the paper, and grows there with what is written. */
function writtenBox(shape: Part) {
  if (shape.type !== "callout") return getShapeBounds(shape);
  const { x, y, w, h } = getCalloutTextRect(shape);
  return { x: shape.x + x, y: shape.y + y, w, h };
}
type Change = (change: (doc: SigmaDocument) => SigmaDocument, options: { historyGroup: string } | { coalesce: true }) => boolean;

/** The paper and the live editor share the canvas transform. Only the editor receives touches. */
export function NotebookShapeEditor({ shape: noted, paper, canvas, scale, commit, toolbar, letters, close, chart }: {
  shape: Part; canvas: HTMLElement; scale: number; commit: Change; close(): void;
  /** Where a box with text breaks its lines (`linesEndAt`). */
  paper?: TextBoxPaper;
  /** Makes a chart of the table instead of writing in it. */
  chart(): void;
  /** What the toolbar of the editor knows of the text at the caret, which it hears of from here as well. */
  toolbar?: TextFormat;
  letters?: LetterActions;
}) {
  const t = useT("editor"), common = useT("common");
  const historyGroup = useMemo(() => createId("note_edit"), []);
  const layer = useRef<HTMLDivElement>(null);
  const active = useRef<Editor | undefined>(undefined);
  const opened = useRef(false);
  const composing = useRef(false);
  /** What a formula makes of the box while it is being written. The note does not have it yet, nor that size. */
  const [shown, show] = useState<BoxSize & { of: Part["props"] }>();
  /** The table as a finger has pulled it so far. The note hears of it when that has left: two which zoom the paper leave nothing to undo. */
  const [pulled, setPulled] = useState<{ of: Part["props"]; table: Part }>();
  const shape = useMemo(() => pulled?.of === noted.props ? pulled.table : shown?.of === noted.props && isOverlayRichTextShape(noted) ? sizedBox(noted, shown) : noted,
    [noted, pulled, shown]);
  /** The box after a change which is not drawn yet: more may be written before that. */
  const ahead = useRef<{ of: Part; box: Part }>(undefined);
  const now = () => ahead.current?.of === shape ? ahead.current.box : shape;
  const { id, type } = shape;

  useLayoutEffect(() => {
    const paper = findOverlayShapeElement(canvas, id);
    paper?.setAttribute("data-notebook-editing", type);
    return () => paper?.removeAttribute("data-notebook-editing");
  }, [canvas, id, type]);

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
        const bottom = seenLine() - 24;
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
      if (event.target.closest(".ML__keyboard, .inline-math-tex-popover") || (editor.view.dom.contains(event.target) && event.target.closest(".inline-math-node"))) return;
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
    if (!isWritten(current)) return doc;
    const next = by(current);
    ahead.current = { of: shape, box: { ...now(), props: next.props } as Part };
    if (next === current) return doc;
    const changed = shapes.map(s => s === current ? next : s);
    // A formula can resize its label. Keep the apparatus bounds identical before and after reload.
    if (next.type === "text" && next.parentId) return withInkShapes(doc, normalizeOverlayGroups(changed));
    // A chart keeps the data of its table, for the time when the table is gone.
    return withInkShapes(doc, next.type === "tableShape" ? syncChartDataSnapshots(changed) : changed);
  }, measured ? { coalesce: true } : { historyGroup });
  const resize = (by: (table: Part) => Part, pull?: TablePull) => {
    setPulled(pull === "held" ? { of: noted.props, table: by(noted) } : undefined);
    if (!pull) change(by);
  };
  /** The text needs a box of this size: that in the note, or with a formula which is still being written (`preview`). */
  const measured = (size: (box: TextBox) => BoxSize, preview?: boolean) => {
    if (!preview) { show(undefined); change(s => isOverlayRichTextShape(s) ? sizedBox(s, size(s)) : s, true); return; }
    const current = now();
    if (!isOverlayRichTextShape(current)) return;
    const box = sizedBox(current, size(current));
    if (box === current) return;
    ahead.current = { of: shape, box };
    show({ of: noted.props, w: box.props.w, h: box.props.h });
  };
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
  const box = writtenBox(shape), pivot = getShapeRotationPivot(shape);
  const send: SendFormat = (command, value) => onceConverted(() => { if (active.current && !active.current.isDestroyed) formatTextEditor(active.current, command, value); });
  return <>{toolbar && page && <TextFormatPanel canvas={canvas} toolbar={toolbar} cell={shape.type === "tableShape"} page={page} open={setPage} close={() => setPage(undefined)} send={send}/>}
    {createPortal(<>
    <div className="notebook-shape-editor" data-shape={formula ? "formula" : shape.type} data-notebook-control="" ref={layer}
      style={{ left: box.x, top: box.y, width: box.w, height: box.h,
        transform: composeShapeTransform(getShapeRotation(shape), null, shape.flipX, shape.flipY),
        transformOrigin: `${pivot.x - box.x}px ${pivot.y - box.y}px` }}
      onCompositionStartCapture={() => { composing.current = true; }}
      onCompositionEndCapture={() => { composing.current = false; }}>
      {shape.type === "tableShape" ? (
        <OverlayTableShapeEditor shape={shape} editing onFocus={focus} onCreateChart={chart}
          touchControls={{ finish: common("actions.close"), menu: t("notebook.tableActions"), close: finish, format: { label: t("notebook.format"), open: () => setPage("all") } }}
          onChange={(_, table, pull) => resize(s => s.type === "tableShape" ? { ...s, props: { ...s.props, table } } : s, pull)}
          onResize={(_, { x, y, w, h, table }, pull) => resize(s => s.type === "tableShape" ? reshaped(s, {
            ...s, x: x === undefined ? s.x : s.x + x - noted.x, y: y === undefined ? s.y : s.y + y - noted.y,
            props: { ...s.props, w, h, table },
          }) : s, pull)}/>
      ) : <>
        <OverlayTextShapeEditor shape={shape} editing showSpaceHandle={false} openReactionOnFocus={false} externalRevision={0} onFocus={focus} onCancel={finish}
          getTextBoxSpan={() => textBoxSpan(now(), paper)}
          // As high as it was shown: nothing is measured any more where this editor closes with a formula.
          onChange={(_, blocks, w) => change(s => isOverlayRichTextShape(s) ? sizedBox({ ...s, props: { ...s.props, blocks } } as typeof s, { w, h: now().props.h }) : s)}
          onMeasuredWidth={(_, w, options) => measured(() => ({ w }), options?.preview)}
          onMeasuredHeight={(_, h, options) => measured(box => ({ h: box.type === "callout" ? measuredShapeHeight(box, h) : h }), options?.preview)}/>
        {(formula || !toolbar) && <FloatingEditorToolbar className="overlay-table-floating-toolbar" anchorRef={layer} aboveAnchor position={{ x: 0, y: 0 }}>
          <IconButton tone="ghost" label={common("actions.close")} onClick={finish}><Icon name="close"/></IconButton>
        </FloatingEditorToolbar>}
      </>}
    </div>
    <SelectionChrome chosen={[shape]} area={figureArea(shape)} scale={scale} locked/>
    {toolbar && !page && !formula && shape.type !== "tableShape" && <TextIsland canvas={canvas} scale={scale} toolbar={toolbar} send={send} letters={letters} more={() => setPage("all")} close={finish}
      around={() => onScreen(canvas, figureArea(shape), scale)}/>}
    </>, canvas)}</>;
}

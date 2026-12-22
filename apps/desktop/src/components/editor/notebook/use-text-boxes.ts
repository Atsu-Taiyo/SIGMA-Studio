import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { createId } from "@/lib/id";
import { inlineNodesToPlainText, removeShapes, type OverlayShape, type PageLayout, type SigmaDocument } from "@/features/document";
import { getPageMetrics } from "@/features/document/application/page-layout";
import { getTextShapeLineHeightPx } from "@/features/drawing/text-shape-font";
import { canvasSpace } from "./ink-geometry";

/** What the editor offers for the text boxes on the paper. */
export interface TextBoxes {
  /** A box is being written in. */
  busy(): boolean;
  /** Ends the writing and the selection. */
  release(): void;
  /** Writes in the box at the point, or begins a new one there (canvas space). */
  write(point: { x: number; y: number }): void;
}
type Change = (change: (doc: SigmaDocument) => SigmaDocument, options?: { coalesce?: boolean }) => boolean;
type TextShape = Extract<OverlayShape, { type: "text" }>;

const TAP_PX = 8;
/** A new box is two lines wide before anything is written, so that the caret is seen. */
const START_WIDTH = getTextShapeLineHeightPx("m") * 2;
/** Without a margin on the right the text stops this far before the edge of the paper. */
const EDGE_PX = 16;

const shapesOf = (doc: SigmaDocument) => doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
const isText = (shape: OverlayShape): shape is TextShape => shape.type === "text";
const blank = (shape: TextShape) => shape.props.blocks.every(block =>
  "children" in block && Array.isArray(block.children) && !inlineNodesToPlainText(block.children).trim());
const element = (canvas: HTMLElement, id: string) => canvas.querySelector<HTMLElement>(`[data-overlay-shape-id="${CSS.escape(id)}"]`);
const writingIn = (canvas: HTMLElement, id: string) => !!element(canvas, id)?.contains(document.activeElement);
const withShapes = (doc: SigmaDocument, change: (all: OverlayShape[]) => OverlayShape[]): SigmaDocument => {
  const overlay = doc.pageLayout?.overlay;
  if (!doc.pageLayout || !overlay?.overlaySnapshot) return doc;
  return { ...doc, pageLayout: { ...doc.pageLayout, overlay: { ...overlay,
    overlaySnapshot: { ...overlay.overlaySnapshot, shapes: change(overlay.overlaySnapshot.shapes) } } } };
};

/** The text which is already in the body, under the point: it is edited where it is. */
function bodyTextAt(target: Element, x: number, y: number) {
  const block = target.closest(".page-canvas .ProseMirror :is(p, h1, h2, h3, h4, h5, h6, li, td, th)");
  if (!block || block.closest("[data-overlay-shape-id]") || !block.textContent?.trim() && !block.querySelector(".ML__latex, img, svg")) return false;
  const range = document.createRange();
  range.selectNodeContents(block);
  return Array.from(range.getClientRects()).some(r => x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 4 && y <= r.bottom + 4);
}

/** Boxes begun with the text tool on this iPad. They follow their text while they are written in. */
const growing = new Set<string>();

/**
 * The width a box begun here takes for its text on one line: it grows to the right, and breaks its lines before
 * the edge of the paper (at the margin, or near the edge for a box begun in the margin). Other boxes keep theirs.
 */
export function fitTextBox(shape: TextShape, naturalWidth: number, layout: PageLayout | undefined): number | undefined {
  if (!growing.has(shape.id)) return undefined;
  const { page, margins } = getPageMetrics(layout);
  const margin = page.widthPx - margins.rightPx;
  const right = shape.x + START_WIDTH < margin ? margin : page.widthPx - EDGE_PX;
  return Math.max(START_WIDTH, Math.min(Math.ceil(naturalWidth) + 2, right - shape.x));
}

/**
 * Where pasted text goes on a page of a note, as a box (client space). Text pasted into a box, or into the text
 * which is already in the body, stays there (null). Otherwise the box is put at the caret, or in the middle of
 * what is seen of the paper.
 */
export function textBoxPastePoint(canvas: HTMLElement | null, target: EventTarget | null): { x: number; y: number } | null {
  if (!canvas) return null;
  if (target instanceof Element && (target.closest("[data-overlay-shape-id]") || !canvas.contains(target) && target !== document.body)) return null;
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const at = range?.startContainer instanceof Element ? range.startContainer : range?.startContainer.parentElement;
  if (at && canvas.contains(at)) {
    const block = at.closest(".page-canvas .ProseMirror :is(p, h1, h2, h3, h4, h5, h6, li, td, th)");
    if (block?.closest("[data-overlay-shape-id]") || block?.textContent?.trim()) return null;
    const rect = range!.getBoundingClientRect();
    if (rect.width || rect.height || rect.left || rect.top) return { x: rect.left, y: rect.top };
  }
  const seen = canvas.getBoundingClientRect();
  const left = Math.max(seen.left, 0), right = Math.min(seen.right, window.innerWidth);
  const top = Math.max(seen.top, 0), bottom = Math.min(seen.bottom, window.innerHeight);
  return { x: (left + right) / 2, y: (top + bottom) / 2 };
}

const boxEditor = () => (document.activeElement?.closest(".page-canvas [data-overlay-shape-id] .ProseMirror") as (Element & { editor?: Editor }) | null)?.editor;
/** A formula at the caret of the box being written in, open to be written. */
export function insertFormula() {
  const editor = boxEditor();
  if (editor && !editor.isDestroyed) editor.commands.insertMathInline({ id: createId("m_inline"), startEditing: true, tex: "" });
}

/**
 * The text tool on the pages of a note. A tap on free paper begins a box there and the keyboard comes up; a tap
 * in a box writes in it; a tap on the text of the body edits the body as before. A box begun here grows to the
 * right while it is written in, and breaks its lines before the edge of the paper. Left empty, it is taken away.
 */
export function useTextBoxes({ canvas, doc, active, boxes, commit }: {
  canvas: HTMLElement | null; doc: SigmaDocument; active: boolean; boxes?: TextBoxes; commit: Change;
}) {
  const latest = useRef({ doc, boxes, commit });
  useLayoutEffect(() => { latest.current = { doc, boxes, commit }; });
  /** Boxes begun with this tool. Only these grow, and only these are taken away when nothing was written. */
  const begun = useRef(new Set<string>());
  /** Boxes which had the keyboard once. A box which has not had it yet is still being opened. */
  const seen = useRef(new Set<string>());
  const known = useRef<Set<string> | undefined>(undefined);
  /** Looks at the boxes again: the keyboard went somewhere else. */
  const [, look] = useReducer((n: number) => n + 1, 0);
  /** A box is being written in. */
  const [writing, setWriting] = useState(false);

  useEffect(() => {
    if (!active || !canvas || !boxes) return;
    let start: { id: number; x: number; y: number; target: Element } | undefined;
    const down = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : undefined;
      start = undefined;
      if (!target || !canvas.contains(target) || target.closest("[data-notebook-control], button, input, textarea")) return;
      // The caret moves in the box being written in, and the body is edited where its text is.
      if (target.closest("[data-overlay-shape-id] [contenteditable=true]")) return;
      if (bodyTextAt(target, e.clientX, e.clientY)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      start = { id: e.pointerId, x: e.clientX, y: e.clientY, target };
    };
    const up = (e: PointerEvent) => {
      const from = start;
      if (!from || from.id !== e.pointerId) return;
      start = undefined;
      e.stopImmediatePropagation();
      if (e.type !== "pointerup" || Math.hypot(e.clientX - from.x, e.clientY - from.y) > TAP_PX) return;
      const { boxes, doc } = latest.current;
      if (!boxes) return;
      const point = canvasSpace(canvas).point(e.clientX, e.clientY);
      const box = from.target.closest("[data-overlay-shape-id]")?.getAttribute("data-overlay-shape-id");
      const inBox = !!box && shapesOf(doc).some(s => s.id === box && isText(s));
      if (!inBox && boxes.busy()) { boxes.release(); return; }
      if (!inBox) known.current = new Set(shapesOf(doc).filter(isText).map(s => s.id));
      boxes.write(point);
    };
    const focused = (e: FocusEvent) => {
      const id = (e.target as Element | null)?.closest?.("[data-overlay-shape-id]")?.getAttribute("data-overlay-shape-id");
      if (id && begun.current.has(id)) seen.current.add(id);
      if (id) setWriting(true);
    };
    const events = [["pointerdown", down], ["pointerup", up], ["pointercancel", up]] as const;
    for (const [type, handler] of events) window.addEventListener(type, handler, true);
    let timer = 0;
    const left = () => { window.clearTimeout(timer); timer = window.setTimeout(() => { look(); setWriting(!!boxEditor()); }); };
    canvas.addEventListener("focusin", focused);
    canvas.addEventListener("focusout", left);
    return () => {
      for (const [type, handler] of events) window.removeEventListener(type, handler, true);
      canvas.removeEventListener("focusin", focused);
      canvas.removeEventListener("focusout", left);
      window.clearTimeout(timer);
      setWriting(false);
    };
  }, [active, canvas, boxes]);

  // The box a tap began, once it is in the note.
  useLayoutEffect(() => {
    if (!known.current) return;
    const added = shapesOf(doc).filter(s => isText(s) && !known.current!.has(s.id));
    if (!added.length) return;
    known.current = undefined;
    for (const shape of added) { begun.current.add(shape.id); growing.add(shape.id); }
  }, [doc]);

  // A box left empty goes away, in the step of undo before it, so that it never costs a step of its own.
  useEffect(() => {
    if (!canvas) return;
    for (const shape of shapesOf(doc)) {
      if (!isText(shape) || !begun.current.has(shape.id) || writingIn(canvas, shape.id)) continue;
      if (!seen.current.has(shape.id) && active) continue;
      begun.current.delete(shape.id);
      seen.current.delete(shape.id);
      growing.delete(shape.id);
      if (blank(shape)) commit(d => withShapes(d, all => removeShapes(all, [shape.id])), { coalesce: true });
    }
  });
  return writing;
}

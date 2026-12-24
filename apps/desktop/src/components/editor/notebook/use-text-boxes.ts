import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import type { Mark } from "@tiptap/pm/model";
import { createId } from "@/lib/id";
import { inlineNodesToPlainText, removeShapes, type OverlayShape, type PageLayout, type SigmaDocument } from "@/features/document";
import { getDefaultPageLayout, getPageMetrics } from "@/features/document/application/page-layout";
import { isOverlayRichTextShape } from "@/features/drawing";
import { getTextShapeLineHeightPx } from "@/features/drawing/text-shape-font";
import { goOnWithColor } from "@/components/tiptap/remembered-typing-style";
import { findEditableTextShapeAtPoint } from "../overlay-canvas/double-click-target";
import { isGraph } from "./graph-crop";
import { canvasSpace, seenPaper } from "./ink-geometry";
import { inMovingFrame } from "./use-ink-gestures";
import { notebookRegionAt } from "./use-notebook-regions";
import { besideText } from "./written-text";

/** What the editor offers for the text boxes on the paper. */
export interface TextBoxes {
  /** A box is being written in. */
  busy(): boolean;
  /** Ends the writing and the selection. */
  release(): void;
  /** The body is written in from now on: the boxes and the figures are let go, as by a press on the body on the PC. */
  body(): void;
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
/** A box being written in is kept this far above the keyboard. */
const KEYBOARD_GAP_PX = 24;
/** Where the keyboard has not told by then that a conversion has ended, the caret goes on. */
const CONVERSION_MS = 400;
/** On the canvas while the text tool writes into boxes (`tablet.css`): the body is read only. */
const TEXT_BOXES = "data-text-boxes";
/** On the canvas while the text of the body is written in: it was tapped, or the caret came back to it. */
export const BODY_WRITING = "data-body-writing";
/** How far from the text a tap still means it. A finger is less exact than the pencil. */
const REACH = { x: 6, y: 4 };
export const FINGER_REACH = { x: 16, y: 8 };

const shapesOf = (doc: SigmaDocument) => doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
const isText = (shape: OverlayShape): shape is TextShape => shape.type === "text";
const blank = (shape: TextShape) => shape.props.blocks.every(block =>
  "children" in block && Array.isArray(block.children) && !inlineNodesToPlainText(block.children).trim());
const element = (canvas: HTMLElement, id: string) => canvas.querySelector<HTMLElement>(`[data-overlay-shape-id="${CSS.escape(id)}"]`);
const FIGURE = "[data-overlay-shape-id], .overlay-selection-box", HANDLE = "[class*='overlay-'][class*='-handle']";
/** What the editor of the boxes has chosen, and does not write in. */
const CHOSEN = ".overlay-shape.selected:not(:has([contenteditable=true]))";
/**
 * Whether the editor of the boxes gets a press on its layer. The pencil and a mouse pull a figure there from where it lies.
 * `scrolls`: a finger which moves the page. It pulls only what is chosen (`tablet.css`), and takes anything else when it
 * lifts there without having moved (`tapWithText`).
 */
export const pullsFigure = (target: Element, scrolls: boolean) => !!target.closest(`${HANDLE}, ${scrolls ? CHOSEN : FIGURE}`);
const writingIn = (canvas: HTMLElement, id: string) => !!element(canvas, id)?.contains(document.activeElement);
const withShapes = (doc: SigmaDocument, change: (all: OverlayShape[]) => OverlayShape[]): SigmaDocument => {
  const overlay = doc.pageLayout?.overlay;
  if (!doc.pageLayout || !overlay?.overlaySnapshot) return doc;
  return { ...doc, pageLayout: { ...doc.pageLayout, overlay: { ...overlay,
    overlaySnapshot: { ...overlay.overlaySnapshot, shapes: change(overlay.overlaySnapshot.shapes) } } } };
};

const BLOCK = ":is(p, h1, h2, h3, h4, h5, h6, li, td, th)";
/** The point is on what is written in the block, or as near to it as `reach`. */
function onLetters(block: Element, x: number, y: number, reach = { x: 0, y: 0 }) {
  const range = document.createRange();
  range.selectNodeContents(block);
  return Array.from(range.getClientRects()).some(r => x >= r.left - reach.x && x <= r.right + reach.x && y >= r.top - reach.y && y <= r.bottom + reach.y);
}
/** The text which is already in the body, under the point: it is edited where it is. */
export function bodyTextAt(target: Element, x: number, y: number, reach = REACH) {
  // The layer of a selected figure may lie over the body: what is under it counts.
  if (target.closest("[data-overlay-shape-id]")) return false;
  const block = document.elementsFromPoint(x, y)
    .map(el => el.closest(`.page-canvas .ProseMirror ${BLOCK}`))
    .find(el => el && !el.closest("[data-overlay-shape-id]"));
  if (!block || block.closest("[data-overlay-shape-id]") || !block.textContent?.trim() && !block.querySelector(".ML__latex, img, svg")) return false;
  return onLetters(block, x, y, reach);
}
/** The text box at the point, for a press which has gone through to the page: its layer takes none as long as no box or figure is in hand. */
const boxThrough = (canvas: HTMLElement, doc: SigmaDocument, target: Element, x: number, y: number) => target.closest("[data-overlay-shape-id]") ? undefined
  : findEditableTextShapeAtPoint({ shapes: shapesOf(doc), point: canvasSpace(canvas).point(x, y), isUnselectable: () => false, editPolicyLockedIds: new Set() });
/** The letters of the box are at the point, in front of those of the body. */
const lettersInFront = (canvas: HTMLElement, box: OverlayShape, x: number, y: number) => box.stackLayer !== "background"
  && Array.from(element(canvas, box.id)?.querySelectorAll(BLOCK) ?? []).some(block => onLetters(block, x, y));
/** A header or a footer is at the point. */
export function runningRegionAt(canvas: HTMLElement, at: { clientX: number; clientY: number }, doc: SigmaDocument) {
  const layout = doc.pageLayout ?? getDefaultPageLayout();
  return canvas instanceof HTMLDivElement && !!notebookRegionAt(canvas, at, layout, getPageMetrics(layout), Number(canvas.dataset.pageCount) || 1);
}

/** The caret into the text of the body at the point. Tells whether there is a place for it. */
export function caretInBody(x: number, y: number) {
  // The layer of the figures stays over the body for a while: it is looked through.
  const over: [HTMLElement, string][] = [];
  for (const el of document.elementsFromPoint(x, y)) {
    if (el.closest(".page-canvas .ProseMirror:not([data-overlay-shape-id] .ProseMirror)")) break;
    if (el instanceof HTMLElement) { over.push([el, el.style.pointerEvents]); el.style.pointerEvents = "none"; }
  }
  const range = document.caretRangeFromPoint?.(x, y);
  for (const [el, before] of over) el.style.pointerEvents = before;
  const start = range?.startContainer;
  const editor = (start instanceof Element ? start : start?.parentElement)?.closest<HTMLElement>(".page-canvas .ProseMirror");
  if (!range || !editor || editor.closest("[data-overlay-shape-id]")) return false;
  editor.focus({ preventScroll: true });
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return true;
}

/**
 * Ends a conversion (Japanese) before the caret goes to another place, which `go` does (`again`: it was there already;
 * `ended`: the keyboard has told of the end).
 * By the source of WebKit the keyboard of the iPad ends it only after the caret has left (`Editor::confirmMarkedText`): the
 * converted text is selected once more, or written where the caret is by then. And as long as the body keeps the focus it
 * does not end at all: what is typed next would be added to it, and be seen nowhere. A field which is not seen takes the
 * focus in between, for less than a tenth of a second. `dropped`: something else was pressed before that. What changes the
 * text may be pressed meanwhile. The signal tells when the end is no longer waited for.
 */
function endConversion(go: (again: boolean, ended: boolean) => void, dropped?: () => void): AbortSignal {
  const field = document.createElement("input"), watch = new AbortController();
  field.setAttribute("aria-hidden", "true");
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  document.body.append(field);
  field.focus({ preventScroll: true });
  const on = (type: string, heard: (e: Event) => void) => window.addEventListener(type, heard, { capture: true, signal: watch.signal });
  let gone = false;
  const leave = () => { go(gone, watch.signal.aborted); gone = true; field.remove(); };
  const ended = () => { watch.abort(); window.setTimeout(leave); };
  on("compositionend", ended);
  // The hand is already somewhere else.
  on("pointerdown", e => { if (dropped && besideText(e.target)) return; watch.abort(); field.remove(); dropped?.(); });
  window.setTimeout(() => {
    if (watch.signal.aborted) return;
    leave();
    // An end which comes later still takes the caret away once more, unless something is typed by then. Where the converted text
    // has left the page, nothing is selected after it, and nothing else tells of it.
    on("selectionchange", () => { if (focusedEditor(".page-canvas .ProseMirror") && !window.getSelection()?.rangeCount) ended(); });
    for (const type of ["keydown", "compositionstart"]) on(type, () => watch.abort());
  }, CONVERSION_MS);
  return watch.signal;
}

/** The line being written in the body stays above the keyboard. */
function keepLineInSight(canvas: HTMLElement, seenHeight: number) {
  const active = document.activeElement, selection = window.getSelection();
  if (!active?.closest(".page-canvas .ProseMirror")) return;
  const range = selection?.rangeCount && active.contains(selection.anchorNode) ? selection.getRangeAt(0) : undefined;
  const at = range?.getClientRects()[0] ?? (range?.startContainer instanceof Element ? range.startContainer : active.closest("p, h1, h2, h3, h4, h5, h6, li, td, th"))?.getBoundingClientRect();
  const under = at ? at.bottom + KEYBOARD_GAP_PX - seenHeight : 0;
  if (under > 0) canvas.closest(".editor-canvas")?.scrollBy({ top: under, behavior: "instant" });
}

/** Boxes begun with the text tool on this iPad. They follow their text while they are written in. */
const growing = new Set<string>();

/**
 * The width a box begun here takes for its text on one line: it grows to the right, and breaks its lines before
 * the edge of the paper (at the margin, or near the edge for a box begun in the margin). Other boxes keep theirs.
 */
export function fitTextBox(shape: TextShape, naturalWidth: number, layout: PageLayout | undefined): number | undefined {
  if (!growing.has(shape.id)) return undefined;
  return Math.max(START_WIDTH, Math.min(Math.ceil(naturalWidth) + 2, textBoxRoom(shape.x, layout)));
}
/** How wide a box may grow from its left side `x`. */
export function textBoxRoom(x: number, layout: PageLayout | undefined): number {
  const { page, margins } = getPageMetrics(layout);
  const margin = page.widthPx - margins.rightPx;
  return (x + START_WIDTH < margin ? margin : page.widthPx - EDGE_PX) - x;
}

/**
 * Where pasted text goes on a page of a note, as a box (client space). Text pasted into a box, or into the text
 * which is already in the body, stays there (null). Otherwise the box is put at the caret, or in the middle of
 * what is seen of the paper.
 */
export function textBoxPastePoint(canvas: HTMLElement | null, target: EventTarget | null): { x: number; y: number } | null {
  if (!canvas) return null;
  if (target instanceof Element && (target.closest("[data-overlay-shape-id], .notebook-shape-editor") || !canvas.contains(target) && target !== document.body)) return null;
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const at = range?.startContainer instanceof Element ? range.startContainer : range?.startContainer.parentElement;
  if (at && canvas.contains(at)) {
    const block = at.closest(`.page-canvas .ProseMirror ${BLOCK}`);
    if (block?.closest("[data-overlay-shape-id], .notebook-shape-editor") || block?.textContent?.trim()) return null;
    const rect = range!.getBoundingClientRect();
    if (rect.width || rect.height || rect.left || rect.top) return { x: rect.left, y: rect.top };
  }
  const { left, right, top, bottom } = seenPaper(canvas);
  return { x: (left + right) / 2, y: (top + bottom) / 2 };
}

const focusedEditor = (within: string) => (document.activeElement?.closest(within) as (Element & { editor?: Editor }) | null)?.editor;
const boxEditor = () => focusedEditor(".page-canvas [data-overlay-shape-id] .ProseMirror");
/** Japanese is being converted, in a box or in the body. */
const converting = () => !!focusedEditor(".page-canvas .ProseMirror")?.view.composing;
/** The changes of the text which wait for the end of a conversion (`onceConverted`). */
let waiting: (() => void)[] | undefined;
/** Whether a box is written in, or other text of the note. What changes the text is still a part of that when it has the focus, such as the field which looks for a font. */
type Writing = "box" | "body" | undefined;
const nowWriting = (before: Writing): Writing => {
  const active = document.activeElement;
  if (waiting || besideText(active)) return before;
  return boxEditor() ? "box" : active?.closest(".page-canvas [contenteditable=true]") ? "body" : undefined;
};
/**
 * Changes the text at the caret. In the middle of a conversion the change waits for its end (`endConversion`), and the caret
 * comes back: by the source of ProseMirror a format set for the next letter would make the editor forget the conversion,
 * which the keyboard of the iPad goes on with, and what is typed next would be seen nowhere.
 */
export function onceConverted(change: () => void) {
  if (waiting) { waiting.push(change); return; }
  const editor = focusedEditor(".page-canvas .ProseMirror");
  if (!editor?.view.composing) { change(); return; }
  const changes = waiting = [change];
  let next: readonly Mark[] | null = null;
  endConversion((again, ended) => {
    waiting = undefined;
    if (editor.isDestroyed) return;
    editor.view.focus();
    if (!again) { for (const change of changes) change(); next = editor.state.storedMarks; }
    else if (next && !editor.state.storedMarks) editor.view.dispatch(editor.state.tr.setStoredMarks(next));
    // The end is told to what has the focus by then. The editor has to know of it as well, but only now: a format for the next
    // letter ends the conversion in it at once. Told before, it would take a moment for that, and a letter typed by then would
    // take the word before it into the new format.
    if (ended && editor.view.composing) editor.view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  }, () => { waiting = undefined; });
}
/** A formula at the caret of the box being written in, open to be written. */
export function insertFormula() {
  const editor = boxEditor();
  if (editor && !editor.isDestroyed) editor.commands.insertMathInline({ id: createId("m_inline"), startEditing: true, tex: "" });
}

/** What the tools have chosen in their own frame (`SelectionFrame`), as far as the text tool asks about it. */
export interface ChosenByTools {
  any(): boolean;
  clear(): void;
  take(id: string, byFinger: boolean): void;
}
/**
 * A tap of the text tool. A text and a callout are written in. A graph is chosen, as with the other tools: the editor of
 * the boxes would show it in a frame without handles and tools. On anything else a box begins, as on the free paper: so a
 * picture is written on. While something is chosen or written in, a tap beside it only lets go.
 *
 * `through`: the editor of the boxes heard the press as well, and has chosen what was pressed. Only a box is written in then.
 */
export function tapWithText({ target, point, shapes, byFinger, through, boxes, chosen, begins }: {
  target: Element; point: { x: number; y: number }; shapes: readonly OverlayShape[]; byFinger: boolean; through?: boolean;
  boxes: Omit<TextBoxes, "body">; chosen: ChosenByTools;
  /** A box is about to begin. */
  begins?(): void;
}) {
  const id = target.closest("[data-overlay-shape-id]")?.getAttribute("data-overlay-shape-id"), figure = shapes.find(s => s.id === id);
  const written = !!figure && isOverlayRichTextShape(figure) && !figure.locked;
  if (through && !written) return;
  if (isGraph(figure)) { boxes.release(); chosen.take(figure.id, byFinger); return; }
  if (!written && (boxes.busy() || chosen.any())) { boxes.release(); chosen.clear(); return; }
  if (chosen.any()) chosen.clear();
  if (!written) begins?.();
  boxes.write(point);
}

/**
 * The text tool on the pages of a note. A tap on free paper begins a box there and the keyboard comes up; a tap
 * in a box writes in it; a tap on the text of the body edits the body as before. A box begun here grows to the
 * right while it is written in, and breaks its lines before the edge of the paper. Left empty, it is taken away.
 * A finger which goes on along the glass moves the page, wherever it landed.
 *
 * `leave`: the text is in hand only because a finger tapped it (`useFingerText`). Then a tap beside it begins
 * nothing, but ends the editing.
 *
 * The editor of the material hears nothing of the presses taken here, but the other tools do: they count the fingers, and
 * open a menu where one rests.
 */
export function useTextBoxes({ canvas, doc, active, finger, boxes, chosen, commit, leave }: {
  canvas: HTMLElement | null; doc: SigmaDocument; active: boolean;
  /** A finger works as the pencil does, and only two of them move the page. */
  finger: boolean;
  boxes?: TextBoxes; chosen: ChosenByTools; commit: Change; leave?(): void;
}) {
  const latest = useRef({ doc, finger, boxes, chosen, commit, leave });
  useLayoutEffect(() => { latest.current = { doc, finger, boxes, chosen, commit, leave }; });
  /** Boxes begun with this tool. Only these grow, and only these are taken away when nothing was written. */
  const begun = useRef(new Set<string>());
  /** Boxes which had the keyboard once. A box which has not had it yet is still being opened. */
  const seen = useRef(new Set<string>());
  const known = useRef<Set<string> | undefined>(undefined);
  /** Looks at the boxes again: the keyboard went somewhere else. */
  const [, look] = useReducer((n: number) => n + 1, 0);
  const [writing, setWriting] = useState<Writing>();

  useEffect(() => {
    if (!active || !canvas || !boxes) return;
    let start: { id: number; x: number; y: number; target: Element; body: boolean; through?: boolean } | undefined;
    /** The last tap has put the caret into the body. */
    let taken = false;
    /** The caret is on its way, and a conversion ends before it arrives (`endConversion`), or later. */
    let moving = false, ending: AbortSignal | undefined;
    /** A conversion was going on when the last tap began, and has not ended since. The editor itself forgets it with the press of a mouse. */
    let converts = false;
    /** The last press was on the text of the body. */
    let onBody = false;
    const converted = () => { converts = false; };
    const go = (there: (again?: boolean) => void) => {
      if (!converts) { there(); return; }
      moving = taken = true;
      ending = endConversion(again => { moving = false; there(again); });
    };
    const down = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : undefined;
      const { leave, doc, finger } = latest.current;
      start = undefined; taken = false; moving = false; onBody = false; converts = converting() || !!waiting;
      if (waiting && !besideText(e.target)) left();
      if (!target || !canvas.contains(target) || target.closest("[data-notebook-control], button, input, textarea")) return;
      // The caret moves in the box being written in, and the body is edited where its text is.
      if (target.closest("[data-overlay-shape-id] [contenteditable=true]")) return;
      // What is chosen is moved by the tools (`useInkGestures`).
      if (inMovingFrame(target)) return;
      if (!leave && pullsFigure(target, e.pointerType === "touch" && !finger)) {
        start = { id: e.pointerId, x: e.clientX, y: e.clientY, target, body: false, through: true };
        return;
      }
      // The first tap away from a running region ends editing without starting a box.
      if (canvas.querySelector(".page-running-editor-band.editing")) return;
      const box = leave ? undefined : boxThrough(canvas, doc, target, e.clientX, e.clientY);
      if (!leave && !box && !target.closest("[data-overlay-shape-id]") && runningRegionAt(canvas, e, doc)) return;
      const body = bodyTextAt(target, e.clientX, e.clientY, leave && FINGER_REACH) && !(box && lettersInFront(canvas, box, e.clientX, e.clientY));
      if (body) { onBody = true; canvas.setAttribute(BODY_WRITING, ""); }
      // The text of the body is edited where it is, unless the layer of a selected figure lies over it. In the middle of a
      // conversion the iPad would only end that, and leave the page without a caret (`endConversion`).
      if (body && target.closest(".page-canvas .ProseMirror") && !converts) return;
      e.preventDefault();
      e.stopPropagation();
      start = { id: e.pointerId, x: e.clientX, y: e.clientY, target: !body && box && element(canvas, box.id) || target, body };
    };
    const up = (e: PointerEvent) => {
      const from = start;
      if (!from || from.id !== e.pointerId) return;
      start = undefined;
      if (!from.through) e.stopPropagation();
      if (e.type !== "pointerup" || Math.hypot(e.clientX - from.x, e.clientY - from.y) > TAP_PX) return;
      const { boxes, chosen, doc } = latest.current;
      if (!boxes) return;
      if (from.body) {
        // The figure or the box lets go, and the caret goes into the body under the tap. At once, within the tap: only then
        // the keyboard of the iPad comes up, and nothing typed is lost. The focus which was let go ends the writing (`left`)
        // unless the body has it by then.
        go(() => {
          boxes.release();
          canvas.setAttribute(BODY_WRITING, "");
          taken = caretInBody(e.clientX, e.clientY);
          if (taken) boxes.body();
        });
        return;
      }
      if (latest.current.leave) { latest.current.leave(); return; }
      const shapes = shapesOf(doc);
      const write = (point: { x: number; y: number }) => go(again => {
        if (again) canvas.querySelector<HTMLElement & { editor?: Editor }>("[data-overlay-shape-id] .ProseMirror[contenteditable=true]")?.editor?.view.focus();
        else boxes.write(point);
      });
      tapWithText({ target: from.target, point: canvasSpace(canvas).point(e.clientX, e.clientY), shapes, byFinger: e.pointerType === "touch", through: from.through, boxes: { ...boxes, write }, chosen,
        begins: () => { known.current = new Set(shapes.filter(isText).map(s => s.id)); } });
    };
    // A moment after the tap the iPad presses there as a mouse does. The layer of the figures still lies over the body then: it
    // would take the focus, and the keyboard would go away.
    const pressed = (e: MouseEvent) => {
      if (!taken) return;
      taken = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    // The keyboard takes the lower part of the screen: the box being written in is kept above it.
    let frame = 0;
    const keepInSight = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const box = document.activeElement?.closest<HTMLElement>(".page-canvas [data-overlay-shape-id]");
        const seenHeight = window.visualViewport?.height ?? window.innerHeight;
        if (!box) keepLineInSight(canvas, seenHeight);
        const rect = box?.getBoundingClientRect();
        if (box && rect && (rect.bottom > seenHeight - KEYBOARD_GAP_PX || rect.top < 0)) box.scrollIntoView({ block: "nearest" });
      });
    };
    const focused = (e: FocusEvent) => {
      const el = e.target as HTMLElement, { chosen } = latest.current;
      const id = el.closest("[data-overlay-shape-id]")?.getAttribute("data-overlay-shape-id");
      if (id && begun.current.has(id)) seen.current.add(id);
      // One thing is in hand: what the tools have chosen lets go when the body or a header is written in. Only undo, which gives
      // the caret back to the body by itself, leaves it chosen (`Selection.stay`).
      if (!id && chosen.any() && el.closest(".page-flow .ProseMirror, .page-running-direct-editor")) {
        if (!onBody && el.matches(".page-flow .ProseMirror")) { el.blur(); return; }
        chosen.clear();
      }
      // Where the caret is, letters are taken. It also comes back to the body without a tap on it: after undo, or from the search of the fonts.
      if (!id && el.closest(".page-flow .ProseMirror")) {
        canvas.setAttribute(BODY_WRITING, "");
        // The keyboard may only end a conversion there, while the caret goes into a box.
        if (!ending || ending.aborted) boxes.body();
      }
      setWriting(id ? "box" : nowWriting);
      if (id) keepInSight();
    };
    window.addEventListener("resize", keepInSight);
    canvas.addEventListener("input", keepInSight);
    window.visualViewport?.addEventListener("resize", keepInSight);
    const events = [["pointerdown", down], ["pointerup", up], ["pointercancel", up]] as const;
    for (const [type, handler] of events) window.addEventListener(type, handler, true);
    window.addEventListener("mousedown", pressed, true);
    window.addEventListener("compositionend", converted, true);
    let timer = 0;
    const left = () => { window.clearTimeout(timer); timer = window.setTimeout(() => {
      if (moving || waiting) return;
      look();
      setWriting(nowWriting);
      const editing = document.activeElement?.closest(".ProseMirror");
      if (!editing || editing.closest("[data-overlay-shape-id]")) canvas.removeAttribute(BODY_WRITING);
    }); };
    /** What changes the text has let go of the focus as well. */
    const besideLeft = (e: FocusEvent) => { if (besideText(e.target)) left(); };
    window.addEventListener("focusout", besideLeft);
    // The body takes no writing (nor Scribble) but where its text is tapped: elsewhere the text goes into boxes.
    canvas.setAttribute(TEXT_BOXES, "");
    canvas.addEventListener("focusin", focused);
    canvas.addEventListener("focusout", left);
    return () => {
      for (const [type, handler] of events) window.removeEventListener(type, handler, true);
      window.removeEventListener("mousedown", pressed, true);
      window.removeEventListener("compositionend", converted, true);
      canvas.removeEventListener("focusin", focused);
      canvas.removeEventListener("focusout", left);
      window.removeEventListener("focusout", besideLeft);
      window.clearTimeout(timer);
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", keepInSight);
      canvas.removeEventListener("input", keepInSight);
      window.visualViewport?.removeEventListener("resize", keepInSight);
      canvas.removeAttribute(TEXT_BOXES);
      canvas.removeAttribute(BODY_WRITING);
      setWriting(undefined);
    };
  }, [active, canvas, boxes]);

  // A board has the boxes of the editor of the material (`boxes` is left out): only what is written is told.
  useEffect(() => {
    if (!active || !canvas || boxes) return;
    let timer = 0;
    const look = () => { window.clearTimeout(timer); timer = window.setTimeout(() => setWriting(nowWriting)); };
    const events = ["focusin", "focusout", "pointerdown"] as const;
    for (const type of events) window.addEventListener(type, look, true);
    look();
    return () => {
      window.clearTimeout(timer);
      for (const type of events) window.removeEventListener(type, look, true);
      setWriting(undefined);
    };
  }, [active, canvas, boxes]);

  // What is written in a box goes on in the font, the size and the color which were used last.
  useEffect(() => {
    if (!active || !canvas) return;
    const begin = () => { const editor = focusedEditor(".overlay-text-shape-content"); if (editor && !editor.isDestroyed) goOnWithColor(editor.view); };
    canvas.addEventListener("focusin", begin);
    return () => canvas.removeEventListener("focusin", begin);
  }, [active, canvas]);

  // The box a tap began, once it is in the note.
  useLayoutEffect(() => {
    if (!known.current) return;
    const added = shapesOf(doc).filter(s => isText(s) && !known.current!.has(s.id));
    if (!added.length) return;
    known.current = undefined;
    for (const shape of added) { begun.current.add(shape.id); growing.add(shape.id); }
  }, [doc]);

  // A box left empty goes away, in the step of undo before it, so that it never costs a step of its own. Not while its format is chosen.
  useEffect(() => {
    if (!canvas || waiting || besideText(document.activeElement)) return;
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

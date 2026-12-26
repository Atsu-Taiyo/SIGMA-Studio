import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import type { Mark } from "@tiptap/pm/model";
import { createId } from "@/lib/id";
import { removeShapes, type OverlayShape, type SigmaDocument } from "@/features/document";
import { getDefaultPageLayout, getPageMetrics } from "@/features/document/application/page-layout";
import { isBlankTextBox, isOverlayRichTextShape } from "@/features/drawing";
import { CSS_PX_PER_PT, getTextShapeFontSizePx } from "@/features/drawing/text-shape-font";
import { commitInlineMathDrafts } from "@/components/tiptap/inline-math-draft-commit";
import { beginBoxesWith, goOnWithColor, noteOpened } from "@/components/tiptap/remembered-typing-style";
import { readRenderedTextFontSize } from "@/components/tiptap/text-format-font-size";
import { findEditableTextShapeAtPoint } from "../overlay-canvas/double-click-target";
import { seenLine } from "./bottom-room";
import { isGraph } from "./graph-crop";
import { canvasSpace, seenPaper } from "./ink-geometry";
import { inMovingFrame } from "./use-ink-gestures";
import { notebookRegionAt, REGION_CLOSED } from "./use-notebook-regions";
import type { ScreenPoint } from "./views";
import { besideText, BLOCK } from "./written-text";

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
const BOX_TITLE = ".sigma-doc-box-title";
/** What a new box writes with where nothing names a size. */
const BOX_SIZE_PT = getTextShapeFontSizePx("m") / CSS_PX_PER_PT;
/** What is written is kept this far above the keyboard, and above the settings of the tool at the bottom of the screen (`seenLine`). */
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
  if (!block || block.closest("[data-overlay-shape-id]")) return false;
  // An empty title is drawn as a field which asks for one: all of it counts.
  if (!block.textContent?.trim() && !block.querySelector(".ML__latex, img, svg")) return block.matches(BOX_TITLE);
  return onLetters(block, x, y, reach);
}
/** The text box at the point, for a press which has gone through to the page: its layer takes none as long as no box or figure is in hand. */
const boxThrough = (canvas: HTMLElement, doc: SigmaDocument, target: Element, x: number, y: number) => target.closest("[data-overlay-shape-id]") ? undefined
  : findEditableTextShapeAtPoint({ shapes: shapesOf(doc), point: canvasSpace(canvas).point(x, y), isUnselectable: () => false, editPolicyLockedIds: new Set() });
/** The letters of the box are at the point, in front of those of the body. */
const lettersInFront = (canvas: HTMLElement, box: OverlayShape, x: number, y: number) => box.stackLayer !== "background"
  && Array.from(element(canvas, box.id)?.querySelectorAll(BLOCK) ?? []).some(block => onLetters(block, x, y));
/**
 * The size of the body right above `y`, or of its first text where nothing is above. Headings do not count. `null`: there
 * is no text, or it has the size of the document, which a new box has anyway.
 */
export function bodySizeAbove(canvas: HTMLElement, y: number): number | null {
  let above: HTMLElement | undefined, bottom = -Infinity, first: HTMLElement | undefined;
  for (const block of canvas.querySelectorAll<HTMLElement>(".page-flow .ProseMirror :is(p, li, td, th)")) {
    if (block.closest("[data-overlay-shape-id]") || block.querySelector("p") || !block.textContent?.trim()) continue;
    first ??= block;
    const rect = block.getBoundingClientRect();
    if (rect.bottom <= y && rect.bottom > bottom) { above = block; bottom = rect.bottom; }
  }
  const block = above ?? first, size = block ? readRenderedTextFontSize(block).fontSize : null;
  return size === null || Math.abs(size - BOX_SIZE_PT) < 0.01 ? null : size;
}
/** A header or a footer is at the point. */
export function runningRegionAt(canvas: HTMLElement, at: { clientX: number; clientY: number }, doc: SigmaDocument) {
  const layout = doc.pageLayout ?? getDefaultPageLayout();
  return canvas instanceof HTMLDivElement && !!notebookRegionAt(canvas, at, layout, getPageMetrics(layout), Number(canvas.dataset.pageCount) || 1);
}

/** The place for the caret in the text of the body at the point. */
function placeInBody(x: number, y: number) {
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
  if (!range || !start || !editor || editor.closest("[data-overlay-shape-id]")) return undefined;
  return { editor, range, start };
}
type Place = ReturnType<typeof placeInBody>;
const caretTo = (place: Place) => {
  if (!place) return false;
  place.editor.focus({ preventScroll: true });
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(place.range);
  return true;
};
/** The formula under a tap opens as a press of a mouse opens it, at the place which was tapped. */
function openFormula(x: number, y: number) {
  const under = document.elementsFromPoint(x, y).find(el => el.closest(".page-canvas .ProseMirror .inline-math-node"));
  if (!under) return false;
  for (const type of ["mousedown", "mouseup"]) {
    under.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button: 0, detail: 1, bubbles: true, cancelable: true, composed: true, view: window }));
  }
  return true;
}
/**
 * Goes on in the text of the body where it was tapped: in the formula there (`formula`), or with the caret. Within the tap
 * (`useFingerText`). Tells whether a formula has opened.
 */
export function writeInBody(canvas: HTMLElement, { x, y }: ScreenPoint, formula = true) {
  canvas.setAttribute(BODY_WRITING, "");
  const opened = formula && openFormula(x, y);
  if (!opened) caretTo(placeInBody(x, y));
  return opened;
}

/**
 * Ends a conversion (Japanese) before the caret goes to another place, which `go` does (`again`: it was there already;
 * `ended`: the keyboard has told of the end).
 * By the source of WebKit the keyboard of the iPad ends it only after the caret has left (`Editor::confirmMarkedText`): the
 * converted text is selected once more, or written where the caret is by then. And as long as the body keeps the focus it
 * does not end at all: what is typed next would be added to it, and be seen nowhere. A field which is not seen takes the
 * focus in between, for less than a tenth of a second. `away`: the end has taken the caret, and `go` brings it back.
 * `dropped`: something else was tapped before that. What changes the text may be pressed meanwhile. The signal tells when the
 * end is no longer waited for.
 */
function endConversion(go: (again: boolean, ended: boolean) => void, { away, dropped }: { away?(): void; dropped?(): void }): AbortSignal {
  const field = document.createElement("input"), watch = new AbortController();
  field.setAttribute("aria-hidden", "true");
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  document.body.append(field);
  field.focus({ preventScroll: true });
  const on = <T extends Event>(type: string, heard: (e: T) => void) => window.addEventListener(type, heard as EventListener, { capture: true, signal: watch.signal });
  /** `gone`: the caret was sent there already. `over`: nothing more of the conversion comes. `waits`: for the finger to leave. */
  let gone = false, over = false, waits = false, finger: PointerEvent | undefined, timer = 0;
  const leave = () => {
    // Once the caret was there it goes back at once.
    waits = !!finger && !gone;
    if (waits) return;
    if (over) watch.abort();
    go(gone, over);
    gone = true;
    field.remove();
  };
  const ended = () => { over = true; away?.(); window.clearTimeout(timer); timer = window.setTimeout(leave); };
  on("compositionend", ended);
  // A finger which comes meanwhile may tap somewhere else: then the caret is there. Where it moves the page, the caret still goes on.
  on<PointerEvent>("pointerdown", e => { if (!dropped || !besideText(e.target)) finger = e; });
  for (const type of ["pointerup", "pointercancel"]) on<PointerEvent>(type, e => {
    if (finger?.pointerId !== e.pointerId) return;
    const tapped = type === "pointerup" && Math.hypot(e.clientX - finger.clientX, e.clientY - finger.clientY) <= TAP_PX;
    finger = undefined;
    if (tapped) { watch.abort(); window.clearTimeout(timer); field.remove(); dropped?.(); }
    else if (waits) leave();
  });
  timer = window.setTimeout(() => {
    leave();
    // An end which comes later still takes the caret away once more, unless something is typed by then. Where the converted text
    // has left the page, nothing is selected after it, and nothing else tells of it.
    on("selectionchange", () => { if (gone && focusedEditor(".page-canvas .ProseMirror") && !window.getSelection()?.rangeCount) ended(); });
    for (const type of ["keydown", "compositionstart"]) on(type, () => watch.abort());
  }, CONVERSION_MS);
  return watch.signal;
}

/** The line being written stays above the keyboard. */
function keepLineInSight(canvas: HTMLElement, lowest: number) {
  const active = document.activeElement, selection = window.getSelection();
  if (!active?.closest(".page-canvas .ProseMirror")) return;
  const range = selection?.rangeCount && active.contains(selection.anchorNode) ? selection.getRangeAt(0) : undefined;
  const at = range?.getClientRects()[0] ?? (range?.startContainer instanceof Element ? range.startContainer : active.closest("p, h1, h2, h3, h4, h5, h6, li, td, th"))?.getBoundingClientRect();
  const under = at ? at.bottom + KEYBOARD_GAP_PX - lowest : 0;
  if (under > 0) canvas.closest(".editor-canvas")?.scrollBy({ top: under, behavior: "instant" });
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
    if (block?.closest("[data-overlay-shape-id], .notebook-shape-editor") || block?.textContent?.trim() || block?.matches(BOX_TITLE)) return null;
    const rect = range!.getBoundingClientRect();
    if (rect.width || rect.height || rect.left || rect.top) return { x: rect.left, y: rect.top };
  }
  const { left, right, top, bottom } = seenPaper(canvas);
  return { x: (left + right) / 2, y: (top + bottom) / 2 };
}

/** Tiptap gives an editor which opens the focus twice: at once, and with the next frame. That frame has come by then. */
const OPENED_MS = 1000;
/**
 * Ends the writing. A box which was let go while it still opened stays let go when its focus comes for the second time: it is on
 * its way out, and WebKit does not tell when what has the focus is taken away. The format of the text would stay on the paper.
 */
export function endWriting() {
  const text = document.activeElement as HTMLElement | null, box = text?.closest("[data-overlay-shape-id]");
  text?.blur();
  if (!box) return;
  const watch = new AbortController(), over = () => watch.abort(), heard = { capture: true, signal: watch.signal };
  window.addEventListener("focusin", e => { if (e.target instanceof HTMLElement && box.contains(e.target)) e.target.blur(); }, heard);
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, over, heard);
  window.setTimeout(over, OPENED_MS);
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
  }, { dropped: () => { waiting = undefined; } });
}
/** A formula at the caret of the box which is open, itself open to be written. False: no box is open. */
export function insertFormula(canvas: HTMLElement, tex = ""): boolean {
  const box = canvas.querySelector<HTMLElement & { editor?: Editor }>(":is([data-overlay-shape-id], .notebook-shape-editor) .ProseMirror[contenteditable=true]");
  const editor = box?.editor;
  if (!editor || editor.isDestroyed) return false;
  commitInlineMathDrafts(editor);
  // The caret has all of the formula which was written last. That one is kept, and the new one comes after it.
  const { doc, selection: { from, to } } = editor.state, last = doc.nodeAt(from);
  if (last?.type.name === "mathInline" && last.nodeSize === to - from && String(last.attrs.tex).trim()) editor.commands.setTextSelection(to);
  editor.view.focus();
  return editor.commands.insertMathInline({ id: createId("m_inline"), startEditing: true, tex });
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
export function useTextBoxes({ canvas, doc, active, finger, boxes, chosen, commit, forMenu, leave }: {
  canvas: HTMLElement | null; doc: SigmaDocument; active: boolean;
  /** A finger works as the pencil does, and only two of them move the page. */
  finger: boolean;
  boxes?: TextBoxes; chosen: ChosenByTools; commit: Change;
  /** Whether the press is for a menu (`useHeldMenu`): it closes one, or lands on what opens one as a button does. */
  forMenu?(at: ScreenPoint, byFinger: boolean): boolean;
  leave?(): void;
}) {
  const [writing, setWriting] = useState<Writing>();
  const latest = useRef({ doc, finger, boxes, chosen, commit, forMenu, leave, writing });
  useLayoutEffect(() => { latest.current = { doc, finger, boxes, chosen, commit, forMenu, leave, writing }; });
  /** Boxes begun with this tool. Only these are taken away when nothing was written. */
  const begun = useRef(new Set<string>());
  /** Boxes which had the keyboard once. A box which has not had it yet is still being opened. */
  const seen = useRef(new Set<string>());
  const known = useRef<Set<string> | undefined>(undefined);
  /** The end of a conversion has taken the caret away for a moment: a new box waits for it. */
  const returns = useRef(false);
  /** Looks at the boxes again: the keyboard went somewhere else. */
  const [, look] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (!active || !canvas || !boxes) return;
    let start: { id: number; x: number; y: number; target: Element; body: boolean; open?: boolean; through?: boolean; region?: boolean } | undefined;
    /** The last tap has put the caret into the body, or opened a formula there. */
    let taken = false;
    /** The last tap was at a header or a footer, and has only let go of something. */
    let letGo = false;
    /** The caret is on its way, and a conversion ends before it arrives (`endConversion`), or later. */
    let moving = false, ending: AbortSignal | undefined;
    /** A conversion was going on when the last tap began, and has not ended since. The editor itself forgets it with the press of a mouse. */
    let converts = false;
    /** The last press was on the text of the body. */
    let onBody = false;
    /** The boxes were told to let go, and none was written in since. One which is still open closes in a moment, and the caret would go with it. */
    let closing = false;
    const release = () => { closing = true; latest.current.boxes?.release(); };
    const converted = () => { converts = false; };
    const go = (there: (again?: boolean) => void) => {
      if (!converts) { there(); return; }
      moving = taken = true;
      ending = endConversion(again => { moving = false; there(again); }, { away: () => { returns.current = true; } });
    };
    const down = (e: PointerEvent) => {
      // The paper stays where a hand puts it, also when that is gone before the next frame: the line written before does not take it back.
      window.cancelAnimationFrame(frame);
      // The page is also drawn between two listeners of a press. A box which closes with that takes away what was pressed:
      // what lies there now is meant.
      const at = e.target instanceof Element && !e.target.isConnected ? document.elementFromPoint(e.clientX, e.clientY) : e.target;
      const target = at instanceof Element ? at : undefined;
      const { leave, doc, finger } = latest.current;
      start = undefined; taken = false; letGo = false; moving = false; onBody = false; returns.current = false; converts = converting() || !!waiting;
      if (!target || !canvas.contains(target) || target.closest("[data-notebook-control], button, input, textarea")) return;
      // The caret stays where it is meanwhile, and so does the keyboard.
      if (latest.current.forMenu?.({ x: e.clientX, y: e.clientY }, e.pointerType === "touch")) { e.preventDefault(); e.stopPropagation(); return; }
      // The caret moves in the box being written in, and the body is edited where its text is.
      if (!closing && target.closest("[data-overlay-shape-id] [contenteditable=true]")) return;
      // What is chosen is moved by the tools (`useInkGestures`).
      if (inMovingFrame(target)) return;
      if (!leave && pullsFigure(target, e.pointerType === "touch" && !finger)) {
        start = { id: e.pointerId, x: e.clientX, y: e.clientY, target, body: false, through: true };
        return;
      }
      // The first tap away from a running region ends editing without starting a box.
      if (canvas.querySelector(".page-running-editor-band.editing")) return;
      const box = leave ? undefined : boxThrough(canvas, doc, target, e.clientX, e.clientY);
      if (!leave && !box && !target.closest("[data-overlay-shape-id]") && runningRegionAt(canvas, e, doc)) {
        // A tap opens the header or the footer by itself (`useNotebookRegions`). The layer of the figures does not hear of the
        // press: it would take the focus from what is written in, also where a finger only moves the page.
        if (!canvas.closest("[data-overlay-editing=true]") || converts) return;
        e.stopPropagation();
        start = { id: e.pointerId, x: e.clientX, y: e.clientY, target, body: false, region: true };
        return;
      }
      const body = bodyTextAt(target, e.clientX, e.clientY, leave && FINGER_REACH) && !(box && lettersInFront(canvas, box, e.clientX, e.clientY));
      // The text of the body is edited where it is, unless the layer of a selected figure lies over it. In the middle of a
      // conversion the iPad would only end that, and leave the page without a caret (`endConversion`).
      const open = body && !converts && !!target.closest(".page-canvas .ProseMirror");
      if (body) onBody = true;
      // Where nothing is written in the body yet, the text stays read only until a finger or the pencil has left it, and the caret
      // is put there then: the iPad drops the tap on a text which has become one to write in meanwhile (`commitPotentialTap`),
      // and where the press rests, it would put the caret there and its keyboard over the menu which has opened (`useHeldMenu`).
      if (open && e.pointerType !== "mouse" && latest.current.writing !== "body") {
        start = { id: e.pointerId, x: e.clientX, y: e.clientY, target, body, open };
        return;
      }
      if (body) canvas.setAttribute(BODY_WRITING, "");
      if (open) return;
      e.preventDefault();
      e.stopPropagation();
      start = { id: e.pointerId, x: e.clientX, y: e.clientY, target: !body && box && element(canvas, box.id) || target.closest("[data-overlay-shape-id]") || target, body };
    };
    const up = (e: PointerEvent) => {
      // A tap somewhere else ends the writing. A pull does not.
      if (waiting && !besideText(e.target)) left();
      const from = start;
      if (!from || from.id !== e.pointerId) return;
      start = undefined;
      if (!from.through && !from.open) e.stopPropagation();
      if (e.type !== "pointerup" || Math.hypot(e.clientX - from.x, e.clientY - from.y) > TAP_PX) return;
      const { boxes, chosen, doc } = latest.current;
      if (!boxes) return;
      if (from.region) {
        // Beside what is written in or chosen, a tap only lets go here too.
        letGo = boxes.busy() || chosen.any();
        if (letGo) { release(); chosen.clear(); }
        return;
      }
      if (from.open) { taken = writeInBody(canvas, { x: e.clientX, y: e.clientY }); return; }
      if (from.body) {
        // The figure or the box lets go, and the caret goes into the body under the tap. At once, within the tap: only then
        // the keyboard of the iPad comes up, and nothing typed is lost. The focus which was let go ends the writing (`left`)
        // unless the body has it by then. The page may have moved until a conversion has ended: its place is taken now.
        const place = converts ? placeInBody(e.clientX, e.clientY) : undefined;
        go(() => {
          release();
          canvas.setAttribute(BODY_WRITING, "");
          taken = caretTo(place?.start.isConnected ? place : placeInBody(e.clientX, e.clientY));
          if (taken) boxes.body();
        });
        return;
      }
      if (latest.current.leave) { latest.current.leave(); return; }
      const shapes = shapesOf(doc);
      const write = (point: { x: number; y: number }) => go(again => {
        const editor = again && canvas.querySelector<HTMLElement & { editor?: Editor }>("[data-overlay-shape-id] .ProseMirror[contenteditable=true]")?.editor;
        if (editor) { editor.view.focus(); return; }
        boxes.write(point);
      });
      tapWithText({ target: from.target, point: canvasSpace(canvas).point(e.clientX, e.clientY), shapes, byFinger: e.pointerType === "touch", through: from.through, boxes: { ...boxes, release, write }, chosen,
        begins: () => {
          known.current = new Set(shapes.filter(isText).map(s => s.id));
          beginBoxesWith(document, () => bodySizeAbove(canvas, e.clientY));
        } });
    };
    // A moment after the tap the iPad presses there as a mouse does. The layer of the figures still lies over the body then, and
    // the text beside a formula which has just opened: they would take the focus, and the keyboard would go away.
    const pressed = (e: MouseEvent) => {
      if (!taken) return;
      taken = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const clicked = (e: MouseEvent) => {
      if (!letGo) return;
      letGo = false;
      e.stopImmediatePropagation();
    };
    // The keyboard takes the lower part of the screen: the box being written in is kept above it.
    let frame = 0;
    const keepInSight = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const box = document.activeElement?.closest<HTMLElement>(".page-canvas [data-overlay-shape-id]");
        const lowest = seenLine(), rect = box?.getBoundingClientRect();
        // Of a box which is higher than what is seen of the paper only the line is brought there.
        if (!box || !rect || rect.height > lowest - canvas.closest(".editor-canvas")!.getBoundingClientRect().top) keepLineInSight(canvas, lowest);
        else if (rect.bottom > lowest - KEYBOARD_GAP_PX || rect.top < 0) box.scrollIntoView({ block: "nearest" });
      });
    };
    const inBody = (el: Element) => !el.closest("[data-overlay-shape-id]") && !!el.closest(".page-flow .ProseMirror");
    // One thing is in hand: what the tools have chosen lets go when the body or a header is written in. Only undo, which gives
    // the caret back to the body by itself, leaves it chosen (`Selection.stay`).
    const staysChosen = (el: Element) => !onBody && latest.current.chosen.any() && inBody(el) && el.matches(".ProseMirror");
    // Where the caret is, letters are taken. It also comes back to the body without a tap on it: after undo, or from the search of the
    // fonts. The body is open before the editor hears of that, and puts its caret there: in a text where nothing can be selected
    // WebKit would put it at the beginning, and the editor would take it back from there, and the paper along with it (`DOMObserver.flush`).
    const openBody = (e: FocusEvent) => { const el = e.target as Element; if (inBody(el) && !staysChosen(el)) canvas.setAttribute(BODY_WRITING, ""); };
    const focused = (e: FocusEvent) => {
      returns.current = false;
      const el = e.target as HTMLElement, { chosen } = latest.current;
      const id = el.closest("[data-overlay-shape-id]")?.getAttribute("data-overlay-shape-id");
      if (id) closing = false;
      if (id && begun.current.has(id)) seen.current.add(id);
      if (staysChosen(el)) { el.blur(); return; }
      if (!id && chosen.any() && el.closest(".page-flow .ProseMirror, .page-running-direct-editor")) chosen.clear();
      // The keyboard may only end a conversion there, while the caret goes into a box.
      if (inBody(el) && (!ending || ending.aborted)) { closing = true; boxes.body(); }
      setWriting(id ? "box" : nowWriting);
      if (id) keepInSight();
    };
    window.addEventListener("resize", keepInSight);
    canvas.addEventListener("input", keepInSight);
    window.visualViewport?.addEventListener("resize", keepInSight);
    const events = [["pointerdown", down], ["pointerup", up], ["pointercancel", up]] as const;
    for (const [type, handler] of events) window.addEventListener(type, handler, true);
    window.addEventListener("mousedown", pressed, true);
    window.addEventListener("click", clicked, true);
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
    canvas.addEventListener("focus", openBody, true);
    canvas.addEventListener("focusin", focused);
    canvas.addEventListener("focusout", left);
    canvas.addEventListener(REGION_CLOSED, left);
    return () => {
      for (const [type, handler] of events) window.removeEventListener(type, handler, true);
      window.removeEventListener("mousedown", pressed, true);
      window.removeEventListener("click", clicked, true);
      window.removeEventListener("compositionend", converted, true);
      canvas.removeEventListener("focus", openBody, true);
      canvas.removeEventListener("focusin", focused);
      canvas.removeEventListener("focusout", left);
      canvas.removeEventListener(REGION_CLOSED, left);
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

  // Nothing is typed in a note before the text is first in hand there.
  const opened = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (!active || opened.current === doc.docId) return;
    opened.current = doc.docId;
    noteOpened(document);
  }, [active, doc.docId]);

  // The box a tap began, once it is in the note.
  useLayoutEffect(() => {
    if (!known.current) return;
    const added = shapesOf(doc).filter(s => isText(s) && !known.current!.has(s.id));
    if (!added.length) return;
    known.current = undefined;
    for (const shape of added) begun.current.add(shape.id);
  }, [doc]);

  // A box left with nothing to see goes away, as on the PC (`useNewTextBoxes`): in the step of undo before it, so that it never
  // costs a step of its own. Not while its format is chosen.
  useEffect(() => {
    if (!canvas || waiting || besideText(document.activeElement)) return;
    for (const shape of shapesOf(doc)) {
      if (!isText(shape) || !begun.current.has(shape.id) || writingIn(canvas, shape.id)) continue;
      if ((!seen.current.has(shape.id) || returns.current) && active) continue;
      begun.current.delete(shape.id);
      seen.current.delete(shape.id);
      if (isBlankTextBox(shape)) commit(d => withShapes(d, all => removeShapes(all, [shape.id])), { coalesce: true });
    }
  });
  return writing;
}

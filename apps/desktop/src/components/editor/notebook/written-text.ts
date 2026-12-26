import { useEffect, useLayoutEffect, useRef } from "react";
import type { Editor } from "@tiptap/core";
import type { TextAlign } from "@/features/document";
import { useQuietState } from "@/lib/react/use-quiet-state";
import { TEXT_ALIGN_OPTIONS } from "../editor-shell/constants";
import { TEXT_BLOCK_SELECTOR } from "../text-flow/text-block-selector";
import type { Area } from "./figures";
import { canvasSpace } from "./ink-geometry";
import { textFormatFor, type SendFormat, type TextFormat } from "./text-format";

/** In px of the paper. */
const LETTERS_ROOM = 4;
/** What has lines of text, in the body and in the text boxes. */
export const BLOCK = `:is(${TEXT_BLOCK_SELECTOR}, li, td, th)`;
const BOX = ".notebook-shape-editor, [data-overlay-shape-id]";
const blockAt = (node?: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest(BLOCK);
const editorOf = (element: Element | null) => element?.closest<HTMLElement & { editor?: Editor }>(".ProseMirror")?.editor;

/** What changes the text being written: the island beside it (`TextIsland`) with what it has open, and the panel of all settings. */
export const besideText = (at: EventTarget | null) => at instanceof Element && (!!at.closest(".notebook-actions[data-text], [data-graph-settings-panel]")
  || !!at.closest("[data-toolbar-popover], [role=menu]") && !!document.querySelector(".notebook-actions[data-text] [data-toolbar-popover-anchor-open]"));

/** What has the caret on the paper. */
function writtenIn(canvas: HTMLElement): Element | undefined {
  const active = document.activeElement;
  return active && canvas.contains(active) && active.closest("[contenteditable=true]") ? active : undefined;
}
/** The paragraphs with the caret or the selection in them, and their lines which are written or selected, as wide as these. */
function writtenParagraphs(active: Element): { last: Element; all: DOMRect; lines: DOMRect } | undefined {
  const selection = window.getSelection(), range = selection?.rangeCount && active.contains(selection.anchorNode) ? selection.getRangeAt(0) : undefined;
  const last = blockAt(range?.endContainer), [a, z] = [blockAt(range?.startContainer), last].map(block => block?.getBoundingClientRect()), lines = range?.getBoundingClientRect();
  if (!last || !a || !z || !lines) return;
  const left = Math.min(a.left, z.left), width = Math.max(a.right, z.right) - left, top = Math.min(a.top, z.top);
  // An empty line has no place of its own.
  return { last, all: new DOMRect(left, top, width, Math.max(a.bottom, z.bottom) - top), lines: lines.height ? new DOMRect(left, lines.top, width, lines.height) : a };
}
/** How far down the text goes on after the paragraph, to its end or to the end of its column. */
function endOfText(active: Element, last: Element): number {
  let { bottom } = last.getBoundingClientRect();
  for (let at = last; at !== active; at = at.parentElement!) for (let next = at.nextElementSibling; next; next = next.nextElementSibling) {
    const rect = next.getBoundingClientRect();
    if (rect.height && rect.top < bottom - rect.height / 2) return bottom;
    bottom = Math.max(bottom, rect.bottom);
    if (bottom > window.innerHeight) return bottom;
  }
  return bottom;
}

/** The text being written on the paper, on the screen: the box, the row of the cell, or in the body the lines which are selected. */
export function writtenText(canvas: HTMLElement): DOMRect | undefined {
  const active = writtenIn(canvas), box = active?.closest(BOX)?.getBoundingClientRect(), cell = active?.closest("td")?.getBoundingClientRect();
  if (box) return cell ? new DOMRect(box.left, cell.top, box.width, cell.height) : box;
  return active && writtenParagraphs(active)?.lines;
}
/** The letters which are selected in the text being written, on the screen. The keyboard selects some as well while it converts: they are none. */
export function selectedLetters(canvas: HTMLElement): DOMRect | undefined {
  const active = writtenIn(canvas), selection = window.getSelection();
  if (!active || !selection || selection.isCollapsed || !active.contains(selection.anchorNode) || editorOf(active)?.view.composing) return;
  const letters = selection.getRangeAt(0).getBoundingClientRect();
  return letters.height ? letters : undefined;
}
/** The same as a part of the paper, with a little room around them. */
export function selectedArea(canvas: HTMLElement): Area | undefined {
  const letters = selectedLetters(canvas), box = letters && canvasSpace(canvas).box(letters);
  return box && { left: box.x - LETTERS_ROOM, top: box.y - LETTERS_ROOM, width: box.w + 2 * LETTERS_ROOM, height: box.h + 2 * LETTERS_ROOM };
}
/**
 * What the island for the letters goes by (`placeBeside`): the box and the line in it which is written. In the body the paragraph
 * comes before the line, and before it all that is left of the text: where the island has to go below, it hides nothing of that
 * when the end is near.
 */
export function writtenAreas(canvas: HTMLElement): DOMRect[] | undefined {
  const active = writtenIn(canvas), box = active?.closest(BOX)?.getBoundingClientRect(), text = active && writtenParagraphs(active);
  if (box) return [box, text?.lines ?? box];
  if (!active || !text) return;
  const { left, top, width } = text.all;
  return [new DOMRect(left, top, width, endOfText(active, text.last) - top), text.all, text.lines];
}

/** What can be read around the box which is written in, such as the text of the problem right above it, and the box itself. In the body there is always some. */
export function linesAround(canvas: HTMLElement, near: number): DOMRect[] {
  const box = writtenIn(canvas)?.closest(BOX), area = box?.getBoundingClientRect();
  if (!area) return [];
  const range = document.createRange();
  return [area, ...Array.from(canvas.querySelectorAll(BLOCK)).flatMap(block => {
    const { top, bottom } = block.getBoundingClientRect();
    if (top > area.bottom + near || bottom < area.top - near || box!.contains(block) || !block.textContent?.trim() || !block.checkVisibility({ visibilityProperty: true })) return [];
    range.selectNodeContents(block);
    return Array.from(range.getClientRects());
  })];
}

/** The side to which the lines at the caret of a box or a cell go. The toolbar knows it only for the body. */
function alignInBox(): TextAlign | undefined {
  const active = document.activeElement;
  if (!active?.closest("[contenteditable=true]") || !active.closest(BOX)) return;
  const block = blockAt(window.getSelection()?.anchorNode), align = block && getComputedStyle(block).textAlign;
  return TEXT_ALIGN_OPTIONS.find(({ value }) => value === align)?.value ?? "left";
}

/**
 * Looks at the text again when the caret goes elsewhere, and after each change of the text. That is before the screen is drawn: an
 * update left for later with each letter waits for a task which does not come while the letters are faster (`useQuietState`).
 */
function useLook(look: () => void) {
  useLayoutEffect(() => {
    look();
    document.addEventListener("selectionchange", look);
    return () => document.removeEventListener("selectionchange", look);
  });
}
/** Where the text being written is now, as one word. While a field of the panel is written in, the text is as it was. */
export function useWrittenPlace(canvas: HTMLElement): string | undefined {
  const [at, setAt] = useQuietState<string | undefined>(undefined);
  useLook(() => {
    const text = writtenText(canvas);
    if (text) setAt([text.left, text.top, text.width, text.height].map(Math.round).join());
  });
  return at;
}

/** How the text at the caret looks and what changes it, for the island beside it (`TextIsland`) and for the panel of all settings. */
export function useWrittenFormat({ canvas, toolbar, send, cell }: {
  canvas: HTMLElement; toolbar: TextFormat;
  /** Where the changes of a text go which has an editor of its own (`NotebookShapeEditor`): the toolbar does not reach that. */
  send?: SendFormat;
  /** As in the toolbar, a cell of a table has neither lists nor a height of its lines. */
  cell?: boolean;
}) {
  const text = useRef<Editor>(undefined);
  /** The text goes on being written. */
  const back = () => { if (text.current && !text.current.isDestroyed) text.current.view.focus(); };
  // The search of the fonts takes the focus from the text. A button, or Escape, gives it back before it acts: all goes on as without a search.
  useEffect(() => {
    text.current = editorOf(document.activeElement);
    const moved = (e: FocusEvent) => { text.current = editorOf(e.target as Element) ?? text.current; };
    const pressed = (e: Event) => {
      const button = e.target instanceof Element && e.target.closest("button");
      if (e instanceof KeyboardEvent ? e.key !== "Escape" : !button || button.closest("[data-search-field]")) return;
      if (besideText(document.activeElement)) back();
    };
    document.addEventListener("focusin", moved);
    for (const type of ["click", "keydown"]) window.addEventListener(type, pressed, true);
    return () => {
      document.removeEventListener("focusin", moved);
      for (const type of ["click", "keydown"]) window.removeEventListener(type, pressed, true);
    };
  }, []);
  /** The side the lines of a box or a cell go to. The body has none here. */
  const [align, setAlign] = useQuietState<TextAlign | false | undefined>(undefined);
  /** There is not only the caret. */
  const [selected, setSelected] = useQuietState(false);
  useLook(() => { if (writtenText(canvas)) { setAlign(alignInBox() ?? false); setSelected(!!selectedLetters(canvas)); } });

  const known = send ? textFormatFor(toolbar, send, { canBlockStructure: !cell }) : toolbar;
  const look = { ...known.text, ...(align && { textAlign: align }) };
  const format: TextFormat = { ...known, setLineHeight: cell ? undefined : known.setLineHeight, text: look };
  /** `body`: the text is a part of the body. */
  return { format, body: align === false, selected, back };
}

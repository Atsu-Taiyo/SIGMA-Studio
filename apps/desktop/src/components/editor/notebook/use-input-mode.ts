import { useLayoutEffect } from "react";
import type { InputMode } from "./tool-state";

/** The body counts even while notebook.css keeps it from being edited, as the editor still focuses it. */
const typesText = (el: Element | null): el is HTMLElement =>
  el instanceof HTMLElement && (el.isContentEditable || !!el.closest("[contenteditable]:not([contenteditable=false])") || el instanceof HTMLTextAreaElement
    || (el instanceof HTMLInputElement && !["button", "checkbox", "radio", "range", "color", "file", "submit", "reset"].includes(el.type)));

/**
 * The page follows the tool in hand. The body is editable only with the text tool (`data-notebook-tool`, see
 * notebook.css). With any other tool nothing in the paper keeps the focus or a selection: no caret, no keyboard,
 * and nothing for Scribble to write into. Whatever tries to focus it again is turned away.
 * `surface` is the editor's own canvas (`.editor-canvas`), which carries the state for the styles.
 */
export function useInputMode(surface: HTMLElement | null, mode: InputMode, fingerWrites: boolean) {
  useLayoutEffect(() => {
    if (!surface) return;
    surface.setAttribute("data-notebook", "true");
    surface.setAttribute("data-notebook-tool", mode.tool);
    // The app lets two fingers scroll while one writes. A browser has no such setting.
    surface.toggleAttribute("data-notebook-finger", fingerWrites && mode.pen === "draw");
    const leave = () => { for (const name of ["data-notebook", "data-notebook-tool", "data-notebook-finger"]) surface.removeAttribute(name); };
    if (mode.editable) return leave;
    // Controls and comments laid over the paper keep their fields.
    const onPaper = (node: Node | null | undefined) => {
      const el = node instanceof Element ? node : node?.parentElement;
      return !!el && surface.contains(el) && !!el.closest(":is(.page-canvas, .whiteboard-canvas)")
        && !el.closest("[data-notebook-control], [data-comment-popover]");
    };
    const letGo = () => {
      const active = document.activeElement;
      if (typesText(active) && onPaper(active)) active.blur();
      const selection = getSelection();
      if (selection?.rangeCount && onPaper(selection.getRangeAt(0).startContainer)) selection.removeAllRanges();
    };
    letGo();
    // The editor may put its selection back after the focus, as undo does.
    const refuse = (e: FocusEvent) => { if (typesText(e.target as Element) && onPaper(e.target as Node)) { letGo(); requestAnimationFrame(letGo); } };
    const unselect = () => { const s = getSelection(); if (s?.rangeCount && onPaper(s.getRangeAt(0).startContainer)) s.removeAllRanges(); };
    surface.addEventListener("focusin", refuse, true);
    document.addEventListener("selectionchange", unselect);
    return () => {
      surface.removeEventListener("focusin", refuse, true);
      document.removeEventListener("selectionchange", unselect);
      leave();
    };
  }, [surface, mode.tool, mode.editable, mode.pen, fingerWrites]);
}

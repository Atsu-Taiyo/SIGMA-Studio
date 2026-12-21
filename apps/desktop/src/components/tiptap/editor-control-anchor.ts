/**
 * Hosts an editing control (a button floated out of the line with `position: absolute`, such as
 * the AI stop button or the code block's "⋯") as a widget at the start of a text block.
 *
 * Before the browser moves the caret for ←, ↑ or Backspace, ProseMirror moves the DOM caret in
 * front of the widgets that precede it (`skipIgnoredNodesBefore` in prosemirror-view). When the
 * node right after that caret is out of the line, Chromium has no caret position to move from:
 * at the start of the document it drops the selection, and the text typed next is lost.
 * This wrapper stays in the line (an empty non-editable inline, like the heading number), so the
 * caret in front of it is an ordinary one. Return the wrapper, not the control, as the widget.
 */
export const EDITOR_CONTROL_ANCHOR_CLASS = "editor-control-anchor";

export function createEditorControlAnchor(control: HTMLElement): HTMLSpanElement {
  const anchor = document.createElement("span");
  anchor.className = EDITOR_CONTROL_ANCHOR_CLASS;
  anchor.contentEditable = "false";
  // Not a line of the page: page measurement skips it (`flow-probe.ts`).
  anchor.dataset.editorOnly = "true";
  anchor.append(control);
  return anchor;
}

import type { Editor } from "@tiptap/core";
import { Selection } from "@tiptap/pm/state";

/**
 * Puts the caret at the end of what is written in a box. Not `commands.focus("end")`: on the iPad it takes the focus at once,
 * and in the next frame again. A press beside the box in between has let it go by then, and the second focus would open it
 * once more.
 */
export function focusTextShapeEnd(editor: Editor): void {
  editor.view.dispatch(editor.state.tr.setSelection(Selection.atEnd(editor.state.doc)));
  editor.view.focus();
  editor.commands.scrollIntoView();
}

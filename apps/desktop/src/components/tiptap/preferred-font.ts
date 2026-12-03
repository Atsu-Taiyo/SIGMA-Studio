import { DEFAULT_BODY_FONT_FAMILY } from "@/features/document";
import type { Editor } from "@tiptap/core";
import { readProblemFontFamily, resolveBoxFontContext } from "./text-format-controller";

/** The empty paragraph or heading the caret is waiting in. */
function emptyTextBlockAtCaret({ state: { selection } }: Editor) {
  const { parent } = selection.$from;
  return selection.empty && ["paragraph", "heading"].includes(parent.type.name) && parent.content.size === 0 ? parent : null;
}

function hasArmedFont(editor: Editor): boolean {
  return editor.state.storedMarks?.some((mark) => mark.type.name === "styledText" && mark.attrs.fontFamily) ?? false;
}

/** Arm an unformatted empty line; the next input writes the font into SigmaDoc. */
export function applyPreferredFontToEmptyLine(editor: Editor, fontFamily: string | undefined): void {
  if (!fontFamily || fontFamily === DEFAULT_BODY_FONT_FAMILY || editor.isDestroyed || !editor.isEditable) return;
  if (!emptyTextBlockAtCaret(editor) || hasArmedFont(editor)) return;
  const frame = resolveBoxFontContext(editor.state);
  if (frame.inBoxTitle ? frame.titleFontFamily : frame.bodyFontFamily) return;
  // 書体を決めた問題の中では、その書体で書く。好みの書体で上書きしない。
  if (readProblemFontFamily(editor.view.dom)) return;
  editor.chain().command(({ tr }) => {
    tr.setMeta("addToHistory", false);
    return true;
  }).setFontFamily(fontFamily).run();
}

/** Drop a font the caret was only armed with. One chosen for the empty line itself is saved on it and stays. */
export function releaseArmedFont(editor: Editor): void {
  if (editor.isDestroyed || !hasArmedFont(editor)) return;
  const line = emptyTextBlockAtCaret(editor);
  if (!line || line.attrs.emptyTextStyle?.fontFamily) return;
  editor.chain().command(({ tr }) => {
    tr.setMeta("addToHistory", false);
    return true;
  }).unsetFontFamily().run();
}

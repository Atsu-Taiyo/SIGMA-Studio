// @vitest-environment happy-dom
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { createRichTextEngineExtensions } from "@/components/tiptap/rich-text-engine";
import { SigmaDocTextAttrs } from "@/components/tiptap/sigma-doc-text-attributes";
import { applyTextFormatCommand } from "@/components/tiptap/text-format-controller";
import { formatTextEditor } from "./text-format";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach(editor => editor.destroy()));
function editorWith(content?: object[]) {
  const editor = new Editor({
    extensions: createRichTextEngineExtensions({ blockExtensions: [SigmaDocTextAttrs] }),
    content: { type: "doc", content: [{ type: "paragraph", content }] },
  });
  editors.push(editor);
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  return editor;
}
type Format = (editor: Editor, command: string, value?: string) => void;
const body: Format = (editor, command, value) => void applyTextFormatCommand(editor, { command, value }, {
  selection: null, blockNodeType: "paragraph", preserveSelectionForBlockAttributes: true, focusEditor: false,
});
const box: Format = (editor, command, value) => formatTextEditor(editor, command as Parameters<typeof formatTextEditor>[1], value);
const paragraph = (editor: Editor) => editor.getJSON().content![0]!;

describe.each([["body", body], ["box", box]])("a format of the paragraph in the %s", (_, format) => {
  it.each([["textAlign", "center"], ["lineHeight", "2"]])("keeps what was chosen for the next letter (%s)", (command, value) => {
    const editor = editorWith([{ type: "text", text: "abc" }]);
    format(editor, "bold");
    format(editor, "fontSize", "24");
    format(editor, "color", "#3b6ef7");
    format(editor, command, value);
    editor.view.dispatch(editor.state.tr.insertText("d"));
    expect(paragraph(editor)).toMatchObject({ attrs: { [command]: value }, content: [
      { text: "abc" },
      { text: "d", marks: expect.arrayContaining([{ type: "bold" }, { type: "styledText", attrs: expect.objectContaining({ fontSize: 24, color: "#3b6ef7" }) }]) },
    ] });
  });
  it("keeps the size of an empty line", () => {
    const editor = editorWith();
    format(editor, "fontSize", "24");
    format(editor, "textAlign", "center");
    expect(paragraph(editor).attrs).toMatchObject({ textAlign: "center", emptyTextStyle: { fontSize: 24 } });
    expect(editor.getAttributes("styledText").fontSize).toBe(24);
  });
  it("chooses nothing by itself", () => {
    const editor = editorWith([{ type: "text", text: "abc" }]);
    format(editor, "textAlign", "center");
    expect(editor.state.storedMarks).toBeNull();
  });
});

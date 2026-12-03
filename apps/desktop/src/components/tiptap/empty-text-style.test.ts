// @vitest-environment happy-dom
import { Editor } from "@tiptap/core";
import { afterEach, expect, it } from "vitest";
import { closeHistory } from "@tiptap/pm/history";
import { TextSelection } from "@tiptap/pm/state";
import { createRichTextEngineExtensions } from "./rich-text-engine";
import { SigmaDocTextAttrs } from "./sigma-doc-text-attributes";
import { textFlowToTiptap, tiptapToTextFlow } from "@/components/editor/text-flow/tiptap-document-adapter";
import { fromTiptap, toTiptap } from "@/lib/tiptap-adapter";
import { inlineNodesTextBlockTypographyVars } from "@/features/rendering/adapters";
import type { ParagraphNode } from "@/features/document";
const editors: Editor[] = [];
afterEach(() => { editors.splice(0).forEach(editor => editor.destroy()); });
const source: ParagraphNode = { type: "paragraph", id: "blank", children: [{ type: "text", text: "", fontSize: 18, fontFamily: "monospace" }] };
function create() {
 const editor = new Editor({ extensions: createRichTextEngineExtensions({ localHistory: true, blockExtensions: [SigmaDocTextAttrs] }), content: textFlowToTiptap([source, { type: "paragraph", id: "next", children: [{ type: "text", text: "後続" }] }]) });
 editors.push(editor); return editor;
}
it("preserves blank run typography in both adapters and the shared static typography projection", () => {
 expect(fromTiptap(toTiptap(source), source)).toEqual(source);
 const editor = create();
 expect(tiptapToTextFlow(editor.getJSON())[0]).toEqual(source);
 expect(inlineNodesTextBlockTypographyVars(source.children)).toEqual({ "--sigma-doc-text-line-font-size": "18pt" });
 const before = editor.getJSON();
 editor.commands.setTextSelection(4);
 expect(editor.getJSON()).toEqual(before);
 expect(editor.view.dom.querySelector("p")?.style.getPropertyValue("--sigma-doc-text-line-font-size")).toBe("18pt");
 editor.commands.setTextSelection(1);
 expect(editor.getAttributes("styledText").fontSize).toBe(18);
 editor.commands.insertContent("入力");
 expect(tiptapToTextFlow(editor.getJSON())[0]).toMatchObject({ children: [{ type: "text", text: "入力", fontSize: 18, fontFamily: "monospace" }] });
});
it("keeps explicit blank formatting across selection, undo/redo and reload", () => {
 const editor = create();
 editor.commands.setTextSelection(1);
 editor.view.dispatch(closeHistory(editor.state.tr));
 editor.commands.setFontSize(10);
 expect(tiptapToTextFlow(editor.getJSON())[0]).toMatchObject({ children: [{ type: "text", text: "", fontSize: 10 }] });
 editor.commands.setTextSelection(4);
 expect(tiptapToTextFlow(editor.getJSON())[0]).toMatchObject({ children: [{ fontSize: 10 }] });
 editor.commands.undo();
 expect(tiptapToTextFlow(editor.getJSON())[0]).toMatchObject({ children: [{ fontSize: 18 }] });
 editor.commands.redo();
 expect(tiptapToTextFlow(editor.getJSON())[0]).toMatchObject({ children: [{ fontSize: 10 }] });
 const saved = tiptapToTextFlow(editor.getJSON());
 editor.commands.setContent(textFlowToTiptap(saved));
 expect(tiptapToTextFlow(editor.getJSON())).toEqual(saved);
});
it("does not resize an unstyled blank line when a click arms the caret with the remembered size", () => {
 const element = document.createElement("div"); document.body.append(element);
 const editor = new Editor({ element, extensions: createRichTextEngineExtensions({ blockExtensions: [SigmaDocTextAttrs] }), content: "<p>abc</p><p></p><p>x</p>" });
 editors.push(editor);
 editor.commands.setTextSelection(2);
 editor.commands.setFontSize(24);
 editor.commands.insertContent("A");
 const blank = () => editor.getJSON().content?.[1];
 const before = blank();
 // A mouse click is a plain selection transaction, not an addToHistory:false command.
 editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 7)));
 editor.view.dom.dispatchEvent(new FocusEvent("focus"));
 expect(blank()).toEqual(before);
 expect(element.querySelectorAll("p")[1].style.getPropertyValue("--sigma-doc-text-line-font-size")).toBe("");
 editor.commands.setFontSize(10);
 expect(blank()?.attrs?.emptyTextStyle).toEqual({ fontSize: 10 });
});

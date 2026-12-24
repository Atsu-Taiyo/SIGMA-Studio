// @vitest-environment happy-dom
import { Editor } from "@tiptap/core";
import { afterEach, expect, it } from "vitest";
import { beginBoxesWith, goOnWithColor, noteOpened } from "./remembered-typing-style";
import { createRichTextEngineExtensions } from "./rich-text-engine";
import { BoxBlockExtension, BoxBlockBodyExtension, BoxBlockTitleExtension } from "./sigma-doc-container-extensions";
const editors: Editor[] = [];
afterEach(() => { editors.splice(0).forEach(editor => editor.destroy()); });
function create(content: string) {
  const element = document.createElement("div"); document.body.append(element);
  const editor = new Editor({ element, extensions: createRichTextEngineExtensions(), content });
  editors.push(editor); return editor;
}
it("carries the typed size from a list to an empty body paragraph and through a list exit", () => {
  const editor = create("<ul><li><p>箇条書き</p></li></ul><p></p>");
  editor.commands.setTextSelection(3);
  editor.commands.setFontSize(24);
  editor.commands.insertContent("追記");
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  editor.commands.insertContent("本文");
  expect(editor.getJSON().content?.at(-1)?.content?.[0]).toMatchObject({ text: "本文", marks: [{ type: "styledText", attrs: { fontSize: 24 } }] });
});
it("does not change existing text when moving the caret to a differently formatted paragraph", () => {
  const editor = create('<p><span style="font-size:24pt">大きい</span></p><p><span style="font-size:10pt">小さい</span></p>');
  editor.commands.setTextSelection(2); editor.commands.insertContent("A");
  const saved = editor.getJSON();
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  expect(editor.getJSON()).toEqual(saved);
  editor.commands.insertContent("B");
  expect(editor.getAttributes("styledText").fontSize).toBe(10);
});

it.each(["boxBlockTitle", "paragraph"])("keeps the frame font in an empty %s after typing elsewhere", nodeName => {
  const source = create("<p>先に選んだ書体</p>");
  source.commands.setFontFamily("serif");
  source.commands.setFontSize(24);
  source.commands.insertContent("A");
  const editor = new Editor({
    element: document.body.appendChild(document.createElement("div")),
    extensions: createRichTextEngineExtensions({ blockExtensions: [BoxBlockExtension, BoxBlockBodyExtension, BoxBlockTitleExtension] }),
    content: { type: "doc", content: [{ type: "boxBlock", attrs: { styleId: "plain", frame: { titleFontFamily: "monospace", bodyFontFamily: "monospace", titleFontSizePx: 15, bodyFontSizePx: 15 } }, content: [
      { type: "boxBlockTitle" }, { type: "boxBlockBody", content: [{ type: "paragraph" }] },
    ] }] },
  });
  editors.push(editor);
  let position = 0;
  editor.state.doc.descendants((node, pos) => { if (node.type.name === nodeName) position = pos + 1; });
  editor.commands.setTextSelection(position);
  const before = editor.getJSON();
  editor.view.dom.dispatchEvent(new FocusEvent("focus"));
  editor.view.dom.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "本文" }));
  expect(editor.getJSON()).toEqual(before);
  expect(editor.getAttributes("styledText").fontFamily).toBeFalsy();
  expect(editor.getAttributes("styledText").fontSize).toBeFalsy();
  editor.commands.insertContent("本文");
  expect(editor.getAttributes("styledText").fontFamily).toBeFalsy();
  expect(editor.getAttributes("styledText").fontSize).toBeFalsy();
  editor.commands.setFontFamily("sans-serif");
  editor.commands.setFontSize(18);
  editor.commands.insertContent("明示指定");
  expect(editor.getAttributes("styledText").fontFamily).toBe("sans-serif");
  expect(editor.getAttributes("styledText").fontSize).toBe(18);
});

const attrsOf = (editor: Editor) => editor.getJSON().content?.at(-1)?.content?.at(-1)?.marks?.find(mark => mark.type === "styledText")?.attrs;
const typed = (editor: Editor, text: string) => {
  editor.view.dom.dispatchEvent(new FocusEvent("focus"));
  editor.view.dom.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: text }));
  editor.view.dispatch(editor.state.tr.insertText(text));
};
it("goes on in the last color only where that is asked for, and in the last font and size everywhere", () => {
  const source = create("<p></p>");
  source.commands.setFontFamily("serif"); source.commands.setFontSize(20); source.commands.setTextColor("#d92d20");
  typed(source, "赤");
  expect(attrsOf(source)).toMatchObject({ fontFamily: "serif", fontSize: 20, color: "#d92d20" });

  const body = create("<p></p>"), box = create("<p></p>");
  typed(body, "本文");
  expect(attrsOf(body)).toMatchObject({ fontFamily: "serif", fontSize: 20, color: null });
  // What was typed last had no color of its own: that goes on as well.
  goOnWithColor(box.view);
  typed(box, "箱");
  expect(attrsOf(box)).toMatchObject({ fontFamily: "serif", fontSize: 20, color: null });
});
it("begins a box in the last color, keeps the one which is chosen there, and changes no text", () => {
  const source = create("<p></p>");
  source.commands.setFontSize(20); source.commands.setTextColor("#d92d20"); typed(source, "赤");
  const box = create("<p></p>");
  // The box gets the focus first, and the font and the size with it.
  box.view.dom.dispatchEvent(new FocusEvent("focus"));
  goOnWithColor(box.view);
  expect(box.getAttributes("styledText").color).toBe("#d92d20");
  typed(box, "箱");
  expect(attrsOf(box)).toMatchObject({ color: "#d92d20" });
  // Emptied, it begins again in that color.
  box.commands.selectAll(); box.commands.deleteSelection(); typed(box, "再");
  expect(attrsOf(box)).toMatchObject({ color: "#d92d20" });

  const other = create("<p></p>");
  goOnWithColor(other.view); other.commands.setTextColor("#1570ef"); typed(other, "青");
  expect(attrsOf(other)).toMatchObject({ color: "#1570ef" });
  const written = create("<p>前からの字</p>"), before = written.getJSON();
  goOnWithColor(written.view);
  expect(written.getJSON()).toEqual(before);
});
it("begins a box of an opened note with the size of the text above it until something is typed, and changes nothing by that", () => {
  const box = (content = "<p></p>") => {
    const editor = create(content);
    editor.view.dom.parentElement!.setAttribute("data-overlay-shape-id", "box");
    editor.view.dom.focus();
    editor.view.dom.dispatchEvent(new FocusEvent("focus"));
    return editor;
  };
  const size = (editor: Editor) => editor.getAttributes("styledText").fontSize ?? null;
  // Another note was written in before.
  const other = create("<p>前のノート</p>");
  other.view.dom.focus();
  other.commands.setFontSize(30); other.commands.insertContent("字");
  noteOpened(document);
  expect(size(box())).toBeNull();

  beginBoxesWith(document, () => 24);
  const first = box(), empty = first.getJSON();
  expect(size(first)).toBe(24);
  expect(first.getJSON()).toEqual(empty);
  // It was only put there. The next one lies under other text, and an empty line of the body takes nothing of it.
  beginBoxesWith(document, () => 18);
  const second = box();
  expect(size(second)).toBe(18);
  const body = create("<p></p>");
  body.view.dom.dispatchEvent(new FocusEvent("focus"));
  expect(size(body)).not.toBe(18);

  second.view.dom.focus();
  second.commands.insertContent("かわ");
  expect(second.getJSON().content?.[0].content?.[0]).toMatchObject({ text: "かわ", marks: [{ attrs: { fontSize: 18 } }] });
  // From now on the last typed size counts.
  beginBoxesWith(document, () => 24);
  expect(size(box())).toBe(18);
});
it("keeps a size which was chosen in an empty box for the next one", () => {
  noteOpened(document);
  const editor = create("<p></p>");
  editor.view.dom.parentElement!.setAttribute("data-overlay-shape-id", "box");
  editor.view.dom.focus();
  editor.commands.setFontSize(40);
  beginBoxesWith(document, () => 24);
  const next = create("<p></p>");
  next.view.dom.parentElement!.setAttribute("data-overlay-shape-id", "next");
  next.view.dom.dispatchEvent(new FocusEvent("focus"));
  expect(next.getAttributes("styledText").fontSize).toBe(40);
});

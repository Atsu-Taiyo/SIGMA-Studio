// @vitest-environment happy-dom
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { createRichTextEngineExtensions } from "./rich-text-engine";
import { applyTextFormatCommand } from "./text-format-controller";
import { readRenderedTextFontSize, readSelectionFontSize } from "./text-format-font-size";

const editors: Editor[] = [];
afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy());
  document.body.replaceChildren();
});

function createEditor(content: object[], options: { localHistory?: boolean } = {}) {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    extensions: createRichTextEngineExtensions(options),
    content: { type: "doc", content },
  });
  editor.view.dom.style.fontSize = "16px";
  editors.push(editor);
  return editor;
}

describe("effective font size", () => {
  it("reads inherited px in pt without adding marks, including an empty paragraph", () => {
    const editor = createEditor([{ type: "paragraph", content: [{ type: "text", text: "本文" }] }, { type: "paragraph" }]);
    const before = editor.getJSON();
    editor.commands.setTextSelection(2);
    expect(readSelectionFontSize(editor.view)).toEqual({ fontSize: 12, fontSizeMixed: false });
    editor.commands.setTextSelection(5);
    expect(readSelectionFontSize(editor.view)).toEqual({ fontSize: 12, fontSizeMixed: false });
    expect(editor.getJSON()).toEqual(before);
  });

  it("compares effective values and retains the first size when a selection is mixed", () => {
    const editor = createEditor([{ type: "paragraph", content: [
      { type: "text", text: "無指定" },
      { type: "text", text: "同じ", marks: [{ type: "styledText", attrs: { fontSize: 12 } }] },
      { type: "text", text: "注記", marks: [{ type: "styledText", attrs: { fontSize: 7.5 } }] },
    ] }]);
    expect(readSelectionFontSize(editor.view, { from: 1, to: 6 })).toEqual({ fontSize: 12, fontSizeMixed: false });
    expect(readSelectionFontSize(editor.view, { from: 1, to: 8 })).toEqual({ fontSize: 12, fontSizeMixed: true });
  });

  it.each(["text", "mathInline"])("ignores empty paragraphs around selected 13pt %s", (type) => {
    const editor = createEditor([
      { type: "paragraph" },
      { type: "paragraph", content: [{
        type,
        ...(type === "text" ? { text: "本文" } : { attrs: { id: "m1", tex: "x" } }),
        marks: [{ type: "styledText", attrs: { fontSize: 13 } }],
      }] },
      { type: "paragraph" },
    ]);
    const before = editor.getJSON();
    expect(readSelectionFontSize(editor.view, { from: 0, to: editor.state.doc.content.size }))
      .toEqual({ fontSize: 13, fontSizeMixed: false });
    expect(editor.getJSON()).toEqual(before);
  });

  it("reads an empty-paragraph-only range even when unselected text has a different size", () => {
    const editor = createEditor([
      { type: "paragraph" },
      { type: "paragraph", content: [{ type: "text", text: "本文", marks: [{ type: "styledText", attrs: { fontSize: 13 } }] }] },
    ]);
    (editor.view.nodeDOM(0) as HTMLElement).style.fontSize = "20px";
    expect(readSelectionFontSize(editor.view, { from: 0, to: 2 }))
      .toEqual({ fontSize: 15, fontSizeMixed: false });
  });

  it("keeps 13pt and 12pt text mixed while ignoring a preceding empty paragraph", () => {
    const editor = createEditor([
      { type: "paragraph" },
      { type: "paragraph", content: [
        { type: "text", text: "大", marks: [{ type: "styledText", attrs: { fontSize: 13 } }] },
        { type: "text", text: "小", marks: [{ type: "styledText", attrs: { fontSize: 12 } }] },
      ] },
    ]);
    expect(readSelectionFontSize(editor.view, { from: 0, to: editor.state.doc.content.size }))
      .toEqual({ fontSize: 13, fontSizeMixed: true });
  });

  it("reads selected shape headings and mixed runs", () => {
    const root = document.createElement("div");
    root.style.fontSize = "16px";
    root.innerHTML = '<h2 style="font-size:24px">見出し</h2><p>本文</p>';
    document.body.append(root);
    expect(readRenderedTextFontSize(root)).toEqual({ fontSize: 18, fontSizeMixed: true });
  });

  it.each(["ML__latex", "katex"])("reads the semantic math frame regardless of %s glyph scaling", (className) => {
    const root = document.createElement("div");
    root.style.fontSize = "16px";
    root.innerHTML = `<p><span data-sigma-doc-math-inline><span class="${className}" style="font-size:19px"><span style="font-size:8px">x</span><span style="font-size:6px">2</span></span></span>本文</p>`;
    document.body.append(root);
    expect(readRenderedTextFontSize(root)).toEqual({ fontSize: 12, fontSizeMixed: false });
    (root.querySelector("[data-sigma-doc-math-inline]") as HTMLElement).style.fontSize = "20px";
    expect(readRenderedTextFontSize(root)).toEqual({ fontSize: 15, fontSizeMixed: true });
  });

  it("uses stored marks for the next keystroke, without changing existing runs", () => {
    const editor = createEditor([{ type: "paragraph", content: [{ type: "text", text: "本文" }] }]);
    editor.commands.setTextSelection(2);
    const before = editor.getJSON();
    editor.commands.setFontSize(10.5);
    expect(readSelectionFontSize(editor.view)).toEqual({ fontSize: 10.5, fontSizeMixed: false });
    expect(editor.getJSON()).toEqual(before);
  });
});

it("reads a boundary-only range like a caret at its start without writing sizes", () => {
  const editor = createEditor([
    { type: "paragraph", content: [{ type: "text", text: "A", marks: [{ type: "styledText", attrs: { fontSize: 9 } }] }] },
    { type: "paragraph", content: [{ type: "text", text: "B" }] },
  ]);
  const before = editor.getJSON();
  expect(readSelectionFontSize(editor.view, { from: 2, to: 4 })).toEqual({ fontSize: 9, fontSizeMixed: false });
  expect(readSelectionFontSize(editor.view, { from: 3, to: 4 }).fontSize).toBe(12);
  expect(editor.getJSON()).toEqual(before);
});

describe("relative font size step (＋ / −)", () => {
  const sized = (text: string, fontSize: number, extra: Record<string, unknown> = {}) => (
    { type: "text", text, marks: [{ type: "styledText", attrs: { fontSize, ...extra } }] }
  );
  const step = (editor: Editor, value: "1" | "-1", selection: { from: number; to: number } | null) => applyTextFormatCommand(
    editor,
    { command: "fontSizeStep", value },
    { selection, blockNodeType: "paragraph", focusEditor: false },
  );
  const runSizes = (editor: Editor) => {
    const sizes: Array<[string, unknown]> = [];
    editor.state.doc.descendants((node) => {
      if (node.isText) sizes.push([node.text!, node.marks.find((mark) => mark.type.name === "styledText")?.attrs.fontSize ?? null]);
    });
    return sizes;
  };

  it("moves each run one step from its own size and keeps their difference", () => {
    const editor = createEditor([{ type: "paragraph", content: [
      sized("小", 10, { color: "#c00" }),
      sized("大", 14),
      { type: "text", text: "既定" },
    ] }]);
    expect(step(editor, "1", { from: 1, to: 5 })).toBe(true);
    // The unsized run starts from the size its paragraph gives it (16px = 12pt).
    expect(runSizes(editor)).toEqual([["小", 11], ["大", 15], ["既定", 13]]);
    const color = editor.state.doc.firstChild!.firstChild!.marks[0]!.attrs.color;
    expect(color).toBe("#c00");
    expect(editor.state.selection).toMatchObject({ from: 1, to: 5 });
    step(editor, "-1", { from: 1, to: 5 });
    step(editor, "-1", { from: 1, to: 5 });
    expect(runSizes(editor)).toEqual([["小", 9], ["大", 13], ["既定", 11]]);
  });

  it("starts an unsized run from its paragraph's own default size", () => {
    const editor = createEditor([
      { type: "paragraph", content: [{ type: "text", text: "大きい段落" }] },
      { type: "paragraph", content: [{ type: "text", text: "本文" }] },
    ]);
    (editor.view.nodeDOM(0) as HTMLElement).style.fontSize = "20px";
    step(editor, "1", { from: 0, to: editor.state.doc.content.size });
    expect(runSizes(editor)).toEqual([["大きい段落", 16], ["本文", 13]]);
  });

  it("changes only the selected part of a run", () => {
    const editor = createEditor([{ type: "paragraph", content: [sized("あいう", 10)] }]);
    step(editor, "1", { from: 2, to: 3 });
    expect(runSizes(editor)).toEqual([["あ", 10], ["い", 11], ["う", 10]]);
  });

  it("stops at the smallest and largest sizes", () => {
    const editor = createEditor([{ type: "paragraph", content: [sized("小", 0.5), sized("大", 511.5)] }]);
    step(editor, "-1", { from: 1, to: 3 });
    expect(runSizes(editor)).toEqual([["小", 0.1], ["大", 510.5]]);
    step(editor, "1", { from: 1, to: 3 });
    step(editor, "1", { from: 1, to: 3 });
    expect(runSizes(editor)).toEqual([["小", 2.1], ["大", 512]]);
  });

  it("is undone by one undo", () => {
    const editor = createEditor([{ type: "paragraph", content: [sized("小", 10), sized("大", 14), { type: "text", text: "既定" }] }], { localHistory: true });
    const before = editor.getJSON();
    step(editor, "1", { from: 1, to: 5 });
    expect(editor.getJSON()).not.toEqual(before);
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(before);
  });

  it("steps the size the next keystroke will use at a caret, without changing text", () => {
    const editor = createEditor([{ type: "paragraph", content: [sized("本文", 10)] }]);
    const before = editor.getJSON();
    step(editor, "1", { from: 2, to: 2 });
    expect(readSelectionFontSize(editor.view)).toEqual({ fontSize: 11, fontSizeMixed: false });
    expect(editor.getJSON()).toEqual(before);
  });

  it("rejects a value that is not a step", () => {
    const editor = createEditor([{ type: "paragraph", content: [sized("本文", 10)] }]);
    expect(step(editor, "2" as "1", { from: 1, to: 3 })).toBe(false);
    expect(runSizes(editor)).toEqual([["本文", 10]]);
  });
});

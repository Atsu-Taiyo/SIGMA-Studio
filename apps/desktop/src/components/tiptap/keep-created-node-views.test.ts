// @vitest-environment happy-dom
import { Editor, Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { afterEach, describe, expect, it } from "vitest";

import { createRichTextEngineExtensions } from "@/components/tiptap/rich-text-engine";

const editors: Editor[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

function mathEditor(extraExtensions: Extension[] = []) {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    extensions: [...createRichTextEngineExtensions({ enableMathDelimiters: true }), ...extraExtensions],
    content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "式 " }, { type: "mathInline", attrs: { id: "m1", tex: "x^2" } }] }] },
  });
  editors.push(editor);
  return editor;
}

describe("keepCreatedNodeViews", () => {
  // tiptap's `EditorContent` calls `createNodeViews()` when it comes on the screen; this is that call.
  it("does not draw the text again when the editor comes on the screen", () => {
    const editor = mathEditor();
    const paragraph = editor.view.dom.querySelector("p");
    const math = editor.view.dom.querySelector(".inline-math-glue");
    expect(paragraph).not.toBeNull();
    expect(math).not.toBeNull();

    editor.createNodeViews();

    expect(editor.view.dom.querySelector("p")).toBe(paragraph);
    expect(editor.view.dom.querySelector(".inline-math-glue")).toBe(math);
  });

  // The edit guards' decorations read guards decided after the editor was made; coming on the screen reads them again.
  it("reads the decorations again, without drawing the text again", () => {
    let locked = false;
    const lock = Extension.create({
      name: "testLock",
      addProseMirrorPlugins: () => [new Plugin({
        props: { decorations: (state) => locked ? DecorationSet.create(state.doc, [Decoration.node(0, state.doc.firstChild!.nodeSize, { class: "test-locked" })]) : null },
      })],
    });
    const editor = mathEditor([lock]);
    const paragraph = editor.view.dom.querySelector("p");
    locked = true;

    editor.createNodeViews();

    expect(editor.view.dom.querySelector("p")).toBe(paragraph);
    expect(paragraph?.classList.contains("test-locked")).toBe(true);
  });

  // `EditorContent` sets the node views to `{}` when it is taken off the screen, and the editor may be shown again.
  it("puts the node views back after they were taken off", () => {
    const editor = mathEditor();
    editor.view.setProps({ nodeViews: {} });
    const drawnWithout = editor.view.dom.querySelector("p");

    editor.createNodeViews();

    expect(Object.keys(editor.view.props.nodeViews ?? {})).toContain("mathInline");
    expect(editor.view.dom.querySelector("p")).not.toBe(drawnWithout);
  });
});

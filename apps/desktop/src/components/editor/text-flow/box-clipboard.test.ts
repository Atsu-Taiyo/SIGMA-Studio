// @vitest-environment happy-dom

import { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it } from "vitest";

import { createRichTextEngineExtensions } from "@/components/tiptap/rich-text-engine";
import { BoxBlockBodyExtension, BoxBlockExtension, BoxBlockTitleExtension } from "@/components/tiptap/sigma-doc-container-extensions";
import { SigmaDocTextAttrs } from "@/components/tiptap/sigma-doc-text-attributes";
import type { TextFlowBlock } from "@/features/text-editing";
import { collectBlocksById } from "@/lib/document-tree";
import { createTextAndShapesClipboardPayload, readEditorClipboardPayload, readTextSliceClipboardData, takeBodyTextCut } from "@/lib/editor-clipboard";
import { sampleDocument } from "@/lib/sample-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";

import { peekBodyCutHistoryGroup } from "./clipboard-history-group";
import { copyTextFlowSelection, cutTextFlowSelection, pasteTextAndShapesFromClipboard, pasteTextFlowBlocksFromClipboard, writeTextFlowSelectionSliceClipboard } from "./clipboard-transactions";
import { textFlowToTiptap, tiptapToTextFlow } from "./tiptap-document-adapter";

const editors: Editor[] = [];
afterEach(() => {
  while (editors.length) editors.pop()!.destroy();
  peekBodyCutHistoryGroup();
});

function editorFor(blocks: TextFlowBlock[]) {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: createRichTextEngineExtensions({
      blockExtensions: [SigmaDocTextAttrs, BoxBlockExtension, BoxBlockTitleExtension, BoxBlockBodyExtension],
    }),
    content: textFlowToTiptap(blocks),
    editorProps: {
      handleDOMEvents: {
        copy: (view, event) => copyTextFlowSelection(view, event, blocks),
        cut: (view, event) => cutTextFlowSelection(view, event, blocks),
      },
      handlePaste: (view, event, slice) => pasteTextFlowBlocksFromClipboard(view, event, slice),
    },
  });
  editors.push(editor);
  return editor;
}

const paragraph = (id: string, text: string): Extract<TextFlowBlock, { type: "paragraph" }> => ({ type: "paragraph", id, children: text ? [{ type: "text", text }] : [] });
const box = (id: string, blocks: TextFlowBlock[]): Extract<TextFlowBlock, { type: "boxBlock" }> => ({ type: "boxBlock", id, styleId: "itembox", title: [{ type: "text", text: "題名" }], blocks });

function position(editor: Editor, id: string): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => { if (node.attrs.sigmaDocId === id) found = pos; });
  expect(found).toBeGreaterThanOrEqual(0);
  return found;
}

function transfer(editor: Editor, action: "copy" | "cut") {
  const data = new DataTransfer();
  const event = new ClipboardEvent(action, { clipboardData: data, bubbles: true, cancelable: true });
  editor.view.dom.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  return { data, event };
}

function paste(editor: Editor, data: DataTransfer, target: string, offset = 1) {
  editor.commands.setTextSelection(position(editor, target) + 1 + offset);
  editor.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  editor.state.doc.check();
  return tiptapToTextFlow(editor.getJSON());
}

function copy(editor: Editor) {
  const { data } = transfer(editor, "copy");
  // TextFlowEditor's delegated copy handler runs after ProseMirror's handler.
  writeTextFlowSelectionSliceClipboard(editor.view, data);
  const payload = readEditorClipboardPayload(data);
  expect(payload?.kind).toBe("textFlowBlocks");
  if (payload?.kind !== "textFlowBlocks") throw new Error("Expected text payload");
  return { data, blocks: payload.blocks };
}

describe("copying contents inside a box", () => {
  describe.each(["copy", "cut"] as const)("%s and paste", (action) => {
    it.each([
      { start: 1, end: 3, selected: "BC", remaining: "AD" },
      { start: 0, end: 4, selected: "ABCD", remaining: "" },
    ])("pastes $selected inline inside and outside the same box", ({ start, end, selected, remaining }) => {
      const editor = editorFor([box("outer", [paragraph("src", "ABCD"), paragraph("target", "XY")])]);
      const pos = position(editor, "src") + 1;
      editor.commands.setTextSelection({ from: pos + start, to: pos + end });
      const { data, event } = transfer(editor, action);
      const source = action === "copy" ? "ABCD" : remaining;
      const target = paragraph("target", `X${selected}Y`);
      expect(paste(editor, data, "target")).toEqual([
        box("outer", [paragraph("src", source), target]),
      ]);
      expect(paste(editorFor([paragraph("target", "XY")]), data, "target")).toEqual([target]);
      if (action === "cut") {
        expect(takeBodyTextCut(event)).toMatchObject({
          text: selected, slice: { openStart: 1, openEnd: 1, content: [{ type: "paragraph" }] },
        });
      }
    });

    it("pastes the selected paragraphs, formula and list inside and outside the box", () => {
      const rich: TextFlowBlock = { type: "paragraph", id: "rich", children: [
        { type: "text", text: "AB", marks: ["bold"] },
        { type: "mathInline", id: "math", tex: "x^2", display: "inline", semanticRole: "expression" },
      ] };
      const list: TextFlowBlock = { type: "list", id: "list", listType: "bullet",
        items: [{ type: "listItem", id: "item", children: [{ type: "text", text: "項目" }] }] };
      const target = paragraph("target", "X");
      const editor = editorFor([box("outer", [rich, list, paragraph("tail", "last"), target])]);
      editor.commands.setTextSelection({ from: position(editor, "rich") + 1, to: position(editor, "tail") + 5 });
      const { data } = transfer(editor, action);
      const expected = [
        { type: "paragraph", children: [rich.children[0], { type: "mathInline", tex: "x^2", id: expect.not.stringMatching(/^math$/) }] },
        { type: "list", listType: "bullet", items: [{ children: list.items[0].children }] },
        { type: "paragraph", children: [{ type: "text", text: "last" }] },
      ];
      const [outer] = paste(editor, data, "target");
      if (outer.type !== "boxBlock") throw new Error("Missing outer box");
      expect(outer.blocks.slice(-4)).toMatchObject([target, ...expected]);
      expect(paste(editorFor([target]), data, "target")).toMatchObject([target, ...expected]);
    });

    it("unwraps the innermost body even through a nested problem area", () => {
      const editor = editorFor([box("outer", [{
        type: "problem", id: "problem", tags: [], lead: [], hints: [], solution: [],
        prompt: [box("inner", [paragraph("inside", "ABCD")])],
      }])]);
      const pos = position(editor, "inside");
      editor.commands.setTextSelection({ from: pos + 2, to: pos + 4 });
      const { data } = transfer(editor, action);
      expect(paste(editorFor([paragraph("target", "XY")]), data, "target")).toEqual([paragraph("target", "XBCY")]);
    });
  });

  it("keeps a whole box between selected paragraphs and renews the frame and child IDs", () => {
    const source = [paragraph("before", "AB"), box("outer", [paragraph("inside", "body")]), paragraph("after", "CD")];
    const editor = editorFor(source);
    editor.commands.setTextSelection({ from: position(editor, "before") + 2, to: position(editor, "after") + 2 });
    const result = paste(editor, copy(editor).data, "after", 2);
    expect(result).toMatchObject([...source,
      { type: "paragraph", children: [{ type: "text", text: "B" }] },
      box(expect.any(String), [paragraph(expect.any(String), "body")]),
      { type: "paragraph", children: [{ type: "text", text: "C" }] },
    ]);
    expect(collectBlocksById(result).size).toBe(8);
    const saved = parseSigmaDocument({ ...sampleDocument, content: result });
    expect([...collectBlocksById(saved.content).keys()]).toEqual([...collectBlocksById(result).keys()]);
  });

  it("copies a partial paragraph without its enclosing box in every clipboard format", () => {
    const source = [box("outer", [paragraph("inside", "ABCD")])];
    const editor = editorFor(source);
    const pos = position(editor, "inside");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos + 2, pos + 4)));
    const copied = copy(editor);
    expect(copied.blocks).toEqual([paragraph("inside", "BC")]);
    expect(copied.data.getData("text/plain")).toBe("BC");
    expect(copied.data.getData("text/html")).not.toContain("sigma-doc-box-block");
    expect(readTextSliceClipboardData(copied.data)?.slice).toMatchObject({ openStart: 1, openEnd: 1, content: [{ type: "paragraph" }] });

    editor.commands.setContent(textFlowToTiptap([paragraph("target", "XY")]));
    expect(paste(editor, copied.data, "target")).toEqual([paragraph("target", "XBCY")]);
  });

  it("copies multiple body paragraphs without manufacturing a box or including its title", () => {
    const source = [box("outer", [paragraph("one", "first"), paragraph("two", "second")])];
    const editor = editorFor(source);
    const from = position(editor, "one") + 1;
    const to = position(editor, "two") + 1 + "second".length;
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)));
    const copied = copy(editor);
    expect(copied.blocks).toEqual([paragraph("one", "first"), paragraph("two", "second")]);
    expect(copied.data.getData("text/plain")).not.toContain("題名");
    const expected = [paragraph(expect.any(String), "first"), paragraph(expect.any(String), "second")];
    expect(paste(editor, copied.data, "two", 6)).toMatchObject([box("outer", [...copied.blocks, ...expected])]);
    const target = paragraph("target", "X");
    expect(paste(editorFor([target]), copied.data, "target")).toMatchObject([target, ...expected]);
  });

  it("preserves an explicitly selected whole box including a nested box", () => {
    const source = [box("outer", [paragraph("one", "first"), box("inner", [paragraph("two", "second")])])];
    const editor = editorFor(source);
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, position(editor, "outer"))));
    expect(copy(editor).blocks).toEqual(source);
  });

  it("preserves a whole nested box selected as a node inside its enclosing body", () => {
    const inner = box("inner", [paragraph("two", "second")]);
    const source = [box("outer", [paragraph("one", "first"), inner])];
    const editor = editorFor(source);
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, position(editor, "inner"))));
    const copied = copy(editor);
    expect(copied.blocks).toEqual([inner]);
    const pasted = paste(editor, copied.data, "one", 5);
    expect(pasted).toMatchObject([
      box("outer", [paragraph("one", "first"), box(expect.any(String), [paragraph(expect.any(String), "second")]), inner]),
    ]);
    expect(collectBlocksById(pasted).size).toBe(6);
  });

  it("retains rich text, a boxed formula and an explicitly nested box in selected body contents", () => {
    const rich: TextFlowBlock = { type: "paragraph", id: "rich", children: [
      { type: "text", text: "AB", marks: ["bold"], fontSize: 18 },
      { type: "mathInline", id: "math", tex: String.raw`\frac{x}{y}`, display: "inline", semanticRole: "expression", marks: ["boxed"] },
    ] };
    const inner = box("inner", [paragraph("nested", "nested")]);
    const tail = paragraph("tail", "last");
    const source = [box("outer", [rich, inner, tail])];
    const editor = editorFor(source);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc,
      position(editor, "rich") + 1, position(editor, "tail") + 1 + 4)));
    expect(copy(editor).blocks).toEqual([rich, inner, tail]);
  });

  it("leaves a selection spanning the box title and body structural", () => {
    const source = [box("outer", [paragraph("inside", "ABCD")])];
    const editor = editorFor(source);
    let titlePos = -1;
    editor.state.doc.descendants((node, pos) => { if (node.type.name === "boxBlockTitle") titlePos = pos + 1; });
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc,
      titlePos, position(editor, "inside") + 5)));
    expect(copy(editor).blocks).toEqual(source);
  });

  it("uses the delegated copy's normalized slice for mixed text/shape paste", () => {
    const source = [box("outer", [paragraph("inside", "ABCD")])];
    const editor = editorFor(source);
    const pos = position(editor, "inside");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos + 2, pos + 4)));
    const copied = copy(editor);
    const text = readTextSliceClipboardData(copied.data)!;
    const payload = createTextAndShapesClipboardPayload(text, [{
      id: "shape", type: "text", x: 100, y: 100, rotation: 0,
      props: { w: 100, h: 40, size: "m", color: "#111111", blocks: [paragraph("label", "label")] },
    }], {}, "source");
    editor.commands.setContent(textFlowToTiptap([paragraph("target", "XY")]));
    editor.commands.setTextSelection(2);
    const event = new ClipboardEvent("paste", { clipboardData: copied.data, cancelable: true });
    expect(pasteTextAndShapesFromClipboard(editor.view, event, editor.state.selection.content(), payload)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(tiptapToTextFlow(editor.getJSON())).toEqual([paragraph("target", "XBCY")]);
  });
});

import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";

import { createRichTextEngineExtensions } from "@/components/tiptap/rich-text-engine";
import { createInlineMathJoinerPlugin, INLINE_MATH_JOINS_PRECEDING_ATTRIBUTE } from "./inline-math-glue";

/**
 * 前の字が始めの括弧の数式にだけ、括弧とつなぐ装飾が付き、前の字を打ち替えると付け外しされること。
 * 決まりそのものは静的レンダラと同じ `inlineMathJoinsPrecedingText` (`rich-text-dom.test.ts`)。
 */
const schema = getSchema(createRichTextEngineExtensions({ enableMathDelimiters: true }));
const plugin = createInlineMathJoinerPlugin("mathInline");

function math(id: string, marks: string[] = []) {
  return schema.nodes.mathInline.create({ id, tex: "x" }, null, marks.map((name) => schema.marks[name].create()));
}

function paragraph(...children: Array<string | ReturnType<typeof math>>) {
  return schema.nodes.paragraph.create(null, children.map((child) => (typeof child === "string" ? schema.text(child) : child)));
}

function joinedIds(state: EditorState): string[] {
  return plugin.getState(state)!.find()
    .filter((decoration) => (decoration as unknown as { type: { attrs: Record<string, string> } }).type.attrs[INLINE_MATH_JOINS_PRECEDING_ATTRIBUTE] === "")
    .map((decoration) => String(state.doc.nodeAt(decoration.from)?.attrs.id))
    .sort();
}

describe("the decoration that joins inline math to an opening bracket", () => {
  it("is put only on formulas right after an opening bracket", () => {
    const doc = schema.nodes.doc.create(null, [
      paragraph("条件（", math("a"), "）と", math("b"), "「", math("c"), "」"),
      paragraph("区間[", math("d"), math("e"), "（ ", math("f")),
      paragraph("囲み（", math("g", ["boxed"]), "太字（"),
    ]);
    expect(joinedIds(EditorState.create({ doc, plugins: [plugin] }))).toEqual(["a", "c", "d"]);
  });

  it("follows the character before the formula as it is typed and deleted", () => {
    let state = EditorState.create({ doc: schema.nodes.doc.create(null, [paragraph("前", math("a")), paragraph("（", math("b"))]), plugins: [plugin] });
    expect(joinedIds(state)).toEqual(["b"]);

    // 「前」の後に「（」を打つ。
    state = state.apply(state.tr.insertText("（", 2));
    expect(joinedIds(state)).toEqual(["a", "b"]);

    // 2 つ目の段落の「（」を消す。
    const bracket = state.doc.child(0).nodeSize + 1;
    state = state.apply(state.tr.delete(bracket, bracket + 1));
    expect(joinedIds(state)).toEqual(["a"]);

    // 数式の前に字を足すと、括弧の直後ではなくなる。
    state = state.apply(state.tr.insertText("x", 3));
    expect(joinedIds(state)).toEqual([]);
  });
});

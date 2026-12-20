// @vitest-environment happy-dom

import { Editor } from "@tiptap/core";
import { describe, expect, it } from "vitest";

import { OverlayTextBlockAttrs } from "@/components/editor/overlay-canvas/overlay-text-block-attrs";
import { textFlowToTiptap, tiptapToTextFlow } from "@/components/editor/text-flow/tiptap-document-adapter";
import { createRichTextEngineExtensions } from "@/components/tiptap/rich-text-engine";
import { SigmaDocTextAttrs } from "@/components/tiptap/sigma-doc-text-attributes";
import { SigmaDocTextIdentity } from "@/components/tiptap/sigma-doc-text-identity";
import type { TextFlowBlock } from "@/features/text-editing";
import type { TiptapDoc } from "@/lib/tiptap-adapter";

const blocks = [{
  type: "list", id: "list", listType: "ordered",
  items: [{ type: "listItem", id: "item", spaceAfterPx: 4, children: [{ type: "text", text: "前半後半" }] }],
}] as TextFlowBlock[];

/** 画面の `li` と、開き直したときの `li` の下余白。 */
function spacing(editor: Editor): { shown: string[]; reopened: (number | null)[] } {
  const saved = tiptapToTextFlow(editor.getJSON() as TiptapDoc, blocks);
  const reopened = textFlowToTiptap(saved).content?.[0]?.content ?? [];
  return {
    shown: Array.from(editor.view.dom.querySelectorAll("li"), (item) => item.style.getPropertyValue("--sigma-doc-list-item-space-after")),
    reopened: reopened.map((item) => (item.attrs?.spaceAfterPx as number | null) ?? null),
  };
}

describe.each([
  ["本文", [SigmaDocTextAttrs, SigmaDocTextIdentity]],
  ["図中テキスト", [OverlayTextBlockAttrs]],
])("項目の下余白: %s", (_name, blockExtensions) => {
  it.each([
    ["途中", 5, ["4px", "4px"], [4, 4]],
    ["末尾", 7, ["4px", ""], [4, null]],
  ])("項目の%sで割っても、画面と開き直した後が同じ", (_where, position, shown, reopened) => {
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: createRichTextEngineExtensions({ blockExtensions, bodyBlocks: true }),
      content: textFlowToTiptap(blocks),
    });
    editor.commands.setTextSelection(position);
    editor.commands.splitListItem("listItem");
    expect(spacing(editor)).toEqual({ shown, reopened });
    editor.destroy();
  });
});

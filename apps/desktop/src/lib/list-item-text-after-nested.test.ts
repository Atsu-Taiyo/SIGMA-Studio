import { describe, expect, it } from "vitest";

import { listItemBodyBlocks, type ListItemNode, type ListNode, type SigmaBlock, type SigmaDocument } from "@/features/document";
import { moveBlocksByDrag } from "@/lib/block-drag-move";
import { removeBlockFromDocument, updateBlockInDocument } from "@/lib/document-tree";
import { createTextFlowClipboardPayload, getEditorClipboardPlainText } from "@/lib/editor-clipboard";
import { parseMarkdownToTextFlowBlocks } from "@/lib/markdown-to-text-flow";
import { importTexDocument } from "@/lib/tex-import";

/**
 * Text after a nested list inside a list item (item 308): every path that rebuilds an item keeps
 * the order `nestedAfter` gives, and the paths that read text read it in that order.
 */
const text = (value: string) => [{ type: "text" as const, text: value }];
const paragraph = (id: string, value = id) => ({ type: "paragraph" as const, id, children: text(value) });
const cases = (id = "cases"): ListNode => ({
  type: "list", id, listType: "bullet",
  items: [
    { type: "listItem", id: `${id}_a`, children: text("頂点 A") },
    { type: "listItem", id: `${id}_b`, children: text("頂点 B") },
  ],
});
function item(extra: Partial<ListItemNode> = {}): ListItemNode {
  return {
    type: "listItem", id: "li", children: text("ある時刻で P が次のいずれかにいる。"),
    continuations: [paragraph("before"), paragraph("after", "ことを示せ。")],
    nested: [cases()],
    nestedAfter: [1],
    ...extra,
  };
}
function doc(content: SigmaBlock[]): SigmaDocument {
  return { docId: "doc", schemaVersion: 1, metadata: { title: "t" }, content } as unknown as SigmaDocument;
}
const listOf = (document: SigmaDocument) => document.content[0] as ListNode;
const order = (value: ListItemNode) => listItemBodyBlocks(value).map((block) => block.id);

describe("text after a nested list", () => {
  it("is kept where it is when another block of the item is removed", () => {
    const document = doc([{ type: "list", id: "list", listType: "ordered", items: [item()] }]);
    expect(order(listOf(removeBlockFromDocument(document, "before")).items[0])).toEqual(["cases", "after"]);
    expect(order(listOf(removeBlockFromDocument(document, "cases")).items[0])).toEqual(["before", "after"]);
    expect(listOf(removeBlockFromDocument(document, "cases")).items[0].nestedAfter).toBeUndefined();
  });

  it("is kept where it is when a block of the item is updated", () => {
    const document = doc([{ type: "list", id: "list", listType: "ordered", items: [item()] }]);
    const updated = updateBlockInDocument(document, "after", (block) => ({ ...block, children: text("ことを証明せよ。") }) as typeof block);
    expect(order(listOf(updated).items[0])).toEqual(["before", "cases", "after"]);
  });

  it("is moved by drag in the order on the page", () => {
    const document = doc([{ type: "list", id: "list", listType: "ordered", items: [item()] }, paragraph("outside")]);
    const moved = moveBlocksByDrag(document, { unitIds: ["outside"], target: { kind: "sibling", anchorId: "after", position: "before" } });
    expect(order(listOf(moved).items[0])).toEqual(["before", "cases", "outside", "after"]);
    const out = moveBlocksByDrag(document, { unitIds: ["before"], target: { kind: "sibling", anchorId: "outside", position: "after" } });
    expect(order(listOf(out).items[0])).toEqual(["cases", "after"]);
  });

  it("is copied as text in the order on the page", () => {
    expect(getEditorClipboardPlainText(createTextFlowClipboardPayload([{ type: "list", id: "list", listType: "bullet", items: [item()] }])).split("\n")).toEqual([
      "- ある時刻で P が次のいずれかにいる。",
      "  before",
      "  - 頂点 A",
      "  - 頂点 B",
      "  ことを示せ。",
    ]);
  });

  it("comes from TeX after the nested enumerate instead of joining the item's first line", () => {
    const imported = importTexDocument(String.raw`
\begin{document}
\begin{enumerate}
\item ある時刻で P が次のいずれかにいる。
\begin{itemize}
\item 頂点 A
\item 頂点 B
\end{itemize}
ことを示せ。
\end{enumerate}
\end{document}
`);
    const list = imported.content.find((block): block is ListNode => block.type === "list")!;
    const [first] = list.items;
    expect(first.children.map((node) => (node.type === "text" ? node.text : "")).join("")).toBe("ある時刻で P が次のいずれかにいる。");
    expect(listItemBodyBlocks(first).map((block) => block.type)).toEqual(["list", "paragraph"]);
    expect(first.nestedAfter).toEqual([0]);
  });

  it("comes from Markdown after the nested list", () => {
    const [list] = parseMarkdownToTextFlowBlocks([
      "1. ある時刻で P が次のいずれかにいる。",
      "   - 頂点 A",
      "   - 頂点 B",
      "",
      "   ことを示せ。",
    ].join("\n").replace("\n\n", "\n"))! as [ListNode];
    const [first] = list.items;
    expect(listItemBodyBlocks(first).map((block) => block.type)).toEqual(["list", "paragraph"]);
    expect(first.nestedAfter).toEqual([0]);
  });
});

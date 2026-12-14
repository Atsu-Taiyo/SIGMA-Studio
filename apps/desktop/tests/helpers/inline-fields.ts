import type { InlineNode, OverlayShape, SigmaCommentThread, SigmaDocument, SigmaTableCellContent } from "@/features/document";

/**
 * An example for every property of the model that holds runs, by the type that has it. `formatted-text.test.ts` holds
 * the list against the types, so a property that is added later has to be added here, and is then written over by
 * every test that goes through them.
 */

type Block = SigmaDocument["content"][number];
const plain = (text: string): InlineNode[] => [{ type: "text", text }];

export const BLOCKS_WITH_RUNS = {
  "ParagraphNode.children": (id: string, nodes: InlineNode[]): Block => ({ type: "paragraph", id, children: nodes }),
  "HeadingNode.children": (id: string, nodes: InlineNode[]): Block => ({ type: "heading", id, level: 2, children: nodes }),
  "ListItemNode.children": (id: string, nodes: InlineNode[]): Block => ({
    type: "list", id, listType: "bullet", items: [{ type: "listItem", id: `${id}_i1`, children: plain("前の項目") }, { type: "listItem", id: `${id}_i2`, children: nodes }],
  }),
  "CodeBlockNode.children": (id: string, nodes: InlineNode[]): Block => ({ type: "codeBlock", id, children: nodes }),
  "BoxBlockNode.title": (id: string, nodes: InlineNode[]): Block => ({
    type: "boxBlock", id, styleId: "fancybox", title: nodes, blocks: [{ type: "paragraph", id: `${id}_b1`, children: plain("囲みの中身") }],
  }),
  "BoxBlockNode.subtitle": (id: string, nodes: InlineNode[]): Block => ({
    type: "boxBlock", id, styleId: "fancybox", title: plain("囲み"), subtitle: nodes, blocks: [{ type: "paragraph", id: `${id}_b1`, children: plain("囲みの中身") }],
  }),
} satisfies Record<string, (id: string, nodes: InlineNode[]) => Block>;

const table = (id: string, content: SigmaTableCellContent[]): OverlayShape => ({
  id, type: "tableShape", x: 0, y: 0, rotation: 0,
  props: {
    w: 320, h: 80,
    table: {
      version: 1, kind: "plain", grid: { borderColor: "#111111", borderWidth: 1 }, defaultCellStyle: {},
      columns: [{ id: `${id}_c1`, width: { mode: "fr", value: 1 } }, { id: `${id}_c2`, width: { mode: "fr", value: 1 } }],
      rows: [{ id: `${id}_r1`, height: { mode: "auto", min: 32 } }],
      cells: [
        { id: `${id}_1`, rowId: `${id}_r1`, columnId: `${id}_c1`, content },
        { id: `${id}_2`, rowId: `${id}_r1`, columnId: `${id}_c2`, content: [{ type: "paragraph", id: `${id}_p2`, children: plain("隣") }] },
      ],
    },
  },
});

export const SHAPES_WITH_RUNS = {
  "SigmaTableCellParagraph.children": (id: string, nodes: InlineNode[]): OverlayShape => table(id, [{ type: "paragraph", id: `${id}_p1`, children: nodes }]),
  "SigmaTableTrend.label": (id: string, nodes: InlineNode[]): OverlayShape => table(id, [{ type: "trend", id: `${id}_t1`, direction: "up", label: nodes }]),
} satisfies Record<string, (id: string, nodes: InlineNode[]) => OverlayShape>;

/** The text of a figure is paragraphs, so it adds no property of its own. */
export const textShape = (type: "text" | "callout", id: string, nodes: InlineNode[]): OverlayShape => ({
  id, type, x: 0, y: 0, rotation: 0,
  props: {
    w: 200, h: 60, color: "#111111", size: "m", blocks: [{ type: "paragraph", id: `${id}_p1`, children: nodes }],
    ...(type === "callout" ? { fill: "none", dash: "solid", strokeWidth: "m", radius: 8, tail: { baseStart: { x: 20, y: 60 }, baseEnd: { x: 40, y: 60 }, tip: { x: 30, y: 90 } } } : {}),
  },
}) as OverlayShape;

export const COMMENTS_WITH_RUNS = {
  "SigmaCommentMessage.body": (id: string, nodes: InlineNode[]): SigmaCommentThread => ({
    id, anchor: { type: "document" }, createdAt: "2026-12-14T00:00:00.000Z", messages: [{ id: `${id}_m1`, createdAt: "2026-12-14T00:00:00.000Z", body: nodes }],
  }) as unknown as SigmaCommentThread,
} satisfies Record<string, (id: string, nodes: InlineNode[]) => SigmaCommentThread>;

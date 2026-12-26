import { type SigmaBodyBlock,
  PROBLEM_AREA_ORDER,
  type BoxBlockNode,
  type InlineNode,
  type LayoutSectionChildBlock,
  type ParagraphNode,
  type ProblemAreaBlock,
  type SigmaBlock,
  type SigmaDocument,
} from "@/features/document";

export type BoxUnwrapResult =
  | { ok: true; document: SigmaDocument; firstBlockId: string }
  | { ok: false; reason: "not-box" | "invalid-parent" };

const captions = (nodes: InlineNode[] | undefined) => nodes?.some(node => node.type === "mathInline" || node.text.trim() !== "")
  ? nodes
  : undefined;

/** A removed frame can be the target of a comment or a figure. Keep its id as a paragraph in that case. */
function needsLandmark(document: SigmaDocument, boxId: string): boolean {
  if (document.comments?.some(({ anchor }) => {
    if (anchor.type === "textRange") return anchor.start.blockId === boxId || anchor.end.blockId === boxId;
    return (anchor.type === "block" || anchor.type === "inlineMath") && anchor.blockId === boxId;
  })) return true;
  const layout = document.pageLayout;
  return [layout?.overlay, layout?.header?.overlay, layout?.footer?.overlay].some(overlay =>
    overlay?.overlaySnapshot?.shapes.some(({ anchor }) => anchor?.type === "block" && anchor.blockId === boxId),
  );
}

function promotedBlocks(box: BoxBlockNode, document: SigmaDocument): SigmaBlock[] {
  const title = captions(box.title);
  const subtitle = captions(box.subtitle);
  const children: SigmaBlock[] = [...box.blocks];
  if (title || subtitle || needsLandmark(document, box.id) || children.length === 0) {
    // The old box id belongs to the title/anchor, never to a promoted child. Text and math in the
    // title (including a second title) stay editable. No ids are minted or reassigned.
    const paragraph: ParagraphNode = {
      type: "paragraph",
      id: box.id,
      children: title && subtitle ? [...title, { type: "text", text: "\n" }, ...subtitle] : title ?? subtitle ?? [],
    };
    children.unshift(paragraph);
  }
  if (box.pagination?.break && !children[0].pagination?.break) {
    children[0] = { ...children[0], pagination: { ...children[0].pagination, break: true } };
  }
  return children;
}

function canLiveInProblemArea(block: SigmaBlock): block is ProblemAreaBlock {
  return block.type !== "problem" && block.type !== "section";
}

function canLiveInSection(block: SigmaBlock): block is LayoutSectionChildBlock {
  return block.type !== "problem" && block.type !== "layoutSection";
}

/** Remove one body box in place. All its child ids and their reading order survive. */
export function unwrapBoxBlock(document: SigmaDocument, boxId: string): BoxUnwrapResult {
  let firstBlockId: string | undefined;
  let reason: "not-box" | "invalid-parent" = "not-box";

  function visit<Block extends SigmaBlock>(
    blocks: Block[], allows: (block: SigmaBlock) => block is Block,
  ): Block[] {
    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index];
      if (block.id === boxId && block.type === "boxBlock") {
        const promoted = promotedBlocks(block, document);
        if (!promoted.every(allows)) {
          reason = "invalid-parent";
          return blocks;
        }
        firstBlockId = promoted[0].id;
        return [...blocks.slice(0, index), ...promoted, ...blocks.slice(index + 1)];
      }
      const child = visitContainer(block);
      if (child !== block && allows(child)) return [...blocks.slice(0, index), child, ...blocks.slice(index + 1)];
      if (reason === "invalid-parent") return blocks;
    }
    return blocks;
  }

  const any = (block: SigmaBlock): block is SigmaBlock => Boolean(block);
  function visitContainer(block: SigmaBlock): SigmaBlock {
    if (block.type === "boxBlock") {
      const blocks = visit(block.blocks as SigmaBlock[], any) as SigmaBodyBlock[];
      return blocks === block.blocks ? block : { ...block, blocks };
    }
    if (block.type === "layoutSection") {
      const children = visit(block.children, canLiveInSection);
      if (children === block.children) return block;
      const starts = block.layout.columnStartIds;
      // An independent column still starts at the exact position where the old box began.
      const layout = starts?.includes(boxId)
        ? { ...block.layout, columnStartIds: starts.map(id => id === boxId ? firstBlockId! : id) }
        : block.layout;
      return { ...block, children, layout };
    }
    if (block.type === "problem") {
      for (const area of PROBLEM_AREA_ORDER) {
        const children = visit(block[area], canLiveInProblemArea);
        if (children !== block[area]) return { ...block, [area]: children };
        if (reason === "invalid-parent") break;
      }
    }
    return block;
  }

  const content = visit(document.content, any);
  return firstBlockId && content !== document.content
    ? { ok: true, document: { ...document, content }, firstBlockId }
    : { ok: false, reason };
}

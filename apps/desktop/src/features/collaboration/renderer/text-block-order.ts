import { listItemBodyBlocks, PROBLEM_AREA_ORDER, type ListItemNode, type SigmaDocument } from "@/features/document";

type Node = Record<string, unknown>;

const blocksOf = (value: unknown): readonly Node[] =>
  Array.isArray(value) ? value.filter((child): child is Node => typeof child === "object" && child !== null) : [];

/**
 * The blocks inside `node`, in the order the text-flow editor lays them out. Problem areas follow
 * `PROBLEM_AREA_ORDER` (the editor's order, not the page layout's). Inline children are not blocks.
 */
function innerBlocks(node: Node): readonly Node[] {
  switch (node.type) {
    case "problem": return PROBLEM_AREA_ORDER.flatMap((area) => blocksOf(node[area]));
    case "list": return blocksOf(node.items);
    case "listItem": return blocksOf(listItemBodyBlocks({
      continuations: blocksOf(node.continuations) as unknown as ListItemNode["continuations"],
      nested: blocksOf(node.nested) as unknown as ListItemNode["nested"],
      nestedAfter: node.nestedAfter as ListItemNode["nestedAfter"],
    }));
    case "layoutSection": return blocksOf(node.children);
    case "boxBlock":
    case "quote": return blocksOf(node.blocks);
    default: return [];
  }
}

/**
 * Whether block `first` comes before block `second` in the editor's text, or null when either is
 * not a block of the document. A selection's two ends are told apart by this when they sit in
 * different blocks, where offsets cannot.
 */
export function textBlockComesFirst(document: SigmaDocument, first: string, second: string): boolean | null {
  const stack: Node[] = [...blocksOf(document.content)].reverse();
  let seen: string | null = null;
  while (stack.length) {
    const node = stack.pop()!;
    if (node.id === first || node.id === second) {
      if (seen === null) seen = node.id;
      else return seen === first;
    }
    stack.push(...[...innerBlocks(node)].reverse());
  }
  return null;
}

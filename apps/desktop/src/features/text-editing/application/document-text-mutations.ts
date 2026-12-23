import { listItemBodyBlocks, listItemContinuationInlineNodes, PROBLEM_AREA_ORDER, withListItemBody } from "@/features/document";
import type {
  BoxBlockChildBlock,
  BoxBlockNode,
  CodeBlockNode,
  InlineNode,
  LayoutSectionChildBlock,
  ListItemNode,
  ListNode,
  ProblemAreaBlock,
  QuoteBlockNode,
  RichBlock,
  SigmaBlock,
  SigmaDocument,
} from "@/features/document";
import { findInlineTextMatches, type InlineTextMatch } from "../model";

export interface DocumentTextMutationOptions {
  now?: () => string;
}

export function updateInlineMathTexInDocument(
  document: SigmaDocument,
  mathInlineId: string,
  tex: string,
  options: DocumentTextMutationOptions = {},
): SigmaDocument {
  let updated = false;
  const updateInlineNodes = (children: InlineNode[]): InlineNode[] => {
    let childrenUpdated = false;
    const nextChildren = children.map((child) => {
      if (child.type !== "mathInline" || child.id !== mathInlineId) {
        return child;
      }

      if (child.tex === tex) {
        return child;
      }

      childrenUpdated = true;
      updated = true;
      return { ...child, tex };
    });

    return childrenUpdated ? nextChildren : children;
  };
  const updateRichBlock = (block: RichBlock): RichBlock => {
    if (block.type === "list") {
      const items = updateListItems(block.items);
      return items === block.items ? block : { ...block, items };
    }

    const children = updateInlineNodes(block.children);
    return children === block.children ? block : { ...block, children };
  };
  const updateCodeBlock = (block: CodeBlockNode): CodeBlockNode => {
    const children = updateInlineNodes(block.children);
    return children === block.children ? block : { ...block, children };
  };
  const updateQuoteBlock = (block: QuoteBlockNode): QuoteBlockNode => {
    let blocksUpdated = false;
    const nextBlocks = block.blocks.map((child) => {
      const nextChild = child.type === "divider"
        ? child
        : child.type === "codeBlock"
          ? updateCodeBlock(child)
          : updateRichBlock(child);
      if (nextChild !== child) {
        blocksUpdated = true;
      }
      return nextChild as typeof child;
    });
    return blocksUpdated ? { ...block, blocks: nextBlocks } : block;
  };
  const updateListItems = (items: ListItemNode[]): ListItemNode[] => {
    let itemsUpdated = false;
    const nextItems = items.map((item) => {
      const children = updateInlineNodes(item.children);
      const nextContinuations = item.continuations?.map((continuation) => {
        const continuationChildren = updateInlineNodes(listItemContinuationInlineNodes(continuation));
        return continuationChildren === listItemContinuationInlineNodes(continuation)
          ? continuation
          : { ...continuation, children: continuationChildren };
      });
      const continuations = nextContinuations?.some((continuation, index) => continuation !== item.continuations?.[index])
        ? nextContinuations
        : item.continuations;
      const nested = item.nested ? updateListBlocks(item.nested) : undefined;
      if (children === item.children && continuations === item.continuations && nested === item.nested) {
        return item;
      }
      itemsUpdated = true;
      return { ...item, children, continuations, nested };
    });
    return itemsUpdated ? nextItems : items;
  };
  const updateListBlocks = (lists: ListNode[]): ListNode[] => {
    let listsUpdated = false;
    const nextLists = lists.map((list) => {
      const items = updateListItems(list.items);
      if (items === list.items) {
        return list;
      }
      listsUpdated = true;
      return { ...list, items };
    });
    return listsUpdated ? nextLists : lists;
  };
  const updateRichBlocks = <T extends ProblemAreaBlock>(blocks: T[]): T[] => {
    let blocksUpdated = false;
    const nextBlocks = blocks.map((block) => {
      const nextBlock = block.type === "layoutSection"
        ? (() => {
            const children = updateLayoutSectionChildren(block.children);
            return children === block.children ? block : { ...block, children };
          })() as T
        : block.type === "boxBlock"
          ? updateBoxBlock(block) as T
        : block.type === "divider"
          ? block
        : block.type === "quote"
          ? updateQuoteBlock(block) as T
        : block.type === "codeBlock"
          ? updateCodeBlock(block) as T
        : updateRichBlock(block) as T;
      if (nextBlock !== block) {
        blocksUpdated = true;
      }
      return nextBlock;
    });
    return blocksUpdated ? nextBlocks : blocks;
  };
  const updateLayoutSectionChild = (
    block: LayoutSectionChildBlock,
  ): LayoutSectionChildBlock => {
    if (block.type === "section" || block.type === "divider") {
      return block;
    }
    if (block.type === "boxBlock") {
      return updateBoxBlock(block);
    }
    if (block.type === "quote") {
      return updateQuoteBlock(block);
    }
    if (block.type === "codeBlock") {
      return updateCodeBlock(block);
    }
    return updateRichBlock(block);
  };
  const updateLayoutSectionChildren = (
    blocks: LayoutSectionChildBlock[],
  ): LayoutSectionChildBlock[] => {
    let blocksUpdated = false;
    const nextBlocks = blocks.map((block) => {
      const nextBlock = updateLayoutSectionChild(block);
      if (nextBlock !== block) {
        blocksUpdated = true;
      }
      return nextBlock;
    });
    return blocksUpdated ? nextBlocks : blocks;
  };
  const updateBoxBlockChild = (block: BoxBlockChildBlock): BoxBlockChildBlock => {
    if (block.type === "problem") return { ...block,
      lead: updateRichBlocks(block.lead),
      prompt: updateRichBlocks(block.prompt),
      hints: updateRichBlocks(block.hints),
      solution: updateRichBlocks(block.solution),
    };
    if (block.type === "layoutSection") {
      const children = updateLayoutSectionChildren(block.children);
      return children === block.children ? block : { ...block, children };
    }
    return updateLayoutSectionChild(block);
  };
  const updateBoxBlockChildren = (
    blocks: BoxBlockChildBlock[],
  ): BoxBlockChildBlock[] => {
    let blocksUpdated = false;
    const nextBlocks = blocks.map((block) => {
      const nextBlock = updateBoxBlockChild(block);
      if (nextBlock !== block) {
        blocksUpdated = true;
      }
      return nextBlock;
    });
    return blocksUpdated ? nextBlocks : blocks;
  };
  const updateBoxBlock = (block: BoxBlockNode): BoxBlockNode => {
    const title = block.title ? updateInlineNodes(block.title) : block.title;
    const blocks = updateBoxBlockChildren(block.blocks);
    return title === block.title && blocks === block.blocks ? block : { ...block, title, blocks };
  };

  const content = document.content.map((block): SigmaBlock => {
    if (block.type === "paragraph" || block.type === "heading" || block.type === "list") {
      return updateRichBlock(block) as SigmaBlock;
    }

    if (block.type === "problem") {
      const lead = updateRichBlocks(block.lead);
      const prompt = updateRichBlocks(block.prompt);
      const solution = updateRichBlocks(block.solution);
      const hints = updateRichBlocks(block.hints);
      return lead === block.lead
        && prompt === block.prompt
        && solution === block.solution
        && hints === block.hints
        ? block
        : { ...block, lead, prompt, solution, hints };
    }

    if (block.type === "boxBlock") {
      return updateBoxBlock(block);
    }

    if (block.type === "layoutSection") {
      let changed = false;
      const nextChildren = block.children.map((child) => {
        if (child.type === "section" || child.type === "divider") {
          return child;
        }
        const nextChild = child.type === "boxBlock"
          ? updateBoxBlock(child)
          : child.type === "quote"
            ? updateQuoteBlock(child)
          : child.type === "codeBlock"
            ? updateCodeBlock(child)
            : updateRichBlock(child);
        if (nextChild !== child) {
          changed = true;
        }
        return nextChild;
      });
      return changed ? { ...block, children: nextChildren } : block;
    }

    return block;
  });

  return updated
    ? {
        ...document,
        content,
        updatedAt: (options.now ?? defaultDocumentTextClock)(),
      }
    : document;
}

export interface ReplaceTextOptions {
  /**
   * 紙面に描かれていないブロック (設定 > 表示 で隠した問題の領域など)。そのブロックと中は置き換えない:
   * 検索の件数 (`countTextMatches` の `hiddenBlockIds`) に入らない箇所を、見えないまま書き換えない。
   */
  skipBlockIds?: ReadonlySet<string>;
  /** 換えるのはこの 1 つだけ (`findInlineTextMatches` が返した位置)。`replaceAll` より強い。 */
  only?: { blockId: string; offset: number };
}

export type ReplaceInDocumentOptions = DocumentTextMutationOptions & ReplaceTextOptions;

export function replaceInDocument(
  document: SigmaDocument,
  query: string,
  replacement: string,
  replaceAll: boolean,
  options: ReplaceInDocumentOptions = {},
): SigmaDocument {
  const content = replaceInBlocks(document.content, query, replacement, replaceAll, options);
  return content === document.content
    ? document
    : { ...document, content, updatedAt: (options.now ?? defaultDocumentTextClock)() };
}

/**
 * 検索 (`searchableLines` + `findInlineTextMatches`) が見つけた文字を換える。数式の中と、数式にかかる所は変えない。
 * 換える所が無ければ、渡された配列をそのまま返す。換えなかったブロックも元のまま返す。
 */
export function replaceInBlocks(
  blocks: SigmaBlock[],
  query: string,
  replacement: string,
  replaceAll: boolean,
  { skipBlockIds, only }: ReplaceTextOptions = {},
): SigmaBlock[] {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) {
    return blocks;
  }
  let replaced = 0;
  const shouldReplace = () => replaceAll || only !== undefined || replaced === 0;

  const replaceInline = (children: InlineNode[], blockId: string): InlineNode[] => {
    if (!shouldReplace() || (only && only.blockId !== blockId)) {
      return children;
    }
    const matches = findInlineTextMatches(children, normalizedQuery).filter((match) => match.offset !== undefined);
    const chosen = only ? matches.filter((match) => match.offset === only.offset) : replaceAll ? matches : matches.slice(0, 1);
    replaced += chosen.length;
    return replaceMatches(children, chosen, replacement);
  };
  // 「最初の 1 つだけ換える」は紙に描く順で数える (`searchableLines` と同じ順に辿る)。
  const replaceContent = (block: SigmaBlock): SigmaBlock => {
    switch (block.type) {
      case "section":
        return { ...block, title: replaceInline([{ type: "text", text: block.title }], block.id).map(textOf).join("") };
      case "heading":
      case "paragraph":
      case "codeBlock":
        return { ...block, children: replaceInline(block.children, block.id) };
      case "quote":
        return { ...block, blocks: block.blocks.map(replaceBlock) };
      case "list":
        return { ...block, items: block.items.map(replaceListItem) };
      case "layoutSection":
        return { ...block, children: block.children.map(replaceBlock) };
      case "boxBlock":
        return {
          ...block,
          ...(block.title ? { title: replaceInline(block.title, block.id) } : {}),
          blocks: block.blocks.map(replaceBlock),
        };
      case "problem":
        return { ...block, ...Object.fromEntries(PROBLEM_AREA_ORDER.map((area) => [area, block[area].map(replaceBlock)])) };
      default:
        return block;
    }
  };
  const replaceBlock = <T extends SigmaBlock>(block: T): T => {
    if (skipBlockIds?.has(block.id)) {
      return block;
    }
    const before = replaced;
    const next = replaceContent(block);
    return replaced === before ? block : next as T;
  };
  const replaceListItem = (item: ListItemNode): ListItemNode => {
    const before = replaced;
    const children = replaceInline(item.children, item.id);
    const body = listItemBodyBlocks(item).map(replaceBlock);
    return replaced === before ? item : withListItemBody({ ...item, children }, body);
  };

  const next = blocks.map(replaceBlock);
  return replaced ? next : blocks;
}

const textOf = (node: InlineNode): string => node.type === "text" ? node.text : node.tex;

/** 書式の切れ目をまたぐ所 (語の半分だけ太字など) は、始まりの文字の書式で換える。文字が残らなければ、その書式の空の文字を残す。 */
function replaceMatches(children: InlineNode[], matches: readonly InlineTextMatch[], replacement: string): InlineNode[] {
  if (matches.length === 0) {
    return children;
  }
  let end = 0;
  const next = children.flatMap((child): InlineNode[] => {
    const start = end;
    end += child.type === "text" ? child.text.length : child.tex.length;
    const inside = matches.filter((match) => match.from < end && match.to > start);
    if (child.type !== "text" || inside.length === 0) {
      return [child];
    }
    let text = "";
    let at = start;
    for (const match of inside) {
      text += child.text.slice(at - start, Math.max(match.from, start) - start);
      if (match.from >= start) {
        text += replacement;
      }
      at = Math.min(match.to, end);
    }
    text += child.text.slice(at - start);
    return text ? [{ ...child, text }] : [];
  });
  return next.length > 0 ? next : [{ ...children[0], text: "" } as InlineNode];
}

function defaultDocumentTextClock(): string {
  return new Date().toISOString();
}

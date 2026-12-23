import { listItemBodyBlocks, PROBLEM_AREA_ORDER } from "@/features/document";
import type { InlineNode, SigmaBlock } from "@/features/document";

/**
 * `hiddenBlockIds`: 紙面に描かれていないブロック (畳んだ表示など)。そのブロックと中のすべてを探さず、
 * 数えない (見えない場所へ選択を動かさない・件数に入れない)。
 */
export function findFirstBlockWithText(
  blocks: SigmaBlock[],
  query: string,
  selectedId: string | null,
  direction: "next" | "previous",
  hiddenBlockIds?: ReadonlySet<string>,
): { id: string } | null {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) {
    return null;
  }

  const flat = searchableLines(blocks, hiddenBlockIds);
  const selectedIndex = flat.findIndex((item) => item.id === selectedId);
  const startIndex =
    direction === "next"
      ? Math.max(0, selectedIndex + 1)
      : selectedIndex > 0
        ? selectedIndex - 1
        : flat.length - 1;
  const ordered =
    direction === "next"
      ? [...flat.slice(startIndex), ...flat.slice(0, startIndex)]
      : [...flat.slice(0, startIndex + 1).reverse(), ...flat.slice(startIndex + 1).reverse()];
  return ordered.find((item) => item.text.includes(normalizedQuery)) ?? null;
}

export function countTextMatches(blocks: SigmaBlock[], query: string, hiddenBlockIds?: ReadonlySet<string>): number {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) {
    return 0;
  }

  return searchableLines(blocks, hiddenBlockIds)
    .reduce((count, item) => count + item.text.split(normalizedQuery).length - 1, 0);
}

/** 探す文字を持つ 1 つの段落・見出し・リストの項目・題。題は 1 つの文字として扱う。 */
export interface SearchableLine {
  id: string;
  children: readonly InlineNode[];
  /** 数式は TeX で並べた文字。 */
  text: string;
}

/** 文書の中の、探す文字を持つブロックを、紙に描かれる順に返す。`hiddenBlockIds` は `findFirstBlockWithText` と同じ。 */
export function searchableLines(blocks: SigmaBlock[], hiddenBlockIds?: ReadonlySet<string>): SearchableLine[] {
  const flat = flattenSearchableBlocks(blocks);
  if (!hiddenBlockIds || hiddenBlockIds.size === 0) {
    return flat;
  }
  const excluded = collectIdsWithin(blocks, hiddenBlockIds);
  return flat.filter((item) => !excluded.has(item.id));
}

/** 1 つのブロックの中で見つけた所。 */
export interface InlineTextMatch {
  /** `SearchableLine.text` の中の範囲。 */
  from: number;
  to: number;
  /**
   * 数式と改行を除いた文字の中の始まり (コメントや手書きの置き場所と同じ数え方)。数式にかかる所には無い:
   * 見せることはできるが、置き換えられない。
   */
  offset?: number;
}

/** 1 つのブロックの中で、探す文字がある所を頭から重ならないように拾う。書式の切れ目はまたぐ。 */
export function findInlineTextMatches(children: readonly InlineNode[], query: string): InlineTextMatch[] {
  if (!query) {
    return [];
  }
  const text = inlineNodesToSearchText(children);
  const matches: InlineTextMatch[] = [];
  for (let from = text.indexOf(query); from >= 0; from = text.indexOf(query, from + query.length)) {
    const to = from + query.length;
    matches.push({ from, to, offset: ownTextOffset(children, from, to) });
  }
  return matches;
}

function ownTextOffset(children: readonly InlineNode[], from: number, to: number): number | undefined {
  let end = 0;
  let offset = 0;
  for (const child of children) {
    const start = end;
    if (start >= to) {
      break;
    }
    end += child.type === "text" ? child.text.length : child.tex.length;
    if (child.type === "text") {
      offset += child.text.slice(0, Math.max(0, from - start)).replaceAll("\n", "").length;
    } else if (end > from) {
      return undefined;
    }
  }
  return offset;
}

/** `roots` のブロックと、その中のすべての id (入れ物の種類によらず、id を持つものを辿る)。 */
function collectIdsWithin(value: unknown, roots: ReadonlySet<string>, inside = false, ids = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    value.forEach((child) => collectIdsWithin(child, roots, inside, ids));
  } else if (value && typeof value === "object") {
    const id = (value as { id?: unknown }).id;
    const within = inside || (typeof id === "string" && roots.has(id));
    if (within && typeof id === "string") {
      ids.add(id);
    }
    Object.values(value).forEach((child) => collectIdsWithin(child, roots, within, ids));
  }
  return ids;
}

function flattenSearchableBlocks(blocks: SigmaBlock[]): SearchableLine[] {
  const lines: SearchableLine[] = [];
  const addLine = (id: string, children: readonly InlineNode[]) => {
    lines.push({ id, children, text: inlineNodesToSearchText(children) });
  };
  const addBlock = (block: SigmaBlock): void => {
    switch (block.type) {
      case "section":
        addLine(block.id, [{ type: "text", text: block.title }]);
        break;
      case "heading":
      case "paragraph":
      case "codeBlock":
        addLine(block.id, block.children);
        break;
      case "quote":
        block.blocks.forEach(addBlock);
        break;
      case "list":
        for (const item of block.items) {
          addLine(item.id, item.children);
          listItemBodyBlocks(item).forEach(addBlock);
        }
        break;
      case "layoutSection":
        block.children.forEach(addBlock);
        break;
      case "boxBlock":
        if (block.title && inlineNodesToSearchText(block.title)) {
          addLine(block.id, block.title);
        }
        block.blocks.forEach(addBlock);
        break;
      case "problem":
        PROBLEM_AREA_ORDER.forEach((area) => block[area].forEach(addBlock));
        break;
    }
  };
  blocks.forEach(addBlock);
  return lines;
}

function inlineNodesToSearchText(children: readonly InlineNode[]): string {
  return children
    .map((child) => {
      if (child.type === "text") {
        return child.text;
      }
      return child.tex;
    })
    .join("");
}

import { listItemBodyBlocks, normalizeOverlaySnapshot, type ListItemNode, type SigmaBlock, type SigmaDocument } from "@/features/document";

/**
 * A material as text ChatGPT can read: Markdown, with every formula as TeX between `$`.
 *
 * Blocks are numbered by their place in the body (1 = the first top-level block), so a reader can ask
 * for a range without seeing the internal block IDs. Figures drawn on the page (shapes, graphs,
 * tables on the canvas) are not text and are counted, not described.
 */

export interface MaterialBlockText {
  block: number;
  kind: string;
  text: string;
}

const MAX_BLOCK_TEXT = 4000;

function inline(nodes: unknown): string {
  if (!Array.isArray(nodes)) return "";
  let line = "";
  for (const node of nodes as { type?: unknown; text?: unknown; tex?: unknown; marks?: unknown }[]) {
    if (node?.type === "text" && typeof node.text === "string") {
      const marks = Array.isArray(node.marks) ? node.marks : [];
      let text = node.text;
      if (text.trim() && marks.includes("bold")) text = `**${text}**`;
      line += text;
    } else if (node?.type === "mathInline" && typeof node.tex === "string") {
      line += `$${node.tex}$`;
    }
  }
  return line;
}

function listLines(list: unknown, depth: number, lines: string[]): void {
  const value = list as { listType?: unknown; start?: unknown; items?: unknown } | null;
  if (!value || !Array.isArray(value.items)) return;
  const ordered = value.listType === "ordered";
  let number = typeof value.start === "number" ? value.start : 1;
  for (const item of value.items as { children?: unknown; continuations?: unknown; nested?: unknown; nestedAfter?: unknown }[]) {
    const marker = ordered ? `${number++}.` : "-";
    lines.push(`${"  ".repeat(depth)}${marker} ${inline(item?.children)}`);
    const body = listItemBodyBlocks({
      continuations: Array.isArray(item?.continuations) ? item.continuations as ListItemNode["continuations"] : undefined,
      nested: Array.isArray(item?.nested) ? item.nested as ListItemNode["nested"] : undefined,
      nestedAfter: Array.isArray(item?.nestedAfter) ? item.nestedAfter as number[] : undefined,
    });
    for (const block of body) {
      if (block.type === "list") {
        listLines(block, depth + 1, lines);
        continue;
      }
      const text = blockLines(block).join(" ");
      if (text) lines.push(`${"  ".repeat(depth + 1)}${text}`);
    }
  }
}

/** The lines of some blocks, for whoever reads them as text. */
export function blocksLines(blocks: unknown): string[] {
  return Array.isArray(blocks) ? blocks.flatMap((block) => blockLines(block)) : [];
}

function blockLines(value: unknown): string[] {
  if (typeof value !== "object" || value === null) return [];
  const block = value as Record<string, unknown>;
  switch (block.type) {
    case "section":
      return typeof block.title === "string" && block.title ? [`# ${block.title}`] : [];
    case "heading": {
      const level = typeof block.level === "number" ? Math.min(Math.max(block.level, 1), 6) : 2;
      return [`${"#".repeat(level)} ${inline(block.children)}`];
    }
    case "paragraph": {
      const text = inline(block.children);
      return text.trim() ? [text] : [];
    }
    case "codeBlock":
      return ["```", inline(block.children), "```"];
    case "list": {
      const lines: string[] = [];
      listLines(block, 0, lines);
      return lines;
    }
    case "quote":
      return blocksLines(block.blocks).map((line) => `> ${line}`);
    case "boxBlock": {
      const title = inline(block.title);
      return [...(title ? [`【${title}】`] : []), ...blocksLines(block.blocks)];
    }
    case "layoutSection":
      return blocksLines(block.children);
    case "divider":
      return ["---"];
    case "problem": {
      const lines: string[] = [];
      const tags = Array.isArray(block.tags) ? block.tags.filter((tag) => typeof tag === "string") : [];
      if (tags.length) lines.push(`Tags: ${tags.join(", ")}`);
      const areas: [string, string][] = [["lead", "Introduction"], ["prompt", "Problem"], ["hints", "Hints"], ["solution", "Solution"]];
      for (const [area, label] of areas) {
        const text = blocksLines(block[area]);
        if (text.length) lines.push(`**${label}:**`, ...text);
      }
      return lines;
    }
    default:
      return [];
  }
}

function blockKind(block: SigmaBlock): string {
  return block.type === "boxBlock" ? "box" : block.type === "layoutSection" ? "columns" : block.type;
}

function clip(text: string): string {
  const characters = Array.from(text);
  return characters.length > MAX_BLOCK_TEXT ? `${characters.slice(0, MAX_BLOCK_TEXT).join("")}…` : text;
}

export function materialBlockText(block: SigmaBlock, index: number): MaterialBlockText {
  return { block: index + 1, kind: blockKind(block), text: clip(blockLines(block).join("\n")) };
}

/** The headings and problems, so a long material can be read in parts. */
export function materialOutline(document: SigmaDocument, limit: number): MaterialBlockText[] {
  const outline: MaterialBlockText[] = [];
  let problem = 0;
  for (const [index, block] of document.content.entries()) {
    if (outline.length >= limit) break;
    if (block.type === "heading" || block.type === "section") {
      outline.push({ ...materialBlockText(block, index), text: clip(blockLines(block).join(" ").replace(/^#+\s*/u, "")) });
    } else if (block.type === "problem") {
      problem += 1;
      const prompt = blocksLines(block.prompt).join(" ");
      const head = Array.from(prompt).slice(0, 80).join("");
      outline.push({ block: index + 1, kind: "problem", text: `Problem ${problem}${head ? `: ${head}` : ""}` });
    }
  }
  return outline;
}

/** Figures drawn on the page, which `read_material` cannot show as text. */
export function countPageFigures(document: SigmaDocument): number {
  return normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot).shapes.length;
}

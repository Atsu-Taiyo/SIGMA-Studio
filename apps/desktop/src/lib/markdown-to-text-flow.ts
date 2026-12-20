import {
  CIRCLED_NUMBER_CHARACTER_CLASS,
  circledNumberValue,
  listItemBodyFields,
  type InlineNode,
  type ListItemContinuationNode,
  type ListNode,
  type TextMark,
} from "@/features/document";
import { normalizeCodeLanguage } from "@/features/rendering/adapters";
import { splitDelimitedInlineMathText } from "@/features/rendering/core";
import type { TextFlowBlock } from "@/features/text-editing";
import { createId } from "@/lib/id";

const ATX_HEADING_PATTERN = /^ {0,3}(#{1,6})[\t ]+(.+?)\s*$/;
/** groups: 1 indent, 2 marker, 3 `(n)` number, 4 `n.` / `n)` number, 5 `①` number, 6 separator, 7 item text. */
const LIST_ITEM_PATTERN = new RegExp(
  `^(\\s*)([-+*]|\\((\\d+)\\)|(\\d+)[.)]|(${CIRCLED_NUMBER_CHARACTER_CLASS}))([\\t \\u3000]+)(.+?)\\s*$`,
);

// A diagram legend ("①　　②（図）") or a reference ("① の境界") is
// not an item. Limit these hints to markers, particles and their boundaries:
// "①　より大きい値" and "①　のこり" are valid item text.
const CIRCLED_REFERENCE = new RegExp(
  // eslint-disable-next-line no-restricted-syntax -- Japanese grammar in the input document, not localized UI copy.
  `^(?:${CIRCLED_NUMBER_CHARACTER_CLASS}(?=[（(\\s]|$)|の(?=[\\p{Script=Han}]|とき)|(?:より|から)(?=[、，。\\s$]|$))`,
  "u",
);

interface MarkdownListItemLine {
  indent: number;
  listType: ListNode["listType"];
  markerStyle?: ListNode["markerStyle"];
  start?: number;
  text: string;
}

interface MarkdownListParseResult {
  list: ListNode;
  nextLineIndex: number;
}

interface MarkdownCodeFenceParseResult {
  block: Extract<TextFlowBlock, { type: "codeBlock" }>;
  nextLineIndex: number;
}

/**
 * Converts Markdown text into canonical text-flow blocks. Paste callers keep
 * the conservative default so ordinary prose stays on Tiptap's native path;
 * trusted Markdown entry points can set requireMarkdownSyntax to false.
 */
export function parseMarkdownToTextFlowBlocks(
  text: string,
  options: { requireMarkdownSyntax?: boolean } = {},
): TextFlowBlock[] | null {
  const lines = normalizePastedLines(text);
  if (options.requireMarkdownSyntax !== false && !looksLikeMarkdown(lines)) {
    return null;
  }

  const blocks: TextFlowBlock[] = [];
  let lineIndex = 0;
  while (lineIndex < lines.length) {
    if (!lines[lineIndex].trim()) {
      lineIndex += 1;
      continue;
    }

    const fencedCode = parseMarkdownCodeFence(lines, lineIndex, blocks.at(-1)?.type === "list");
    if (fencedCode) {
      blocks.push(fencedCode.block);
      lineIndex = fencedCode.nextLineIndex;
      continue;
    }

    const heading = matchHeading(lines[lineIndex]);
    if (heading) {
      blocks.push({
        type: "heading",
        id: createId("heading"),
        level: heading.level,
        children: parseInlineMarkdown(heading.text),
      });
      lineIndex += 1;
      continue;
    }

    const listItem = matchListItem(lines[lineIndex]);
    if (listItem) {
      const parsed = parseMarkdownList(lines, lineIndex, listItem.indent, {
        listType: listItem.listType,
        markerStyle: listItem.markerStyle,
      });
      blocks.push(parsed.list);
      lineIndex = parsed.nextLineIndex;
      continue;
    }

    const paragraphLines: string[] = [];
    while (lineIndex < lines.length) {
      const line = lines[lineIndex];
      if (!line.trim() || matchCodeFenceOpening(line) || matchHeading(line) || matchListItem(line)) {
        break;
      }
      const mathEnd = multilineMathEnd(lines, lineIndex);
      if (mathEnd !== undefined) {
        while (lineIndex < mathEnd) paragraphLines.push(lines[lineIndex++].trim());
        continue;
      }
      paragraphLines.push(line.trim());
      lineIndex += 1;
    }
    blocks.push({
      type: "paragraph",
      id: createId("p"),
      children: parseInlineMarkdown(joinParagraphLines(paragraphLines)),
    });
  }

  return blocks.length > 0 ? blocks : null;
}

function normalizePastedLines(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .split("\n");
}

function looksLikeMarkdown(lines: readonly string[]): boolean {
  return lines.some((line) => Boolean(
    matchCodeFenceOpening(line) ||
    matchHeading(line) ||
    matchListItem(line) ||
    hasDelimitedInlineMath(line)
  ));
}

function parseMarkdownCodeFence(
  lines: readonly string[],
  startLineIndex: number,
  afterList: boolean,
): MarkdownCodeFenceParseResult | null {
  // A list item cannot contain a code block. Keep the full fenced source
  // as a sibling even when the surrounding list indented it by 4+ spaces.
  const line = lines[startLineIndex];
  const opening = matchCodeFenceOpening(afterList ? line.trimStart() : line);
  if (!opening) {
    return null;
  }

  const bodyLines: string[] = [];
  if (opening.leadingCode) {
    bodyLines.push(opening.leadingCode);
  }
  let lineIndex = startLineIndex + 1;
  while (lineIndex < lines.length && !isCodeFenceClosing(lines[lineIndex], opening.marker)) {
    bodyLines.push(lines[lineIndex]);
    lineIndex += 1;
  }
  if (lineIndex < lines.length) {
    lineIndex += 1;
  }

  const code = bodyLines.join("\n");
  const children: InlineNode[] = code ? [{ type: "text", text: code }] : [];
  return {
    block: {
      type: "codeBlock",
      id: createId("code"),
      children,
      ...(opening.language ? { language: opening.language } : {}),
    },
    nextLineIndex: lineIndex,
  };
}

function matchCodeFenceOpening(
  line: string,
): { marker: string; language?: string; leadingCode?: string } | null {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) {
    return null;
  }
  const suffix = match[2].trim();
  const language = normalizeCodeLanguage(suffix);
  return {
    marker: match[1],
    ...(language ? { language } : {}),
    ...(!language && suffix ? { leadingCode: suffix } : {}),
  };
}

function isCodeFenceClosing(line: string, openingMarker: string): boolean {
  const markerCharacter = openingMarker[0];
  const markerRun = line.trim();
  return markerRun.length >= openingMarker.length
    && Array.from(markerRun).every((character) => character === markerCharacter);
}

function matchHeading(line: string): { level: 1 | 2 | 3; text: string } | null {
  const match = line.match(ATX_HEADING_PATTERN);
  if (!match || !match[2].trim()) {
    return null;
  }

  const rawLevel = match[1].length;
  const text = match[2].replace(/[\t ]+#+[\t ]*$/, "").trim();
  if (!text) {
    return null;
  }

  return {
    level: Math.min(rawLevel, 3) as 1 | 2 | 3,
    text,
  };
}

function matchListItem(line: string): MarkdownListItemLine | null {
  const match = line.replace(/\t/g, "    ").match(LIST_ITEM_PATTERN);
  // A Japanese full-width space can separate an explicit circled label from
  // its text. Keep ordinary Markdown's requirement for an ASCII separator.
  if (!match || !match[7].trim() || (!match[5] && match[6].startsWith("\u3000"))) {
    return null;
  }

  const text = match[7].trim();
  if (match[5] && CIRCLED_REFERENCE.test(text)) return null;

  const parenStart = match[3] ? Number(match[3]) : undefined;
  const decimalStart = match[4] ? Number(match[4]) : undefined;
  const circledStart = match[5] ? circledNumberValue(match[5]) ?? undefined : undefined;
  const orderedStart = parenStart ?? decimalStart ?? circledStart;
  const markerStyle = parenStart !== undefined ? "paren" as const : circledStart !== undefined ? "circled" as const : undefined;
  return {
    indent: match[1].length,
    listType: orderedStart === undefined ? "bullet" : "ordered",
    ...(markerStyle ? { markerStyle } : {}),
    ...(orderedStart !== undefined ? { start: orderedStart } : {}),
    text,
  };
}

/**
 * `(1)`・`①`・`1.` は同じ番号付きリストでもマーカーが違うので、混在したら別のリストに割る。
 */
function isSameListRun(itemLine: MarkdownListItemLine, run: MarkdownListRun): boolean {
  return itemLine.listType === run.listType && itemLine.markerStyle === run.markerStyle;
}

interface MarkdownListRun {
  listType: ListNode["listType"];
  markerStyle?: ListNode["markerStyle"];
}

function parseMarkdownList(
  lines: readonly string[],
  startLineIndex: number,
  indent: number,
  run: MarkdownListRun,
): MarkdownListParseResult {
  const items: ListNode["items"] = [];
  let lineIndex = startLineIndex;
  let orderedStart: number | undefined;

  while (lineIndex < lines.length) {
    const itemLine = matchListItem(lines[lineIndex]);
    if (!itemLine || itemLine.indent !== indent || !isSameListRun(itemLine, run)) {
      break;
    }
    // Unlike ordinary Markdown numbers, these are deliberately written labels.
    // A jump or restart opens another list instead of silently renumbering it.
    if (run.markerStyle === "circled" && orderedStart !== undefined && itemLine.start !== orderedStart + items.length) {
      break;
    }
    if (orderedStart === undefined) {
      orderedStart = itemLine.start;
    }

    const itemTextLines = [itemLine.text];
    // 入れ子のリストより後の字下げした行は、その入れ子の後に続く段落にする (項目の 1 行目へ戻さない)。
    const body: Array<ListItemContinuationNode | ListNode> = [];
    let trailingLines: string[] = [];
    const flushTrailing = () => {
      if (trailingLines.length > 0) {
        body.push({ type: "paragraph", id: createId("p"), children: parseInlineMarkdown(joinParagraphLines(trailingLines)) });
        trailingLines = [];
      }
    };
    const textLines = () => (body.length > 0 ? trailingLines : itemTextLines);
    const firstLineEnd = multilineMathEnd(lines, lineIndex) ?? lineIndex + 1;
    lineIndex += 1;
    while (lineIndex < firstLineEnd) itemTextLines.push(lines[lineIndex++].trim());

    while (lineIndex < lines.length) {
      const line = lines[lineIndex];
      if (!line.trim()) {
        break;
      }

      const nextItem = matchListItem(line);
      if (nextItem) {
        if (nextItem.indent <= indent) {
          break;
        }
        const parsedNested = parseMarkdownList(
          lines,
          lineIndex,
          nextItem.indent,
          { listType: nextItem.listType, markerStyle: nextItem.markerStyle },
        );
        flushTrailing();
        body.push(parsedNested.list);
        lineIndex = parsedNested.nextLineIndex;
        continue;
      }

      const continuationIndent = leadingSpaceCount(line);
      if (continuationIndent <= indent || matchHeading(line) || matchCodeFenceOpening(line.trimStart())) {
        break;
      }
      const mathEnd = multilineMathEnd(lines, lineIndex);
      if (mathEnd !== undefined) {
        const target = textLines();
        while (lineIndex < mathEnd) target.push(lines[lineIndex++].trim());
        continue;
      }
      textLines().push(line.trim());
      lineIndex += 1;
    }
    flushTrailing();

    items.push({
      type: "listItem",
      id: createId("li"),
      children: parseInlineMarkdown(joinParagraphLines(itemTextLines)),
      ...listItemBodyFields(body),
    });

    if (!lines[lineIndex]?.trim()) {
      const nextContentIndex = findNextContentLine(lines, lineIndex);
      const nextItem = nextContentIndex < lines.length ? matchListItem(lines[nextContentIndex]) : null;
      if (nextItem?.indent === indent && isSameListRun(nextItem, run)) {
        lineIndex = nextContentIndex;
      } else {
        break;
      }
    }
  }

  return {
    list: {
      type: "list",
      id: createId("list"),
      listType: run.listType,
      ...(run.listType === "ordered" && orderedStart !== undefined && orderedStart !== 1
        ? { start: orderedStart }
        : {}),
      ...(run.listType === "ordered" && run.markerStyle ? { markerStyle: run.markerStyle } : {}),
      items,
    },
    nextLineIndex: lineIndex,
  };
}

function findNextContentLine(lines: readonly string[], startLineIndex: number): number {
  let lineIndex = startLineIndex;
  while (lineIndex < lines.length && !lines[lineIndex].trim()) {
    lineIndex += 1;
  }
  return lineIndex;
}

function leadingSpaceCount(line: string): number {
  return line.replace(/\t/g, "    ").match(/^ */)?.[0].length ?? 0;
}

function joinParagraphLines(lines: readonly string[]): string {
  return lines.join(" ");
}

/** A complete $ or $$ span may start after prose, a marker, or another span.
 * Use the same escaping and delimiter boundaries as parseInlineMarkdown.
 * Never swallow a following block just because a delimiter was left open. */
function multilineMathEnd(lines: readonly string[], lineIndex: number): number | undefined {
  if (!lines[lineIndex].includes("$")) return undefined;
  let pending: "$" | "$$" | null = null;
  let lastEnd: number | undefined;
  for (let index = lineIndex; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim() || matchCodeFenceOpening(line.trimStart())) break;
    let cursor = 0;
    while (cursor < line.length) {
      if (!pending) {
        const at = line.indexOf("$", cursor);
        if (at < 0) break;
        pending = inlineMathDelimiterAt(line, at);
        cursor = at + (pending?.length ?? 1);
        continue;
      }
      const close = findClosingMathDelimiter(line, cursor, pending);
      if (close < 0) break;
      cursor = close + pending.length;
      pending = null;
      if (index > lineIndex) lastEnd = index + 1;
    }
    if (!pending) break;
  }
  return lastEnd;
}

/**
 * 1 行ぶんのインライン Markdown (太字・斜体・`$...$` の数式・エスケープ) を
 * SigmaDoc のインラインノード列へ変換する。ブロック構造は解釈しない。
 */
export function parseInlineMarkdown(text: string, marks: readonly TextMark[] = []): InlineNode[] {
  const nodes: InlineNode[] = [];
  let plainText = "";
  let index = 0;

  const flushPlainText = () => {
    if (!plainText) {
      return;
    }
    pushTextNode(nodes, plainText, marks);
    plainText = "";
  };

  while (index < text.length) {
    if (text[index] === "\\" && isEscapableMarkdownCharacter(text[index + 1])) {
      plainText += text[index + 1];
      index += 2;
      continue;
    }

    const mathDelimiter = inlineMathDelimiterAt(text, index);
    if (mathDelimiter) {
      const closeIndex = findClosingMathDelimiter(
        text,
        index + mathDelimiter.length,
        mathDelimiter,
      );
      if (closeIndex >= 0) {
        const tex = text.slice(index + mathDelimiter.length, closeIndex).trim();
        if (tex) {
          flushPlainText();
          nodes.push({
            type: "mathInline",
            id: createId("m_inline"),
            tex,
            display: "inline",
          });
          index = closeIndex + mathDelimiter.length;
          continue;
        }
      }
    }

    const delimiter = inlineDelimiterAt(text, index);
    if (!delimiter) {
      plainText += text[index];
      index += 1;
      continue;
    }

    const closeIndex = findClosingDelimiter(text, index + delimiter.token.length, delimiter.token);
    if (closeIndex < 0) {
      plainText += delimiter.token;
      index += delimiter.token.length;
      continue;
    }

    const innerText = text.slice(index + delimiter.token.length, closeIndex);
    if (!innerText.trim()) {
      plainText += delimiter.token;
      index += delimiter.token.length;
      continue;
    }

    flushPlainText();
    const nextMarks = marks.includes(delimiter.mark) ? marks : [...marks, delimiter.mark];
    for (const node of parseInlineMarkdown(innerText, nextMarks)) {
      if (node.type === "text") {
        pushTextNode(nodes, node.text, node.marks ?? []);
      } else {
        nodes.push(node);
      }
    }
    index = closeIndex + delimiter.token.length;
  }

  flushPlainText();
  return nodes;
}

function inlineDelimiterAt(text: string, index: number): { token: string; mark: TextMark } | null {
  const twoCharacters = text.slice(index, index + 2);
  if ((twoCharacters === "**" || twoCharacters === "__") && !isWhitespace(text[index + 2])) {
    return { token: twoCharacters, mark: "bold" };
  }

  const token = text[index];
  if ((token !== "*" && token !== "_") || isWhitespace(text[index + 1])) {
    return null;
  }
  if (token === "_" && isWordCharacter(text[index - 1])) {
    return null;
  }
  return { token, mark: "italic" };
}

function findClosingDelimiter(text: string, startIndex: number, delimiter: string): number {
  let closeIndex = text.indexOf(delimiter, startIndex);
  while (closeIndex >= 0) {
    const escaped = closeIndex > 0 && text[closeIndex - 1] === "\\";
    const hasContentBefore = closeIndex > startIndex && !isWhitespace(text[closeIndex - 1]);
    const closesWordUnderscore = delimiter === "_" && isWordCharacter(text[closeIndex + 1]);
    if (!escaped && hasContentBefore && !closesWordUnderscore) {
      return closeIndex;
    }
    closeIndex = text.indexOf(delimiter, closeIndex + delimiter.length);
  }
  return -1;
}

function hasDelimitedInlineMath(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const delimiter = inlineMathDelimiterAt(text, index);
    if (!delimiter) {
      continue;
    }
    const closeIndex = findClosingMathDelimiter(text, index + delimiter.length, delimiter);
    if (closeIndex >= 0 && text.slice(index + delimiter.length, closeIndex).trim()) {
      return true;
    }
  }
  return false;
}

function inlineMathDelimiterAt(text: string, index: number): "$" | "$$" | null {
  if (text[index] !== "$" || text[index - 1] === "\\") {
    return null;
  }
  if (text.startsWith("$$", index)) {
    return "$$";
  }
  if (text[index - 1] === "$" || text[index + 1] === "$") {
    return null;
  }
  return "$";
}

function findClosingMathDelimiter(text: string, startIndex: number, delimiter: "$" | "$$"): number {
  let closeIndex = text.indexOf(delimiter, startIndex);
  while (closeIndex >= 0) {
    const escaped = closeIndex > 0 && text[closeIndex - 1] === "\\";
    const touchesDoubleDollar = delimiter === "$" && (
      text[closeIndex - 1] === "$" || text[closeIndex + 1] === "$"
    );
    if (!escaped && !touchesDoubleDollar) {
      return closeIndex;
    }
    closeIndex = text.indexOf(delimiter, closeIndex + delimiter.length);
  }
  return -1;
}

function isEscapableMarkdownCharacter(character: string | undefined): boolean {
  return character === "\\" || character === "*" || character === "_" || character === "#" || character === "$";
}

function isWhitespace(character: string | undefined): boolean {
  return character === undefined || /\s/.test(character);
}

function isWordCharacter(character: string | undefined): boolean {
  return character !== undefined && /[\p{L}\p{N}]/u.test(character);
}

/**
 * The text given here is text: what was a formula has become a `mathInline` already. But the layers that
 * write an AI's blocks, the sharing server's among them, look for `$…$` inside each text node once more,
 * so a pair they would find is parted: `\$5 と \$3` is the two nodes `$5 と ` and `$3`, which read as one text.
 */
function pushTextNode(nodes: InlineNode[], text: string, marks: readonly TextMark[]): void {
  const normalizedMarks = marks.length > 0 ? [...marks] : undefined;
  for (const part of text ? text.split(/(?=\$)/) : []) {
    const previous = nodes[nodes.length - 1];
    if (
      previous?.type === "text" &&
      (previous.marks ?? []).join("|") === (normalizedMarks ?? []).join("|") &&
      !(part.startsWith("$") && splitDelimitedInlineMathText(previous.text + part).some(({ type }) => type === "math"))
    ) {
      previous.text += part;
      continue;
    }

    nodes.push({
      type: "text",
      text: part,
      ...(normalizedMarks ? { marks: normalizedMarks } : {}),
    });
  }
}

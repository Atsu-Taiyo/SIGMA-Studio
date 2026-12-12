import type { SigmaDocument } from "@/features/document";
import { walkDocumentBlocks } from "@/lib/document-tree";

/** Hints for proofreading, never validation errors. Keep the grammar narrow enough
 * to avoid dates, hyphenated names, measurements like 3×4, and bare letters. */
const operand = String.raw`(?:[A-Za-z](?:\([a-zA-Z]\))?|[0-9]{1,16}(?:\.[0-9]{1,16})?[a-zA-Z]?)`;
const formula = new RegExp(
  String.raw`(?<![\w])${operand}(?:[ \t]{0,4}[+−*/×÷=＝≠≤≥^<>-][ \t]{0,4}[−-]?${operand}){1,12}(?![\w])`, "gu",
);

export function findPlainTextFormulas(document: SigmaDocument) {
  const matches: { id: string; offset: number; text: string }[] = [];
  for (const block of walkDocumentBlocks(document)) {
    if (block.type !== "paragraph" && block.type !== "heading" && block.type !== "listItem") continue;
    // Across differently styled runs, count each inline math object as one character.
    const text = block.children.map(node => node.type === "text" ? node.text : "\uFFFC").join("");
    const masked = text.replace(/(?:https?:\/\/|www\.)[^\s\u3000-\u9fff]+/gu, url => " ".repeat(url.length));
    for (const match of masked.matchAll(formula)) {
      const value = match[0];
      if (!/[=＝≠≤≥^<>]/u.test(value) && !(/[+−*/×÷]/u.test(value) && /[a-z]/iu.test(value))) continue;
      matches.push({ id: block.id, offset: match.index, text: value });
    }
  }
  return matches;
}

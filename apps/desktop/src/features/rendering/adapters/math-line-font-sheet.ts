import { resolveDocumentFontFamily } from "@/features/document/body-font";
import { isSafeCssFontFamily } from "@/features/document/css-safety";
import type { mathLineFonts } from "@/features/rendering/core";
import { inlineTextStyleDeclarations } from "./boxed-inline-dom";

/** This text is embedded in a stylesheet, not an attribute. Hex-escape punctuation,
 * including markup delimiters, regardless of whether the source is trusted. */
function quotedId(value: string): string {
  return '"' + value.replace(/[^a-zA-Z0-9_-]/gu, c => "\\" + c.codePointAt(0)!.toString(16) + " ") + '"';
}
function safeFamily(value?: string): string | undefined {
  const family = resolveDocumentFontFamily(value);
  // A quote left open in an inline declaration only spoils that run; in a stylesheet
  // it could consume a later rule. Accept only complete quoted/unquoted family tokens.
  if (!isSafeCssFontFamily(family)) return undefined;
  const token = /\s*(?:"[^"]+"|'[^']+'|[^"',\s][^"',]*)\s*(,|$)/uy;
  while (token.lastIndex < family.length) {
    const matched = token.exec(family);
    if (!matched || (matched[1] === "," && token.lastIndex === family.length)) return undefined;
  }
  return family;
}

/** Per-surface (NOT per document ID): the editor, draft and PDF may show different
 * revisions of the same material at once. A single small stylesheet crosses virtual
 * editor chunks without putting inferred marks into a ProseMirror/SigmaDoc save. */
export function mathLineFontSheet(scope: string, fonts: ReturnType<typeof mathLineFonts>): string {
  const grouped = new Map<string, string[]>();
  for (const [id, font] of fonts) {
    const declarations = inlineTextStyleDeclarations({
      fontFamily: safeFamily(font.fontFamily),
      fontSizePt: font.fontSize !== undefined && Number.isFinite(font.fontSize) && font.fontSize > 0 ? font.fontSize : undefined,
    });
    if (!declarations) continue;
    const css = Object.entries(declarations).map(([key, value]) => key + ":" + value).join(";");
    const selector = "[data-sigma-doc-math-inline][data-id=" + quotedId(id) + "]";
    const selectors = grouped.get(css);
    if (selectors) selectors.push(selector); else grouped.set(css, [selector]);
  }
  const root = "[data-math-line-font-scope=" + quotedId(scope) + "]";
  return Array.from(grouped, ([rule, selectors]) => root + " :is(" + selectors.join(",") + "){" + rule + "}").join("\n");
}

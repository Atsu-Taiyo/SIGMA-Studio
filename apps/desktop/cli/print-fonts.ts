import { DEFAULT_BODY_FONT_FAMILY, DEFAULT_SERIF_BODY_FONT_FAMILY, TEX_BODY_FONT_FAMILY, resolveDocumentFontFamily, type SigmaDocument } from "@/features/document";
import { isSafeCssFontFamily } from "@/features/document/css-safety";

type Location = { id: string | null; page: number };
type MissingGlyph = Location & { character: string; family: string; weight: string };
export type FontWarning = Location & (
  | { code: "FONT_FALLBACK"; font: string; fallback: string }
  | { code: "missingGlyph"; character: string; codePoint: string }
);

const bundledFamilies = new Set([DEFAULT_BODY_FONT_FAMILY, DEFAULT_SERIF_BODY_FONT_FAMILY, TEX_BODY_FONT_FAMILY]);
// CSSOM normalizes quotes, spaces and case in computed family lists.
const key = (family: string) => family.replace(/["'\s]/gu, "").toLowerCase();

export function missingWarnings(missing: MissingGlyph[]): FontWarning[] {
  return missing.map(({ character, id, page }) => ({
    id, page, code: "missingGlyph", character,
    codePoint: "U+" + character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0"),
  }));
}

/** Only retry families that actually produced missing glyphs on the first surface. */
export function withFallbacks(document: SigmaDocument, missing: MissingGlyph[]) {
  if (!missing.length) return;
  const families = new Set(missing.map(glyph => key(glyph.family)));
  const changes = new Map<string, { font: string; fallback: string; stack: string }>();
  const json = JSON.stringify(document, (field, value: unknown) => {
    if (!/^(?:fontFamily|bodyFontFamily|titleFontFamily)$/.test(field) || !isSafeCssFontFamily(value)) return value;
    const family = resolveDocumentFontFamily(value)!;
    if (bundledFamilies.has(family) || !families.has(key(family))) return value;
    const cached = changes.get(key(family));
    if (cached) return cached.stack;
    const serif = /(?:^|,)\s*(?:ui-)?serif\s*$|mincho|明朝|Noto Serif/iu.test(family);
    const fallback = serif ? "Noto Serif JP" : "M PLUS 1p";
    const names = family.split(/,(?=(?:[^"']*["'][^"']*["'])*[^"']*$)/u);
    if (names.some(name => key(name) === key(fallback))) return value;
    // Stay inside the document's CSS safety limit. Never replace the primary face.
    let stack = family + ', "' + fallback + '"';
    while (!isSafeCssFontFamily(stack) && names.length > 1) {
      names.pop();
      stack = names.join(",") + ',"' + fallback + '"';
    }
    if (!isSafeCssFontFamily(stack)) return value;
    changes.set(key(family), { font: names[0].replace(/["']/g, "").trim(), fallback, stack });
    return stack;
  });
  if (!changes.size) return;
  const preloads = new Map<string, Set<string>>();
  for (const { family, weight, character } of missing) {
    const change = changes.get(key(family));
    if (!change) continue;
    const font = weight + ' 16px "' + change.fallback + '"';
    if (!preloads.has(font)) preloads.set(font, new Set());
    preloads.get(font)!.add(character);
  }
  return {
    bytes: Buffer.from(json),
    preloads: Array.from(preloads, ([font, chars]) => ({ font, text: [...chars].join("") })),
    warnings(remaining: MissingGlyph[]) {
      const warnings = missingWarnings(remaining);
      const unresolved = new Set(remaining.map(glyph => key(glyph.family) + "\n" + glyph.character));
      for (const [family, { font, fallback, stack }] of changes) {
        const fixed = missing.find(glyph => key(glyph.family) === family && !unresolved.has(key(stack) + "\n" + glyph.character));
        if (fixed) warnings.push({ code: "FONT_FALLBACK", id: fixed.id, page: fixed.page, font, fallback });
      }
      return warnings;
    },
  };
}

// Runs inside Chromium. Group text before probing, then request geometry only for suspected
// missing glyphs. A real white square can be identical to .notdef, even in a custom font.
export function inspectPrintFonts(): MissingGlyph[] {
  type Run = { node: Node; page: number; sheet: DOMRect };
  type Group = { family: string; weight: string; characters: Set<string>; runs: Run[] };
  const groups = new Map<string, Group>();
  const pages = document.querySelectorAll(".paged-surface-pages > .paged-surface-page-slot > .paged-surface-page");
  for (const [index, page] of pages.entries()) {
    const sheet = page.getBoundingClientRect();
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const el = node.parentElement!;
      const text = node.textContent!;
      if (!text.trim() || el.closest("[data-sigma-math-source],.ML__sr-only,.ML__mathml,.katex-mathml,annotation,script,style")) continue;
      const style = getComputedStyle(el);
      if (style.visibility !== "visible") continue;
      const family = style.fontFamily;
      const font = style.fontStyle + " " + style.fontWeight + " 28px " + family;
      let group = groups.get(font);
      if (!group) {
        group = { family, weight: style.fontWeight, characters: new Set(), runs: [] };
        groups.set(font, group);
      }
      group.runs.push({ node, page: index + 1, sheet });
      for (const character of text) group.characters.add(character);
    }
  }
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 48;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const ink = (character: string) => {
    ctx.clearRect(0, 0, 48, 48);
    ctx.fillText(character, 6, 34);
    return ctx.getImageData(0, 0, 48, 48).data;
  };
  const range = document.createRange();
  const missing: MissingGlyph[] = [];
  for (const [font, { family, weight, characters, runs }] of groups) {
    // Probing an unused fallback downloads extra faces and invalidates pagination.
    // Use the full stack when it is ready, including when a missing character
    // has already made Chromium exhaust the available faces on this page.
    ctx.font = document.fonts.check(font, "\uFFFF") ? font : font.split(",")[0];
    const absent = ink("\uFFFF");
    const width = ctx.measureText("\uFFFF").width;
    ctx.font = font;
    const suspects = new Set<string>();
    for (const character of characters) {
      if (/[□\s\p{Default_Ignorable_Code_Point}]/u.test(character) || ctx.measureText(character).width !== width) continue;
      if (ink(character).every((v, i) => v === absent[i])) suspects.add(character);
    }
    if (!suspects.size) continue;
    for (const { node, page, sheet } of runs) {
      const text = node.textContent!;
      let offset = 0;
      const found = new Set<string>();
      for (const character of text) {
        const start = offset;
        offset += character.length;
        if (!suspects.has(character) || found.has(character)) continue;
        range.setStart(node, start);
        range.setEnd(node, offset);
        const r = range.getBoundingClientRect();
        if (!r.height || r.bottom <= sheet.top || r.top >= sheet.bottom) continue;
        const el = node.parentElement!;
        const id = el.closest("[data-overlay-shape-id]")?.getAttribute("data-overlay-shape-id")
          ?? el.closest("[data-sigma-doc-id]")?.getAttribute("data-sigma-doc-id") ?? null;
        missing.push({ family, weight, id, page, character });
        found.add(character);
      }
    }
  }
  return missing;
}

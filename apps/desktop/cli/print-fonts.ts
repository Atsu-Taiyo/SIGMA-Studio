import { DEFAULT_BODY_FONT_FAMILY, DEFAULT_SERIF_BODY_FONT_FAMILY, TEX_BODY_FONT_FAMILY, resolveDocumentFontFamily, type SigmaDocument } from "@/features/document";
import { isSafeCssFontFamily } from "@/features/document/css-safety";

type FontChoice = { family: string; font: string; alternatives: string[] };
type Location = { id: string | null; page: number };
export type FontWarning = Location & { code: "FONT_FALLBACK"; font: string; fallback: string };
type GlyphIssue = Location & { code: "missingGlyph"; character: string; codePoint: string };
export type FontReport = { issues: GlyphIssue[]; warnings: FontWarning[] };

// Only the copy sent to the headless renderer needs a deterministic alternative to OS fonts.
// Keep named faces ahead of the bundled stack. Generic serif on a bare Linux host is often DejaVu.
export function printDocument(document: SigmaDocument) {
  const choices = new Map<string, FontChoice>();
  const json = JSON.stringify(document, (key, value: unknown) => {
    if (!/^(?:fontFamily|bodyFontFamily|titleFontFamily)$/.test(key) || !isSafeCssFontFamily(value)) return value;
    const family = resolveDocumentFontFamily(value)!;
    if ([DEFAULT_BODY_FONT_FAMILY, DEFAULT_SERIF_BODY_FONT_FAMILY, TEX_BODY_FONT_FAMILY].includes(family)) return family;
    const known = choices.get(family);
    if (known) return known.family;
    const serif = /(?:^|,)\s*(?:ui-)?serif\s*$|mincho|明朝|Noto Serif JP/iu.test(family);
    const bundled = serif ? DEFAULT_SERIF_BODY_FONT_FAMILY : DEFAULT_BODY_FONT_FAMILY;
    const names = family.split(",").map(name => name.trim());
    const font = names[0].replace(/["']/g, "");
    if (/^(?:M PLUS 1p|Noto Serif JP)$/iu.test(font)) return family;
    const fallback = bundled.split('"')[1];
    const custom = names.filter(name => !/^(?:(?:ui-)?(?:sans-)?serif|system-ui)$/iu.test(name));
    // Give generic requests both Japanese faces, and distinguish them from unstyled text.
    const stack = custom.length ? [...custom, bundled].join(", ")
      : bundled.replace(/, (?:sans-)?serif$/u, serif ? ', "M PLUS 1p", serif' : ', "Noto Serif JP", sans-serif');
    const choice = { family: isSafeCssFontFamily(stack) ? stack : bundled, font,
      alternatives: [fallback, ...custom.slice(1).map(name => name.replace(/["']/g, ""))] };
    choices.set(family, choice);
    return choice.family;
  });
  return { bytes: Buffer.from(json), choices: [...choices.values()] };
}

// Executed in the settled Chromium page. FontFaceSet.check reports loading status, even for
// absent fonts. Compare the actual ink with Chromium's .notdef glyph in the same face instead.
export function inspectPrintFonts(choices: FontChoice[]): FontReport {
  const report: FontReport = { issues: [], warnings: [] };
  const key = (family: string) => family.replace(/["'\s]/gu, "").toLowerCase();
  const requested = new Map(choices.map(choice => [key(choice.family), choice]));
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 48;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const ink = (character: string) => {
    ctx.clearRect(0, 0, 48, 48);
    ctx.fillText(character, 6, 34);
    return ctx.getImageData(0, 0, 48, 48).data;
  };
  const cache = new Map<string, { missing: boolean; fallback?: string }>();
  let lastFont: string | undefined;
  let absent: Uint8ClampedArray | undefined;
  const reported = new Set<string>();
  const range = document.createRange();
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
      const choice = requested.get(key(style.fontFamily));
      const prefix = style.fontStyle + " " + style.fontWeight + " 28px ";
      const font = prefix + style.fontFamily;
      let offset = 0;
      for (const character of text) {
        const start = offset;
        offset += character.length;
        if (/[\s\p{Default_Ignorable_Code_Point}]/u.test(character)) continue;
        const glyph = font + "\n" + character;
        let status = cache.get(glyph);
        if (!status) {
          ctx.font = font;
          const pixels = ink(character);
          const same = (other: Uint8ClampedArray) => pixels.every((v, i) => v === other[i]);
          if (!absent || lastFont !== font) {
            absent = ink("\uFFFF");
            lastFont = font;
          }
          status = { missing: same(absent) };
          if (choice && !status.missing) {
            status.fallback = choice.alternatives.find(name => {
              ctx.font = prefix + JSON.stringify(name);
              return same(ink(character));
            });
          }
          cache.set(glyph, status);
        }
        if (!status.missing && !status.fallback) continue;
        range.setStart(node, start);
        range.setEnd(node, offset);
        const r = range.getBoundingClientRect();
        if (!r.height || r.bottom <= sheet.top || r.top >= sheet.bottom) continue;
        const id = el.closest("[data-overlay-shape-id]")?.getAttribute("data-overlay-shape-id")
          ?? el.closest("[data-sigma-doc-id]")?.getAttribute("data-sigma-doc-id") ?? null;
        const location = { id, page: index + 1 };
        const token = JSON.stringify([index, status.missing ? id : choice?.font, status.missing ? character : status.fallback]);
        if (reported.has(token)) continue;
        reported.add(token);
        if (status.missing) {
          const codePoint = "U+" + character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
          report.issues.push({ ...location, code: "missingGlyph", character, codePoint });
        } else if (choice && status.fallback) {
          report.warnings.push({ ...location, code: "FONT_FALLBACK", font: choice.font, fallback: status.fallback });
        }
      }
    }
  }
  return report;
}

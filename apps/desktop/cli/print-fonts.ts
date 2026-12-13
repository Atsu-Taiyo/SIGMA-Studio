import { DEFAULT_BODY_FONT_FAMILY, DEFAULT_SERIF_BODY_FONT_FAMILY, TEX_BODY_FONT_FAMILY, resolveDocumentFontFamily, type SigmaDocument } from "@/features/document";
import { isSafeCssFontFamily } from "@/features/document/css-safety";
import type { PrintAssets } from "./print-assets";

type Location = { id: string | null; page: number };
type Glyph = Location & {
  character: string;
  family: string;
  /** Not missing itself, but to be drawn with the family's missing characters (`inspectPrintFonts`). */
  drawn?: true;
};
export type FontWarning = Location & (
  | { code: "FONT_FALLBACK"; font: string; fallback: string }
  | { code: "missingGlyph"; character: string; codePoint: string }
);

const GOTHIC = "M PLUS 1p";
const MINCHO = "Noto Serif JP";
const SYMBOLS = ["Noto Sans Symbols", "STIX Two Math"];
const BUNDLED = [GOTHIC, MINCHO, ...SYMBOLS];
const bundledStacks = new Set([DEFAULT_BODY_FONT_FAMILY, DEFAULT_SERIF_BODY_FONT_FAMILY, TEX_BODY_FONT_FAMILY]);
/** A noncharacter: drawing it shows a face's `.notdef`. */
const ABSENT = "￿";

// CSSOM normalizes quotes, spaces and case in computed family lists.
const key = (family: string) => family.replace(/["'\s]/gu, "").toLowerCase();
const codePoint = (character: string) => "U+" + character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");

export function missingWarnings(glyphs: Glyph[]): FontWarning[] {
  return glyphs.filter(({ drawn }) => !drawn).map(({ character, id, page }) =>
    ({ id, page, code: "missingGlyph", character, codePoint: codePoint(character) }));
}

/**
 * M PLUS 1p is declared in slices, so no text shows its `.notdef` but a character it lacks. Its Latin slice,
 * which the page always loads for the space, answers for the noncharacter too: `inspectPrintFonts` compares with it.
 */
export function withAbsentGlyph(assets: PrintAssets): PrintAssets {
  return new Map([...assets].map(([file, asset]) => [file, file.startsWith("_next/") && file.endsWith(".css")
    // U+0000-00FF, also as the build's minifier writes it.
    ? { ...asset, bytes: Buffer.from(asset.bytes.toString("utf8").replace(/unicode-range:\s*(?=U\+(?:\?\?|0+-0*FF),)/giu, `$&${codePoint(ABSENT)},`)) }
    : asset]));
}

/** Adds `@font-face` copies of bundled faces, under another name and only for some characters, to the renderer's stylesheets. */
function withCopies(assets: PrintAssets, copies: { name: string; face: string; characters: string[] }[]): PrintAssets {
  const copied = new Map(assets);
  for (const [sheet, { type, bytes }] of assets) {
    if (!sheet.startsWith("_next/") || !sheet.endsWith(".css")) continue;
    const css = [];
    for (const [, rule] of bytes.toString("utf8").matchAll(/@font-face\s*\{([^}]*)\}/gu)) {
      const descriptor = (name: string) => new RegExp(`(?:^|;)\\s*${name}:([^;]*)`, "u").exec(rule)?.[1];
      const ranges = descriptor("unicode-range")?.split(",").map((range) => {
        const [from, to = from] = range.trim().slice(2).split("-");
        return [parseInt(from.replaceAll("?", "0"), 16), parseInt(to.replaceAll("?", "F"), 16)];
      });
      for (const { name, face, characters } of copies) {
        if (key(descriptor("font-family") ?? "") !== key(face)) continue;
        const held = characters.filter((character) => !ranges || character === ABSENT
          || ranges.some(([from, to]) => from <= character.codePointAt(0)! && character.codePointAt(0)! <= to));
        if (!held.some((character) => character !== ABSENT)) continue;
        // The last declaration of a descriptor wins. Same sheet, so its relative URLs still resolve.
        css.push(`@font-face{${rule};font-family:${name};unicode-range:${held.map(codePoint).join()}}`);
      }
    }
    if (css.length) copied.set(sheet, { type, bytes: Buffer.concat([bytes, Buffer.from("\n" + css.join("\n"))]) });
  }
  return copied;
}

/**
 * What to lay out again so the characters the first surface could not draw come from a bundled face:
 * copies of the bundled faces that hold those characters alone, named ahead of the document's own list.
 * Every other character is outside the copies' range and keeps the face, and the width, it had.
 * Returns undefined when no bundled face has any of them: the first surface is then the result.
 *
 * `draw` opens `page` with these assets and evaluates `script` there.
 */
export async function fillMissing(
  document: SigmaDocument,
  glyphs: Glyph[],
  assets: PrintAssets,
  draw: (assets: PrintAssets, page: string, script: string) => Promise<string[]>,
) {
  if (glyphs.every(({ drawn }) => drawn)) return;
  const families = new Map<string, { stack: string; font: string; glyphs: Glyph[]; copies: { name: string; face: string; characters: string[] }[] }>();
  const mapFamilies = (change: (family: string) => string | undefined) => JSON.stringify(document, (field, value: unknown) => {
    if (!/^(?:fontFamily|bodyFontFamily|titleFontFamily)$/.test(field) || !isSafeCssFontFamily(value)) return value;
    const family = resolveDocumentFontFamily(value)!;
    return bundledStacks.has(family) ? value : change(family) ?? value;
  });
  mapFamilies((family) => {
    const found = families.has(key(family)) ? [] : glyphs.filter((glyph) => key(glyph.family) === key(family));
    if (found.length) families.set(key(family), { stack: family, font: "", glyphs: found, copies: [] });
    return undefined;
  });
  if (!families.size) return;

  // A slice's `unicode-range` lists characters its font does not have, so draw them.
  const wanted = [...new Set([...families.values()].flatMap((family) => family.glyphs.map(({ character }) => character)))];
  const probes = BUNDLED.map((face, index) => ({ name: `_p${index}`, face, characters: [...wanted, ABSENT] }));
  const probeAssets = withCopies(assets, probes);
  const sheets = [...probeAssets].filter(([file, asset]) => asset !== assets.get(file)).map(([file]) => `<link rel="stylesheet" href="/${file}">`);
  probeAssets.set("glyphs.html", { type: "text/html; charset=utf-8", bytes: Buffer.from(`<!doctype html><meta charset="utf-8">${sheets.join("")}`) });
  const drawable = new Map((await draw(probeAssets, "glyphs.html", `(${inspectCopies})(${JSON.stringify(probes.map(({ name }) => name))},${JSON.stringify(wanted)})`))
    .map((characters, index) => [BUNDLED[index], new Set(characters)]));

  for (const [index, family] of [...families.values()].entries()) {
    const serif = /(?:^|,)\s*(?:ui-)?serif\s*$|mincho|明朝|Noto Serif/iu.test(family.stack);
    const left = new Set(family.glyphs.map(({ character }) => character));
    for (const face of serif ? [MINCHO, ...SYMBOLS, GOTHIC] : [GOTHIC, ...SYMBOLS, MINCHO]) {
      const characters = [...left].filter((character) => drawable.get(face)!.has(character));
      if (!characters.length) continue;
      for (const character of characters) left.delete(character);
      family.copies.push({ name: `_f${index}${family.copies.length}`, face, characters });
    }
    const names = family.stack.split(/,(?=(?:[^"']*["'][^"']*["'])*[^"']*$)/u).map((name) => name.trim());
    family.font = names[0].replace(/["']/g, "");
    const list = () => [...family.copies.map(({ name }) => name), ...names].join();
    // Stay inside the document's CSS safety limit. Never drop the primary face.
    while (!isSafeCssFontFamily(list()) && names.length > 1) names.pop();
    const fills = family.copies.some((copy) => family.glyphs.some(({ character, drawn }) => !drawn && copy.characters.includes(character)));
    if (!fills || !isSafeCssFontFamily(list())) family.copies = [];
    if (family.copies.length) family.stack = list();
  }
  const filled = [...families.values()].filter(({ copies }) => copies.length);
  if (!filled.length) return;
  return {
    bytes: Buffer.from(mapFamilies((family) => families.get(key(family))?.stack)),
    assets: withCopies(assets, filled.flatMap(({ copies }) => copies)),
    /** `remaining`: what the surface laid out with these still cannot draw. */
    warnings(remaining: Glyph[]) {
      const warnings = missingWarnings(remaining);
      const missing = new Set(remaining.filter(({ drawn }) => !drawn).map((glyph) => key(glyph.family) + "\n" + glyph.character));
      for (const { stack, font, glyphs, copies } of filled) {
        for (const { face, characters } of copies) {
          const fixed = glyphs.find(({ character, drawn }) => !drawn && characters.includes(character) && !missing.has(key(stack) + "\n" + character));
          if (fixed) warnings.push({ code: "FONT_FALLBACK", id: fixed.id, page: fixed.page, font, fallback: face });
        }
      }
      return warnings;
    },
  };
}

/** Runs inside Chromium: the characters each copy has a glyph for. The system's own fonts have none of them. */
async function inspectCopies(copies: string[], characters: string[]): Promise<string[]> {
  const ctx = new OffscreenCanvas(48, 48).getContext("2d", { willReadFrequently: true })!;
  const ink = (character: string) => {
    ctx.clearRect(0, 0, 48, 48);
    ctx.fillText(character, 6, 34);
    return ctx.getImageData(0, 0, 48, 48).data.join();
  };
  return Promise.all(copies.map(async (copy) => {
    const font = "28px " + copy;
    await document.fonts.load(font, characters.join("") + "￿");
    ctx.font = font;
    const absent = ink("￿");
    return characters.filter((character) => ink(character) !== absent).join("");
  }));
}

// Runs inside Chromium. Group text before probing, then request geometry only for suspected
// missing glyphs.
export function inspectPrintFonts(): Glyph[] {
  type Run = { node: Node; page: number; sheet: DOMRect };
  type Group = { style: string; family: string; characters: Set<string>; runs: Run[] };
  const groups = new Map<string, Group>();
  const pages = document.querySelectorAll(".paged-surface-pages > .paged-surface-page-slot > .paged-surface-page");
  for (const [index, page] of pages.entries()) {
    const sheet = page.getBoundingClientRect();
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const el = node.parentElement!;
      const text = node.textContent!;
      if (/^[\0- \u00a0]*$/u.test(text) || el.closest("[data-sigma-math-source],.ML__sr-only,.ML__mathml,.katex-mathml,annotation,script,style")) continue;
      const { visibility, fontFamily: family, fontStyle, fontWeight } = getComputedStyle(el);
      // An SVG's title has no box: no face is loaded for it, and it is not on the paper.
      if (visibility !== "visible" || !el.checkVisibility()) continue;
      const style = fontStyle + " " + fontWeight + " 28px ";
      let group = groups.get(style + family);
      if (!group) {
        group = { style, family, characters: new Set(), runs: [] };
        groups.set(style + family, group);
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
  const undrawn = (font: string, characters: string[]) => {
    ctx.font = font;
    const narrow = characters.some((character) => character > "\u2e7f" && ctx.measureText(character).width < 14);
    // The `.notdef` a missing character shows is its first candidate's: the first family's, or, past
    // M PLUS 1p's slices (which answer for U+FFFF, not U+FFFE), a later one's. Loading a face the page
    // does not use paginates it again, so ask only those that are ready. They are when a missing character
    // has made Chromium exhaust them; M PLUS 1p's Latin slice may not be, so load it when a CJK character
    // is narrower than half-width, as that face's `.notdef` is and its own glyphs never are.
    const absent = [[font.split(",")[0], "\uFFFF"], [font, "\uFFFE"]].flatMap(([stack, character]) => {
      if (!document.fonts.check(stack, character) && !(narrow && stack !== font)) return [];
      ctx.font = stack;
      return [{ width: ctx.measureText(character).width, pixels: ink(character) }];
    });
    ctx.font = font;
    const found = new Set<string>();
    for (const character of characters) {
      if (/[\s\p{Default_Ignorable_Code_Point}]/u.test(character)) continue;
      const width = ctx.measureText(character).width;
      const same = absent.filter((glyph) => glyph.width === width);
      if (!same.length) continue;
      const pixels = ink(character);
      if (same.some((glyph) => pixels.every((v, i) => v === glyph.pixels[i]))) found.add(character);
    }
    return found;
  };
  const key = (name: string) => name.replace(/["'\s]/gu, "").toLowerCase();
  const declared = new Set(Array.from(document.fonts, (face) => key(face.family)));
  const range = document.createRange();
  const glyphs: Glyph[] = [];
  // Where no font has an ideographic space Chromium leaves it blank, but draws its .notdef once a copy,
  // which holds no space, comes first.
  const spaceless = [...groups.values()].some(({ characters }) => characters.has("\u3000")) && undrawn("28px sans-serif", ["の"]).size > 0;
  for (const { style, family, characters, runs } of groups.values()) {
    const missing = undrawn(style + family, [...characters]);
    // When two names before an @font-face family are the same system font (Arial and sans-serif on a
    // bare Linux), Chromium looks for a sentence's faces by its first character alone and skips the
    // slices before that one. Drawn one at a time the characters are all there; on the paper, a skipped
    // one is a .notdef. These are the characters that rely on such a family.
    const names = family.split(/,(?=(?:[^"']*["'][^"']*["'])*[^"']*$)/u);
    const system = names.findIndex((name) => !declared.has(key(name)));
    const reached = names.filter((name, i) => i < system || !declared.has(key(name)));
    const relying: Set<string> = system < 0 || reached.length === names.length ? new Set<string>()
      : undrawn(style + reached.join(), [...characters].filter((character) => !missing.has(character)));
    // A real white square can be identical to `.notdef`, even in a custom font: never report it.
    const square = [missing, relying].some((set) => set.delete("□"));
    if (!missing.size && !relying.size) continue;
    ctx.font = style + family;
    const box = ctx.measureText("x");
    const lineHeight = (box.fontBoundingBoxAscent + box.fontBoundingBoxDescent) / 28;
    // Full-width letters keep their width in a sentence. Punctuation may be set tighter.
    const fullWidth = new Set([...relying].filter((character) => !/\p{P}/u.test(character) && ctx.measureText(character).width > 27));
    let skipped = false;
    for (const { node, page, sheet } of runs) {
      let offset = 0;
      const found = new Set<string>();
      for (const character of node.textContent!) {
        const start = offset;
        offset += character.length;
        if (!(missing.has(character) || fullWidth.has(character)) || found.has(character)) continue;
        range.setStart(node, start);
        range.setEnd(node, offset);
        const r = range.getBoundingClientRect();
        if (!r.height || r.bottom <= sheet.top || r.top >= sheet.bottom) continue;
        if (!missing.has(character)) {
          if (r.width > 0.85 * r.height / lineHeight) continue;
          skipped = true;
        }
        const el = node.parentElement!;
        const id = el.closest("[data-overlay-shape-id]")?.getAttribute("data-overlay-shape-id")
          ?? el.closest("[data-sigma-doc-id]")?.getAttribute("data-sigma-doc-id") ?? null;
        glyphs.push({ family, id, page, character });
        found.add(character);
      }
    }
    // Which slices are skipped depends on the sentence, so a copy has to hold all of these.
    for (const character of [...(skipped ? relying : []), ...(square ? "□" : ""), ...(spaceless ? "\u3000" : "")]) glyphs.push({ family, id: null, page: 0, character, drawn: true });
  }
  return glyphs;
}

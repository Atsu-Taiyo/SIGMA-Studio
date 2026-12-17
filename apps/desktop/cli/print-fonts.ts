import { createHash } from "node:crypto";
import { DEFAULT_BODY_FONT_FAMILY, DEFAULT_SERIF_BODY_FONT_FAMILY, TEX_BODY_FONT_FAMILY, resolveDocumentFontFamily, type SigmaDocument } from "@/features/document";
import { isSafeCssFontFamily } from "@/features/document/css-safety";
import type { PrintAssets } from "./print-assets";

type Location = { id: string | null; page: number };
type Glyph = Location & {
  character: string;
  family: string;
  /** How many times it is on this page in this block. */
  count: number;
  /** Its list has it, but Chromium skipped the face in this sentence (`inspectPrintFonts`). */
  skipped?: true;
  /** Not missing itself, but to be drawn with the family's missing characters (`inspectPrintFonts`). */
  drawn?: true;
  /** A lost negation in a formula reverses the meaning of the printed relation. */
  mathNegation?: true;
};
/** A character the pages show as a `.notdef`, and how many times that block shows it on that page. */
export type MissingGlyph = Location & { character: string; codePoint: string; count: number };
/** A font of the material whose missing characters a bundled face draws, and where the first one is. */
export type FontFallback = Location & { font: string; fallback: string };
/** What `inspectCopies` finds: the characters each copy holds, and those each list draws itself after all. */
export type CopyInspection = { held: string[][]; own: string[][] };
/** Both absent when there are none. */
export type FontReport = { missingGlyphs?: MissingGlyph[]; fontFallbacks?: FontFallback[] };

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

/**
 * The renderer does not draw a list longer than a material can store. Where the copies' names make one longer,
 * the document holds the names that fit, and these rules give the elements that show them the whole list.
 */
function wholeList(assets: PrintAssets, { stack, copies: [{ name }] }: { stack: string; copies: { name: string }[] }): string {
  const properties = new Set(["font-family", "--sigma-math-text-font-family"]);
  for (const [file, { bytes }] of assets) {
    if (file.endsWith(".css")) for (const [, property] of bytes.toString("utf8").matchAll(/var\((--[\w-]*font-family)/gu)) properties.add(property);
  }
  // No font name in the material starts like `name` (`copyName`), so only the lists `fillMissing` wrote match.
  // `font-family` is also the end of the others' names, so a property has to start the attribute or follow a separator.
  return [...properties].map((property) => {
    const selectors = [": ", ":"].flatMap((colon) => ['^="', '*=" ', '*=";'].map((before) => `[style${before}${property}${colon}${name}"]`));
    // The line break keeps a quote the list leaves open from swallowing the next rule.
    return `${selectors.join()}{${property}:${stack}\n!important}`;
  }).join("\n");
}

/** Adds `@font-face` copies of bundled faces, under another name and only for some characters, and `rules` to the renderer's stylesheets. */
function withCopies(assets: PrintAssets, copies: { name: string; face: string; characters: string[] }[], rules: string[] = []): PrintAssets {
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
    if (css.length) copied.set(sheet, { type, bytes: Buffer.concat([bytes, Buffer.from("\n" + [...css, ...rules].join("\n"))]) });
  }
  return copied;
}

/**
 * What to lay out again (`fill`) so the characters the first surface could not draw come from a bundled
 * face: copies of the bundled faces that hold those characters alone, named ahead of the document's own list.
 * Every other character is outside the copies' range and keeps the face, and the width, it had.
 * No `fill` when no bundled face has any of them: the first surface is then the result.
 *
 * `draw` opens `page` with these assets and evaluates `script` there.
 */
export async function fillMissing(
  document: SigmaDocument,
  glyphs: Glyph[],
  assets: PrintAssets,
  draw: (assets: PrintAssets, page: string, script: string) => Promise<CopyInspection>,
): Promise<{ fill?: { bytes: Buffer; assets: PrintAssets }; report: (remaining: Glyph[]) => FontReport }> {
  /** `stack`: the list as drawn; `fits`: as much of it as a document can hold. */
  type Family = { stack: string; fits: string; font: string; glyphs: Glyph[]; own: Set<string>; copies: { name: string; face: string; characters: string[] }[] };
  const families = new Map<string, Family>();
  /** `remaining`: what the surface that is printed cannot draw. */
  const report = (remaining: Glyph[]): FontReport => {
    const missing = new Map<string, MissingGlyph>();
    const left = new Set<string>();
    for (const { character, family, id, page, count, skipped, drawn } of remaining) {
      const own = [...families.values()].find(({ stack }) => key(stack) === key(family))?.own;
      // Nobody asked a bundled list, which the material does not name, whether a "□" is its own.
      if (drawn || (!skipped && (own ? own.has(character) : character === "□"))) continue;
      left.add(key(family) + "\n" + character);
      const at = [page, id, character].join("\n");
      const known = missing.get(at);
      if (known) known.count += count;
      else missing.set(at, { character, codePoint: codePoint(character), page, id, count });
    }
    const fontFallbacks = [...families.values()].flatMap(({ stack, font, glyphs, own, copies }) => copies.flatMap(({ face, characters }) => {
      const fixed = glyphs.find(({ character, drawn }) => !drawn && !own.has(character) && characters.includes(character) && !left.has(key(stack) + "\n" + character));
      return fixed ? [{ font, fallback: face, page: fixed.page, id: fixed.id }] : [];
    }));
    return {
      ...(missing.size ? { missingGlyphs: [...missing.values()] } : {}),
      ...(fontFallbacks.length ? { fontFallbacks } : {}),
    };
  };
  // The same private-use code point can mean something else in another face.
  // Keep it in the printed surface's missing-glyph report, out of the copies.
  const candidates = glyphs.filter(({ character }) => !/\p{Private_Use}/u.test(character));
  if (candidates.every(({ drawn }) => drawn)) return { report };
  const mapFamilies = (change: (family: string) => string | undefined) => JSON.stringify(document, (field, value: unknown) => {
    if (!/^(?:fontFamily|bodyFontFamily|titleFontFamily)$/.test(field) || !isSafeCssFontFamily(value)) return value;
    const family = resolveDocumentFontFamily(value)!;
    return bundledStacks.has(family) ? value : change(family) ?? value;
  });
  mapFamilies((family) => {
    const found = families.has(key(family)) ? [] : candidates.filter((glyph) => key(glyph.family) === key(family));
    if (found.length) families.set(key(family), { stack: family, fits: family, font: "", glyphs: found, own: new Set(), copies: [] });
    return undefined;
  });
  if (!families.size) return { report };

  // A name the material cannot refer to: writing it there would change it. The same material gets the same one.
  const copyName = "_" + createHash("sha256").update(JSON.stringify(document)).digest("hex").slice(0, 12);
  // A slice's `unicode-range` lists characters its font does not have, so draw them.
  const wanted = [...new Set([...families.values()].flatMap((family) => family.glyphs.map(({ character }) => character)))];
  const probes = BUNDLED.map((face, index) => ({ name: `${copyName}p${index}`, face, characters: [...wanted, ABSENT] }));
  const probeAssets = withCopies(assets, probes);
  const sheets = [...probeAssets].filter(([file, asset]) => asset !== assets.get(file)).map(([file]) => `<link rel="stylesheet" href="/${file}">`);
  probeAssets.set("glyphs.html", { type: "text/html; charset=utf-8", bytes: Buffer.from(`<!doctype html><meta charset="utf-8">${sheets.join("")}`) });
  const lists = [...families.values()].map(({ stack, glyphs }) => {
    const listed = new Set(glyphs.filter(({ skipped, drawn }) => skipped || drawn).map(({ character }) => character));
    return { stack, characters: [...new Set(glyphs.map(({ character }) => character))].filter((character) => !listed.has(character)) };
  });
  const { held, own } = await draw(probeAssets, "glyphs.html",
    `(${inspectCopies})(${[probes.map(({ name }) => name), wanted, lists].map((value) => JSON.stringify(value)).join()})`);
  const drawable = new Map(held.map((characters, index) => [BUNDLED[index], new Set(characters)]));

  for (const [index, family] of [...families.values()].entries()) {
    const serif = /(?:^|,)\s*(?:ui-)?serif\s*$|mincho|明朝|Noto Serif/iu.test(family.stack);
    family.own = new Set(own[index]);
    const left = new Set(family.glyphs.map(({ character }) => character).filter((character) => !family.own.has(character)));
    for (const face of serif ? [MINCHO, ...SYMBOLS, GOTHIC] : [GOTHIC, ...SYMBOLS, MINCHO]) {
      const characters = [...left].filter((character) => drawable.get(face)!.has(character));
      if (!characters.length) continue;
      for (const character of characters) left.delete(character);
      family.copies.push({ name: `${copyName}f${index}_${family.copies.length}`, face, characters });
    }
    const names = family.stack.split(/,(?=(?:[^"']*["'][^"']*["'])*[^"']*$)/u);
    family.font = names[0].trim().replace(/["']/g, "");
    const fills = family.copies.some((copy) => family.glyphs.some(({ character, drawn }) => !drawn && copy.characters.includes(character)));
    if (!fills) family.copies = [];
    names.unshift(...family.copies.map(({ name }) => name));
    family.stack = names.join();
    while (!isSafeCssFontFamily(names.join())) names.pop();
    family.fits = names.join();
  }
  const filled = [...families.values()].filter(({ copies }) => copies.length);
  return filled.length ? {
    fill: {
      bytes: Buffer.from(mapFamilies((family) => families.get(key(family))?.fits)),
      assets: withCopies(assets, filled.flatMap(({ copies }) => copies),
        filled.filter(({ stack, fits }) => fits !== stack).map((family) => wholeList(assets, family))),
    },
    report,
  } : { report };
}

/**
 * Runs inside Chromium. A copy holds the characters it has a glyph for. A real "□" can be identical to
 * `.notdef`, but a copy behind a list only changes what that list does not draw.
 */
async function inspectCopies(copies: string[], characters: string[], lists: { stack: string; characters: string[] }[]): Promise<CopyInspection> {
  const ctx = new OffscreenCanvas(48, 48).getContext("2d", { willReadFrequently: true })!;
  // The width too: a blank .notdef looks like an ideographic space.
  const look = (family: string, character: string) => {
    ctx.font = "28px " + family;
    ctx.clearRect(0, 0, 48, 48);
    ctx.fillText(character, 6, 34);
    return ctx.measureText(character).width + ":" + ctx.getImageData(0, 0, 48, 48).data.join();
  };
  const held = await Promise.all(copies.map(async (copy) => {
    await document.fonts.load("28px " + copy, characters.join("") + "\uFFFF");
    // A character in none of M PLUS 1p's slices shows the system's .notdef, as U+FFFE does.
    const absent = ["\uFFFF", "\uFFFE"].map((character) => look(copy, character));
    return characters.filter((character) => !absent.includes(look(copy, character)));
  }));
  const own: string[][] = [];
  for (const { stack, characters } of lists) {
    await document.fonts.load("28px " + stack, characters.join(""));
    own.push(characters.filter((character) => {
      const copy = copies.find((_, index) => held[index].includes(character));
      return copy && look(stack, character) === look(stack + "," + copy, character);
    }));
  }
  return { held, own };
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
  // which holds no space, comes first. One of another width is a font's own.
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
    if (!missing.size && !relying.size) continue;
    ctx.font = style + family;
    const box = ctx.measureText("x");
    const lineHeight = (box.fontBoundingBoxAscent + box.fontBoundingBoxDescent) / 28;
    // Full-width letters keep their width in a sentence. Punctuation may be set tighter.
    const fullWidth = new Set([...relying].filter((character) => !/\p{P}/u.test(character) && ctx.measureText(character).width > 27));
    let skipped = false;
    for (const { node, page, sheet } of runs) {
      let offset = 0;
      const found = new Map<string, Glyph>();
      for (const character of node.textContent!) {
        const start = offset;
        offset += character.length;
        if (!missing.has(character) && !fullWidth.has(character)) continue;
        range.setStart(node, start);
        range.setEnd(node, offset);
        const r = range.getBoundingClientRect();
        if (!r.height || r.bottom <= sheet.top || r.top >= sheet.bottom) continue;
        const inSentence = !missing.has(character);
        if (inSentence && r.width > 0.85 * r.height / lineHeight) continue;
        skipped ||= inSentence;
        const known = found.get(character);
        if (known) {
          known.count++;
          continue;
        }
        const el = node.parentElement!;
        const id = el.closest("[data-overlay-shape-id]")?.getAttribute("data-overlay-shape-id")
          ?? el.closest("[data-sigma-doc-id]")?.getAttribute("data-sigma-doc-id") ?? null;
        const glyph: Glyph = { family, id, page, character, count: 1, ...(inSentence ? { skipped: true } : {}) };
        if ((character === "\uE020" || character.normalize("NFD").includes("\u0338"))
            && el.closest(".ML__latex,.katex")) glyph.mathNegation = true;
        glyphs.push(glyph);
        found.set(character, glyph);
      }
    }
    // Which slices are skipped depends on the sentence, so a copy has to hold all of these.
    const space = spaceless && ctx.measureText("\u3000").width === 28 ? ["\u3000"] : [];
    for (const character of [...(skipped ? relying : []), ...space]) glyphs.push({ family, id: null, page: 0, character, count: 0, drawn: true });
  }
  return glyphs;
}

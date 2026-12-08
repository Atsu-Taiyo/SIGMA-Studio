import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import opentype from 'opentype.js';
import wawoff2 from 'wawoff2';

const require = createRequire(import.meta.url);

/** main.tex adds these to every text font, so any character one of them has never drops. */
export const TEX_FALLBACK_FONTS = ['noto-sans-symbols-400.ttf', 'stix-two-math-400.ttf', 'noto-serif-jp-400.ttf'];
/** Written next to the fonts: the export sets only these characters as text, and CI typesets every one. */
export const TEX_CHARACTERS_FILE = 'characters.json';
// Visible characters and the two spaces a run keeps. Marks, controls and other spaces stay in the reference.
const TYPESET = /^[\p{L}\p{N}\p{P}\p{S} 　]$/u;

/** Unpack the editor's existing web fonts to OpenType files readable by LuaLaTeX. */
export async function prepareTexProjectFonts(directory) {
  await mkdir(directory, { recursive: true });
  for (const [family, subset, weights] of [
    ['m-plus-1p', 'japanese', [400, 500, 700]],
    ['noto-serif-jp', 'japanese', [400, 500, 700]],
    ['noto-sans-symbols', 'symbols', [400]],
    ['stix-two-math', 'latin', [400]],
  ]) {
    const root = path.dirname(require.resolve(`@fontsource/${family}/package.json`));
    await cp(path.join(root, 'LICENSE'), path.join(directory, `${family}-LICENSE.txt`));
    for (const weight of weights) {
      const woff = await readFile(path.join(root, 'files', `${family}-${subset}-${weight}-normal.woff2`));
      const font = Buffer.from(await wawoff2.decompress(woff));
      const extension = font.toString('ascii', 0, 4) === 'OTTO' ? 'otf' : 'ttf';
      await writeFile(path.join(directory, `${family}-${weight}.${extension}`), font);
    }
  }
  await writeFile(path.join(directory, TEX_CHARACTERS_FILE), JSON.stringify(await fontCharacters(directory)) + '\n');
}

/** Code point ranges [first, last] with a glyph in a fallback font, read from the fonts' cmap tables. */
async function fontCharacters(directory) {
  const codes = new Set();
  for (const name of TEX_FALLBACK_FONTS) {
    const file = await readFile(path.join(directory, name));
    const font = opentype.parse(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
    for (const [code, glyph] of Object.entries(font.tables.cmap.glyphIndexMap)) {
      if (glyph > 0 && TYPESET.test(String.fromCodePoint(Number(code)))) codes.add(Number(code));
    }
  }
  const ranges = [];
  for (const code of [...codes].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && last[1] === code - 1) last[1] = code;
    else ranges.push([code, code]);
  }
  return ranges;
}

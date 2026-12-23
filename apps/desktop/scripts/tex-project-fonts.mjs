import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import opentype from 'opentype.js';
import wawoff2 from 'wawoff2';

const require = createRequire(import.meta.url);

/**
 * Written next to the fonts: each font's characters. The export allows a family only the characters of
 * the fonts main.tex gives it, and CI typesets every one of them.
 */
const TEX_CHARACTERS_FILE = 'characters.json';
// Visible characters and the two spaces a run keeps. Marks, controls and other spaces stay in the reference.
const TYPESET = /^[\p{L}\p{N}\p{P}\p{S} \u3000]$/u;

const FACES = [
  ['m-plus-1p', 'japanese', [400, 500, 700]],
  ['noto-serif-jp', 'japanese', [400, 500, 700]],
  ['noto-sans-symbols', 'symbols', [400]],
  ['stix-two-math', 'latin', [400]],
];
/** Their packages, `@fontsource/<family>`. */
export const TEX_FONT_FAMILIES = FACES.map(([family]) => family);

/** Unpack the editor's existing web fonts to OpenType files readable by LuaLaTeX. */
export async function prepareTexProjectFonts(directory) {
  await mkdir(directory, { recursive: true });
  const characters = {};
  for (const [family, subset, weights] of FACES) {
    const root = path.dirname(require.resolve(`@fontsource/${family}/package.json`));
    await cp(path.join(root, 'LICENSE'), path.join(directory, `${family}-LICENSE.txt`));
    for (const weight of weights) {
      const woff = await readFile(path.join(root, 'files', `${family}-${subset}-${weight}-normal.woff2`));
      const font = Buffer.from(await wawoff2.decompress(woff));
      const extension = font.toString('ascii', 0, 4) === 'OTTO' ? 'otf' : 'ttf';
      const name = `${family}-${weight}.${extension}`;
      await writeFile(path.join(directory, name), font);
      characters[name] = fontCharacters(font);
    }
  }
  await writeFile(path.join(directory, TEX_CHARACTERS_FILE), JSON.stringify(characters) + '\n');
}

/** Code point ranges [first, last] with a glyph in the font, read from its cmap table. */
function fontCharacters(file) {
  const font = opentype.parse(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
  const codes = Object.entries(font.tables.cmap.glyphIndexMap)
    .filter(([code, glyph]) => glyph > 0 && TYPESET.test(String.fromCodePoint(Number(code))))
    .map(([code]) => Number(code));
  const ranges = [];
  for (const code of codes.sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && last[1] === code - 1) last[1] = code;
    else ranges.push([code, code]);
  }
  return ranges;
}

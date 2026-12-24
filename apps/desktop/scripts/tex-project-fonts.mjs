import { createHash, randomUUID } from 'node:crypto';
import { copyFile, cp, link, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import opentype from 'opentype.js';
import wawoff2 from 'wawoff2';

const require = createRequire(import.meta.url);
const SELF_PATH = fileURLToPath(import.meta.url);

/**
 * Written next to the fonts: each font's characters. The export allows a family only the characters of
 * the fonts main.tex gives it, and CI typesets every one of them.
 */
const TEX_CHARACTERS_FILE = 'characters.json';
// Visible characters and the two spaces a run keeps. Marks, controls and other spaces stay in the reference.
const TYPESET = /^[\p{L}\p{N}\p{P}\p{S} \u3000]$/u;

const FONT_FAMILIES = [
  ['m-plus-1p', 'japanese', [400, 500, 700]],
  ['noto-serif-jp', 'japanese', [400, 500, 700]],
  ['noto-sans-symbols', 'symbols', [400]],
  ['stix-two-math', 'latin', [400]],
];

/**
 * Compute a deterministic fingerprint of this script and the resolved Fontsource
 * inputs so unpacked OpenType files and `characters.json` can be reused safely
 * across builds and test runs.
 */
async function cacheFingerprint() {
  const hash = createHash('sha256');
  hash.update(await readFile(SELF_PATH));
  for (const [family, subset, weights] of FONT_FAMILIES) {
    const pkgPath = require.resolve(`@fontsource/${family}/package.json`);
    const root = path.dirname(pkgPath);
    hash.update(family);
    hash.update(await readFile(pkgPath));
    for (const weight of weights) {
      const woffPath = path.join(root, 'files', `${family}-${subset}-${weight}-normal.woff2`);
      const info = await stat(woffPath);
      hash.update(`${weight}:${info.size}`);
    }
  }
  return hash.digest('hex').slice(0, 16);
}

async function unpackFontsInto(directory) {
  await mkdir(directory, { recursive: true });
  const characters = {};
  for (const [family, subset, weights] of FONT_FAMILIES) {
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

async function ensureCachedFonts() {
  const cacheRoot = path.join(os.tmpdir(), 'sigma-tex-project-fonts-cache');
  const cacheDir = path.join(cacheRoot, await cacheFingerprint());
  const readyMarker = path.join(cacheDir, TEX_CHARACTERS_FILE);
  try {
    await stat(readyMarker);
    return cacheDir;
  } catch {
    // Populate into a unique staging directory and atomically swap into place so
    // concurrent builds or Vitest workers never observe half-written fonts.
  }
  await mkdir(cacheRoot, { recursive: true });
  const staging = path.join(cacheRoot, `.staging-${process.pid}-${randomUUID()}`);
  try {
    await unpackFontsInto(staging);
    try {
      await rename(staging, cacheDir);
    } catch (error) {
      if (error?.code === 'EEXIST' || error?.code === 'ENOTEMPTY' || error?.code === 'EPERM') {
        await stat(readyMarker);
      } else {
        throw error;
      }
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return cacheDir;
}

/** Unpack the editor's existing web fonts to OpenType files readable by LuaLaTeX. */
export async function prepareTexProjectFonts(directory, { hardlink = false } = {}) {
  const cacheDir = await ensureCachedFonts();
  await mkdir(directory, { recursive: true });
  const entries = await readdir(cacheDir);
  await Promise.all(entries.map(async (name) => {
    const src = path.join(cacheDir, name);
    const dest = path.join(directory, name);
    if (hardlink) {
      try {
        await link(src, dest);
        return;
      } catch (error) {
        if (error?.code === 'EEXIST') {
          await rm(dest, { force: true });
          try {
            await link(src, dest);
            return;
          } catch {
            // Fall through to copyFile (e.g., cross-device link).
          }
        }
      }
    }
    try {
      const [srcStat, destStat] = await Promise.all([stat(src), stat(dest)]);
      if (srcStat.size === destStat.size && srcStat.mtimeMs <= destStat.mtimeMs) {
        const [a, b] = await Promise.all([readFile(src), readFile(dest)]);
        if (a.equals(b)) return;
      }
    } catch {
      // Destination missing or unreadable; copy fresh from cache.
    }
    await copyFile(src, dest);
  }));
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

import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import wawoff2 from 'wawoff2';

const require = createRequire(import.meta.url);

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
}

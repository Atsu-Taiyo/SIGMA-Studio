import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../desktop/scripts/tex-project-fonts.mjs", import.meta.url));

/**
 * The fonts of a TeX project and the list of their characters, as the desktop app has them, in one file which goes into each project as it
 * is (`tex-output.ts`). Packing them takes some seconds. It is done again when the way they are unpacked or one of their packages has changed.
 */
export async function packTexFonts(target) {
  const require = createRequire(script), JSZip = require("jszip"), { prepareTexProjectFonts, TEX_FONT_FAMILIES } = await import(script);
  const mark = createHash("sha256").update(await readFile(script));
  for (const family of TEX_FONT_FAMILIES) mark.update(await readFile(require.resolve(`@fontsource/${family}/package.json`)));
  const comment = mark.digest("hex");
  // The comment of a ZIP file stands at its end.
  if ((await readFile(target).catch(() => Buffer.alloc(0))).subarray(-comment.length).toString() === comment) return;
  const directory = await mkdtemp(join(tmpdir(), "sigma-tex-fonts-"));
  try {
    await prepareTexProjectFonts(directory);
    const zip = new JSZip();
    for (const name of await readdir(directory)) zip.file(name === "characters.json" ? name : `fonts/${name}`, await readFile(join(directory, name)));
    await writeFile(target, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", comment }));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

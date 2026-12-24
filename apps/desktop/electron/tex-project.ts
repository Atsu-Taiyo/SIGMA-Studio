import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import type { TexCharacters } from "@/lib/tex-project/math";
import { TEX_FONT_FILES, texCharacters, type TexFontRanges, type TexPaper, texProjectSources } from "@/lib/tex-project/source";
import type { renderTexOutputSession } from "./pdf-output-session";

const md5 = (value: string) => createHash("md5").update(value).digest("hex").toUpperCase();

const texCharactersCache = new Map<string, { key: string; value: TexCharacters }>();

/** The characters the fonts in `fontDirectory` have. The font build lists them. */
export async function readTexCharacters(fontDirectory: string): Promise<TexCharacters> {
  const filePath = path.join(fontDirectory, "characters.json");
  const info = await stat(filePath);
  const key = `${info.size}:${info.mtimeMs}`;
  const cached = texCharactersCache.get(filePath);
  if (cached && cached.key === key) return cached.value;
  const value = texCharacters(JSON.parse(await readFile(filePath, "utf8")) as TexFontRanges);
  texCharactersCache.set(filePath, { key, value });
  return value;
}

/** The editable TeX project of an output session, as a ZIP file (`texProjectSources` writes its text files). */
export async function createTexProject(
  output: Awaited<ReturnType<typeof renderTexOutputSession>>,
  size: TexPaper,
  preamble: string,
  { expandMacros = false, fontDirectory = path.join(__dirname, "tex-fonts"), includeFonts = true }: { expandMacros?: boolean; fontDirectory?: string; includeFonts?: boolean } = {},
): Promise<Buffer> {
  const zip = new JSZip();
  const sources = await texProjectSources(output.pages, size, preamble, { characters: await readTexCharacters(fontDirectory), md5, expandMacros });
  for (const [name, source] of sources) zip.file(name, source);
  zip.file("reference.pdf", output.reference);
  zip.file("artwork.pdf", output.artwork);
  if (includeFonts) {
    for (const name of TEX_FONT_FILES) zip.file("fonts/" + name, await readFile(path.join(fontDirectory, name)));
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 3 } });
}

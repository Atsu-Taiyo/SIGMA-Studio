import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Unpacks the TeX project's fonts and their character list into a new temporary directory, as the build does. */
export async function prepareTexProjectFonts(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sigma-tex-fonts-"));
  const script = pathToFileURL(path.join(__dirname, "../../scripts/tex-project-fonts.mjs")).href;
  const fonts = await import(script) as { prepareTexProjectFonts(target: string): Promise<void> };
  await fonts.prepareTexProjectFonts(directory);
  return directory;
}

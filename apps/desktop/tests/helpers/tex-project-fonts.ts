import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Unpacks the TeX project's fonts and their character list into a new temporary directory, as the build does. */
export async function prepareTexProjectFonts(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sigma-tex-fonts-"));
  const script = pathToFileURL(path.join(__dirname, "../../scripts/tex-project-fonts.mjs")).href;
  const fonts = await import(script) as { prepareTexProjectFonts(target: string, options?: { hardlink?: boolean }): Promise<void> };
  await fonts.prepareTexProjectFonts(directory, { hardlink: true });
  return directory;
}

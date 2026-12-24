import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** What the screens of the iPad are written with: its own files, and those of the note, which the desktop app has too. */
const REPO = join(import.meta.dirname, "../../../.."), SCREENS = ["apps/ipad", "apps/desktop/src/components/editor/notebook"], NOT_SCREENS = /^(node_modules|tests|Web|build|Notebook|NotebookUITests|SigmaNotebook\.xcodeproj)$/;
const files = (dir: string): string[] => readdirSync(join(REPO, dir), { withFileTypes: true }).flatMap(entry => {
  const path = `${dir}/${entry.name}`;
  return !entry.isDirectory() ? [path] : NOT_SCREENS.test(entry.name) ? [] : files(path);
});
export const read = (path: string) => ({ path, text: readFileSync(join(REPO, path), "utf8") });
const all = SCREENS.flatMap(files);

export const sources = all.filter(path => /\.tsx?$/.test(path) && !/\.(test|d)\.tsx?$/.test(path)).map(read);
export const having = (pattern: RegExp) => sources.filter(({ text }) => pattern.test(text)).map(({ path }) => path);
/** What can write a name that the CSS looks for: the parts of the desktop app are drawn on the iPad as well. */
export const everything = [...files("apps/ipad"), ...files("apps/desktop/src")].filter(path => /\.(tsx?|m?js|html)$/.test(path) && !/\.(test|d)\.tsx?$/.test(path)).map(read);
/** Each rule of their CSS, those inside of `@media` and the like among them, with what it sets. */
export const rules = [...all.filter(path => path.endsWith(".css")), "apps/desktop/src/app/styles/notebook.css", "apps/desktop/src/app/styles/notebook-pages.css"].map(read).flatMap(({ path, text }) =>
  Array.from(text.replace(/\/\*[^]*?\*\//g, "").matchAll(/([^{};]+)\{([^{}]*)\}/g), ([, selector, body]) =>
    ({ path, selector: selector.trim(), body, sets: body.split(";").map(line => line.split(":")[0].trim()).filter(Boolean) })));

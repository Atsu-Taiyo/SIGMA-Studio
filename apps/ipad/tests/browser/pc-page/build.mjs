import { build } from "esbuild";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createBuildOptions } from "../../../../../packages/editor/scripts/build-options.mjs";

// The editor of the material in a page of its own, to compare the note with. It is made for the tests alone, and never ships.
const outdir = resolve(process.argv[2]), options = createBuildOptions();
await build({ ...options, logLevel: "error", metafile: false, minify: false, entryPoints: { editor: resolve(import.meta.dirname, "editor.tsx") }, outdir, external: [], banner: {},
  inject: [resolve(import.meta.dirname, "../../../runtime.mjs")], target: ["safari18"], loader: { ...options.loader, ".module.css": "local-css" } });
await writeFile(resolve(outdir, "index.html"), `<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="stylesheet" href="editor.css"></head><body><div id="root"></div><script type="module" src="editor.js"></script></body></html>`);

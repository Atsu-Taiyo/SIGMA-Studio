import { build, transform } from "esbuild";
import { resolve } from "node:path";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createBuildOptions } from "../../packages/editor/scripts/build-options.mjs";
import { copyImportMetaUrlAssets, assertImportMetaUrlAssetsExist } from "../../packages/editor/scripts/import-meta-url-assets.mjs";
import { prepareTexProjectFonts } from "../desktop/scripts/tex-project-fonts.mjs";

const outdir = resolve(import.meta.dirname, "Web");
const options = createBuildOptions();
await mkdir(outdir, { recursive: true });
await copyFile(resolve(import.meta.dirname, "../desktop/src/lib/goodnotes/OBLYX-LICENSE.txt"),
  resolve(outdir, "OBLYX-LICENSE.txt"));
// The fonts of a TeX project, and the list of their characters, as the desktop app has them.
await prepareTexProjectFonts(resolve(outdir, "tex-fonts"));
const { metafile } = await build({
  ...options,
  entryPoints: { notebook: resolve(import.meta.dirname, "notebook.tsx") },
  outdir,
  external: [],
  banner: {},
  // EditorShell has a few synchronous require("react") calls.
  inject: [resolve(import.meta.dirname, "runtime.mjs")],
  target: ["safari18"],
  loader: { ...options.loader, ".module.css": "local-css" },
});
await copyImportMetaUrlAssets({ metafile, outdir });
await assertImportMetaUrlAssetsExist(outdir);
// A file: recovery navigation cannot rely on module fetches. Keep the ESM
// output for asset discovery above, then ship one self-contained classic script.
// The document and notebook.js live side by side, including their WASM assets.
const script = resolve(outdir, "notebook.js");
const standalone = await transform(await readFile(script, "utf8"), {
  format: "iife", target: "safari18", minify: true,
  define: { "import.meta.url": "document.baseURI" },
});
await writeFile(script, standalone.code);
await writeFile(resolve(outdir, "index.html"), `<!doctype html>
<html lang="ja"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' sigma-app:; style-src 'self' sigma-app: 'unsafe-inline'; font-src 'self' sigma-app: sigma-app-font: data:; img-src 'self' sigma-app: sigma-collaboration-profile: data: blob:; worker-src 'self' sigma-app: blob:; connect-src 'self' sigma-app: blob: data:">
<title>sigma note</title><link rel="stylesheet" href="notebook.css">
</head><body><div id="root"></div><script defer src="notebook.js"></script></body></html>`);
// The QA scripts (tests/*exercise.mjs, reflow.mjs) and their status badge are copied only into a QA copy of the app.
// Nothing of them may be in the bundle that is shipped.
for (const name of await readdir(outdir, { recursive: true })) {
  if (/(^|\/)(exercise|reflow|step)\.js$/.test(name)) throw new Error(`QA script in the bundle: ${name}`);
  if (/\.(js|html)$/.test(name) && /data-exercise|SIGMA_STEP/.test(await readFile(resolve(outdir, name), "utf8"))) throw new Error(`QA code in the bundle: ${name}`);
}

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
// The app reads the words of the notes with it by itself, without a page (`NoteTexts.swift`).
await build({
  ...options,
  entryPoints: { "note-text": resolve(import.meta.dirname, "note-text.ts") },
  outdir, format: "iife", external: [], banner: {}, target: ["safari18"],
});
// The splash is drawn into the page, so that it moves while notebook.js is still on its way. React's browser build for
// this (`react-dom/server`) opens a MessageChannel, with which Node never ends.
const { outputFiles: [splash] } = await build({
  ...options,
  entryPoints: undefined,
  stdin: { loader: "tsx", resolveDir: import.meta.dirname, contents: `
    import { renderToString } from "react-dom/server.edge";
    import { StartupSplash } from "@/components/StartupSplash";
    import { PenReveal } from "./PenReveal";
    export const draw = turnA => renderToString(<StartupSplash><PenReveal turnA={turnA}/></StartupSplash>);` },
  write: false, external: [], banner: {}, logLevel: "warning",
});
const { draw } = await import("data:text/javascript;base64," + Buffer.from(splash.contents).toString("base64"));
await copyFile(resolve(import.meta.dirname, "start.js"), resolve(outdir, "start.js"));
// notebook.js is fetched at once, and `start.js` begins it.
const start = (turnA) => ['<link rel="preload" as="script" href="notebook.js">',
  `<div id="root"></div><div id="splash">${draw(turnA)}</div><script src="start.js"></script>`];
// The app starts with the first one (∀, then the logo), and loads the second one if it has to load the page again (the logo
// alone). The library makes its covers with the third one.
for (const [name, [head, body]] of Object.entries({
  "index.html": start(true),
  "again.html": start(false),
  "cover.html": ['<script defer src="notebook.js"></script>', '<div id="root"></div>'],
})) await writeFile(resolve(outdir, name), `<!doctype html>
<html lang="ja"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' sigma-app:; style-src 'self' sigma-app: 'unsafe-inline'; font-src 'self' sigma-app: sigma-app-font: data:; img-src 'self' sigma-app: sigma-collaboration-profile: data: blob:; worker-src 'self' sigma-app: blob:; connect-src 'self' sigma-app: blob: data:">
<title>sigma note</title><link rel="stylesheet" href="notebook.css">${head}
</head><body>${body}</body></html>`);
// The QA scripts (tests/*exercise.mjs, reflow.mjs) and their status badge are copied only into a QA copy of the app.
// Nothing of them may be in the bundle that is shipped.
for (const name of await readdir(outdir, { recursive: true })) {
  if (/(^|\/)(exercise|reflow|step)\.js$/.test(name)) throw new Error(`QA script in the bundle: ${name}`);
  if (/\.(js|html)$/.test(name) && /data-exercise|SIGMA_STEP/.test(await readFile(resolve(outdir, name), "utf8"))) throw new Error(`QA code in the bundle: ${name}`);
}

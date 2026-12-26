import { copyFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import postcss from "postcss";

import { createBuildOptions, mathLiveFiles, runtimeAliases } from "./build-options.mjs";

if (import.meta.main) {
  await build(createBuildOptions());
  for (const [name, source] of Object.entries(mathLiveFiles)) {
    await copyFile(source, new URL(`../dist/${name}`, import.meta.url));
  }
  for (const file of await buildViewerStyles()) {
    await mkdir(dirname(file.path), { recursive: true });
    await writeFile(file.path, file.contents);
  }
}

export async function buildViewerStyles() {
  const stylesOutputPath = fileURLToPath(new URL("../dist/styles.css", import.meta.url));
  const { outputFiles } = await build({
    write: false,
    entryPoints: { styles: fileURLToPath(new URL("../src/styles.css", import.meta.url)) },
    outdir: fileURLToPath(new URL("../dist", import.meta.url)),
    alias: runtimeAliases,
    assetNames: "assets/[name]-[hash]",
    bundle: true,
    entryNames: "[name]",
    logLevel: "info",
    minify: true,
    loader: {
      ".eot": "file",
      ".ttf": "file",
      ".woff": "file",
      ".woff2": "file",
    },
  });

  const css = outputFiles.find(file => file.path === stylesOutputPath);
  const bundledCss = css.text;
  const scopedCss = await postcss([{
    postcssPlugin: "sigma-viewer-css-scope",
    Rule(rule) {
      if (isInsideKeyframes(rule)) {
        return;
      }
      rule.selectors = rule.selectors.map(scopeSelector);
    },
  }]).process(bundledCss, { from: stylesOutputPath, map: false });

  const unscopedSelectors = [];
  scopedCss.root.walkRules((rule) => {
    if (isInsideKeyframes(rule)) {
      return;
    }
    for (const selector of rule.selectors) {
      if (!isViewerScopedSelector(selector)) {
        unscopedSelectors.push(selector);
      }
    }
  });
  if (unscopedSelectors.length > 0) {
    throw new Error(`Viewer CSS contains unscoped selectors: ${unscopedSelectors.join(", ")}`);
  }
  css.contents = Buffer.from(scopedCss.css);
  return outputFiles;
}

function scopeSelector(selector) {
  const trimmed = selector.trim();
  if (isViewerScopedSelector(trimmed)) {
    return trimmed;
  }

  if (/^(?:html|body|:root)(?=$|[\s>+~.#:[\]])/i.test(trimmed)) {
    return trimmed
      .replace(/^(?:html|body|:root)/i, ".sigma-viewer")
      .replace(/^(\.sigma-viewer)\s+(?:html|body|:root)(?=$|[\s>+~.#:[\]])/i, "$1");
  }

  return `.sigma-viewer ${trimmed}`;
}

function isViewerScopedSelector(selector) {
  return /^\.sigma-viewer(?=$|[\s>+~.#:[\]])/.test(selector.trim());
}

function isInsideKeyframes(rule) {
  let parent = rule.parent;
  while (parent) {
    if (parent.type === "atrule" && /keyframes$/i.test(parent.name)) {
      return true;
    }
    parent = parent.parent;
  }
  return false;
}

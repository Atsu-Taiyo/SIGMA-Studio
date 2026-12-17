import { copyFile, mkdir, readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";

// esbuild bundles `new URL("./asset", import.meta.url)` verbatim and does not emit the asset
// (evanw/esbuild#795). Dependencies such as pptx-svg load their `.wasm` this way, so the file
// must sit next to the bundle that now contains the reference, or consumers' bundlers (webpack,
// Next.js) fail with "Module not found" and browsers fetch a 404.
const importMetaUrlPattern = /new\s+URL\(\s*(["'`])(\.{1,2}\/[^"'`]+?)\1\s*,\s*import\.meta\.url\s*\)/gu;
const javascriptExtensions = new Set([".js", ".mjs", ".cjs"]);

/** Relative specifiers passed to `new URL(..., import.meta.url)` in the given code. */
export function findImportMetaUrlAssets(code) {
  return [...new Set([...code.matchAll(importMetaUrlPattern)].map((match) => match[2]))];
}

async function javascriptFilesUnder(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && javascriptExtensions.has(extname(entry.name)))
    .map((entry) => join(entry.parentPath, entry.name));
}

/**
 * Copies every file that the bundled output loads through `new URL(..., import.meta.url)` from the
 * input module that referenced it, so the published package contains every file it loads.
 */
export async function copyImportMetaUrlAssets({ metafile, outdir, workingDirectory = process.cwd() }) {
  const sourcesBySpecifier = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    const inputPath = isAbsolute(input) ? input : resolve(workingDirectory, input);
    if (!javascriptExtensions.has(extname(inputPath)) || !existsSync(inputPath)) continue;
    for (const specifier of findImportMetaUrlAssets(await readFile(inputPath, "utf8"))) {
      const sources = sourcesBySpecifier.get(specifier) ?? new Set();
      sources.add(resolve(dirname(inputPath), specifier));
      sourcesBySpecifier.set(specifier, sources);
    }
  }

  const copied = [];
  for (const outputFile of await javascriptFilesUnder(outdir)) {
    for (const specifier of findImportMetaUrlAssets(await readFile(outputFile, "utf8"))) {
      const destination = resolve(dirname(outputFile), specifier);
      if (relative(outdir, destination).startsWith("..")) {
        throw new Error(`${specifier} in ${outputFile} resolves outside the package output.`);
      }
      const sources = [...(sourcesBySpecifier.get(specifier) ?? [])].filter((source) => existsSync(source));
      if (sources.length !== 1) {
        throw new Error(
          `Cannot pick the source of ${specifier} loaded by ${outputFile}: ${sources.length ? sources.join(", ") : "no bundled input provides it"}.`,
        );
      }
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(sources[0], destination);
      copied.push(relative(outdir, destination));
    }
  }
  return copied;
}

/** Fails when an output file loads a sibling asset that is not in the output directory. */
export async function assertImportMetaUrlAssetsExist(outdir) {
  const missing = [];
  for (const outputFile of await javascriptFilesUnder(outdir)) {
    for (const specifier of findImportMetaUrlAssets(await readFile(outputFile, "utf8"))) {
      if (!existsSync(resolve(dirname(outputFile), specifier))) {
        missing.push(`${relative(outdir, outputFile)} -> ${specifier}`);
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(`公開Editorのbundleが読み込むファイルがdistにありません:\n${missing.join("\n")}`);
  }
}

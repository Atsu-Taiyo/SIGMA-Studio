import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

/**
 * Files of the desktop renderer's static build (`out/`) that printing a material can need: the
 * `/print` route and everything under `_next/static/`. Every `@font-face` lists WOFF2 first, which
 * Chromium always takes, so the WOFF and TTF fallbacks stay out.
 */
export function isPrintAsset(relativePath) {
  const file = relativePath.split(path.sep).join("/");
  if (file === "print.html" || file === "pdf-blank.html") return true;
  return file.startsWith("_next/static/") && !/\.(?:woff|ttf|map)$/i.test(file);
}

export function collectPrintAssets(root) {
  if (!existsSync(path.join(root, "print.html"))) return null;
  const files = [];
  const walk = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const file = path.join(directory, name);
      const relative = path.relative(root, file);
      if (statSync(file).isDirectory()) walk(file);
      else if (isPrintAsset(relative)) files.push({ path: relative.split(path.sep).join("/"), bytes: readFileSync(file) });
    }
  };
  walk(root);
  return files;
}

/** `[u32 header length][header JSON: [path, size][]][bytes...]`, Brotli. Read by `cli/print-assets.ts`. */
export function packPrintAssets(files) {
  const header = Buffer.from(JSON.stringify(files.map((file) => [file.path, file.bytes.length])));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  return brotliCompressSync(Buffer.concat([length, header, ...files.map((file) => file.bytes)]), {
    params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_LGWIN]: 24 },
  });
}

/**
 * The archive rides at the end of `sigma.cjs` in a comment, so commands other than `pdf` never
 * parse it (a string literal cost every command about 0.1 s). Base64 has no `*`, so the comment
 * cannot end early. `cli/print-assets.ts` finds it from the length and digest given at build time.
 */
export const PRINT_ARCHIVE_PREFIX = "\n/*SIGMA_PRINT_ARCHIVE:";
export const PRINT_ARCHIVE_SUFFIX = "*/\n";

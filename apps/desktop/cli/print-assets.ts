import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { AgentCliError } from "./agent-client";

/**
 * The desktop renderer's own static build (`next build` with `NEXT_PUBLIC_TARGET=desktop`): the
 * `/print` route, its scripts and stylesheets, and the fonts the app bundles. The PDF is drawn by
 * exactly this code, so the CLI carries it instead of a renderer of its own.
 *
 * `scripts/build-sigma-cli.mjs` packs it into `sigma.cjs` (`scripts/sigma-print-assets.mjs`). A
 * build without it, or the CLI run from source in tests, reads `apps/desktop/out` (or
 * `SIGMA_CLI_PRINT_DIR`) directly.
 */
declare const __SIGMA_CLI_PRINT_ARCHIVE__: { length: number; sha256: string; prefix: string; suffix: string } | null | undefined;

export interface PrintAsset {
  type: string;
  bytes: Buffer;
}

export type PrintAssets = Map<string, PrintAsset>;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
};

export function printAssetType(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

let cached: { key: string; assets: PrintAssets } | undefined;

export function loadPrintAssets(): PrintAssets {
  const embedded = typeof __SIGMA_CLI_PRINT_ARCHIVE__ === "object" ? __SIGMA_CLI_PRINT_ARCHIVE__ : null;
  const root = process.env.SIGMA_CLI_PRINT_DIR || path.resolve(__dirname, "..", "out");
  const key = embedded ? `__embedded__:${embedded.sha256}` : `dir:${path.resolve(root)}`;
  if (cached?.key === key) return cached.assets;
  const assets = embedded
    ? unpackPrintAssets(readEmbeddedArchive(__filename, embedded))
    : readPrintDirectory(root);
  cached = { key, assets };
  return assets;
}

/** The comment `scripts/build-sigma-cli.mjs` appends to this file. */
export function readEmbeddedArchive(file: string, archive: { length: number; sha256: string; prefix: string; suffix: string }): Buffer {
  const data = readFileSync(file);
  const end = data.length - archive.suffix.length;
  const start = end - archive.length;
  const encoded = start >= archive.prefix.length && data.toString("latin1", start - archive.prefix.length, start) === archive.prefix
    && data.toString("latin1", end) === archive.suffix ? data.subarray(start, end) : undefined;
  if (!encoded || createHash("sha256").update(encoded).digest("hex") !== archive.sha256) {
    throw new AgentCliError("PDF_ASSETS_MISSING", "sigma.cjs の PDF 用の表示部品が壊れています。配布元の sigma.cjs を置き直してください。");
  }
  return Buffer.from(encoded.toString("latin1"), "base64");
}

function readPrintDirectory(root: string): PrintAssets {
  if (!existsSync(path.join(root, "print.html"))) {
    throw new AgentCliError("PDF_ASSETS_MISSING", "この sigma.cjs には PDF を描く表示部品が含まれていません。");
  }
  const assets: PrintAssets = new Map();
  const walk = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const file = path.join(directory, name);
      const relative = path.relative(root, file);
      if (statSync(file).isDirectory()) walk(file);
      else assets.set(relative.split(path.sep).join("/"), { type: printAssetType(file), bytes: readFileSync(file) });
    }
  };
  walk(root);
  return assets;
}

/** Reads the archive `scripts/sigma-print-assets.mjs` packs. */
export function unpackPrintAssets(archive: Buffer): PrintAssets {
  const data = brotliDecompressSync(archive);
  const headerLength = data.readUInt32BE(0);
  const entries = JSON.parse(data.subarray(4, 4 + headerLength).toString("utf8")) as Array<[string, number]>;
  const assets: PrintAssets = new Map();
  let offset = 4 + headerLength;
  for (const [file, size] of entries) {
    assets.set(file, { type: printAssetType(file), bytes: data.subarray(offset, offset + size) });
    offset += size;
  }
  return assets;
}

// MathLive 0.111.4 reads the optional argument of \rule (`[raise:value]`) in a loop that ends only at `]`.
// A token no value starts with (`\rule[\answer]{1em}{1em}`, `\rule[{`) is left unread, and the loop never
// ends: the editor that draws such a formula stops responding. The patch skips that token.
// Remove it once MathLive's `scanOptionalArgument` moves past a token `scanValue` leaves.
import { globSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "0.111.4";
const READABLE = {
  source: 'else if (argType === "value") result = this.scanValue();',
  patched: 'else if (argType === "value") { const sigmaStart = this.index; result = this.scanValue(); if (result === null && this.index === sigmaStart) this.get(); }',
};
const MINIFIED = {
  source: 'else if(e==="value")r=this.scanValue();else',
  patched: 'else if(e==="value"){let sigmaStart=this.index;r=this.scanValue(),r===null&&this.index===sigmaStart&&this.get()}else',
};
export const MATHLIVE_BUNDLES = {
  "mathlive.mjs": READABLE, "mathlive.js": READABLE,
  "mathlive.min.mjs": MINIFIED, "mathlive.min.js": MINIFIED, "mathlive-ssr.min.mjs": MINIFIED,
};

export function patchSource(source, { source: original, patched }) {
  if (source.split(patched).length === 2 && !source.includes(original)) return source;
  if (source.split(original).length !== 2) {
    throw new Error("Unexpected MathLive source; review the \\rule patch before updating MathLive");
  }
  return source.replace(original, patched);
}

export function patchInstalledPackages(root) {
  const locations = globSync([
    "node_modules/mathlive/package.json",
    "node_modules/.pnpm/*/node_modules/mathlive/package.json",
  ], { cwd: root });
  for (const location of locations) {
    const packagePath = path.join(root, location);
    if (JSON.parse(readFileSync(packagePath, "utf8")).version !== VERSION) {
      throw new Error("Review the MathLive \\rule patch (scripts/patch-mathlive.mjs) before changing its version");
    }
    for (const [bundle, replacement] of Object.entries(MATHLIVE_BUNDLES)) {
      const sourcePath = path.join(path.dirname(packagePath), bundle);
      const source = readFileSync(sourcePath, "utf8");
      const patched = patchSource(source, replacement);
      if (source === patched) continue;
      // Replace the inode instead of modifying the shared pnpm store hardlink.
      const temporary = `${sourcePath}.sigma-patch-${process.pid}`;
      writeFileSync(temporary, patched);
      renameSync(temporary, sourcePath);
    }
    console.log(`Patched MathLive's \\rule argument loop: ${location}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  patchInstalledPackages(fileURLToPath(new URL("../", import.meta.url)));
}

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(DESKTOP, "../..");
const CACHE_DIR = path.join(REPO_ROOT, "node_modules/.cache/sigma-eslint");

/**
 * Fingerprint ESLint config, custom rules, suppressions, and workspace metadata so
 * local `--cache` automatically invalidates whenever any lint rule or baseline changes.
 */
function configFingerprint() {
  const hash = createHash("sha256");
  const inputs = [
    "eslint.config.mjs",
    "../ipad/eslint.config.mjs",
    "document-values.json",
    "eslint-suppressions.json",
    "package.json",
    "tsconfig.json",
  ];
  const eslintDir = path.join(DESKTOP, "eslint");
  if (existsSync(eslintDir)) {
    for (const entry of readdirSync(eslintDir).sort()) {
      if (/\.(?:[cm]?js|json)$/u.test(entry) && !entry.includes(".test.")) {
        inputs.push(path.join("eslint", entry));
      }
    }
  }
  for (const rel of inputs.sort()) {
    const full = path.join(DESKTOP, rel);
    if (!existsSync(full)) continue;
    hash.update(rel);
    hash.update("\0");
    hash.update(readFileSync(full));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

function pruneOldCaches(keepName) {
  if (!existsSync(CACHE_DIR)) return;
  for (const entry of readdirSync(CACHE_DIR)) {
    if (entry.startsWith(".eslintcache-") && entry !== keepName) {
      try {
        rmSync(path.join(CACHE_DIR, entry), { force: true });
      } catch {
        // Ignore concurrent cleanup races from another process.
      }
    }
  }
}

const eslintBin = path.join(
  REPO_ROOT,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "eslint.cmd" : "eslint",
);
const extraArgs = process.argv.slice(2);
// iPad の画面 (apps/ipad) も同じデザインの決まりで検査する。ESLint は、ファイルにいちばん近い eslint.config.mjs を読む。
const args = [".", "../ipad", "--max-warnings=0", ...extraArgs];
const disableCache =
  (process.env.CI && process.env.CI !== "0" && process.env.CI !== "false") ||
  process.env.SIGMA_ESLINT_NO_CACHE === "1" ||
  extraArgs.some((arg) => arg === "--cache" || arg === "--no-cache" || arg.startsWith("--cache-location"));

if (!disableCache) {
  mkdirSync(CACHE_DIR, { recursive: true });
  const cacheName = `.eslintcache-${configFingerprint()}`;
  pruneOldCaches(cacheName);
  args.push("--cache", "--cache-strategy", "content", "--cache-location", path.join(CACHE_DIR, cacheName));
}

const result = spawnSync(eslintBin, args, {
  cwd: DESKTOP,
  stdio: "inherit",
  shell: process.platform === "win32",
});

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);

// Desktop unit tests that open files of this repository themselves (sources, styles, dictionaries, documents) or run its
// scripts, instead of importing what they check. `vitest --changed` follows imports, so it cannot tell when one of them is
// affected; run-affected-unit-tests.mjs runs all of them, whatever changed. They are recognised by their text, because a
// list kept by hand leaves out the next one.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const isDesktopUnitTest = (file) => /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file) && !/^tests\/(?:e2e|electron|cli)\//u.test(file);

/** Modules that can open a file or start a program. */
const OPENS_FILES = /["'](?:(?:node:)?(?:fs|fs\/promises|child_process|module)|esbuild|vite|typescript-compiler-api)["']/u;
const NAMES_A_PLACE = /\bprocess\.cwd\(\)|\bimport\.meta\.(?:url|dirname|filename|resolve)\b|\b__(?:dirname|filename)\b/u;
const MAKES_A_TEMPORARY_FOLDER = /\btmpdir\(\)|\bmkdtemp(?:Sync)?\(/u;
/** What tests share, and the repository's own scripts. Not the app's code: the files it opens are the user's. */
const TOOL = /^(?:tests|scripts|eslint)\//u;
const IMPORTS = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)["'](\.[^"']+)["']/gu;

/** Tests for which the app itself opens a file of the repository: the official skills, and the skill of the CLI. */
export const APP_OPENS_THE_FILE = [
  "cli/create-shared.test.ts",
  "cli/local.test.ts",
  "cli/storage.test.ts",
  "electron/ai-desktop-runtime-i18n.test.ts",
  "electron/ai-resource-store.test.ts",
];

/** Leaves out only a file that opens nothing, or that clearly keeps to a temporary folder. */
const opensRepositoryFiles = (text) => OPENS_FILES.test(text) && (NAMES_A_PLACE.test(text) || !MAKES_A_TEMPORARY_FOLDER.test(text));

/** The tests among `files` (paths from the app's folder), given how to read one. */
export function selectRepositoryReadingTests(files, read) {
  const known = new Set(files);
  const cache = new Map();
  const opens = (file) => {
    if (!cache.has(file)) {
      cache.set(file, false); // Two tools may import each other.
      const text = read(file);
      cache.set(file, opensRepositoryFiles(text) || [...text.matchAll(IMPORTS)].some(([, target]) => {
        const base = path.posix.join(path.posix.dirname(file), target);
        const tool = ["", ".ts", ".tsx", ".mjs", "/index.ts"].map((ending) => base + ending).find((candidate) => known.has(candidate));
        return tool !== undefined && TOOL.test(tool) && opens(tool);
      }));
    }
    return cache.get(file);
  };
  return files.filter((file) => isDesktopUnitTest(file) && (APP_OPENS_THE_FILE.includes(file) || opens(file))).sort();
}

export function findRepositoryReadingTests(desktopDir) {
  const listed = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: desktopDir, encoding: "utf8", maxBuffer: 1e8 });
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
  const files = listed.stdout.split("\n").filter((file) => /\.[cm]?[jt]sx?$/u.test(file) && existsSync(path.join(desktopDir, file)));
  return selectRepositoryReadingTests(files, (file) => readFileSync(path.join(desktopDir, file), "utf8"));
}

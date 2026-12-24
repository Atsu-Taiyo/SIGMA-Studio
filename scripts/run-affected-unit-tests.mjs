#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findRepositoryReadingTests, isDesktopUnitTest } from "./repository-reading-tests.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DESKTOP_ROOT = path.join(REPO_ROOT, "apps/desktop");

const FULL_FALLBACK_EXACT = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".pnpmfile.cjs",
  ".github/workflows/checks.yml",
  "scripts/repository-reading-tests.mjs",
  "scripts/run-affected-unit-tests.mjs",
  "scripts/test-concurrency.mjs",
  "scripts/test-concurrency.d.mts",
  "apps/desktop/package.json",
]);

const FULL_FALLBACK_PATTERNS = [
  /^patches\//u,
  /^scripts\/patch-/u,
  /^apps\/desktop\/vitest\.config\./u,
  /^apps\/desktop\/vitest\.setup\./u,
  /^apps\/desktop\/tsconfig.*\.json$/u,
  /^apps\/desktop\/next\.config\./u,
  /^apps\/desktop\/tests\/helpers\//u,
];

const isDesktopUnitTestFile = (file) => file.startsWith("apps/desktop/") && isDesktopUnitTest(file.slice("apps/desktop/".length));

/** The page styles are copied into the viewer package, where one test compares the two. */
const isPageStyle = (file) => file.endsWith(".css") && (file.startsWith("apps/desktop/src/") || file.startsWith("packages/viewer/src/"));

const isDesktopNonCodePath = (file) =>
  file.startsWith("apps/desktop/docs/") ||
  file.startsWith("apps/desktop/tests/e2e/") ||
  file.startsWith("apps/desktop/tests/electron/") ||
  file.startsWith("apps/desktop/tests/cli/") ||
  (file.startsWith("apps/desktop/") && file.endsWith(".md"));

function findFullFallbackTrigger(files) {
  for (const file of files) {
    if (FULL_FALLBACK_EXACT.has(file)) return file;
    if (FULL_FALLBACK_PATTERNS.some((pattern) => pattern.test(file))) return file;
  }
  return null;
}

/**
 * What to run for these changed files. `selected` runs the tests that open repository files (always), the changed tests, and,
 * when the app's code changed (`followImports`), the tests that reach a changed file through their imports.
 */
export function planAffectedUnitTests(changedFiles, { forceAll = false, desktopDir = DESKTOP_ROOT } = {}) {
  const without = (mode, reason) => ({ mode, reason, followImports: false, tests: [], viewerTests: [] });
  if (forceAll) return without("full", "full mode requested");
  if (changedFiles == null) return without("full", "changed files could not be determined; falling back to full suite");

  const files = [...new Set(changedFiles.map((file) => String(file).trim().replaceAll("\\", "/")).filter(Boolean))];
  if (files.length === 0) return without("skip", "no changed files detected");

  const trigger = findFullFallbackTrigger(files);
  if (trigger) return without("full", `shared config/dependency/helper changed (${trigger})`);

  const code = files.filter((file) => (file.startsWith("packages/") && !file.endsWith(".md")) || (file.startsWith("apps/desktop/") && !isDesktopNonCodePath(file)));
  const changedTests = code
    .filter(isDesktopUnitTestFile)
    .map((file) => file.slice("apps/desktop/".length))
    .filter((file) => existsSync(path.join(desktopDir, file)));
  const followImports = code.some((file) => !isDesktopUnitTestFile(file));
  return {
    mode: "selected",
    reason: followImports ? "tests that open repository files, and tests that import what changed" : "tests that open repository files, and changed tests",
    followImports,
    tests: [...new Set([...findRepositoryReadingTests(desktopDir), ...changedTests])].sort(),
    viewerTests: files.some(isPageStyle) ? ["src/styles-sync.test.ts"] : [],
  };
}

function runGit(args, { allowFailure = false } = {}) {
  const result = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
  if (result.error) {
    if (allowFailure) return null;
    throw result.error;
  }
  if (result.status !== 0) {
    if (allowFailure) return null;
    throw new Error(`git ${args.join(" ")} failed (${result.status}): ${(result.stderr || "").trim()}`);
  }
  return result.stdout;
}

function resolveDefaultBaseRef() {
  for (const candidate of ["origin/main", "main", "HEAD"]) {
    if (runGit(["rev-parse", "--verify", "--quiet", candidate], { allowFailure: true }) !== null) {
      return candidate;
    }
  }
  return null;
}

function collectChangedFilesFromGit(baseRef) {
  const targetBase = baseRef || resolveDefaultBaseRef();
  if (!targetBase) return { files: null, vitestSince: null };

  let mergeBase = runGit(["merge-base", targetBase, "HEAD"], { allowFailure: true })?.trim() || "";
  if (!mergeBase && targetBase === "HEAD") {
    mergeBase = "HEAD";
  }
  if (!mergeBase) {
    return { files: null, vitestSince: null };
  }

  const committed = runGit(["diff", "--name-only", `${mergeBase}...HEAD`], { allowFailure: true });
  const unstaged = runGit(["diff", "--name-only"], { allowFailure: true });
  const staged = runGit(["diff", "--name-only", "--cached"], { allowFailure: true });
  const untracked = runGit(["ls-files", "--others", "--exclude-standard"], { allowFailure: true });
  if (committed === null || unstaged === null || staged === null || untracked === null) {
    return { files: null, vitestSince: null };
  }

  const files = [committed, unstaged, staged, untracked]
    .flatMap((chunk) => chunk.split(/\r?\n/u))
    .map((line) => line.trim())
    .filter(Boolean);

  return { files: [...new Set(files)], vitestSince: mergeBase };
}

function runCommand(command, args) {
  const display = [command, ...args].join(" ");
  console.log(`> ${display}`);
  const result = spawnSync(command, args, {
    cwd: REPO_ROOT,
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

/** The tests that import a file changed since then, however many modules lie between. */
function listTestsByImports(since) {
  const folder = mkdtempSync(path.join(tmpdir(), "affected-unit-tests-"));
  const output = path.join(folder, "files.json");
  runCommand("pnpm", ["--filter", "@sigma-studio/desktop", "exec", "vitest", "list", "--changed", since, "--filesOnly", `--json=${output}`]);
  const files = JSON.parse(readFileSync(output, "utf8")).map(({ file }) => path.relative(DESKTOP_ROOT, file).split(path.sep).join("/"));
  rmSync(folder, { recursive: true });
  return files;
}

function main() {
  const argv = process.argv.slice(2);
  let baseRef = "";
  let filesPath = "";
  let forceAll = false;
  let dryRun = false;
  const passthrough = [];

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--") {
      passthrough.push(...argv.slice(index + 1));
      break;
    }
    if (arg === "--base") baseRef = argv[++index] ?? "";
    else if (arg === "--files") filesPath = argv[++index] ?? "";
    else if (arg === "--all" || arg === "--full") forceAll = true;
    else if (arg === "--dry-run") dryRun = true;
    else passthrough.push(arg);
  }

  let changedFiles = null;
  let vitestSince = null;

  if (!forceAll) {
    if (filesPath) {
      changedFiles = readFileSync(filesPath, "utf8")
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean);
      const targetBase = baseRef || resolveDefaultBaseRef();
      vitestSince = targetBase
        ? runGit(["merge-base", targetBase, "HEAD"], { allowFailure: true })?.trim() || null
        : null;
    } else {
      const collected = collectChangedFilesFromGit(baseRef);
      changedFiles = collected.files;
      vitestSince = collected.vitestSince;
    }
  }

  let plan = planAffectedUnitTests(changedFiles, { forceAll });
  if (plan.followImports && !vitestSince) {
    plan = { ...plan, mode: "full", reason: "merge-base unavailable for vitest --changed; falling back to full suite" };
  }

  if (dryRun) {
    console.log(JSON.stringify({ ...plan, vitestSince, passthrough }, null, 2));
    return;
  }

  const opened = plan.tests.length;
  if (plan.mode === "selected" && plan.followImports) plan.tests = [...new Set([...plan.tests, ...listTestsByImports(vitestSince)])].sort();
  const counts = plan.mode === "selected" ? `, ${plan.tests.length} test files (${plan.tests.length - opened} of them only through imports)` : "";
  console.log(`[affected-unit-tests] ${plan.mode}: ${plan.reason}${counts}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Desktop unit tests scope\n\n- Mode: \`${plan.mode}\` (${plan.reason})${counts}\n\n`);
  }

  if (plan.mode === "skip") return;
  if (plan.mode === "full") {
    runCommand("pnpm", ["--filter", "@sigma-studio/desktop", "run", "test", ...passthrough]);
    return;
  }
  runCommand("pnpm", ["--filter", "@sigma-studio/desktop", "exec", "vitest", "run", ...passthrough, ...plan.tests]);
  if (plan.viewerTests.length > 0) {
    runCommand("pnpm", ["--filter", "@sigma-studio/viewer", "exec", "vitest", "run", ...plan.viewerTests]);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

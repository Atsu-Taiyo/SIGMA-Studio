#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SHARED_CI_FILES = new Set([
  ".github/workflows/checks.yml",
  "scripts/ci-scope.mjs",
]);

const ROOT_MANIFEST_FILES = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".pnpmfile.cjs",
]);

const IPAD_BASE_BRANCH = "Atsu-Taiyo/ipad";

const isMarkdown = (file) => file.endsWith(".md");
const isUnitTest = (file) => /\.(?:test|spec)\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(file);

/**
 * Classify changed repository paths into CI job scopes.
 * Empty / unavailable file lists fail safe by enabling every scope.
 * PRs targeting Atsu-Taiyo/ipad (without full-ci) keep ci-scope, fast-checks,
 * and desktop unit tests running while skipping heavy desktop/platform jobs.
 */
export function computeCiScope(changedFiles, { forceAll = false, baseRef = "", full = false } = {}) {
  const files = [...new Set((changedFiles ?? []).map((file) => String(file).trim()).filter(Boolean))];
  if (!forceAll && !full && baseRef === IPAD_BASE_BRANCH) {
    return {
      desktop_platform: false,
      selection_proof: false,
      shared_sync: false,
      public_packages: false,
      desktop_e2e: false,
      sigma_ai_package: false,
      changed_electron_specs: extractChangedElectronSpecs(files),
    };
  }

  if (forceAll || files.length === 0) {
    return {
      desktop_platform: true,
      selection_proof: true,
      shared_sync: true,
      public_packages: true,
      desktop_e2e: true,
      sigma_ai_package: true,
      changed_electron_specs: extractChangedElectronSpecs(files),
    };
  }

  let selectionProof = false;
  let sharedSync = false;
  let publicPackages = false;
  let desktopE2e = false;
  let sigmaAiPackage = false;

  for (const file of files) {
    if (SHARED_CI_FILES.has(file)) {
      selectionProof = true;
      sharedSync = true;
      publicPackages = true;
      desktopE2e = true;
      sigmaAiPackage = true;
      continue;
    }

    if (file === "scripts/ci-summarize-playwright.mjs") {
      desktopE2e = true;
      continue;
    }

    if (ROOT_MANIFEST_FILES.has(file) || file.startsWith("patches/") || file.startsWith("scripts/patch-")) {
      sharedSync = true;
      publicPackages = true;
      desktopE2e = true;
      sigmaAiPackage = true;
      continue;
    }

    // Lean 4 selection proof (`formal/` excluding `formal/shared-sync/`).
    if (file.startsWith("formal/") && !file.startsWith("formal/shared-sync/")) {
      selectionProof = true;
      continue;
    }

    // Lean 4 shared-sync model and collaboration protocol.
    if (
      file.startsWith("formal/shared-sync/") ||
      file.startsWith("apps/desktop/electron/collaboration/") ||
      file.startsWith("apps/desktop/src/features/collaboration/")
    ) {
      sharedSync = true;
    }

    // Shared library/type modules in desktop can affect collaboration traces too.
    if (
      (file.startsWith("apps/desktop/src/lib/") || file.startsWith("apps/desktop/src/types/")) &&
      !isUnitTest(file) &&
      !isMarkdown(file)
    ) {
      sharedSync = true;
    }

    if (file === "apps/desktop/package.json") {
      sharedSync = true;
      publicPackages = true;
      desktopE2e = true;
      sigmaAiPackage = true;
      continue;
    }

    // Public packages (@sigma-studio/viewer & @sigma-studio/editor) alias apps/desktop/src.
    if (
      file.startsWith("packages/") ||
      file.startsWith("examples/") ||
      file.startsWith("tests/public-browser/") ||
      file.startsWith("tests/fixtures/") ||
      file === "scripts/check-editor-nextjs-consumer.mjs" ||
      file === "scripts/sync-public-package-versions.mjs" ||
      (file.startsWith("apps/desktop/src/") && !isUnitTest(file) && !isMarkdown(file))
    ) {
      publicPackages = true;
    }

    // Desktop runtime / E2E suites.
    if (file.startsWith("apps/desktop/")) {
      if (isMarkdown(file) || file.startsWith("apps/desktop/docs/")) {
        continue;
      }
      if (isUnitTest(file) && !file.startsWith("apps/desktop/tests/electron/") && !file.startsWith("apps/desktop/tests/e2e/") && !file.startsWith("apps/desktop/tests/cli/")) {
        continue;
      }
      desktopE2e = true;
      // Unrelated Electron spec-only edits don't require rebuilding the packaged DSH runtime.
      const isNonSigmaAiElectronSpec =
        file.startsWith("apps/desktop/tests/electron/") &&
        file.endsWith(".spec.ts") &&
        file !== "apps/desktop/tests/electron/sigma-ai.spec.ts";
      const isBrowserOnlySpec = file.startsWith("apps/desktop/tests/e2e/") && file.endsWith(".spec.ts");
      if (!isNonSigmaAiElectronSpec && !isBrowserOnlySpec) {
        sigmaAiPackage = true;
      }
      continue;
    }

    // Changes inside workspace packages can flow into the desktop app via workspace links.
    if (file.startsWith("packages/") && !isUnitTest(file) && !isMarkdown(file)) {
      desktopE2e = true;
      sigmaAiPackage = true;
    }
  }

  return {
    desktop_platform: true,
    selection_proof: selectionProof,
    shared_sync: sharedSync,
    public_packages: publicPackages,
    desktop_e2e: desktopE2e,
    sigma_ai_package: sigmaAiPackage,
    changed_electron_specs: extractChangedElectronSpecs(files),
  };
}

export function extractChangedElectronSpecs(files) {
  const specs = new Set();
  for (const file of files) {
    const match = /^apps\/desktop\/tests\/electron\/([A-Za-z0-9._-]+\.spec\.ts)$/.exec(file);
    if (match) specs.add(match[1]);
  }
  return [...specs].sort().join(" ");
}

function main() {
  const args = process.argv.slice(2);
  let filesPath = null;
  let forceAll = false;
  let baseRef = process.env.GITHUB_BASE_REF ?? "";
  let full = process.env.CI_SCOPE_FULL === "true";
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--files") filesPath = args[++index];
    else if (args[index] === "--all") forceAll = true;
    else if (args[index] === "--base-ref") baseRef = args[++index] ?? "";
    else if (args[index] === "--full") full = (args[++index] ?? "true") === "true";
  }

  const changedFiles = filesPath
    ? readFileSync(filesPath, "utf8").split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)
    : [];
  const scope = computeCiScope(changedFiles, { forceAll, baseRef, full });

  const lines = Object.entries(scope).map(([key, value]) => `${key}=${value}`);
  for (const line of lines) console.log(line);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const summary = [
      "### CI scope",
      "",
      "| scope | run |",
      "| --- | --- |",
      ...Object.entries(scope)
        .filter(([key]) => key !== "changed_electron_specs")
        .map(([key, value]) => `| \`${key}\` | ${value ? "run" : "skip"} |`),
      "",
      baseRef === IPAD_BASE_BRANCH && !full && !forceAll
        ? "Base branch is `Atsu-Taiyo/ipad` (without `full-ci`): running `fast-checks` and `desktop` unit tests while skipping heavy desktop/platform jobs."
        : scope.changed_electron_specs
          ? `Changed Electron specs (strict 1st-try pass): \`${scope.changed_electron_specs}\``
          : `Files inspected: ${forceAll ? "all (non-PR run)" : changedFiles.length}`,
      "",
    ].join("\n");
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

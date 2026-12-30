#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const IPAD_BASE_BRANCH = "Atsu-Taiyo/ipad";

const isMarkdown = (file) => file.endsWith(".md");

const DIRECT_PUBLIC_PACKAGE_PREFIXES = [
  "packages/viewer/",
  "packages/editor/",
  "tests/public-browser/",
  "examples/editor-react19/",
  "tests/fixtures/editor-react18/",
];

const DIRECT_PUBLIC_PACKAGE_FILES = new Set([
  "scripts/check-editor-nextjs-consumer.mjs",
  "scripts/sync-public-package-versions.mjs",
]);

const DIRECT_SIGMA_AI_PREFIXES = [
  "apps/desktop/dsh-runtime/",
  "packages/sigma-ai/",
];

const SHARED_SYNC_FILES = new Set([
  "apps/desktop/src/lib/sigma-doc-schema.ts",
  "apps/desktop/src/types/sigma-doc.ts",
  "apps/desktop/tests/helpers/server-contract.ts",
]);

/**
 * Classify changed repository paths into CI job scopes under the 3-layer test strategy:
 * - Full runs (`forceAll`, `full` = `full-ci` label / `integrate-*` / `release-*` / `push` / `workflow_call` / `workflow_dispatch`,
 *   or unavailable file lists): enable EVERY scope so all release gates execute and are required.
 * - Ordinary `Atsu-Taiyo/ipad` PRs (`!full`): run only `ci-scope`, `fast-checks`, `desktop` (affected unit tests), and `Required CI`.
 * - Ordinary `main` PRs (`!full`): keep fast required checks (`ci-scope`, `fast-checks` without desktop bundle upload,
 *   `desktop` affected unit tests, `dependency-security`, `Required CI`) plus path-scoped proofs (`selection-proof`, `shared-sync-model`)
 *   and direct public-package / SIGMA AI runtime contract jobs only when those packages themselves are modified.
 *   Heavy cross-platform / E2E suites are deferred to full pre-release runs.
 */
export function computeCiScope(changedFiles, { forceAll = false, baseRef = "", full = false } = {}) {
  const files = [...new Set((changedFiles ?? []).map((file) => String(file).trim()).filter(Boolean))];
  const changedElectronSpecs = extractChangedElectronSpecs(files);

  if (forceAll || full || files.length === 0) {
    return {
      dependency_security: true,
      desktop_platform: true,
      selection_proof: true,
      shared_sync: true,
      public_packages: true,
      desktop_e2e: true,
      sigma_ai_package: true,
      changed_electron_specs: changedElectronSpecs,
    };
  }

  if (baseRef === IPAD_BASE_BRANCH) {
    return {
      dependency_security: false,
      desktop_platform: false,
      selection_proof: false,
      shared_sync: false,
      public_packages: false,
      desktop_e2e: false,
      sigma_ai_package: false,
      changed_electron_specs: changedElectronSpecs,
    };
  }

  let selectionProof = false;
  let sharedSync = false;
  let publicPackages = false;
  let sigmaAiPackage = false;

  for (const file of files) {
    if (isMarkdown(file)) {
      continue;
    }

    // Lean 4 selection proof (`formal/` excluding `formal/shared-sync/`).
    if (file.startsWith("formal/") && !file.startsWith("formal/shared-sync/")) {
      selectionProof = true;
      continue;
    }

    // Lean 4 shared-sync model, collaboration protocol, the Yjs both rest on, and canonical document schema.
    if (
      file.startsWith("formal/shared-sync/") ||
      file.startsWith("patches/yjs@") ||
      file.startsWith("apps/desktop/tests/fixtures/server-contract/") ||
      file.startsWith("apps/desktop/electron/collaboration/") ||
      file.startsWith("apps/desktop/src/features/collaboration/") ||
      SHARED_SYNC_FILES.has(file)
    ) {
      sharedSync = true;
    }

    // Direct edits to published npm packages or their browser/consumer test suites.
    if (
      DIRECT_PUBLIC_PACKAGE_FILES.has(file) ||
      DIRECT_PUBLIC_PACKAGE_PREFIXES.some((prefix) => file.startsWith(prefix))
    ) {
      publicPackages = true;
    }

    // Direct edits to the packaged SIGMA AI runtime or its dedicated Electron contract spec.
    if (
      DIRECT_SIGMA_AI_PREFIXES.some((prefix) => file.startsWith(prefix)) ||
      file === "apps/desktop/tests/electron/sigma-ai.spec.ts"
    ) {
      sigmaAiPackage = true;
    }
  }

  return {
    dependency_security: true,
    desktop_platform: false,
    selection_proof: selectionProof,
    shared_sync: sharedSync,
    public_packages: publicPackages,
    desktop_e2e: false,
    sigma_ai_package: sigmaAiPackage,
    changed_electron_specs: changedElectronSpecs,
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
    const modeLabel =
      forceAll || full
        ? "Full CI mode: running all cross-platform, E2E, public-package, and full unit-test jobs."
        : baseRef === IPAD_BASE_BRANCH
          ? "Base branch is `Atsu-Taiyo/ipad` (without `full-ci`): running `fast-checks` and affected `desktop` unit tests while skipping heavy desktop/platform jobs."
          : "Ordinary `main` PR (fast scope): running `fast-checks`, affected `desktop` unit tests, `dependency-security`, and direct path-scoped contracts. Add `full-ci` (or use `Atsu-Taiyo/integrate-*` / `Atsu-Taiyo/release-*`) for full pre-release E2E.";
    const summary = [
      "### CI scope",
      "",
      "| scope | run |",
      "| --- | --- |",
      ...Object.entries(scope)
        .filter(([key]) => key !== "changed_electron_specs")
        .map(([key, value]) => `| \`${key}\` | ${value ? "run" : "skip"} |`),
      "",
      modeLabel,
      scope.changed_electron_specs
        ? `Changed Electron specs (strict 1st-try pass in full mode): \`${scope.changed_electron_specs}\``
        : `Files inspected: ${forceAll ? "all (non-PR run)" : changedFiles.length}`,
      "",
    ].join("\n");
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

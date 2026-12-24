import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { NON_IMPORT_COUPLINGS, planAffectedUnitTests } from "./run-affected-unit-tests.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DESKTOP_ROOT = path.join(REPO_ROOT, "apps/desktop");
const VIEWER_ROOT = path.join(REPO_ROOT, "packages/viewer");

test("every test path in NON_IMPORT_COUPLINGS exists in the workspace", () => {
  for (const rule of NON_IMPORT_COUPLINGS) {
    for (const testPath of rule.tests ?? []) {
      assert.ok(
        existsSync(path.join(DESKTOP_ROOT, testPath)),
        `Missing desktop test path "${testPath}" in rule "${rule.id}"`,
      );
    }
    for (const testPath of rule.viewerTests ?? []) {
      assert.ok(
        existsSync(path.join(VIEWER_ROOT, testPath)),
        `Missing viewer test path "${testPath}" in rule "${rule.id}"`,
      );
    }
  }
});

test("forceAll or unavailable changed files fall back to full desktop unit test run", () => {
  assert.equal(planAffectedUnitTests(["README.md"], { forceAll: true }).mode, "full");
  assert.equal(planAffectedUnitTests(null).mode, "full");
});

test("empty changed file list skips cleanly", () => {
  const plan = planAffectedUnitTests([]);
  assert.equal(plan.mode, "skip");
});

test("shared config, lockfile, vitest config, and test helper edits fall back to full run", () => {
  for (const file of [
    "package.json",
    "pnpm-lock.yaml",
    ".github/workflows/checks.yml",
    "scripts/run-affected-unit-tests.mjs",
    "apps/desktop/package.json",
    "apps/desktop/vitest.config.ts",
    "apps/desktop/tsconfig.json",
    "apps/desktop/tests/helpers/source-dependencies.ts",
  ]) {
    const plan = planAffectedUnitTests([file]);
    assert.equal(plan.mode, "full", `${file} must trigger full fallback`);
  }
});

test("pure docs or workflow-only edits skip vitest completely", () => {
  const plan = planAffectedUnitTests([
    "README.md",
    "docs/testing-strategy.md",
    "AGENTS.md",
    ".github/workflows/windows-font-check.yml",
  ]);
  assert.equal(plan.mode, "skip");
});

test("DESIGN.md edit triggers layout-audit and design-system tests directly without full graph scan", () => {
  const plan = planAffectedUnitTests(["DESIGN.md"]);
  assert.equal(plan.mode, "direct");
  assert.ok(plan.directTests.includes("tests/layout-audit.test.ts"));
  assert.ok(plan.directTests.includes("eslint/design-system.test.mjs"));
});

test("CSS edit runs affected mode plus editing-guides, layout-audit, and viewer styles-sync", () => {
  const plan = planAffectedUnitTests(["apps/desktop/src/app/document-surface.css"]);
  assert.equal(plan.mode, "affected");
  assert.equal(plan.runVitestChanged, true);
  assert.ok(plan.extraTests.includes("tests/layout-audit.test.ts"));
  assert.ok(plan.extraTests.includes("src/app/editing-guides.test.ts"));
  assert.ok(plan.viewerTests.includes("src/styles-sync.test.ts"));
});

test("dictionary/i18n edit includes chrome-i18n and runtime Japanese literal checks", () => {
  const plan = planAffectedUnitTests(["apps/desktop/src/lib/i18n/dictionaries/ja/chrome.ts"]);
  assert.equal(plan.mode, "affected");
  assert.ok(plan.extraTests.includes("src/components/editor/editor-shell/chrome/chrome-i18n.test.ts"));
  assert.ok(plan.extraTests.includes("src/lib/i18n/runtime-japanese-literals.test.ts"));
});

test("official skill markdown edit includes official-skills and MCP example tests", () => {
  const plan = planAffectedUnitTests(["apps/desktop/electron/official-skills/sigma-svg-figure/SKILL.md"]);
  assert.equal(plan.mode, "affected");
  assert.ok(plan.extraTests.includes("electron/official-skills.test.ts"));
  assert.ok(plan.extraTests.includes("mcp/sigma-doc-mcp-official-skill-examples.test.ts"));
});

test("CLI and schema edits include sigma.test.ts and document-loss tests", () => {
  for (const file of [
    "apps/desktop/cli/sigma.ts",
    "apps/desktop/src/lib/sigma-doc-schema.ts",
    "apps/desktop/electron/local-material-store.ts",
  ]) {
    const plan = planAffectedUnitTests([file]);
    assert.equal(plan.mode, "affected", file);
    assert.ok(plan.extraTests.includes("cli/sigma.test.ts"), file);
    assert.ok(plan.extraTests.includes("cli/document-loss.test.ts"), file);
  }
});

test("desktop unit-test-only edit runs changed test files directly without scanning entire graph", () => {
  const plan = planAffectedUnitTests(["apps/desktop/src/lib/sigma-doc-version.test.ts"]);
  assert.equal(plan.mode, "direct");
  assert.equal(plan.runVitestChanged, false);
  assert.deepEqual(plan.directTests, ["src/lib/sigma-doc-version.test.ts"]);
});

test("electron code edit includes electron architecture and boundary suites", () => {
  const plan = planAffectedUnitTests(["apps/desktop/electron/main.ts"]);
  assert.equal(plan.mode, "affected");
  assert.ok(plan.extraTests.includes("electron/preload-surface.test.ts"));
  assert.ok(plan.extraTests.includes("electron/trusted-ipc.test.ts"));
  assert.ok(plan.extraTests.includes("electron/startup-order.test.ts"));
});

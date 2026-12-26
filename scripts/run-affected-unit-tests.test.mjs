import assert from "node:assert/strict";
import test from "node:test";
import { planAffectedUnitTests } from "./run-affected-unit-tests.mjs";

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
    "scripts/repository-reading-tests.mjs",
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

test("tests that open repository files run whatever changed", () => {
  const always = [
    // A pull request changed globals.css and EditorShell.tsx, and neither of these two ran.
    "src/app/has-selector-invalidation.test.ts",
    "src/components/editor/editor-shell/command-routing-architecture.test.ts",
    "cli/sigma.test.ts",
    "electron/official-skills.test.ts",
    "electron/preload-surface.test.ts",
    "eslint/design-system.test.mjs",
    "src/components/editor/editor-shell/chrome/chrome-i18n.test.ts",
    "tests/layout-audit.test.ts",
  ];
  for (const file of [
    "apps/desktop/src/app/globals.css",
    "apps/desktop/src/components/editor/EditorShell.tsx",
    "apps/desktop/src/lib/ai-run-applier.test.ts",
    "apps/desktop/electron/official-skills/sigma-svg-figure/SKILL.md",
    "DESIGN.md",
    ".github/workflows/browser.yml",
  ]) {
    const { mode, tests } = planAffectedUnitTests([file]);
    assert.equal(mode, "selected", file);
    assert.deepEqual(always.filter((name) => !tests.includes(name)), [], file);
  }
});

test("imports are followed for whatever a unit test can import, wherever it lies", () => {
  for (const file of [
    "apps/desktop/electron/main.ts",
    "apps/desktop/src/app/document-surface.css",
    "apps/desktop/tests/electron/pdf-dense-graph3d.fixture.ts",
    "apps/ipad/tests/unit/native-room.ts",
    "packages/editor/src/index.ts",
  ]) {
    assert.equal(planAffectedUnitTests([file, "README.md"]).followImports, true, file);
  }
  const files = ["README.md", "docs/testing-strategy.md", ".github/workflows/browser.yml", "apps/desktop/tests/e2e/pocket.spec.ts", "apps/desktop/src/lib/ai-run-applier.test.ts"];
  assert.equal(planAffectedUnitTests(files).followImports, false);
});

test("a changed unit test runs, a deleted one is left out", () => {
  const plain = "src/lib/ai-run-applier.test.ts";
  assert.equal(planAffectedUnitTests(["README.md"]).tests.includes(plain), false);
  const { tests } = planAffectedUnitTests([`apps/desktop/${plain}`, "apps/desktop/src/lib/deleted.test.ts"]);
  assert.equal(tests.includes(plain), true);
  assert.equal(tests.includes("src/lib/deleted.test.ts"), false);
});

test("a page style change also compares the copy in the viewer package", () => {
  for (const file of ["apps/desktop/src/app/document-surface.css", "packages/viewer/src/styles.css"]) {
    assert.deepEqual(planAffectedUnitTests([file]).viewerTests, ["src/styles-sync.test.ts"]);
  }
  assert.deepEqual(planAffectedUnitTests(["apps/desktop/electron/main.ts"]).viewerTests, []);
});

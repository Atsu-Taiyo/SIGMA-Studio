import assert from "node:assert/strict";
import test from "node:test";
import { computeCiScope } from "./ci-scope.mjs";

test("non-PR, empty file lists, or full=true runs enable every scope", () => {
  for (const scope of [
    computeCiScope([], {}),
    computeCiScope(["README.md"], { forceAll: true }),
    computeCiScope(["README.md"], { baseRef: "main", full: true }),
    computeCiScope(["apps/desktop/src/components/editor/Toolbar.tsx"], { baseRef: "Atsu-Taiyo/ipad", full: true }),
  ]) {
    assert.equal(scope.dependency_security, true);
    assert.equal(scope.desktop_platform, true);
    assert.equal(scope.selection_proof, true);
    assert.equal(scope.shared_sync, true);
    assert.equal(scope.public_packages, true);
    assert.equal(scope.desktop_e2e, true);
    assert.equal(scope.sigma_ai_package, true);
  }
});

test("Atsu-Taiyo/ipad PRs without full-ci keep fast-checks and desktop only, skipping dependency-security and heavy jobs", () => {
  const scope = computeCiScope(
    [
      "apps/desktop/src/components/editor/Toolbar.tsx",
      "apps/desktop/electron/collaboration/catalog.ts",
      "formal/Selection.lean",
      "packages/editor/src/index.ts",
    ],
    { baseRef: "Atsu-Taiyo/ipad", full: false },
  );
  assert.equal(scope.dependency_security, false);
  assert.equal(scope.desktop_platform, false);
  assert.equal(scope.selection_proof, false);
  assert.equal(scope.shared_sync, false);
  assert.equal(scope.public_packages, false);
  assert.equal(scope.desktop_e2e, false);
  assert.equal(scope.sigma_ai_package, false);
});

test("ordinary main PRs for desktop UI, electron main, or docs run fast checks + dependency_security and skip heavy E2E/platform jobs", () => {
  for (const files of [
    ["README.md", "docs/testing-strategy.md"],
    ["apps/desktop/src/components/editor/Toolbar.tsx"],
    ["apps/desktop/electron/menu.ts"],
    ["apps/desktop/src/features/drawing/graph.test.ts"],
  ]) {
    const scope = computeCiScope(files, { baseRef: "main", full: false });
    assert.equal(scope.dependency_security, true);
    assert.equal(scope.desktop_platform, false);
    assert.equal(scope.selection_proof, false);
    assert.equal(scope.shared_sync, false);
    assert.equal(scope.public_packages, false);
    assert.equal(scope.desktop_e2e, false);
    assert.equal(scope.sigma_ai_package, false);
  }
});

test("ordinary main PRs run Lean proofs only when formal or collaboration paths change", () => {
  const selection = computeCiScope(["formal/Selection.lean"], { baseRef: "main", full: false });
  assert.equal(selection.dependency_security, true);
  assert.equal(selection.selection_proof, true);
  assert.equal(selection.shared_sync, false);
  assert.equal(selection.desktop_e2e, false);

  const collab = computeCiScope(["apps/desktop/electron/collaboration/catalog.ts"], { baseRef: "main", full: false });
  assert.equal(collab.dependency_security, true);
  assert.equal(collab.selection_proof, false);
  assert.equal(collab.shared_sync, true);
  assert.equal(collab.desktop_e2e, false);

  for (const file of ["patches/yjs@13.6.33.patch", "apps/desktop/tests/fixtures/server-contract/names.json"])
    assert.equal(computeCiScope([file], { baseRef: "main", full: false }).shared_sync, true);
});

test("ordinary main PRs directly touching public packages enable public_packages without enabling full E2E", () => {
  for (const file of [
    "packages/editor/src/index.ts",
    "packages/viewer/src/styles.css",
    "tests/public-browser/editor.spec.ts",
  ]) {
    const scope = computeCiScope([file], { baseRef: "main", full: false });
    assert.equal(scope.dependency_security, true, file);
    assert.equal(scope.public_packages, true, file);
    assert.equal(scope.desktop_platform, false, file);
    assert.equal(scope.desktop_e2e, false, file);
    assert.equal(scope.sigma_ai_package, false, file);
  }
});

test("ordinary main PRs directly touching SIGMA AI runtime or sigma-ai.spec.ts enable sigma_ai_package and record spec", () => {
  const runtimeScope = computeCiScope(["apps/desktop/dsh-runtime/package.json"], { baseRef: "main", full: false });
  assert.equal(runtimeScope.sigma_ai_package, true);
  assert.equal(runtimeScope.desktop_e2e, false);

  const specScope = computeCiScope(["apps/desktop/tests/electron/sigma-ai.spec.ts"], { baseRef: "main", full: false });
  assert.equal(specScope.sigma_ai_package, true);
  assert.equal(specScope.changed_electron_specs, "sigma-ai.spec.ts");
  assert.equal(specScope.desktop_e2e, false);
});

test("non-sigma-ai electron spec edits still record changed_electron_specs for full runs", () => {
  const ordinary = computeCiScope(["apps/desktop/tests/electron/list-items.spec.ts"], { baseRef: "main", full: false });
  assert.equal(ordinary.changed_electron_specs, "list-items.spec.ts");
  assert.equal(ordinary.desktop_e2e, false);

  const fullRun = computeCiScope(["apps/desktop/tests/electron/list-items.spec.ts"], { baseRef: "main", full: true });
  assert.equal(fullRun.changed_electron_specs, "list-items.spec.ts");
  assert.equal(fullRun.desktop_e2e, true);
});

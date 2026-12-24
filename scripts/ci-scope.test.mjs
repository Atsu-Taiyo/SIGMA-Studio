import assert from "node:assert/strict";
import test from "node:test";
import { computeCiScope } from "./ci-scope.mjs";

test("non-PR or empty file lists fail safe by enabling all scopes", () => {
  for (const scope of [computeCiScope([], {}), computeCiScope(["README.md"], { forceAll: true })]) {
    assert.equal(scope.selection_proof, true);
    assert.equal(scope.shared_sync, true);
    assert.equal(scope.public_packages, true);
    assert.equal(scope.desktop_e2e, true);
    assert.equal(scope.sigma_ai_package, true);
  }
});

test("docs-only changes skip heavy E2E, public packages, and Lean proofs", () => {
  const scope = computeCiScope(["README.md", "docs/architecture.md", "apps/desktop/docs/guide.md"]);
  assert.equal(scope.selection_proof, false);
  assert.equal(scope.shared_sync, false);
  assert.equal(scope.public_packages, false);
  assert.equal(scope.desktop_e2e, false);
  assert.equal(scope.sigma_ai_package, false);
  assert.equal(scope.changed_electron_specs, "");
});

test("desktop UI edits run desktop E2E and public packages, but skip Lean proofs", () => {
  const scope = computeCiScope(["apps/desktop/src/components/editor/Toolbar.tsx"]);
  assert.equal(scope.selection_proof, false);
  assert.equal(scope.shared_sync, false);
  assert.equal(scope.public_packages, true);
  assert.equal(scope.desktop_e2e, true);
  assert.equal(scope.sigma_ai_package, true);
});

test("electron main-process edits skip public packages and Lean proofs", () => {
  const scope = computeCiScope(["apps/desktop/electron/menu.ts"]);
  assert.equal(scope.selection_proof, false);
  assert.equal(scope.shared_sync, false);
  assert.equal(scope.public_packages, false);
  assert.equal(scope.desktop_e2e, true);
  assert.equal(scope.sigma_ai_package, true);
});

test("collaboration edits enable shared_sync without enabling selection_proof", () => {
  const scope = computeCiScope(["apps/desktop/electron/collaboration/catalog.ts"]);
  assert.equal(scope.selection_proof, false);
  assert.equal(scope.shared_sync, true);
  assert.equal(scope.public_packages, false);
  assert.equal(scope.desktop_e2e, true);
  assert.equal(scope.sigma_ai_package, true);
});

test("formal/Selection.lean edits only enable selection_proof", () => {
  const scope = computeCiScope(["formal/Selection.lean"]);
  assert.equal(scope.selection_proof, true);
  assert.equal(scope.shared_sync, false);
  assert.equal(scope.public_packages, false);
  assert.equal(scope.desktop_e2e, false);
  assert.equal(scope.sigma_ai_package, false);
});

test("desktop unit-test-only edits skip heavy E2E and public packages", () => {
  const scope = computeCiScope(["apps/desktop/src/features/drawing/graph.test.ts"]);
  assert.equal(scope.selection_proof, false);
  assert.equal(scope.shared_sync, false);
  assert.equal(scope.public_packages, false);
  assert.equal(scope.desktop_e2e, false);
  assert.equal(scope.sigma_ai_package, false);
});

test("non-sigma-ai electron spec edits record changed spec and skip sigma_ai_package", () => {
  const scope = computeCiScope(["apps/desktop/tests/electron/list-items.spec.ts"]);
  assert.equal(scope.desktop_e2e, true);
  assert.equal(scope.sigma_ai_package, false);
  assert.equal(scope.public_packages, false);
  assert.equal(scope.changed_electron_specs, "list-items.spec.ts");
});

test("sigma-ai.spec.ts edit enables sigma_ai_package and records spec", () => {
  const scope = computeCiScope(["apps/desktop/tests/electron/sigma-ai.spec.ts"]);
  assert.equal(scope.desktop_e2e, true);
  assert.equal(scope.sigma_ai_package, true);
  assert.equal(scope.changed_electron_specs, "sigma-ai.spec.ts");
});

test("checks.yml or lockfile changes enable every scope", () => {
  for (const file of [".github/workflows/checks.yml", "pnpm-lock.yaml"]) {
    const scope = computeCiScope([file]);
    assert.equal(scope.shared_sync, true, file);
    assert.equal(scope.public_packages, true, file);
    assert.equal(scope.desktop_e2e, true, file);
    assert.equal(scope.sigma_ai_package, true, file);
  }
  assert.equal(computeCiScope([".github/workflows/checks.yml"]).selection_proof, true);
});

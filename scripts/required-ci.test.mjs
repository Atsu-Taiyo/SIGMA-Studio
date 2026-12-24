import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { load } from "js-yaml";

const workflow = load(readFileSync(new URL("../.github/workflows/checks.yml", import.meta.url), "utf8"));
const { jobs } = workflow;
const fileLock = "file-lock-macos";
const gate = jobs["required-ci"];
const step = gate.steps.find((candidate) => candidate.env?.REQUIRED_CI_RESULTS);
const program = step?.run.match(/^node <<'NODE'\n([\s\S]*?)\nNODE\s*$/u)?.[1];
assert.ok(program, "Read the same Required CI program used by GitHub Actions");

function runRequiredCi(needs) {
  const result = spawnSync(process.execPath, ["--eval", program], {
    env: { ...process.env, REQUIRED_CI_RESULTS: JSON.stringify(needs) },
    encoding: "utf8",
  });
  assert.ifError(result.error);
  return result;
}

test("concurrency cancels stale PR and push runs while preserving workflow_call and workflow_dispatch", () => {
  assert.match(workflow.concurrency.group, /format\('\{0\}-\{1\}', github\.event_name, github\.ref\)/u);
  assert.equal(
    workflow.concurrency["cancel-in-progress"],
    "${{ github.event_name == 'pull_request' || github.event_name == 'push' }}",
  );
});

test("macOS file-lock and dependency-security jobs use their respective ci-scope outputs", () => {
  assert.equal(jobs[fileLock].name, "File locking (macos-latest)");
  assert.equal(jobs[fileLock]["runs-on"], "macos-latest");
  assert.deepEqual(jobs[fileLock].needs, ["ci-scope"]);
  assert.equal(jobs[fileLock].if, "${{ needs.ci-scope.outputs.desktop_platform == 'true' }}");
  assert.equal(jobs["dependency-security"].if, "${{ needs.ci-scope.outputs.dependency_security == 'true' }}");
  assert.equal(jobs["public-packages"].if, "${{ needs.ci-scope.outputs.public_packages == 'true' }}");
  assert.ok(gate.needs.includes(fileLock));
});

test("Required CI requires every job to succeed in full mode (no skips allowed)", () => {
  const results = Object.fromEntries(gate.needs.map((name) => [name, { result: "success" }]));
  results["ci-scope"].outputs = {
    full: "true",
    dependency_security: "true",
    desktop_platform: "true",
    selection_proof: "true",
    shared_sync: "true",
    public_packages: "true",
    desktop_e2e: "true",
    sigma_ai_package: "true",
  };

  assert.equal(runRequiredCi(results).status, 0);
  for (const result of ["skipped", "cancelled", "failure", "missing"]) {
    const actual = structuredClone(results);
    if (result === "missing") delete actual[fileLock];
    else actual[fileLock] = { result };
    const checked = runRequiredCi(actual);
    assert.equal(checked.status, 1, result);
    assert.ok(checked.stderr.includes(`${fileLock}: ${result}`), checked.stderr);
  }
});

test("Required CI succeeds on ordinary main PRs when fast-checks, desktop, and dependency-security succeed and heavy E2E/platform jobs are skipped", () => {
  const results = Object.fromEntries(gate.needs.map((name) => [name, { result: "skipped" }]));
  results["ci-scope"] = {
    result: "success",
    outputs: {
      full: "false",
      dependency_security: "true",
      desktop_platform: "false",
      selection_proof: "false",
      shared_sync: "false",
      public_packages: "false",
      desktop_e2e: "false",
      sigma_ai_package: "false",
    },
  };
  results["fast-checks"] = { result: "success" };
  results.desktop = { result: "success" };
  results["dependency-security"] = { result: "success" };

  assert.equal(runRequiredCi(results).status, 0);

  for (const critical of ["fast-checks", "desktop", "dependency-security"]) {
    const failed = structuredClone(results);
    failed[critical] = { result: "failure" };
    const checked = runRequiredCi(failed);
    assert.equal(checked.status, 1, `${critical} failure must fail Required CI on ordinary main PR`);
    assert.ok(checked.stderr.includes(`${critical}: failure`), checked.stderr);
  }

  // Skipping dependency-security on an ordinary main PR must fail because dependency_security output is true.
  const skippedSec = structuredClone(results);
  skippedSec["dependency-security"] = { result: "skipped" };
  assert.equal(runRequiredCi(skippedSec).status, 1);
});

test("Required CI succeeds on Atsu-Taiyo/ipad PRs when fast-checks and desktop succeed and all desktop/platform scopes are false", () => {
  const results = Object.fromEntries(gate.needs.map((name) => [name, { result: "skipped" }]));
  results["ci-scope"] = {
    result: "success",
    outputs: {
      full: "false",
      dependency_security: "false",
      desktop_platform: "false",
      selection_proof: "false",
      shared_sync: "false",
      public_packages: "false",
      desktop_e2e: "false",
      sigma_ai_package: "false",
    },
  };
  results["fast-checks"] = { result: "success" };
  results.desktop = { result: "success" };

  assert.equal(runRequiredCi(results).status, 0);

  for (const critical of ["fast-checks", "desktop"]) {
    const failed = structuredClone(results);
    failed[critical] = { result: "failure" };
    const checked = runRequiredCi(failed);
    assert.equal(checked.status, 1, `${critical} failure must fail Required CI on Atsu-Taiyo/ipad`);
    assert.ok(checked.stderr.includes(`${critical}: failure`), checked.stderr);
  }
});

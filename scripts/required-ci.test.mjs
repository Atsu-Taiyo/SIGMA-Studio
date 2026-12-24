import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { load } from "js-yaml";

const { jobs } = load(readFileSync(new URL("../.github/workflows/checks.yml", import.meta.url), "utf8"));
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

test("the Ruleset's macOS file-lock job runs on ordinary main pull requests and skips only when desktop_platform is false", () => {
  assert.equal(jobs[fileLock].name, "File locking (macos-latest)");
  assert.equal(jobs[fileLock]["runs-on"], "macos-latest");
  assert.deepEqual(jobs[fileLock].needs, ["ci-scope"]);
  assert.equal(jobs[fileLock].if, "${{ needs.ci-scope.outputs.desktop_platform == 'true' }}");
  assert.ok(gate.needs.includes(fileLock));
});

test("Required CI fails without a successful macOS file-lock result on main pull requests", () => {
  const results = Object.fromEntries(gate.needs.map((name) => [name, { result: "success" }]));
  results["ci-scope"].outputs = { full: "false", desktop_platform: "true" };

  assert.equal(runRequiredCi(results).status, 0);
  for (const result of ["skipped", "cancelled", "failure", "missing"]) {
    const actual = { ...results };
    if (result === "missing") delete actual[fileLock];
    else actual[fileLock] = { result };
    const checked = runRequiredCi(actual);
    assert.equal(checked.status, 1, result);
    assert.ok(checked.stderr.includes(`${fileLock}: ${result}`), checked.stderr);
  }
});

test("Required CI succeeds on Atsu-Taiyo/ipad PRs when fast-checks and desktop succeed and heavy platform jobs are skipped", () => {
  const results = Object.fromEntries(gate.needs.map((name) => [name, { result: "skipped" }]));
  results["ci-scope"] = {
    result: "success",
    outputs: {
      full: "false",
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

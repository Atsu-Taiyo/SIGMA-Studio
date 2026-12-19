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

test("the Ruleset's macOS file-lock job runs on ordinary pull requests", () => {
  assert.equal(jobs[fileLock].name, "File locking (macos-latest)");
  assert.equal(jobs[fileLock]["runs-on"], "macos-latest");
  assert.equal(jobs[fileLock].if, undefined);
  assert.equal(jobs[fileLock].needs, undefined);
  assert.ok(gate.needs.includes(fileLock));
});

test("Required CI fails without a successful macOS file-lock result", () => {
  const results = Object.fromEntries(gate.needs.map((name) => [name, { result: "success" }]));
  results["ci-scope"].outputs = { full: "false" };
  const run = (needs) => {
    const result = spawnSync(process.execPath, ["--eval", program], {
      env: { ...process.env, REQUIRED_CI_RESULTS: JSON.stringify(needs) },
      encoding: "utf8",
    });
    assert.ifError(result.error);
    return result;
  };

  assert.equal(run(results).status, 0);
  for (const result of ["skipped", "cancelled", "failure", "missing"]) {
    const actual = { ...results };
    if (result === "missing") delete actual[fileLock];
    else actual[fileLock] = { result };
    const checked = run(actual);
    assert.equal(checked.status, 1, result);
    assert.ok(checked.stderr.includes(`${fileLock}: ${result}`), checked.stderr);
  }
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "js-yaml";

const workflow = load(readFileSync(new URL("../.github/workflows/ipad.yml", import.meta.url), "utf8"));
const { jobs } = workflow;
const gate = jobs["ipad-tests"];
const checkStep = gate.steps.find((step) => step.env?.WEBKIT_RUN);
assert.ok(checkStep?.run, "ipad-tests final verification step exists");

function runIpadGate(env) {
  const result = spawnSync("bash", ["-euo", "pipefail", "-c", checkStep.run], {
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
  assert.ifError(result.error);
  return result;
}

test("ipad.yml enables workflow_dispatch and cancels stale PR and push runs without cancelling workflow_dispatch", () => {
  assert.ok("workflow_dispatch" in workflow.on);
  assert.deepEqual(workflow.on.push.branches, ["Atsu-Taiyo/ipad"]);
  assert.match(workflow.concurrency.group, /format\('\{0\}-\{1\}', github\.event_name, github\.ref\)/u);
  assert.equal(
    workflow.concurrency["cancel-in-progress"],
    "${{ github.event_name == 'pull_request' || github.event_name == 'push' }}",
  );
});

test("webkit shards run only when both scope.run and scope.webkit are true", () => {
  assert.equal(
    jobs.webkit.if,
    "${{ needs.scope.outputs.run == 'true' && needs.scope.outputs.webkit == 'true' }}",
  );
  assert.deepEqual(jobs.webkit.needs, ["scope", "unit"]);
});

test("ipad-tests gate returns green on ordinary PRs when unit succeeds and webkit is skipped", () => {
  assert.equal(
    runIpadGate({
      SCOPE: "success",
      RUN: "true",
      WEBKIT_RUN: "false",
      UNIT: "success",
      WEBKIT: "skipped",
    }).status,
    0,
  );
  assert.equal(
    runIpadGate({
      SCOPE: "success",
      RUN: "true",
      WEBKIT_RUN: "false",
      UNIT: "failure",
      WEBKIT: "skipped",
    }).status,
    1,
  );
});

test("ipad-tests gate requires webkit success when webkit_needed is true and allows full skip when run is false", () => {
  assert.equal(
    runIpadGate({
      SCOPE: "success",
      RUN: "false",
      WEBKIT_RUN: "false",
      UNIT: "skipped",
      WEBKIT: "skipped",
    }).status,
    0,
  );
  assert.equal(
    runIpadGate({
      SCOPE: "success",
      RUN: "true",
      WEBKIT_RUN: "true",
      UNIT: "success",
      WEBKIT: "success",
    }).status,
    0,
  );
  for (const webkitStatus of ["skipped", "failure", "cancelled"]) {
    assert.equal(
      runIpadGate({
        SCOPE: "success",
        RUN: "true",
        WEBKIT_RUN: "true",
        UNIT: "success",
        WEBKIT: webkitStatus,
      }).status,
      1,
      webkitStatus,
    );
  }
});

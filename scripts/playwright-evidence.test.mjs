import assert from "node:assert/strict";
import test from "node:test";
import { audit, summarize } from "./playwright-evidence.mjs";
import { selectionArgs } from "./playwright-evidence-reporter.mjs";

function fixture() {
  const plan = { run: "r1", sha: "a".repeat(40), os: "linux", arch: "x64", total: 2, requiredFiles: ["undo.spec.ts"] };
  const header = { version: 1, run: plan.run, sha: plan.sha, os: plan.os, arch: plan.arch, clean: true,
    playwright: "1.65.2", configSha: "b".repeat(64), selectionSha: "c".repeat(64), status: "passed" };
  const row = (boundary) => ({ file: plan.requiredFiles[0], project: "", repeat: 0, title: ["Undo", boundary],
    expected: "passed", boundary, excluded: null, outcome: "skipped", attempts: [] });
  const list = { ...header, list: true, shard: { current: 1, total: 1 },
    tests: [row("renderer-key"), row("electron-menu-api")] };
  const shards = list.tests.map((t, i) => ({ ...header, list: false, shard: { current: i + 1, total: 2 },
    tests: [{ ...t, outcome: "expected", attempts: [{ retry: 0, status: "passed" }] }] }));
  return { plan, list, shards };
}

function check(edit = () => {}) {
  const data = fixture();
  edit(data);
  return audit(data.plan, data.list, data.shards);
}

function reject(edit, code) {
  const result = check(edit);
  assert.equal(result.status, "INCOMPLETE");
  assert(result.issues.some((i) => i.code === code), JSON.stringify(result.issues));
}

test("an Electron menu API call never counts as a native OS gesture or a renderer shortcut", () => {
  const result = check();
  assert.equal(result.status, "OBSERVED");
  assert.deepEqual(result.observedByBoundary, { "renderer-key": 1, "electron-menu-api": 1, "native-os-menu": 0 });
  reject(({ shards }) => { shards[0].tests[0].boundary = "native-os-menu"; }, "UNEXPECTED_OR_DUPLICATE");
});

test("zero discoveries, missing required files, missing or duplicate shards and duplicate rows", () => {
  reject(({ list }) => { list.tests = []; }, "ZERO_SELECTED");
  reject(({ plan }) => plan.requiredFiles.push("absent.spec.ts"), "UNSELECTED_FILE");
  reject(({ shards }) => shards.pop(), "MISSING_SHARD");
  reject(({ shards }) => { shards[1].shard.current = 1; }, "INVALID_SHARD");
  reject(({ shards }) => { shards[0].tests = []; }, "EMPTY_SHARD");
  reject(({ shards }) => shards[0].tests.push(shards[1].tests[0]), "UNEXPECTED_OR_DUPLICATE");
  reject(({ shards }) => { shards[0].tests[0].attempts = []; }, "MISSING_OR_INVALID_ATTEMPT");
});

test("reject unrelated checkouts, platforms, attempts, discovery reports and selection filters", () => {
  for (const key of ["sha", "run", "arch", "os"])
    reject(({ shards }) => { shards[0][key] = "other"; }, "WRONG_" + key.toUpperCase());
  reject(({ list }) => { list.clean = false; }, "DIRTY_CHECKOUT");
  reject(({ list }) => { list.list = false; }, "NO_DISCOVERY");
  reject(({ shards }) => { shards[0].configSha = "other"; }, "MISMATCH");
  reject(({ shards }) => { shards[0].selectionSha = "different grep"; }, "MISMATCH");
  reject(({ shards }) => { shards[1].status = "failed"; }, "RUNNER_FAILED");
  const args = ["test", "--config", "electron.ts", "a.spec.ts", "--repeat-each=2"];
  assert.deepEqual(selectionArgs([...args, "--list", "--reporter=json"]), args);
  assert.deepEqual(selectionArgs([...args, "--output=results", "--shard", "2/2"]), args);
  for (const option of ["--grep=one", "-g", "--grep-invert", "--project=win"])
    assert.notDeepEqual(selectionArgs([...args, option]), args);
});

test("projects, repeated tests and nested title paths are separate obligations", () => {
  for (const [key, value] of [["project", "chromium"], ["repeat", 1], ["title", ["Another", "renderer-key"]]])
    reject(({ shards }) => { shards[0].tests[0][key] = value; }, "MISSING_TEST");
});

test("all skipped is not green; only predeclared OS exclusions are distinct from missing setup", () => {
  const skip = ({ shards }) => {
    for (const { tests } of shards) Object.assign(tests[0], { outcome: "skipped", attempts: [{ status: "skipped", retry: 0 }] });
  };
  reject(skip, "ALL_SKIPPED");
  const result = check((data) => {
    skip(data);
    for (const t of [...data.list.tests, ...data.shards.flatMap((r) => r.tests)])
      Object.assign(t, { expected: "skipped", excluded: "macOS only" });
  });
  assert.equal(result.status, "OS_EXCLUDED");
  assert.equal(result.counts.excluded, 2);
  assert.equal(result.counts.observed, 0);
});

test("retry evidence includes first failure; unexpected failures and expected failures are not observations", () => {
  const result = check(({ shards }) => {
    Object.assign(shards[0].tests[0], { outcome: "flaky",
      attempts: [{ retry: 0, status: "timedOut" }, { retry: 1, status: "passed" }] });
  });
  assert.equal(result.status, "OBSERVED_WITH_RETRY");
  assert.equal(result.counts.firstFailures, 1);
  assert.equal(result.counts.retried, 1);
  reject(({ shards }) => { shards[0].tests[0].attempts[0].retry = 1; }, "MISSING_OR_INVALID_ATTEMPT");
  reject(({ shards }) => { shards[0].tests[0].attempts[0].status = "failed"; }, "NOT_PROVEN");
  reject(({ shards }) => { shards[0].tests[0].expected = "failed"; }, "NOT_PROVEN");
});

test("cohort metrics distinguish retries, workflow reruns, unselected files and lost results", () => {
  const partial = check(({ shards, plan }) => { shards.pop(); plan.requiredFiles.push("absent.spec.ts"); });
  const rows = [{ prWaitMs: 100, workflowAttempts: 2, audit: check() }, { prWaitMs: 50, workflowAttempts: 1, audit: partial }];
  assert.deepEqual(summarize(rows), { prs: 2, medianMs: 75, p95Ms: 100, workflowRerunRate: 0.5, firstFailureRate: 0,
    testRetryRate: 0, started: 3, firstFailures: 0, retried: 0, missing: 1, unselectedFiles: 1 });
  assert.equal(summarize([{ ...rows[0], audit: check(({ shards }) => { shards.length = 0; }) }]).firstFailureRate, null);
  assert.throws(() => summarize([]));
});

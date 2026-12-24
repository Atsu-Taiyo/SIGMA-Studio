import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateReleaseFullCi,
  REQUIRED_RELEASE_CHECK_JOBS,
} from "./check-release-full-ci.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";

function allSuccessfulJobs() {
  return REQUIRED_RELEASE_CHECK_JOBS.map((name) => ({
    name,
    status: "completed",
    conclusion: "success",
  }));
}

test("passes when a push or workflow_dispatch Checks run succeeded with all required release jobs", () => {
  for (const event of ["push", "workflow_dispatch", "workflow_call"]) {
    const result = evaluateReleaseFullCi({
      sha: SHA,
      runs: [{ id: 101, event, status: "completed", conclusion: "success" }],
      jobsByRunId: { 101: allSuccessfulJobs() },
    });
    assert.equal(result.ok, true, event);
    assert.deepEqual(result.missingJobs, []);
  }
});

test("rejects commits that only have a partial pull_request Checks run", () => {
  const result = evaluateReleaseFullCi({
    sha: SHA,
    runs: [{ id: 201, event: "pull_request", status: "completed", conclusion: "success" }],
    jobsByRunId: { 201: allSuccessfulJobs() },
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /pull_request/u);
});

test("rejects commits whose full Checks run is still in progress or failed", () => {
  const inProgress = evaluateReleaseFullCi({
    sha: SHA,
    runs: [{ id: 301, event: "push", status: "in_progress", conclusion: null }],
    jobsByRunId: {},
  });
  assert.equal(inProgress.ok, false);
  assert.match(inProgress.reason, /in_progress/u);

  const failed = evaluateReleaseFullCi({
    sha: SHA,
    runs: [{ id: 302, event: "push", status: "completed", conclusion: "failure" }],
    jobsByRunId: {},
  });
  assert.equal(failed.ok, false);
  assert.match(failed.reason, /failure/u);
});

test("rejects a full Checks run if any required release job was skipped or missing", () => {
  const jobs = allSuccessfulJobs().map((job) =>
    job.name === "File locking (macos-latest)"
      ? { ...job, conclusion: "skipped" }
      : job,
  );
  const result = evaluateReleaseFullCi({
    sha: SHA,
    runs: [{ id: 401, event: "push", status: "completed", conclusion: "success" }],
    jobsByRunId: { 401: jobs },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missingJobs, ["File locking (macos-latest)"]);
});

test("rejects when no Checks workflow run exists for the commit", () => {
  const result = evaluateReleaseFullCi({ sha: SHA, runs: [], jobsByRunId: {} });
  assert.equal(result.ok, false);
  assert.match(result.reason, /no completed full Checks/u);
});

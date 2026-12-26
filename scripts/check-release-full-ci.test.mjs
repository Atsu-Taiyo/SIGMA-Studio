import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";
import { evaluateReleaseFullCi, RELEASE_WORKFLOWS } from "./check-release-full-ci.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "89abcdef0123456789abcdef0123456789abcdef";

function readWorkflow(file) {
  return load(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8"));
}

function allSuccessfulJobs(workflow) {
  return workflow.jobs.map((name) => ({ name, status: "completed", conclusion: "success" }));
}

function run(id, overrides = {}) {
  return { id, head_sha: SHA, event: "push", status: "completed", conclusion: "success", ...overrides };
}

test("a release needs both the checks and every browser test", () => {
  assert.deepEqual(RELEASE_WORKFLOWS.map(({ file }) => file), ["checks.yml", "browser.yml"]);
});

test("the one browser job the gate asks for succeeds only if all the parts did", () => {
  const [required] = RELEASE_WORKFLOWS.find(({ file }) => file === "browser.yml").jobs;
  const job = Object.values(readWorkflow("browser.yml").jobs).find(({ name }) => name === required);
  assert.ok(job.needs.includes("e2e"));
  for (const e2e of ["success", "failure", "cancelled", "skipped"]) {
    const { error, status } = spawnSync("bash", ["-e", "-c", job.steps.at(-1).run], {
      env: { ...process.env, SCOPE: "success", E2E: e2e },
    });
    assert.ifError(error);
    assert.equal(status === 0, e2e === "success", e2e);
  }
});

for (const workflow of RELEASE_WORKFLOWS) {
  test(`${workflow.name}: the gate names jobs and events which the workflow has`, () => {
    const { on, jobs } = readWorkflow(workflow.file);
    const names = Object.values(jobs).map(({ name }) => name);
    for (const name of workflow.jobs) assert.ok(names.includes(name), name);
    for (const event of workflow.events) assert.ok(event in on, event);
    assert.ok(!workflow.events.includes("pull_request"));
  });

  test(`${workflow.name}: passes when a full run succeeded with all required release jobs`, () => {
    for (const event of workflow.events) {
      const result = evaluateReleaseFullCi({
        workflow,
        sha: SHA,
        runs: [run(101, { event })],
        jobsByRunId: { 101: allSuccessfulJobs(workflow) },
      });
      assert.equal(result.ok, true, event);
      assert.deepEqual(result.missingJobs, []);
    }
  });

  test(`${workflow.name}: rejects commits that only have a pull_request run, which leaves the long jobs out`, () => {
    const result = evaluateReleaseFullCi({
      workflow,
      sha: SHA,
      runs: [run(201, { event: "pull_request" })],
      jobsByRunId: { 201: allSuccessfulJobs(workflow) },
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /pull_request/u);
  });

  test(`${workflow.name}: rejects a pass of another commit`, () => {
    const result = evaluateReleaseFullCi({
      workflow,
      sha: SHA,
      runs: [run(211, { head_sha: OTHER_SHA })],
      jobsByRunId: { 211: allSuccessfulJobs(workflow) },
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /no completed full/u);
  });

  test(`${workflow.name}: rejects commits whose full run is still in progress, failed or was cancelled`, () => {
    for (const [overrides, reason] of [
      [{ status: "in_progress", conclusion: null }, /in_progress/u],
      [{ conclusion: "failure" }, /failure/u],
      [{ conclusion: "cancelled" }, /cancelled/u],
    ]) {
      const result = evaluateReleaseFullCi({ workflow, sha: SHA, runs: [run(301, overrides)], jobsByRunId: {} });
      assert.equal(result.ok, false);
      assert.match(result.reason, reason);
    }
  });

  test(`${workflow.name}: rejects a successful run if any required release job was skipped or missing`, () => {
    const last = workflow.jobs.at(-1);
    const skipped = allSuccessfulJobs(workflow).map((job) => job.name === last ? { ...job, conclusion: "skipped" } : job);
    const missing = allSuccessfulJobs(workflow).filter((job) => job.name !== last);
    for (const jobs of [skipped, missing]) {
      const result = evaluateReleaseFullCi({ workflow, sha: SHA, runs: [run(401)], jobsByRunId: { 401: jobs } });
      assert.equal(result.ok, false);
      assert.deepEqual(result.missingJobs, [last]);
    }
  });

  test(`${workflow.name}: rejects when no workflow run exists for the commit`, () => {
    const result = evaluateReleaseFullCi({ workflow, sha: SHA, runs: [], jobsByRunId: {} });
    assert.equal(result.ok, false);
    assert.match(result.reason, new RegExp(`no completed full ${workflow.name}`, "u"));
  });
}

test("the command stops the release unless every workflow passed, and names the one which did not", async () => {
  // Answers as GitHub does. `passed` are the workflows with a full green run on the commit.
  const check = async (passed) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url, "http://localhost");
      const workflow = RELEASE_WORKFLOWS.find(({ file }) => url.pathname.endsWith(`/actions/workflows/${file}/runs`));
      const id = Number(url.pathname.match(/\/actions\/runs\/(\d+)\/jobs$/u)?.[1] ?? -1);
      response.end(JSON.stringify(workflow
        ? { workflow_runs: passed.includes(workflow.file) && url.searchParams.get("head_sha") === SHA
          ? [run(RELEASE_WORKFLOWS.indexOf(workflow))] : [] }
        : { jobs: allSuccessfulJobs(RELEASE_WORKFLOWS[id]) }));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      return await new Promise((resolve) => {
        execFile(process.execPath, [fileURLToPath(new URL("./check-release-full-ci.mjs", import.meta.url)), "--sha", SHA, "--repo", "owner/name"], {
          env: { ...process.env, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GH_TOKEN: "stand-in" },
        }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
      });
    } finally { server.close(); }
  };

  assert.equal((await check(["checks.yml", "browser.yml"])).code, 0);
  const withoutBrowser = await check(["checks.yml"]);
  assert.equal(withoutBrowser.code, 1);
  assert.match(withoutBrowser.stderr, /Release blocked: no completed full Browser/u);
  assert.doesNotMatch(withoutBrowser.stderr, /full Checks/u);
  const withoutAny = await check([]);
  assert.equal(withoutAny.code, 1);
  assert.match(withoutAny.stderr, /full Checks[\s\S]*full Browser/u);
});

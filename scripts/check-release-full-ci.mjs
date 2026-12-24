#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHECKS_WORKFLOW_FILE = "checks.yml";

/**
 * Events that guarantee Checks ran in full mode (all cross-platform, E2E,
 * public-package, and full unit-test jobs). Ordinary pull_request runs skip
 * heavy release jobs and therefore cannot satisfy the release gate.
 */
export const FULL_CI_EVENTS = new Set(["push", "workflow_dispatch", "workflow_call"]);

/**
 * Core jobs that must all conclude with `success` (never `skipped`) inside a
 * full Checks run before a release tag may proceed.
 */
export const REQUIRED_RELEASE_CHECK_JOBS = [
  "CI scope",
  "Desktop build and checks",
  "Dependency security",
  "Electron persistence and IPC smoke",
  "Public package build and contracts",
  "File locking (macos-latest)",
  "Required CI",
];

/**
 * Evaluate whether GitHub Actions runs + jobs for `sha` prove that a full
 * Checks suite passed for this exact commit.
 */
export function evaluateReleaseFullCi({ sha, runs = [], jobsByRunId = {} }) {
  if (!sha || !String(sha).trim()) {
    return {
      ok: false,
      reason: "missing target commit SHA",
      matchingRun: null,
      missingJobs: [...REQUIRED_RELEASE_CHECK_JOBS],
    };
  }

  const fullRuns = runs.filter((run) => FULL_CI_EVENTS.has(run?.event));
  const successfulFullRuns = fullRuns.filter(
    (run) => run?.status === "completed" && run?.conclusion === "success",
  );

  if (successfulFullRuns.length === 0) {
    const inProgress = fullRuns.find((run) => run?.status !== "completed");
    if (inProgress) {
      return {
        ok: false,
        reason: `full Checks run (${inProgress.event}, id=${inProgress.id}) for ${sha} is still ${inProgress.status}`,
        matchingRun: inProgress,
        missingJobs: [...REQUIRED_RELEASE_CHECK_JOBS],
      };
    }
    const failed = fullRuns[0];
    if (failed) {
      return {
        ok: false,
        reason: `latest full Checks run (${failed.event}, id=${failed.id}) for ${sha} concluded with ${failed.conclusion ?? "unknown"}`,
        matchingRun: failed,
        missingJobs: [...REQUIRED_RELEASE_CHECK_JOBS],
      };
    }
    const partialPrRun = runs.find((run) => run?.event === "pull_request");
    return {
      ok: false,
      reason: partialPrRun
        ? `only pull_request Checks run(s) found for ${sha}; a completed full run (push to main, workflow_dispatch, or workflow_call) is required before release`
        : `no completed full Checks workflow run found for ${sha}`,
      matchingRun: null,
      missingJobs: [...REQUIRED_RELEASE_CHECK_JOBS],
    };
  }

  let bestAttempt = null;
  for (const run of successfulFullRuns) {
    const jobs = jobsByRunId[run.id] ?? [];
    const succeededNames = new Set(
      jobs
        .filter((job) => job?.status === "completed" && job?.conclusion === "success")
        .map((job) => job.name),
    );
    const missingJobs = REQUIRED_RELEASE_CHECK_JOBS.filter((name) => !succeededNames.has(name));
    const failedOrSkippedFullJobs = jobs.filter(
      (job) =>
        REQUIRED_RELEASE_CHECK_JOBS.includes(job?.name) &&
        job?.conclusion !== "success",
    );

    if (missingJobs.length === 0 && failedOrSkippedFullJobs.length === 0) {
      return {
        ok: true,
        reason: `full Checks run (${run.event}, id=${run.id}) passed all required release checks for ${sha}`,
        matchingRun: run,
        missingJobs: [],
      };
    }

    if (!bestAttempt || missingJobs.length < bestAttempt.missingJobs.length) {
      bestAttempt = { run, missingJobs };
    }
  }

  return {
    ok: false,
    reason: `Checks run id=${bestAttempt.run.id} for ${sha} did not succeed all required release jobs: ${bestAttempt.missingJobs.join(", ")}`,
    matchingRun: bestAttempt.run,
    missingJobs: bestAttempt.missingJobs,
  };
}

function runCommandStdout(command, args) {
  const result = spawnSync(command, args, { cwd: REPO_ROOT, encoding: "utf8" });
  if (result.error || result.status !== 0) return "";
  return result.stdout.trim();
}

function resolveRepository() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  const remoteUrl = runCommandStdout("git", ["remote", "get-url", "origin"]);
  const match = /github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/u.exec(remoteUrl);
  return match ? match[1] : "";
}

function resolveToken() {
  return (
    process.env.GH_TOKEN ||
    process.env.GITHUB_TOKEN ||
    runCommandStdout("gh", ["auth", "token"])
  );
}

async function fetchJson(url, token) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "sigma-studio-release-full-ci-gate",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    throw new Error(`GitHub API ${response.status} for ${url}: ${await response.text()}`);
  }
  return { data: await response.json(), link: response.headers.get("link") ?? "" };
}

async function fetchAllJobs(apiBase, repo, runId, token) {
  const jobs = [];
  let nextUrl = `${apiBase}/repos/${repo}/actions/runs/${runId}/jobs?per_page=100`;
  while (nextUrl) {
    const { data, link } = await fetchJson(nextUrl, token);
    if (Array.isArray(data.jobs)) jobs.push(...data.jobs);
    const match = /<([^>]+)>;\s*rel="next"/u.exec(link);
    nextUrl = match ? match[1] : "";
  }
  return jobs;
}

async function main() {
  const argv = process.argv.slice(2);
  let sha = process.env.GITHUB_SHA || "";
  let repo = "";
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === "--sha") sha = argv[++index] ?? "";
    else if (argv[index] === "--repo") repo = argv[++index] ?? "";
  }

  if (!sha) sha = runCommandStdout("git", ["rev-parse", "HEAD"]);
  if (!repo) repo = resolveRepository();
  if (!repo) {
    console.error("Could not determine GitHub repository (pass --repo owner/name or set GITHUB_REPOSITORY).");
    process.exit(1);
  }

  const token = resolveToken();
  const apiBase = (process.env.GITHUB_API_URL || "https://api.github.com").replace(/\/$/u, "");
  const runsUrl = `${apiBase}/repos/${repo}/actions/workflows/${CHECKS_WORKFLOW_FILE}/runs?head_sha=${encodeURIComponent(sha)}&per_page=50`;
  const { data } = await fetchJson(runsUrl, token);
  const runs = Array.isArray(data.workflow_runs) ? data.workflow_runs : [];

  const jobsByRunId = {};
  for (const run of runs) {
    if (FULL_CI_EVENTS.has(run?.event) && run?.status === "completed" && run?.conclusion === "success") {
      jobsByRunId[run.id] = await fetchAllJobs(apiBase, repo, run.id, token);
    }
  }

  const result = evaluateReleaseFullCi({ sha, runs, jobsByRunId });
  if (!result.ok) {
    console.error(`Release blocked: ${result.reason}`);
    console.error(
      "Wait for the main push Checks workflow (or trigger Checks via workflow_dispatch on this commit) to pass Required CI, then re-run.",
    );
    process.exit(1);
  }

  console.log(`Release CI gate passed: ${result.reason}`);
  if (result.matchingRun?.html_url) {
    console.log(`Checks run: ${result.matchingRun.html_url}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}

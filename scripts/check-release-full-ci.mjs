#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The workflows which must have passed in full before a release tag may proceed.
 *
 * `events` always run the full set. An ordinary pull_request run leaves the long jobs out and still concludes with
 * `success`, so it cannot satisfy the release gate. `jobs` must all conclude with `success` (never `skipped`).
 */
export const RELEASE_WORKFLOWS = [
  {
    name: "Checks",
    file: "checks.yml",
    events: ["push", "workflow_dispatch", "workflow_call"],
    jobs: [
      "CI scope",
      "Desktop build and checks",
      "Dependency security",
      "Electron persistence and IPC smoke",
      "Public package build and contracts",
      "File locking (macos-latest)",
      "Required CI",
    ],
  },
  {
    name: "Browser",
    file: "browser.yml",
    events: ["push", "workflow_dispatch"],
    // Succeeds only if all four parts did, and fails as well when too many tests needed a second try.
    jobs: ["Browser tests"],
  },
];

/**
 * Evaluate whether GitHub Actions runs + jobs for `sha` prove that the full
 * set of `workflow` passed for this exact commit.
 */
export function evaluateReleaseFullCi({ workflow, sha, runs = [], jobsByRunId = {} }) {
  if (!sha || !String(sha).trim()) {
    return {
      ok: false,
      reason: "missing target commit SHA",
      matchingRun: null,
      missingJobs: [...workflow.jobs],
    };
  }

  // The API was asked for this commit alone. A pass of any other commit must not count, whatever it answers.
  const commitRuns = runs.filter((run) => run?.head_sha === sha);
  const fullRuns = commitRuns.filter((run) => workflow.events.includes(run?.event));
  const successfulFullRuns = fullRuns.filter(
    (run) => run?.status === "completed" && run?.conclusion === "success",
  );

  if (successfulFullRuns.length === 0) {
    const inProgress = fullRuns.find((run) => run?.status !== "completed");
    if (inProgress) {
      return {
        ok: false,
        reason: `full ${workflow.name} run (${inProgress.event}, id=${inProgress.id}) for ${sha} is still ${inProgress.status}`,
        matchingRun: inProgress,
        missingJobs: [...workflow.jobs],
      };
    }
    const failed = fullRuns[0];
    if (failed) {
      return {
        ok: false,
        reason: `latest full ${workflow.name} run (${failed.event}, id=${failed.id}) for ${sha} concluded with ${failed.conclusion ?? "unknown"}`,
        matchingRun: failed,
        missingJobs: [...workflow.jobs],
      };
    }
    const partialPrRun = commitRuns.find((run) => run?.event === "pull_request");
    return {
      ok: false,
      reason: partialPrRun
        ? `only pull_request ${workflow.name} run(s) found for ${sha}; a completed full run (${workflow.events.join(", ")}) is required before release`
        : `no completed full ${workflow.name} workflow run found for ${sha}`,
      matchingRun: null,
      missingJobs: [...workflow.jobs],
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
    const missingJobs = workflow.jobs.filter((name) => !succeededNames.has(name));
    const failedOrSkippedFullJobs = jobs.filter(
      (job) =>
        workflow.jobs.includes(job?.name) &&
        job?.conclusion !== "success",
    );

    if (missingJobs.length === 0 && failedOrSkippedFullJobs.length === 0) {
      return {
        ok: true,
        reason: `full ${workflow.name} run (${run.event}, id=${run.id}) passed all required release checks for ${sha}`,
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
    reason: `${workflow.name} run id=${bestAttempt.run.id} for ${sha} did not succeed all required release jobs: ${bestAttempt.missingJobs.join(", ")}`,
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
  let blocked = false;
  for (const workflow of RELEASE_WORKFLOWS) {
    const runsUrl = `${apiBase}/repos/${repo}/actions/workflows/${workflow.file}/runs?head_sha=${encodeURIComponent(sha)}&per_page=50`;
    const { data } = await fetchJson(runsUrl, token);
    const runs = Array.isArray(data.workflow_runs) ? data.workflow_runs : [];

    const jobsByRunId = {};
    for (const run of runs) {
      if (workflow.events.includes(run?.event) && run?.status === "completed" && run?.conclusion === "success") {
        jobsByRunId[run.id] = await fetchAllJobs(apiBase, repo, run.id, token);
      }
    }

    const result = evaluateReleaseFullCi({ workflow, sha, runs, jobsByRunId });
    const link = result.matchingRun?.html_url ? ` ${result.matchingRun.html_url}` : "";
    if (result.ok) {
      console.log(`Release CI gate passed: ${result.reason}${link}`);
    } else {
      blocked = true;
      console.error(`Release blocked: ${result.reason}${link}`);
      console.error(
        `Wait for the ${workflow.name} run of the push to main. If a newer push cancelled it, run it again on this commit: gh run rerun <run id>, or gh workflow run ${workflow.file} --ref <release tag>. Then re-run this job.`,
      );
    }
  }
  // Every workflow is looked at first, so that one look names all that is missing.
  if (blocked) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}

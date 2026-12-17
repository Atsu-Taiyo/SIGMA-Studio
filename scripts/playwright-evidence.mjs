#!/usr/bin/env node
// Reconcile an independently collected Playwright --list with one OS/configuration's actual shards.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const key = (t, os) => JSON.stringify([os, t.project, t.file, t.title, t.repeat]);
const failed = new Set(["failed", "timedOut", "interrupted"]);
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const present = (s) => typeof s === "string" && s.trim().length > 0;

export function audit(plan, list, reports) {
  const { sha, run, os, arch, total, requiredFiles } = plan;
  assert(/^[a-f0-9]{40}$/.test(sha) && [run, os, arch].every(present), "expected SHA, run, OS and arch required");
  assert(count(total) && total > 0 && total <= 1024, "expected shard count required");
  assert(Array.isArray(requiredFiles) && requiredFiles.length && requiredFiles.every(present), "required files required");
  const issues = [], expected = new Map(), seen = new Set(), shards = new Set();
  const boundaries = new Map([["renderer-key", 0], ["electron-menu-api", 0], ["native-os-menu", 0]]);
  const counts = { selected: 0, missing: 0, excluded: 0, skipped: 0, started: 0, firstFailures: 0, retried: 0, observed: 0 };
  const problem = (code, detail) => issues.push({ code, detail });
  function header(report, discovery) {
    if (report.version !== 1 || report.list !== discovery || !Array.isArray(report.tests)) {
      problem("INVALID_REPORT");
      return false;
    }
    if (report.clean !== true) { problem("DIRTY_CHECKOUT"); return false; }
    for (const [field, value] of Object.entries({ sha, run, os, arch })) {
      if (report[field] !== value) { problem("WRONG_" + field.toUpperCase(), report[field]); return false; }
    }
    for (const field of ["playwright", "configSha", "selectionSha"]) {
      if (!present(report[field]) || report[field] !== list[field]) { problem("MISMATCH", field); return false; }
    }
    if (report.status !== "passed") problem(discovery ? "DISCOVERY_FAILED" : "RUNNER_FAILED", report.status);
    return true;
  }
  const valid = (t) => present(t.file) && typeof t.project === "string" && count(t.repeat) &&
    Array.isArray(t.title) && t.title.length && t.title.every(present) && present(t.boundary);
  if (!list || !header(list, true) || list.shard?.total !== 1 || list.shard.current !== 1) problem("NO_DISCOVERY");
  else for (const t of list.tests) {
    const id = key(t, os);
    if (!valid(t) || expected.has(id)) problem("INVALID_SELECTION", id);
    else expected.set(id, t);
  }
  counts.selected = expected.size;
  if (!expected.size) problem("ZERO_SELECTED");
  for (const file of requiredFiles) {
    if (![...expected.values()].some((t) => t.file === file)) problem("UNSELECTED_FILE", file);
  }
  for (const report of reports) {
    if (!report || !header(report, false)) continue;
    const shard = report.shard?.current;
    if (report.shard?.total !== total || !count(shard) || shard < 1 || shard > total || shards.has(shard)) {
      problem("INVALID_SHARD", shard);
      continue;
    }
    shards.add(shard);
    if (!report.tests.length) problem("EMPTY_SHARD", shard);
    for (const t of report.tests) {
      const id = key(t, os), wanted = expected.get(id);
      if (!valid(t) || !wanted || seen.has(id) || t.boundary !== wanted.boundary || t.excluded !== wanted.excluded) {
        problem("UNEXPECTED_OR_DUPLICATE", id);
        continue;
      }
      seen.add(id);
      const runs = t.attempts;
      if (!Array.isArray(runs) || !runs.length || !runs.every((r, i) => r.retry === i &&
          (failed.has(r.status) || ["passed", "skipped"].includes(r.status)))) {
        problem("MISSING_OR_INVALID_ATTEMPT", id);
        continue;
      }
      if (runs.every((r) => r.status === "skipped")) {
        if (present(wanted.excluded) && wanted.expected === "skipped") counts.excluded++;
        else { counts.skipped++; problem("SKIPPED", id); }
        continue;
      }
      counts.started++;
      if (failed.has(runs[0].status)) counts.firstFailures++;
      if (runs.length > 1) counts.retried++;
      if (wanted.excluded || t.expected !== "passed" || runs.at(-1).status !== "passed" ||
        !["expected", "flaky"].includes(t.outcome)) {
        problem("NOT_PROVEN", id);
        continue;
      }
      counts.observed++;
      boundaries.set(t.boundary, (boundaries.get(t.boundary) ?? 0) + 1);
    }
  }
  for (let i = 1; i <= total; i++) if (!shards.has(i)) problem("MISSING_SHARD", i);
  for (const id of expected.keys()) if (!seen.has(id)) { counts.missing++; problem("MISSING_TEST", id); }
  if (counts.skipped && !counts.started) problem("ALL_SKIPPED");
  const status = issues.length ? "INCOMPLETE" : !counts.started ? "OS_EXCLUDED" :
    counts.retried ? "OBSERVED_WITH_RETRY" : "OBSERVED";
  return { status, sha, run, os, arch, counts, observedByBoundary: Object.fromEntries(boundaries), issues };
}

// One entry per PR in a comparable cohort. The runner's test duration is NOT the PR wait time.
export function summarize(rows) {
  assert(Array.isArray(rows) && rows.length, "provide one row per PR");
  const totals = { started: 0, firstFailures: 0, retried: 0, missing: 0, unselectedFiles: 0 };
  const waits = [];
  let reruns = 0;
  for (const { prWaitMs, workflowAttempts, audit } of rows) {
    assert(count(prWaitMs) && count(workflowAttempts) && workflowAttempts > 0, "invalid PR timing");
    waits.push(prWaitMs);
    if (workflowAttempts > 1) reruns++;
    for (const field of ["started", "firstFailures", "retried", "missing"]) {
      assert(count(audit.counts[field]), "invalid counters");
      totals[field] += audit.counts[field];
    }
    totals.unselectedFiles += audit.issues.filter((i) => i.code === "UNSELECTED_FILE").length;
  }
  waits.sort((a, b) => a - b);
  const n = waits.length;
  return { prs: n, medianMs: (waits[Math.floor((n - 1) / 2)] + waits[Math.floor(n / 2)]) / 2,
    p95Ms: waits[Math.ceil(n * 0.95) - 1], workflowRerunRate: reruns / n,
    firstFailureRate: totals.started ? totals.firstFailures / totals.started : null,
    testRetryRate: totals.started ? totals.retried / totals.started : null, ...totals };
}

if (import.meta.main) {
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  const [mode, ...paths] = process.argv.slice(2);
  let result;
  if (mode === "audit") {
    const [plan, list, ...reports] = paths;
    result = audit(read(plan), read(list), reports.map(read));
    if (result.status === "INCOMPLETE") process.exitCode = 1;
  } else if (mode === "compare") {
    assert.equal(paths.length, 2, "compare BEFORE.json AFTER.json");
    result = { before: summarize(read(paths[0])), after: summarize(read(paths[1])) };
  } else throw Error("audit PLAN.json LIST.json SHARD.json... | compare BEFORE.json AFTER.json");
  console.log(JSON.stringify(result, null, 2));
}

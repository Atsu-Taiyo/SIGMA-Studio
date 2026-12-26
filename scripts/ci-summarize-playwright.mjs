#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_MAX_FLAKES = 4;

function summarizeReason(result) {
  const message = (result?.error ?? result?.errors?.[0])?.message ?? "";
  const lines = message
    .replace(/\u001b\[[\d;]*m/gu, "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return result?.status ?? "failed";
  const detail = lines.slice(1).filter((line) => /^(?:Locator|Expected|Received|Error|Timeout):/u.test(line));
  return [lines[0], ...detail.slice(0, 2)].join(" / ").replace(/\s+/gu, " ").slice(0, 220);
}

/**
 * The tests a list of unsteady ones still waits for (`tests/e2e/unsteady.md`): the rows "| `file.spec.ts` title | cause |"
 * above its heading "直した" (fixed). A title may leave out its end, such as the case of a parameterized test.
 */
export function readUnsteadyList(markdown) {
  const [waiting] = markdown.split(/^## 直した/mu);
  return [...waiting.matchAll(/^\| `([^`]+)` (.+?) \|/gmu)].map(([, file, title]) => ({ file, title }));
}

/** Every test of a Playwright JSON report, once for each project it ran in. */
export function* testsInReport(report) {
  function* visit(suite, ancestry) {
    const nextAncestry = suite.title && suite.title !== suite.file ? [...ancestry, suite.title] : ancestry;
    for (const spec of suite.specs ?? []) {
      const file = spec.file ?? suite.file ?? "";
      const name = `${file}:${spec.line ?? 0} ${[...nextAncestry, spec.title].filter(Boolean).join(" › ")}`;
      for (const { results = [], annotations = [] } of spec.tests ?? []) yield { file, title: spec.title, name, results, annotations };
    }
    for (const child of suite.suites ?? []) yield* visit(child, nextAncestry);
  }
  for (const suite of report?.suites ?? []) yield* visit(suite, []);
}

/**
 * Inspect Playwright JSON reports to surface first-attempt failures (flakes) in
 * step summaries and enforce strict first-try passing on changed specs.
 * `unsteady`, when there is a list, tells which of them are known.
 */
export function evaluatePlaywrightReports(reports, { changedSpecs = [], maxFlakes = DEFAULT_MAX_FLAKES, unsteady = null } = {}) {
  const changed = new Set(changedSpecs.map((name) => path.basename(name.trim())).filter(Boolean));
  const fallen = [];
  let totalRun = 0;

  for (const { file, title, name, results } of reports.flatMap((report) => [...testsInReport(report)])) {
    if (results.some((entry) => entry.status !== "skipped")) totalRun++;
    const first = results[0];
    if (!first || !["failed", "timedOut", "interrupted"].includes(first.status)) continue;
    const base = path.basename(file);
    const finalStatus = results.at(-1)?.status ?? first.status;
    fallen.push({
      file,
      base,
      name,
      reason: summarizeReason(first),
      retried: results.length > 1,
      passedOnRetry: results.length > 1 && finalStatus === "passed",
      isChangedSpec: changed.has(base),
      isListed: unsteady && unsteady.some((known) => known.file === base && title.startsWith(known.title)),
    });
  }

  const changedFlakes = fallen.filter((item) => item.isChangedSpec);
  const hardFailures = fallen.filter((item) => !item.passedOnRetry);
  const tooManyFlakes = fallen.length >= maxFlakes;
  const ok = reports.length > 0 && hardFailures.length === 0 && changedFlakes.length === 0 && !tooManyFlakes;

  return { totalRun, fallen, changedFlakes, hardFailures, tooManyFlakes, ok };
}

function escapeCell(text) {
  return String(text).replace(/[|<>*_`[\]\\]/gu, (char) => `\\${char}`);
}

export function formatSummary(evaluation, { label = "Playwright", maxFlakes = DEFAULT_MAX_FLAKES } = {}) {
  if (evaluation.totalRun === 0 && evaluation.fallen.length === 0) {
    return `### ${label}: no test report found`;
  }
  if (evaluation.fallen.length === 0) {
    return `### ${label}: all ${evaluation.totalRun} tests passed on the first attempt`;
  }
  const listed = evaluation.fallen.some((item) => item.isListed !== null);
  const lines = [
    `### ${label}: ${evaluation.fallen.length} / ${evaluation.totalRun} tests failed on the first attempt`,
    "",
    `| Test | First-attempt reason | Retry | Changed in PR |${listed ? " Known as unsteady |" : ""}`,
    `| --- | --- | --- | --- |${listed ? " --- |" : ""}`,
    ...evaluation.fallen.map((item) => {
      const retry = !item.retried ? "none" : item.passedOnRetry ? "passed on retry" : "failed again";
      const known = listed ? ` ${item.isListed ? "yes" : "**not listed**"} |` : "";
      return `| ${escapeCell(item.name)} | ${escapeCell(item.reason)} | ${retry} | ${item.isChangedSpec ? "**yes (strict)**" : "no"} |${known}`;
    }),
  ];
  if (evaluation.changedFlakes.length > 0) {
    lines.push("", "Failing job: tests in specs modified by this PR must pass on the first attempt.");
  }
  if (evaluation.tooManyFlakes) {
    lines.push("", `Failing job: ${evaluation.fallen.length} first-attempt failures reached the limit (${maxFlakes}).`);
  }
  return lines.join("\n");
}

function main() {
  const args = process.argv.slice(2);
  const reportPaths = [];
  let changedSpecs = [];
  let label = "Electron smoke";
  let maxFlakes = DEFAULT_MAX_FLAKES;
  let unsteady = null;

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--changed-specs") {
      changedSpecs = (args[++index] ?? "").split(/\s+/u).filter(Boolean);
    } else if (arg === "--label") {
      label = args[++index] ?? label;
    } else if (arg === "--max-flakes") {
      maxFlakes = Number(args[++index] ?? maxFlakes);
    } else if (arg === "--unsteady") {
      unsteady = readUnsteadyList(readFileSync(args[++index], "utf8"));
    } else {
      reportPaths.push(arg);
    }
  }

  const reports = reportPaths
    .filter((reportPath) => existsSync(reportPath))
    .map((reportPath) => JSON.parse(readFileSync(reportPath, "utf8")));

  const evaluation = evaluatePlaywrightReports(reports, { changedSpecs, maxFlakes, unsteady });
  const summary = formatSummary(evaluation, { label, maxFlakes });
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n\n`);
  }
  if (!evaluation.ok) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

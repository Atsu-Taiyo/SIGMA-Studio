import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePlaywrightReports, formatSummary, readUnsteadyList } from "./ci-summarize-playwright.mjs";

function makeReport(specs) {
  return { suites: [{ title: "", specs }] };
}

test("passes when all tests succeed on first attempt", () => {
  const report = makeReport([
    { file: "tests/electron/a.spec.ts", line: 10, title: "opens document", tests: [{ results: [{ status: "passed" }] }] },
  ]);
  const evaluation = evaluatePlaywrightReports([report]);
  assert.equal(evaluation.ok, true);
  assert.equal(evaluation.totalRun, 1);
  assert.equal(evaluation.fallen.length, 0);
});

test("tolerates a single unmodified flake that passes on retry and reports it", () => {
  const report = makeReport([
    {
      file: "tests/electron/replacement-keeps-typing.spec.ts",
      line: 163,
      title: "keeps typing",
      tests: [{ results: [{ status: "timedOut", error: { message: "Test timeout of 120000ms exceeded." } }, { status: "passed" }] }],
    },
  ]);
  const evaluation = evaluatePlaywrightReports([report], { changedSpecs: ["other.spec.ts"] });
  assert.equal(evaluation.ok, true);
  assert.equal(evaluation.fallen.length, 1);
  assert.match(formatSummary(evaluation), /passed on retry/u);
});

test("fails when a spec modified by the PR needed a retry", () => {
  const report = makeReport([
    {
      file: "tests/electron/list-items.spec.ts",
      line: 42,
      title: "indents nested list",
      tests: [{ results: [{ status: "failed", error: { message: "Expected 2, received 1" } }, { status: "passed" }] }],
    },
  ]);
  const evaluation = evaluatePlaywrightReports([report], { changedSpecs: ["list-items.spec.ts"] });
  assert.equal(evaluation.ok, false);
  assert.equal(evaluation.changedFlakes.length, 1);
});

test("fails when first-attempt flakes reach the threshold", () => {
  const specs = [1, 2, 3, 4].map((number) => ({
    file: `tests/electron/spec-${number}.spec.ts`,
    line: number,
    title: `case ${number}`,
    tests: [{ results: [{ status: "failed", error: { message: "boom" } }, { status: "passed" }] }],
  }));
  const evaluation = evaluatePlaywrightReports([makeReport(specs)], { maxFlakes: 4 });
  assert.equal(evaluation.ok, false);
  assert.equal(evaluation.tooManyFlakes, true);
});

test("says of each first-attempt failure whether the list of unsteady tests still waits for it", () => {
  const unsteady = readUnsteadyList([
    "## まだ直していない", "", "| 試験 | 原因 |", "| --- | --- |",
    "| `views.spec.ts` keeps the place | 動かし方が速すぎる |",
    "", "## 直した", "", "| `views.spec.ts` zooms in | #1 |",
  ].join("\n"));
  const flake = (title) => ({ file: "tests/e2e/views.spec.ts", line: 1, title, tests: [{ results: [{ status: "failed", error: { message: "boom" } }, { status: "passed" }] }] });
  const reports = [makeReport([flake("keeps the place (2 columns)"), flake("zooms in")])];

  const evaluation = evaluatePlaywrightReports(reports, { unsteady });
  assert.equal(evaluation.ok, true);
  assert.deepEqual(evaluation.fallen.map((item) => item.isListed), [true, false]);
  assert.match(formatSummary(evaluation), /keeps the place \(2 columns\) \| boom \| passed on retry \| no \| yes \|/u);
  assert.match(formatSummary(evaluation), /zooms in \| boom \| passed on retry \| no \| \*\*not listed\*\* \|/u);
  // Without a list, as for the Electron tests, the summary has no such column.
  assert.doesNotMatch(formatSummary(evaluatePlaywrightReports(reports)), /unsteady|listed/u);
});

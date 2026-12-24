import assert from "node:assert/strict";
import test from "node:test";
import { findTestsThatNeverRan } from "./check-electron-tests-ran.mjs";

function report(file, ...tests) {
  return {
    suites: [{
      title: file, file,
      specs: tests.map(([title, status, why]) => ({
        file, title, line: 1,
        tests: [{ annotations: why ? [{ type: "skip", description: why }] : [], results: [{ status }] }],
      })),
    }],
  };
}
const notRun = [{ file: "speed.spec.ts", reason: "by hand" }, { file: "a.spec.ts", title: "live:", reason: "costs money" }];

test("a test one job skips is fine when another job ran it, also when it failed there", () => {
  const reports = [report("a.spec.ts", ["mac keys", "skipped", "macOS only"]), report("a.spec.ts", ["mac keys", "failed"])];
  assert.deepEqual(findTestsThatNeverRan({ files: ["a.spec.ts"], reports, notRun }), []);
});

test("a test every job skipped is named with the reason it gave", () => {
  const reports = [report("a.spec.ts", ["opens", "passed"], ["compiles", "skipped", "no compiler"]), report("a.spec.ts", ["compiles", "skipped"])];
  assert.deepEqual(findTestsThatNeverRan({ files: ["a.spec.ts"], reports, notRun }), [{ name: "a.spec.ts:1 compiles", why: "no compiler" }]);
});

test("a file no job ran is named", () => {
  const missing = findTestsThatNeverRan({ files: ["a.spec.ts", "b.spec.ts"], reports: [report("a.spec.ts", ["opens", "passed"])], notRun });
  assert.deepEqual(missing.map(({ name }) => name), ["b.spec.ts"]);
});

test("only what has a reason may stay unrun: a whole file, or the tests of a title", () => {
  const reports = [report("a.spec.ts", ["live: the real model", "skipped"], ["opens", "skipped"])];
  const missing = findTestsThatNeverRan({ files: ["a.spec.ts", "speed.spec.ts"], reports, notRun });
  assert.deepEqual(missing.map(({ name }) => name), ["a.spec.ts:1 opens"]);
  // A reason for one test of a file is none for the file.
  assert.equal(findTestsThatNeverRan({ files: ["a.spec.ts"], reports: [], notRun }).length, 1);
});

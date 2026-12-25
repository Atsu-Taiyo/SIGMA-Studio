import assert from "node:assert/strict";
import test from "node:test";
import { findTestsThatNeverRan } from "./check-electron-tests-ran.mjs";

/** As Playwright's JSON reporter writes it. A test without a status was only listed, or not started any more. */
function report(...tests) {
  return {
    suites: tests.map(([file, title, status, why]) => ({
      title: file, file,
      specs: [{ file, title, line: 1, tests: [{ annotations: why ? [{ type: "skip", description: why }] : [], results: status ? [{ status }] : [] }] }],
    })),
  };
}
const notRun = [{ file: "speed.spec.ts", reason: "by hand" }, { file: "a.spec.ts", title: "live:", reason: "costs money" }];
/** Checks `reports` against a list of all that they name, and of `others`. */
function missing(reports, others = [], files = []) {
  const list = report(...[...reports.flatMap(({ suites }) => suites).map(({ file, specs: [{ title }] }) => [file, title]), ...others]);
  return findTestsThatNeverRan({ files, list, reports, notRun });
}

test("a test one job skips is fine when another job ran it, also when it failed there", () => {
  assert.deepEqual(missing([report(["a.spec.ts", "mac keys", "skipped", "macOS only"]), report(["a.spec.ts", "mac keys", "failed"])]), []);
});

test("a test every job skipped is named with the reason it gave", () => {
  const found = missing([report(["a.spec.ts", "opens", "passed"], ["b.spec.ts", "compiles", "skipped", "no compiler"])]);
  assert.deepEqual(found, [{ name: "b.spec.ts:1 compiles", why: "no compiler" }]);
});

test("one test that no report has is named, also when the others of its file ran", () => {
  const found = missing([report(["a.spec.ts", "opens", "passed"]), report(["a.spec.ts", "prints", "passed"])], [["a.spec.ts", "saves"]]);
  assert.deepEqual(found, [{ name: "a.spec.ts:1 saves", why: "どの組の記録にも無い" }]);
});

test("a test that was not started any more did not run", () => {
  assert.deepEqual(missing([report(["a.spec.ts", "opens", "passed"], ["a.spec.ts", "saves"])]).map(({ name }) => name), ["a.spec.ts:1 saves"]);
});

test("only what has a reason may stay unrun: a whole file, or the tests of a title", () => {
  const found = missing([report(["a.spec.ts", "live: the real model", "skipped"])], [["a.spec.ts", "opens"], ["speed.spec.ts", "10 pages"]]);
  assert.deepEqual(found.map(({ name }) => name), ["a.spec.ts:1 opens"]);
});

test("a spec file that the list leaves out is named, so an empty list passes nothing", () => {
  const ran = report(["a.spec.ts", "opens", "passed"]);
  assert.deepEqual(missing([ran], [], ["a.spec.ts", "b.spec.ts"]).map(({ name }) => name), ["b.spec.ts"]);
  assert.equal(findTestsThatNeverRan({ files: ["a.spec.ts"], list: {}, reports: [ran], notRun }).length, 1);
});

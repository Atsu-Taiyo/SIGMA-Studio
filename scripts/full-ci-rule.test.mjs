import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Each of these workflows decides by itself when to leave its long jobs out, and which runs a newer one replaces
// (docs/testing-strategy.md). If one of them decided differently, a release could go out without that part of the checks.
const [checks, ...others] = ["checks.yml", "browser.yml", "windows-font-check.yml"].map((file) => {
  const text = readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
  return {
    full: text.match(/\$\{\{ (github\.event_name != 'pull_request' \|\| .*?) \}\}/u)?.[1],
    group: text.match(/^ {2}group: [a-z-]+(\$\{\{.*\}\})$/mu)?.[1],
    replaced: text.match(/^ {2}cancel-in-progress: (.*)$/mu)?.[1],
  };
});

test("every workflow runs its full set, and replaces older runs, under the same conditions", () => {
  assert.match(checks.full, /integrate-.*release-.*full-ci/u);
  assert.ok(checks.group && checks.replaced);
  for (const other of others) assert.deepEqual(other, checks);
});

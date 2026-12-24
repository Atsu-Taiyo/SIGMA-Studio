import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const workflow = await readFile(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");

test("the platform matrix waits for sharing-server, full-ci-gate, and one idempotently prepared release", () => {
  const gateStart = workflow.indexOf("  full-ci-gate:");
  const prepareStart = workflow.indexOf("  prepare-release:", gateStart);
  const buildStart = workflow.indexOf("  release:", prepareStart);
  const gate = workflow.slice(gateStart, prepareStart);
  const prepare = workflow.slice(prepareStart, buildStart);
  const release = workflow.slice(buildStart);

  assert.notEqual(gateStart, -1);
  assert.notEqual(prepareStart, -1);
  assert.match(gate, /actions:\s*read/u);
  assert.match(gate, /node scripts\/check-release-full-ci\.mjs --sha "\$GITHUB_SHA"/u);
  assert.match(prepare, /needs: \[sharing-server, full-ci-gate\]/u);
  assert.match(prepare, /gh release view "\$RELEASE_TAG"/u);
  assert.match(prepare, /gh release create "\$RELEASE_TAG" --draft --generate-notes/u);
  assert.match(release, /needs: \[sharing-server, full-ci-gate, prepare-release\]/u);
  assert.match(release, /fail-fast: false/u);
  assert.match(release, /--publish always/u);
});

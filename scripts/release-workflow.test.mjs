import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const workflow = await readFile(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");

test("the platform matrix waits for one idempotently prepared release", () => {
  const prepareStart = workflow.indexOf("  prepare-release:");
  const buildStart = workflow.indexOf("  release:", prepareStart);
  const prepare = workflow.slice(prepareStart, buildStart);
  const release = workflow.slice(buildStart);

  assert.notEqual(prepareStart, -1);
  assert.match(prepare, /needs: sharing-server/u);
  assert.match(prepare, /gh release view "\$RELEASE_TAG"/u);
  assert.match(prepare, /gh release create "\$RELEASE_TAG" --draft --generate-notes/u);
  assert.match(release, /needs: \[sharing-server, prepare-release\]/u);
  assert.match(release, /fail-fast: false/u);
  assert.match(release, /--publish always/u);
});

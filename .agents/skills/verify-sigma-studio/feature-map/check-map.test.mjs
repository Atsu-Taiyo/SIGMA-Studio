import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { capture, changes, checkGuides, compare, map, select, validate } from "./check-map.mjs";

const guides = join(import.meta.dirname, "../features");
const docs = Object.fromEntries(readdirSync(guides).filter((p) => p.endsWith(".md"))
  .map((p) => [p, readFileSync(join(guides, p), "utf8")]));
const cli = "apps/desktop/cli/local.ts";
const first = map.features[0];
const ids = (plan) => plan.features.map((f) => f.id);

test("the existing user procedures remain canonical; no check is counted as executed", () => {
  const result = validate(map);
  assert.equal(result.guides, Object.keys(docs).length - 1);
  assert.equal(result.executed, false);
  const plan = select(map, [cli, "apps/desktop/electron/local-material-store.ts"]);
  assert.equal(plan.keepBaseline, "Required CI");
  for (const id of ["create-save-reopen", "cli-inline-reference", "cli-output-profiles"]) {
    const feature = plan.features.find((f) => f.id === id);
    assert(feature.example.command && feature.oracle && !feature.executed);
  }
});

test("index, actual file, heading and sub-feature drift are distinct errors", () => {
  const missing = { ...docs };
  delete missing[first.id + ".md"];
  assert.throws(() => checkGuides(map.features, missing), /guide file drift/);
  assert.throws(() => checkGuides(map.features, { ...docs, "README.md": "" }), /guide index drift/);
  const path = first.id + ".md";
  for (const [part, error] of [["## Gotchas", /headings/], [first.subFeatures[0], /sub-feature drift/]]) {
    assert.throws(() => checkGuides(map.features, { ...docs, [path]: docs[path].replaceAll(part, "changed") }), error);
  }
});

test("reject duplicate IDs, unowned journeys, dangling edges and dead regression anchors", () => {
  const reject = (patch, error) => assert.throws(() => validate({
    ...map, features: [{ ...first, ...patch }, ...map.features.slice(1)],
  }), error);
  reject({ id: map.features[1].id }, /duplicate/);
  reject({ subFeatures: map.features[1].subFeatures }, /duplicate/);
  reject({ owner: " " }, /missing owner/);
  reject({ entryPoints: [] }, /entryPoints/);
  reject({ oracle: "" }, /missing oracle/);
  reject({ alsoCheck: ["bad-id"] }, /invalid dependency/);
  reject({ relatedTests: ["apps/desktop/tests/electron/gone.spec.ts"] }, /missing test/);
  reject({ assertion: { ...first.assertion, contains: "no such assertion" } }, /assertion drift/);
  reject({ sourcePrefixes: ["apps/desktop/nonexistent-dir/"] }, /stale prefix/);
});

test("a new journey without a regression needs a reason and a real, unexpired UTC date", () => {
  const m = structuredClone(map);
  const f = m.features.find((row) => row.stage === "proposal");
  f.relatedTests = [];
  delete f.assertion;
  assert.throws(() => validate(m), /deferral/);
  f.deferred = { reason: "isolated fixture pending", until: "2027-02-29" };
  assert.throws(() => validate(m, "2027-02-01"), /deferral/);
  f.deferred.until = "2027-02-28";
  validate(m, "2027-02-28");
  assert.throws(() => validate(m, "2027-03-01"), /expired/);
});

test("old and new paths, dependencies, and old-only deletions survive a rename", () => {
  const old = structuredClone(map);
  old.features[0].sourcePrefixes = ["old dir/"];
  old.features[0].alsoCheck.push("pocket");
  const { paths, renames } = changes("R098\0old dir/name.ts\0" + cli + "\0D\0old dir/deleted.ts\0");
  assert.deepEqual(paths, ["old dir/name.ts", cli, "old dir/deleted.ts"]);
  const plan = select(map, paths, old, renames);
  assert.equal(plan.needsClassification.length, 0);
  for (const id of ["create-save-reopen", "pocket", "editing", "cli-inline-reference", "cli-output-profiles"])
    assert(ids(plan).includes(id));
  assert.deepEqual(plan.lostTargets, [first.id + ": pocket"]);
  assert(ids(select(map, ["old dir/deleted.ts"], old)).includes(first.id));
});

test("a mapped spec can move without losing its assertion; deletion cannot silently retire it", () => {
  const old = structuredClone(map);
  const f = old.features[0];
  const before = "old.spec.ts", after = first.assertion.file;
  f.relatedTests[f.relatedTests.indexOf(after)] = before;
  f.assertion.file = before;
  assert.deepEqual(select(map, [before, after], old, new Map([[before, after]])).lostTargets, []);
  assert.equal(select(map, [before], old).lostTargets.length, 2);
  old.features.push({ ...f, id: "retired" });
  assert(select(map, [before], old).lostTargets.includes("retired"));
});

test("unknown paths, missing baseline, shared schema, storage and print widen the plan", () => {
  for (const path of ["new/area.ts", "apps/desktop/src/lib/ai/sigma-doc-edit-schema.ts",
    "apps/desktop/electron/local-sigma-doc-store.ts", "apps/desktop/src/components/print/Surface.tsx"])
    assert.equal(ids(select(map, [path])).length, map.features.length);
  assert.deepEqual(select(map, ["new/area.ts"]).needsClassification, ["new/area.ts"]);
  assert.equal(ids(select(map, [cli], null)).length, map.features.length);
  assert.throws(() => select(map, []), /change paths/);
});

test("even a matching evidence fingerprint needs review; stale or dirty inputs never carry forward", () => {
  const file = join(guides, "README.md");
  const record = { ...capture(first.id, "synthetic-test", file, file), dirty: false };
  assert.deepEqual(compare(record, record), { status: "REVIEW_REQUIRED", accepted: false });
  for (const patch of [{ candidate: "other" }, { env: {} }, { inputs: {} }, { fixture: "new" },
    { artifacts: [] }, { dirty: true }, { boundary: "real" }, { accepted: true }])
    assert.deepEqual(compare(record, { ...record, ...patch }), { status: "STALE_OR_DIRTY", accepted: false });
  assert.equal(compare({ status: "PASS" }, record).accepted, false);
});

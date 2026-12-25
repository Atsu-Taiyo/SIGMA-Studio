import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { APP_OPENS_THE_FILE, findRepositoryReadingTests, selectRepositoryReadingTests } from "./repository-reading-tests.mjs";

const DESKTOP = fileURLToPath(new URL("../apps/desktop", import.meta.url));
const select = (files) => selectRepositoryReadingTests(Object.keys(files), (file) => files[file]);

test("finds the tests that open repository files, however they do it", () => {
  const found = findRepositoryReadingTests(DESKTOP);
  for (const file of [
    "src/app/has-selector-invalidation.test.ts", // by itself
    "src/components/ui/Toast.test.tsx", // through what tests share
    "scripts/build-chatgpt-plugin.test.ts", // through the script it checks
    "src/features/document/application/inline-rewrite.test.ts", // through the TypeScript compiler
    "electron/ai-resource-store.test.ts", // the app opens the official skills for it
  ]) assert.ok(found.includes(file), file);
});

test("leaves out the slow tests that keep to a temporary folder", () => {
  const found = findRepositoryReadingTests(DESKTOP);
  for (const file of ["electron/collaboration/refused-edits.test.ts", "electron/local-sigma-doc-store.test.ts"]) {
    assert.ok(existsSync(path.join(DESKTOP, file)), file);
    assert.equal(found.includes(file), false, file);
  }
});

test("a test counts when it can open a file and names a place in the repository, or no temporary folder", () => {
  const fs = 'import { readFileSync } from "node:fs";';
  assert.deepEqual(select({
    "a.test.ts": `${fs} readFileSync(path.join(process.cwd(), "src/a.css"));`,
    "b.test.ts": `${fs} readFileSync(new URL("./b.css", import.meta.url)); mkdtempSync(tmpdir());`,
    "c.test.ts": `${fs} readFileSync("DESIGN.md");`,
    "d.test.ts": `${fs} readFileSync(path.join(mkdtempSync(path.join(tmpdir(), "d-")), "saved.json"));`,
    "e.test.ts": 'import { value } from "./e"; const here = import.meta.url;',
    "tests/e2e/f.spec.ts": `${fs} readFileSync("DESIGN.md");`,
    "g.ts": `${fs} readFileSync("DESIGN.md");`,
  }), ["a.test.ts", "b.test.ts", "c.test.ts"]);
});

test("a test counts through a shared helper or a script, however deep, but not through the app's code", () => {
  const reads = 'import { readFileSync } from "node:fs"; readFileSync("DESIGN.md");';
  assert.deepEqual(select({
    "src/a.test.ts": 'import { styles } from "../tests/helpers/styles";',
    "tests/helpers/styles.ts": 'import { read } from "./read"; import { styles } from "./styles";',
    "tests/helpers/read.ts": `${reads} export * from "./styles";`,
    "scripts/pack.test.mjs": 'const { pack } = await import("./pack.mjs");',
    "scripts/pack.mjs": reads,
    "electron/store.test.ts": 'import { store } from "./store";',
    "electron/store.ts": reads,
  }), ["scripts/pack.test.mjs", "src/a.test.ts"]);
});

test("the tests named by hand exist", () => {
  assert.deepEqual(APP_OPENS_THE_FILE.filter((file) => !existsSync(path.join(DESKTOP, file))), []);
});

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { load } from "js-yaml";
import { ELECTRON_TEST_GROUPS, NOT_RUN_IN_CI, groupsRunning } from "../apps/desktop/tests/electron/groups.ts";

// Every real-app test has to run somewhere before a release. A file no group names runs on Linux by itself, so what is left
// to find here, in seconds and on every PR, is a test that its groups can only skip. What a tool or an option skips shows
// once it runs: check-electron-tests-ran.mjs, at the end of a full run.
const ts = createRequire(import.meta.url)("typescript-compiler-api");
const folder = new URL("../apps/desktop/tests/electron/", import.meta.url);
const read = (file) => readFileSync(new URL(file, folder), "utf8");
const files = readdirSync(folder, { recursive: true }).filter((file) => file.endsWith(".spec.ts"));
const platforms = { linux: "linux", macos: "darwin", windows: "win32" };
const systems = Object.keys(platforms);
const HOW = "どの組で流すかは apps/desktop/tests/electron/groups.ts に書きます。CI で流さないなら、同じファイルの NOT_RUN_IN_CI に理由を書いてください。";

/** The systems a `test.skip(…)` or `test.fixme(…)` skips on for certain. */
function systemsSkippedBy(call, source) {
  const condition = call.arguments[0]?.getText(source);
  if (condition === undefined || condition === "true") return systems;
  if (!condition.includes("process.platform")) return [];
  const [, operator, platform] = condition.match(/^process\.platform (===|!==) "(\w+)"$/u) ?? [];
  assert.ok(platform, `「${condition}」は、どの OS で飛ばすかを検査が読めません。process.platform === "win32" のような形だけで書いてください。`);
  return systems.filter((system) => (platforms[system] === platform) === (operator === "==="));
}

/** The tests a spec declares, each with the systems on which it, or a block around it, always skips. */
function declaredTests(text) {
  const source = ts.createSourceFile("spec.ts", text, ts.ScriptTarget.Latest, true);
  const tests = [];
  const visit = (node, around) => {
    const callee = ts.isCallExpression(node) ? node.expression.getText(source) : "";
    const isTest = /^test(?:\.(?:only|skip|fixme|fail))?$/u.test(callee);
    const isBlock = /^test\.describe(?:\.\w+)*$/u.test(callee);
    const declares = (isTest || isBlock) && node.arguments.length > 1 && ts.isFunctionLike(node.arguments.at(-1));
    const skips = /\.(?:skip|fixme)$/u.test(callee);
    if (skips && !declares) around.at(-1).push(...systemsSkippedBy(node, source));
    // A block's own `test.skip` counts for every test in it, also for those written above it.
    const inside = declares ? [...around, skips ? [...systems] : []] : around;
    if (declares && isTest) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      tests.push({ line, title: node.arguments[0].getText(source), around: inside });
    }
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(source, [[]]);
  return tests.map(({ line, title, around }) => ({ line, title, skipped: new Set(around.flat()) }));
}

const isListed = (file, title) => NOT_RUN_IN_CI.some((entry) => entry.file === file && title.includes(entry.title ?? ""));

function neverRuns(file, text) {
  return declaredTests(text).filter(({ title, skipped }) => !isListed(file, title) && groupsRunning(file)
    .filter(({ selected }) => selected === "all" || selected.some((part) => title.includes(part)))
    .every((group) => group.systems.every((system) => skipped.has(system))))
    .map(({ line, title }) => `${file}:${line} ${title}`);
}

test("every real-app test runs in a group whose system it does not skip", () => {
  assert.ok(files.length > 200);
  const nowhere = files.flatMap((file) => neverRuns(file, read(file)));
  assert.deepEqual(nowhere, [], `流れる組のどの OS でも飛ばされる試験があります:\n${nowhere.join("\n")}\n${HOW}`);
});

test("a test its groups can only skip is found, whatever skips it", () => {
  const macOnly = 'test.skip(process.platform !== "darwin", "⌘ only");';
  const body = "async () => {}";
  assert.deepEqual(neverRuns("new.spec.ts", `test("a", async () => { ${macOnly} });\ntest("b", ${body});`), ['new.spec.ts:1 "a"']);
  assert.deepEqual(neverRuns("new.spec.ts", `test("a", ${body});\n${macOnly}`), ['new.spec.ts:1 "a"']);
  assert.deepEqual(neverRuns("new.spec.ts", `test.describe("x", () => { ${macOnly} test("a", ${body}); });\ntest("b", ${body});`), ['new.spec.ts:1 "a"']);
  assert.deepEqual(neverRuns("new.spec.ts", `test.beforeEach(() => { ${macOnly} });\ntest("a", ${body});`), ['new.spec.ts:2 "a"']);
  assert.deepEqual(neverRuns("new.spec.ts", `test.fixme("a", ${body});\ntest("b", async () => { test.skip(); });`), ['new.spec.ts:1 "a"', 'new.spec.ts:2 "b"']);
  assert.deepEqual(neverRuns("new.spec.ts", 'test("a", async () => { test.skip(process.platform === "win32", "no colon"); });'), []);
  assert.deepEqual(neverRuns("new.spec.ts", `test("a", async () => { await test.step("one", ${body}); test.skip(!built, "Build first"); });`), []);
  // The same line is fine in a group that runs on macOS too.
  assert.deepEqual(neverRuns("chemical-insertion.spec.ts", `test("a", async () => { ${macOnly} });`), []);
  assert.throws(() => neverRuns("new.spec.ts", 'test("a", async () => { test.skip(["win32"].includes(process.platform)); });'), /検査が読めません/u);
});

test("the groups name files and tests that exist, and say why a test is not run", () => {
  const taken = Object.values(ELECTRON_TEST_GROUPS).flatMap(({ only = [] }) => only);
  assert.deepEqual(taken.filter((file, index) => taken.indexOf(file) !== index), [], "2つの組の only にあるファイル");
  for (const file of [...taken, ...NOT_RUN_IN_CI.map((entry) => entry.file)]) assert.ok(files.includes(file), `${file} がありません`);
  for (const { also = {} } of Object.values(ELECTRON_TEST_GROUPS)) {
    for (const [file, selected] of Object.entries(also)) {
      assert.ok(files.includes(file) && !taken.includes(file), `${file} は also に書けません`);
      const titles = declaredTests(read(file)).map(({ title }) => title);
      for (const part of selected === "all" ? [] : selected) assert.ok(titles.some((title) => title.includes(part)), `${file} に「${part}」の試験がありません`);
    }
  }
  for (const { file, reason } of NOT_RUN_IN_CI) assert.ok(reason.trim(), `${file} を流さない理由がありません`);
});

test("checks.yml runs every group on its systems, and Required CI and the last check wait for it", () => {
  const { jobs } = load(readFileSync(new URL("../.github/workflows/checks.yml", import.meta.url), "utf8"));
  const runners = { linux: "ubuntu-latest", macos: "macos-latest", windows: "windows-latest" };
  for (const [name, group] of Object.entries(ELECTRON_TEST_GROUPS)) {
    const job = jobs[name];
    assert.ok(job?.steps.some((step) => step.env?.SIGMA_ELECTRON_GROUP === name), `checks.yml のジョブ ${name} が、組 ${name} を流していません`);
    const machines = JSON.stringify([job["runs-on"], job.strategy?.matrix]);
    for (const system of group.systems) assert.ok(machines.includes(runners[system]), `${name} は ${system} で流れません`);
    for (const waiting of ["required-ci", "electron-tests-ran"]) assert.ok(jobs[waiting].needs.includes(name), `${waiting} が ${name} を待っていません`);
  }
  assert.ok(jobs["required-ci"].needs.includes("electron-tests-ran"));
});

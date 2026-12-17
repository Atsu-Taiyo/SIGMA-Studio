import { fileURLToPath } from "node:url";
import { load, dump } from "js-yaml";
import { symlink } from "node:fs/promises";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { createRequire } from "node:module";

const runFile = promisify(execFile);
const paths = [
  "package.json",
  "apps/desktop/package.json",
  "packages/viewer/package.json",
  "packages/editor/package.json",
  "tests/fixtures/editor-react18/package.json",
  "examples/editor-react19/package.json",
  "pnpm-lock.yaml",
];

function manifests(version) {
  const viewerDependency = { "@sigma-studio/viewer": version, katex: "^0.16.0" };
  const editorDependency = { "@sigma-studio/editor": version, react: "^18.3.1" };
  return {
    "package.json": { name: "workspace", private: true, version },
    "apps/desktop/package.json": { name: "desktop", private: true, version },
    "packages/viewer/package.json": { name: "@sigma-studio/viewer", version },
    "packages/editor/package.json": {
      name: "@sigma-studio/editor", version, dependencies: { ...viewerDependency },
    },
    "tests/fixtures/editor-react18/package.json": {
      name: "example", version: "0.0.0", private: true, dependencies: { ...editorDependency },
    },
    "examples/editor-react19/package.json": {
      name: "example19", version: "0.0.0", private: true, dependencies: { ...editorDependency },
    },
    "pnpm-lock.yaml": {
      lockfileVersion: '9.0',
      importers: Object.fromEntries([
        ["packages/editor", "@sigma-studio/viewer", "link:../viewer"],
        ["tests/fixtures/editor-react18", "@sigma-studio/editor", "link:../../../packages/editor"],
        ["examples/editor-react19", "@sigma-studio/editor", "link:../../packages/editor"],
      ].map(([location, name, link]) => [location, { dependencies: { [name]: { specifier: version, version: link } } }])),
      packages: { 'unrelated@7.8.9': { resolution: { integrity: "unchanged" } } },
    },
  };
}

async function fixture(t, initial = manifests("1.2.3")) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "sigma-release-version-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "scripts"));
  await symlink(fileURLToPath(new URL("../node_modules", import.meta.url)), path.join(root, "node_modules"), "dir");
  // Execute the real CLI source relative to a disposable repository. Tests never
  // write the checkout's manifests or duplicate the synchronization algorithm.
  for (const name of ["set-release-version.mjs", "sync-public-package-versions.mjs"]) {
    await copyFile(new URL(name, import.meta.url), path.join(root, "scripts", name));
  }
  for (const [name, value] of Object.entries(initial)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), name.endsWith(".yaml") ? dump(value) : `${JSON.stringify(value, null, 2)}\n`);
  }
  return {
    async run(script, ...args) {
      try {
        // CWD is deliberately outside the fixture; file locations belong to the
        // script, not whichever directory a contributor invokes Node from.
        const output = await runFile(process.execPath, [path.join(root, "scripts", script), ...args], {
          cwd: os.tmpdir(),
        });
        return { code: 0, ...output };
      } catch (error) {
        if (typeof error.code !== "number") throw error;
        return { code: error.code, stdout: error.stdout, stderr: error.stderr };
      }
    },
    async snapshot() {
      return Object.fromEntries(await Promise.all(paths.map(async (name) => [
        name, await readFile(path.join(root, name), "utf8"),
      ])));
    },
  };
}

function parseSnapshot(snapshot) {
  return Object.fromEntries(Object.entries(snapshot).map(([name, text]) => [name, name.endsWith(".yaml") ? load(text) : JSON.parse(text)]));
}

test("version check is read-only for an already synchronized repository", async (t) => {
  const repo = await fixture(t);
  const before = await repo.snapshot();
  assert.equal((await repo.run("sync-public-package-versions.mjs", "--check")).code, 0);
  assert.deepEqual(await repo.snapshot(), before);
  const sync = await repo.run("sync-public-package-versions.mjs");
  assert.equal(sync.code, 0, sync.stderr);
  assert.match(sync.stdout, /すでに/);
  assert.deepEqual(await repo.snapshot(), before);
});

test("check reports every stale package/dependency without writing; sync preserves unrelated fields", async (t) => {
  const initial = manifests("1.2.2");
  initial["package.json"].version = "1.2.3";
  initial["apps/desktop/package.json"].version = "1.2.3";
  const repo = await fixture(t, initial);
  const before = await repo.snapshot();
  const check = await repo.run("sync-public-package-versions.mjs", "--check");
  assert.equal(check.code, 1);
  assert.equal(check.stderr.split("\n").filter((line) => line.startsWith("- ")).length, 8);
  assert.deepEqual(await repo.snapshot(), before);

  const sync = await repo.run("sync-public-package-versions.mjs");
  assert.equal(sync.code, 0, sync.stderr);
  assert.deepEqual(parseSnapshot(await repo.snapshot()), manifests("1.2.3"));
  assert.equal((await repo.run("sync-public-package-versions.mjs", "--check")).code, 0);
});

test("root and desktop disagreement stops synchronization before any write", async (t) => {
  const initial = manifests("1.2.3");
  initial["apps/desktop/package.json"].version = "1.2.2";
  const repo = await fixture(t, initial);
  const before = await repo.snapshot();
  for (const args of [[], ["--check"]]) {
    const result = await repo.run("sync-public-package-versions.mjs", ...args);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /本体とルートのversionが一致していません/);
    assert.deepEqual(await repo.snapshot(), before);
  }
});

for (const [args, version] of [
  [["pr", "--pr", "925", "--year", "2026"], "0.2026.925"],
  [["0.2026.930"], "0.2026.930"],
  [["pr", "--pr", "1", "--year", "2027"], "0.2027.1"],
]) {
  test(`version:set ${args.join(" ")} synchronizes all manifests and dependency edges`, async (t) => {
    const repo = await fixture(t, manifests("0.557.0"));
    const result = await repo.run("set-release-version.mjs", ...args);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(parseSnapshot(await repo.snapshot()), manifests(version));
    assert.equal((await repo.run("sync-public-package-versions.mjs", "--check")).code, 0);
    assert.equal((await repo.run("set-release-version.mjs", "--verify")).code, 0);
  });
}

test("the move from 0.557.0 is upward and rewrites only the three lockfile specifiers", async (t) => {
  const repo = await fixture(t, manifests("0.557.0"));
  const before = await repo.snapshot();
  const result = await repo.run("set-release-version.mjs", "pr", "--pr", "916", "--year", "2026");
  assert.equal(result.code, 0, result.stderr);
  const after = await repo.snapshot();
  assert.deepEqual(parseSnapshot(after), manifests("0.2026.916"));
  const lines = [before["pnpm-lock.yaml"].split("\n"), after["pnpm-lock.yaml"].split("\n")];
  assert.equal(lines[0].length, lines[1].length);
  const changed = lines[0].flatMap((line, index) => line === lines[1][index] ? [] : [[line, lines[1][index]]]);
  assert.deepEqual(changed, Array.from({ length: 3 }, () => ["        specifier: 0.557.0", "        specifier: 0.2026.916"]));
});

for (const [current, args] of [
  ["1.2.3", []],
  ["1.2.3", ["invalid"]],
  ["1.2.3", ["patch"]],
  ["1.2.3", ["1.2.4"]],
  ["1.2.3", ["0.2026.0"]],
  ["1.2.3", ["0.26.5"]],
  ["1.2.3", ["pr", "--pr", "65536", "--year", "2026"]],
  ["1.2.3", ["pr", "--pr", "0", "--year", "2026"]],
  ["1.2.3", ["0.2026.925", "--pr", "925"]],
  // 1.2.3 is larger than any 0.<year>.<pr>; the Store, npm and the updater would refuse it.
  ["1.2.3", ["pr", "--pr", "925", "--year", "2026"]],
  ["0.2026.925", ["0.2026.925"]],
  ["0.2026.925", ["0.2026.924"]],
]) {
  test(`version:set ${args.join(" ") || "(nothing)"} from ${current} is rejected without modifying manifests`, async (t) => {
    const repo = await fixture(t, manifests(current));
    const before = await repo.snapshot();
    const result = await repo.run("set-release-version.mjs", ...args);
    assert.equal(result.code, 1);
    assert.deepEqual(await repo.snapshot(), before);
  });
}

test("--verify accepts only 0.<year>.<pr> with Store-sized parts", async (t) => {
  for (const [version, code] of [["0.2026.925", 0], ["0.557.0", 1], ["1.2.3", 1], ["0.2026.70000", 1]]) {
    const repo = await fixture(t, manifests(version));
    const result = await repo.run("set-release-version.mjs", "--verify");
    assert.equal(result.code, code, `${version}: ${result.stderr}`);
  }
});

test("help does not modify manifests", async (t) => {
  const repo = await fixture(t);
  const before = await repo.snapshot();
  const result = await repo.run("set-release-version.mjs", "--help");
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /使い方/);
  assert.deepEqual(await repo.snapshot(), before);
});

test("an invalid current root version is rejected by both commands before writing", async (t) => {
  const repo = await fixture(t, manifests("not-a-version"));
  const before = await repo.snapshot();
  for (const [script, ...args] of [
    ["sync-public-package-versions.mjs"], ["set-release-version.mjs", "pr", "--pr", "1", "--year", "2026"],
  ]) {
    const result = await repo.run(script, ...args);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /semverではありません/);
    assert.deepEqual(await repo.snapshot(), before);
  }
});

test("0.<year>.<pr> is newer than 0.557.0 for the updater, npm and release tags", async (t) => {
  // electron-updater decides with its own semver (AppUpdater: semver.gt(latest, current)).
  const semver = createRequire(new URL("../apps/desktop/node_modules/electron-updater/package.json", import.meta.url))("semver");
  for (const version of ["0.2026.916", "0.2026.65535", "0.2027.1"]) {
    assert.equal(semver.valid(version), version);
    assert.ok(semver.gt(version, "0.557.0"), version);
  }
  assert.ok(semver.gt("0.2026.917", "0.2026.916"));
  assert.ok(semver.gt("0.2027.1", "0.2026.65535"));

  // The collaboration deploy picks the newest tag with git's version sort.
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "sigma-release-tags-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => runFile("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);
  await git("init", "-q");
  await git("commit", "-q", "--allow-empty", "-m", "release");
  for (const tag of ["v0.99.0", "v0.557.0", "v0.2026.916", "v0.2026.98"]) await git("tag", tag);
  const { stdout } = await git("tag", "--list", "v*", "--sort=-v:refname");
  assert.deepEqual(stdout.trim().split("\n"), ["v0.2026.916", "v0.2026.98", "v0.557.0", "v0.99.0"]);
});

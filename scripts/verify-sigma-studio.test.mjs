// The verify-sigma-studio skill (`sigma-verify.mjs`) must delete and overwrite only what its own run made:
// never a person's edit to a tracked file, never a profile some other run or person put there, never
// anything outside tmp/verify/<run>. Every path that deletes or overwrites has a test here:
//   launch / launch --fresh / stop / a launch that fails / runs / evidence outputs / dialog --save / signals /
//   own-files.mjs / a profile used again / the app's downloads / the run record's run name.
// Each test copies the script into a throwaway Git checkout, so the real checkout is never touched.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../.agents/skills/verify-sigma-studio/scripts/sigma-verify.mjs", import.meta.url));
const SCRIPTS = path.dirname(SCRIPT);
const NEXT_ENV = "apps/desktop/next-env.d.ts";
const OWNER_NOTE = ".sigma-verify-owner.json";
// What is committed (as Next.js writes it), and what `next dev` writes over it (Next 16 keeps dev output in .next/dev).
const COMMITTED = spawnSync("git", ["show", `HEAD:${NEXT_ENV}`], { cwd: REPO_ROOT, encoding: "utf8" }).stdout;
const DEV_WRITTEN = COMMITTED.replaceAll("./.next/types/", "./.next/dev/types/");

function checkout(t) {
  const repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), "sigma-verify-cleanup-")));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const script = path.join(repo, ".agents/skills/verify-sigma-studio/scripts/sigma-verify.mjs");
  mkdirSync(path.dirname(script), { recursive: true });
  for (const name of readdirSync(SCRIPTS).filter((file) => file.endsWith(".mjs"))) cpSync(path.join(SCRIPTS, name), path.join(path.dirname(script), name));
  mkdirSync(path.join(repo, "apps/desktop"), { recursive: true });
  writeFileSync(path.join(repo, NEXT_ENV), COMMITTED);
  const git = (...args) => spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args], { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  git("add", NEXT_ENV);
  git("commit", "-q", "-m", "fixture");
  return {
    repo,
    nextEnv: () => readFileSync(path.join(repo, NEXT_ENV), "utf8"),
    setNextEnv: (text) => writeFileSync(path.join(repo, NEXT_ENV), text),
    nextEnvIsClean: () => git("diff", "--quiet", "--", NEXT_ENV).status === 0,
    scripts: path.dirname(script),
    runRoot: (run) => path.join(repo, "tmp/verify", run),
    profile: (run) => path.join(repo, "tmp/verify", run, "profile"),
    state: (run) => JSON.parse(readFileSync(path.join(repo, "tmp/verify", run, "state.json"), "utf8")),
    /**
     * A run as sigma-verify records it: a profile with materials in it and, unless `note` says otherwise,
     * the ownership note that launch writes, whose token the record keeps.
     */
    writeRun(run, state, { note = { run, token: "t-own" } } = {}) {
      const profile = path.join(repo, "tmp/verify", run, "profile");
      mkdirSync(path.join(profile, "data"), { recursive: true });
      writeFileSync(path.join(profile, "data/library.json"), "{}");
      if (note) writeFileSync(path.join(profile, OWNER_NOTE), JSON.stringify(note));
      writeFileSync(path.join(repo, "tmp/verify", run, "state.json"), JSON.stringify({ run, surface: "web", profileToken: "t-own", ...state }));
    },
    /**
     * A desktop build whose app never starts: Playwright here throws when asked to launch Electron, so a
     * desktop launch runs the driver up to the app's start and then fails ("Launch failed").
     */
    fakeDesktopApp() {
      for (const file of ["out/index.html", "dist-electron/main.cjs"]) dummy(path.join(repo, "apps/desktop", file));
      const playwright = path.join(repo, "apps/desktop/node_modules/@playwright/test");
      mkdirSync(playwright, { recursive: true });
      writeFileSync(path.join(playwright, "package.json"), JSON.stringify({ name: "@playwright/test", main: "index.js" }));
      writeFileSync(path.join(playwright, "index.js"), 'module.exports = { _electron: { launch: async () => { throw new Error("no app in this checkout"); } } };\n');
    },
    /**
     * A desktop build whose app starts: Playwright here hands back a stand-in Electron app, so the driver gets
     * ready and restart and dialog run as with the real app. Like the app, it writes its workspace record in its
     * data folder when it starts (following links, as the app's writes do), and its main process has the dialog
     * module that the stand-in pickers replace.
     */
    startingDesktopApp() {
      for (const file of ["out/index.html", "dist-electron/main.cjs"]) dummy(path.join(repo, "apps/desktop", file));
      writeFileSync(dummy(path.join(repo, "apps/desktop/tests/electron/session-prompts.ts")), "export async function handleSessionPrompts() {}\n");
      const playwright = path.join(repo, "apps/desktop/node_modules/@playwright/test");
      mkdirSync(playwright, { recursive: true });
      writeFileSync(path.join(playwright, "package.json"), JSON.stringify({ name: "@playwright/test", main: "index.js" }));
      writeFileSync(path.join(playwright, "index.js"), STARTING_APP);
    },
    /**
     * A pnpm on PATH whose `exec next dev` writes what next dev writes (through links, as next dev does), then
     * quits: next-env.d.ts in apps/desktop, and `dev/lock` in the output folder next.config.ts picks (`.next`, or
     * `$SIGMA_VERIFY_NEXT_DIR/dist`; the next.config.ts test below holds the real file to this). Next 16.4.6
     * clears dev/ at start but keeps its lock, cache and newer output, and writes its server's address into
     * dev/lock. The stand-in also leaves the variables it was given in `dev/env.txt`.
     */
    fakeNextDev() {
      const bin = path.join(repo, "fake-bin");
      mkdirSync(bin, { recursive: true });
      writeFileSync(path.join(bin, "pnpm"), [
        "#!/bin/sh",
        "printf '/// written by next dev\\n' > next-env.d.ts",
        'dist="${SIGMA_VERIFY_NEXT_DIR:+$SIGMA_VERIFY_NEXT_DIR/dist}"',
        'dist="${dist:-.next}"',
        `mkdir -p "$dist/dev" && printf 'written by next dev\\n' > "$dist/dev/lock"`,
        `printf 'SIGMA_VERIFY_NEXT_DIR=%s\\nNEXT_TELEMETRY_DISABLED=%s\\n' "$SIGMA_VERIFY_NEXT_DIR" "$NEXT_TELEMETRY_DISABLED" > "$dist/dev/env.txt"`,
        "exit 1",
        "",
      ].join("\n"), { mode: 0o755 });
      return { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    },
    cli(args, env = {}) {
      const childEnv = { ...process.env, ...env };
      if (!("SIGMA_VERIFY_RUN" in env)) delete childEnv.SIGMA_VERIFY_RUN;
      const result = spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: "utf8", env: childEnv });
      return { code: result.status, output: `${result.stdout}${result.stderr}` };
    },
  };
}

// The stand-in Electron app of startingDesktopApp().
const STARTING_APP = `const fs = require("node:fs");
const path = require("node:path");
const dialog = { showSaveDialog: async () => ({ canceled: true }), showOpenDialog: async () => ({ canceled: true, filePaths: [] }) };
class BrowserWindow { static getAllWindows() { return []; } }
// The title outside the editor is visible. An absent target must not match it.
const nodes = { ".editor": "body only", ".title": "title only" };
const located = (text) => ({
  first() { return this; }, nth(i) { return i === 0 ? this : located(); },
  waitFor: async () => {}, count: async () => Number(text !== undefined), text,
});
const page = {
  on() {}, waitForFunction: async () => {}, url: () => "file:///app/out/index.html",
  locator: (selector) => located(nodes[selector]), getByTestId: () => located(),
  getByText: (match) => located(Object.values(nodes).find((s) => match instanceof RegExp ? match.test(s) : s.includes(match))),
};
const expect = (target) => ({
  toContainText(text) { if (!target.text?.includes(text)) throw new Error("content mismatch"); },
  toBeVisible() { if (target.text === undefined) throw new Error("not visible"); },
  toBeHidden() { if (target.text !== undefined) throw new Error("not hidden"); },
  async toHaveCount(count) { if (await target.count() !== count) throw new Error("wrong count"); },
});
module.exports = { expect, _electron: { launch: async ({ env }) => {
  const data = path.join(env.SIGMA_STUDIO_USER_DATA_DIR, "data");
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, "workspace.json"), "written by the app\\n");
  const closed = [];
  return {
    process: () => ({ pid: process.pid, stdout: null, stderr: null }),
    on: (event, listener) => { if (event === "close") closed.push(listener); },
    evaluate: async (run, arg) => run({ app: { setPath() {}, getVersion: () => "0.0.0", getPath: () => env.SIGMA_STUDIO_USER_DATA_DIR }, dialog, BrowserWindow }, arg),
    firstWindow: async () => page,
    browserWindow: async () => ({ evaluate: async () => {} }),
    close: async () => { for (const listener of closed) listener(); },
  };
} } };
`;

test("assert checks text inside its locator, never a title elsewhere or an empty set of checks", async (t) => {
  const fixture = checkout(t);
  fixture.startingDesktopApp();
  try {
    const launch = fixture.cli(["launch", "--run", "mine"]);
    assert.equal(launch.code, 0, launch.output);
    for (const [args, expected] of [
      [["--selector", ".editor", "--nth", "0", "--text", "body only"], "pass"],
      [["--selector", ".editor", "--nth", "0", "--text", "title only"], "content mismatch"],
      [["--selector", ".missing", "--text", "body only"], "content mismatch"],
      [["--selector", ".missing"], "assert needs"],
      [["--selector", ".editor", "--text", ""], "assert needs"],
      [["--selector", ".editor", "--testid", "elsewhere", "--text", "body only"], "assert needs"],
      [["--selector", ".editor", "--visible", "--hidden"], "assert needs"],
      [["--selector", ".editor", "--count", ""], "assert needs"],
      [["--selector", ".editor", "--attr", "malformed"], "assert needs"],
      [["--seletor", ".editor", "--text", "title only"], "assert needs"],
      [["--selector", ".editor", "--selector", ".title", "--text", "title only"], "assert needs"],
      [["--name", ".editor", "--text", "title only"], "assert needs"],
      [["--within", " ", "--text", "title only"], "assert needs"],
      [[".editor", "--text", "title only"], "assert needs"],
      [["--selector", ".missing", "--count", "0", "--json", "--timeout", "200"], "pass"],
      [["--text", "/^title/", "--visible"], "pass"],
      [["--text", "absent", "--hidden"], "pass"],
      [["--text", "absent", "--count", "0"], "pass"],
      [["--text", "body only"], "pass"],
      [["--text", "absent"], "not visible"],
    ]) {
      await t.test(JSON.stringify(args), () => {
        const result = fixture.cli(["assert", "--run", "mine", ...args]);
        assert.equal(result.code, expected === "pass" ? 0 : 1, result.output);
        assert.ok(result.output.includes(expected), result.output);
      });
    }
  } finally {
    fixture.cli(["stop", "--run", "mine"]);
  }
});

function dummy(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "not the run's\n");
  return file;
}

const digest = (text) => createHash("sha256").update(text).digest("hex");

test("stop never writes next-env.d.ts back; it only reports that next dev changed it", (t) => {
  const fixture = checkout(t);
  fixture.setNextEnv(DEV_WRITTEN);
  fixture.writeRun("web", { status: "ready", nextEnvBefore: digest(COMMITTED) });
  const { code, output } = fixture.cli(["stop", "--run", "web"]);
  assert.equal(code, 0, output);
  assert.equal(fixture.nextEnv(), DEV_WRITTEN);
  assert.match(output, /"nextEnv": "changed since launch and left as is/);
  assert.equal(existsSync(path.join(fixture.runRoot("web"), "profile")), false);
});

test("stop says next-env.d.ts is unchanged when it matches the launch", (t) => {
  const fixture = checkout(t);
  fixture.writeRun("web", { status: "ready", nextEnvBefore: digest(COMMITTED) });
  const { code, output } = fixture.cli(["stop", "--run", "web"]);
  assert.equal(code, 0, output);
  assert.match(output, /"nextEnv": "unchanged"/);
  assert.ok(fixture.nextEnvIsClean(), output);
});

test("an edit made while next dev was starting stays, even when it was recorded as next dev's write", (t) => {
  // The previous version took the file at the first response as next dev's write and put the launch
  // content back when the file still matched it, so an edit made before that response was lost.
  const fixture = checkout(t);
  const edited = `${DEV_WRITTEN}// edited by hand before the first response\n`;
  fixture.setNextEnv(edited);
  fixture.writeRun("previous", { status: "ready", nextEnv: { before: COMMITTED, written: edited } });
  const previous = fixture.cli(["stop", "--run", "previous"]);
  assert.equal(previous.code, 0, previous.output);
  assert.equal(fixture.nextEnv(), edited);
  assert.match(previous.output, /"nextEnv": "not checked/);
  fixture.writeRun("current", { status: "ready", nextEnvBefore: digest(COMMITTED) });
  const current = fixture.cli(["stop", "--run", "current"]);
  assert.equal(current.code, 0, current.output);
  assert.equal(fixture.nextEnv(), edited);
});

test("stop keeps a person's edit to next-env.d.ts for a run recorded by the first version", (t) => {
  // The first version recorded only `restoreNextEnv: true` and ran `git checkout --` on any change.
  const fixture = checkout(t);
  const edited = `${COMMITTED}// edited by hand while the run was open\n`;
  fixture.setNextEnv(edited);
  fixture.writeRun("web", { status: "ready", restoreNextEnv: true });
  const { code, output } = fixture.cli(["stop", "--run", "web"]);
  assert.equal(code, 0, output);
  assert.equal(fixture.nextEnv(), edited);
});

test("stop leaves next-env.d.ts alone for a desktop run", (t) => {
  const fixture = checkout(t);
  const edited = `${COMMITTED}// edited by hand\n`;
  fixture.setNextEnv(edited);
  fixture.writeRun("desktop", { status: "ready", surface: "desktop" });
  const { code, output } = fixture.cli(["stop", "--run", "desktop"]);
  assert.equal(code, 0, output);
  assert.equal(fixture.nextEnv(), edited);
  assert.match(output, /"nextEnv": "untouched"/);
});

for (const run of ["..", ".", "../verify", "a/../..", "/tmp", ".hidden", "-x", "a\\b", ""]) {
  test(`run id ${JSON.stringify(run)} is refused before anything is deleted`, (t) => {
    const fixture = checkout(t);
    // `..` used to resolve its profile to tmp/profile, `.` to tmp/verify/profile (another run's folder).
    const outside = [
      dummy(path.join(fixture.repo, "tmp/profile/keep.txt")),
      dummy(path.join(fixture.repo, "tmp/verify/profile/keep.txt")),
      dummy(path.join(fixture.repo, "profile/keep.txt")),
    ];
    for (const args of [["stop", "--run", run], ["launch", "--fresh", "--run", run]]) {
      const { code, output } = fixture.cli(args);
      assert.notEqual(code, 0, `${args.join(" ")} should fail\n${output}`);
      assert.match(output, /Run id/, output);
    }
    const viaEnv = fixture.cli(["stop"], { SIGMA_VERIFY_RUN: run || ".." });
    assert.notEqual(viaEnv.code, 0, viaEnv.output);
    for (const file of outside) assert.ok(existsSync(file), `${file} was deleted`);
  });
}

test("a run folder that links outside tmp/verify is refused", { skip: process.platform === "win32" }, (t) => {
  const fixture = checkout(t);
  const elsewhere = path.join(fixture.repo, "elsewhere");
  const kept = dummy(path.join(elsewhere, "profile/keep.txt"));
  writeFileSync(path.join(elsewhere, "state.json"), JSON.stringify({ status: "ready", run: "linked", surface: "desktop" }));
  mkdirSync(path.join(fixture.repo, "tmp/verify"), { recursive: true });
  symlinkSync(elsewhere, fixture.runRoot("linked"));
  const { code, output } = fixture.cli(["stop", "--run", "linked"]);
  assert.notEqual(code, 0, output);
  assert.ok(existsSync(kept), output);
  assert.equal(JSON.parse(readFileSync(path.join(elsewhere, "state.json"), "utf8")).status, "ready");
});

for (const linked of ["tmp/verify", "tmp"]) {
  for (const recorded of [true, false]) {
    test(`${linked} that links outside the checkout is refused (${recorded ? "with" : "without"} a run record)`, { skip: process.platform === "win32" }, (t) => {
      const fixture = checkout(t);
      const elsewhere = path.join(fixture.repo, "..", `${path.basename(fixture.repo)}-elsewhere`);
      t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
      const runFolder = path.join(elsewhere, linked === "tmp" ? "verify/web" : "web");
      const kept = dummy(path.join(runFolder, "profile/keep.txt"));
      if (recorded) writeFileSync(path.join(runFolder, "state.json"), JSON.stringify({ status: "ready", run: "web", surface: "desktop" }));
      mkdirSync(path.dirname(path.join(fixture.repo, linked)), { recursive: true });
      symlinkSync(elsewhere, path.join(fixture.repo, linked));
      for (const args of [["stop", "--run", "web"], ["launch", "--fresh", "--run", "web"], ["runs"]]) {
        const { code, output } = fixture.cli(args);
        assert.notEqual(code, 0, `${args.join(" ")} should fail\n${output}`);
        assert.match(output, /is not a real folder of this checkout/, output);
        assert.ok(existsSync(kept), `${args.join(" ")} deleted ${kept}`);
      }
    });
  }
}

test("stop deletes nothing for a run it has no record of", (t) => {
  const fixture = checkout(t);
  const kept = dummy(path.join(fixture.runRoot("unknown"), "profile/keep.txt"));
  const { code, output } = fixture.cli(["stop", "--run", "unknown"]);
  assert.equal(code, 0, output);
  assert.match(output, /nothing was deleted/);
  assert.ok(existsSync(kept), output);
});

// A launch that gets as far as starting its driver, which then fails at once: the throwaway checkout has no
// Playwright, so the driver exits before it opens any browser. That is the "launch failed" path.
const FAILING_LAUNCH = ["launch", "--surface", "web", "--dev-url", "http://127.0.0.1:9"];

for (const fresh of [false, true]) {
  test(`launch${fresh ? " --fresh" : ""} refuses a profile it did not make and records nothing`, (t) => {
    // Reported for #559: a normal launch used to start on such a profile, fail, and leave a record that let
    // the next stop delete the profile and the materials in it.
    const fixture = checkout(t);
    const kept = dummy(path.join(fixture.profile("unknown"), "data/library.json"));
    const { code, output } = fixture.cli([...FAILING_LAUNCH, ...(fresh ? ["--fresh"] : []), "--run", "unknown"]);
    assert.notEqual(code, 0, output);
    assert.match(output, /was not made by sigma-verify for run "unknown"/);
    assert.equal(existsSync(path.join(fixture.runRoot("unknown"), "state.json")), false, "a record was written");
    const after = fixture.cli(["stop", "--run", "unknown"]);
    assert.equal(after.code, 0, after.output);
    assert.match(after.output, /nothing was deleted/);
    assert.equal(readFileSync(kept, "utf8"), "not the run's\n");
  });
}

test("launch refuses a profile whose ownership note names another run", (t) => {
  const fixture = checkout(t);
  fixture.writeRun("mine", { status: "stopped" }, { note: { run: "theirs", token: "t-own" } });
  for (const args of [[...FAILING_LAUNCH, "--run", "mine"], [...FAILING_LAUNCH, "--fresh", "--run", "mine"]]) {
    const { code, output } = fixture.cli(args);
    assert.notEqual(code, 0, output);
    assert.match(output, /was not made by sigma-verify for run "mine"/);
  }
  assert.ok(existsSync(path.join(fixture.profile("mine"), "data/library.json")));
  assert.equal(fixture.state("mine").status, "stopped");
});

test("launch refuses a profile left by an earlier version (no ownership note), even with a record", (t) => {
  const fixture = checkout(t);
  fixture.writeRun("old", { status: "failed", profileToken: undefined }, { note: null });
  const { code, output } = fixture.cli([...FAILING_LAUNCH, "--run", "old"]);
  assert.notEqual(code, 0, output);
  assert.equal(fixture.state("old").status, "failed");
  const stopped = fixture.cli(["stop", "--run", "old"]);
  assert.equal(stopped.code, 0, stopped.output);
  assert.match(stopped.output, /"profile": "kept: not made by this run/);
  assert.ok(existsSync(path.join(fixture.profile("old"), "data/library.json")));
});

for (const fresh of [false, true]) {
  test(`launch${fresh ? " --fresh" : ""} refuses a profile whose note names this run but whose token is not the record's`, (t) => {
    // Reported for #559: only the note's run name was checked, so launch rewrote the record with the note's
    // token, and --fresh deleted the profile on the note's word.
    const fixture = checkout(t);
    fixture.writeRun("mine", { status: "stopped", profileToken: "t-record" }, { note: { run: "mine", token: "t-note" } });
    const { code, output } = fixture.cli([...FAILING_LAUNCH, ...(fresh ? ["--fresh"] : []), "--run", "mine"]);
    assert.notEqual(code, 0, output);
    assert.match(output, /was not made by sigma-verify for run "mine".*Use another run name, or move it away yourself/s);
    assert.equal(fixture.state("mine").profileToken, "t-record");
    assert.equal(fixture.state("mine").status, "stopped");
    assert.ok(existsSync(path.join(fixture.profile("mine"), "data/library.json")));
  });
}

test("launch refuses a profile with this run's note when the run has no record", (t) => {
  const fixture = checkout(t);
  fixture.writeRun("mine", { status: "stopped" });
  rmSync(path.join(fixture.runRoot("mine"), "state.json"));
  for (const args of [FAILING_LAUNCH, [...FAILING_LAUNCH, "--fresh"]]) {
    const { code, output } = fixture.cli([...args, "--run", "mine"]);
    assert.notEqual(code, 0, output);
    assert.match(output, /was not made by sigma-verify for run "mine"/);
  }
  assert.equal(existsSync(path.join(fixture.runRoot("mine"), "state.json")), false);
  assert.ok(existsSync(path.join(fixture.profile("mine"), "data/library.json")));
});

test("a launch that fails leaves its own marked profile, and stop removes only that", (t) => {
  const fixture = checkout(t);
  const beside = dummy(path.join(fixture.runRoot("failing"), "keep.txt"));
  const { code, output } = fixture.cli([...FAILING_LAUNCH, "--run", "failing"]);
  assert.notEqual(code, 0, output);
  assert.match(output, /Launch failed/);
  const state = fixture.state("failing");
  const note = JSON.parse(readFileSync(path.join(fixture.profile("failing"), OWNER_NOTE), "utf8"));
  assert.equal(note.run, "failing");
  assert.match(state.profileToken, /^[0-9a-f]{32}$/);
  assert.equal(note.token, state.profileToken);
  const stopped = fixture.cli(["stop", "--run", "failing"]);
  assert.equal(stopped.code, 0, stopped.output);
  assert.match(stopped.output, /"profile": "removed"/);
  assert.equal(existsSync(fixture.profile("failing")), false);
  assert.ok(existsSync(beside));
  assert.ok(existsSync(path.join(fixture.runRoot("failing"), "evidence/logs/driver.log")));
});

test("launch --fresh replaces only its own marked profile, with a new token", (t) => {
  const fixture = checkout(t);
  fixture.writeRun("again", { status: "stopped" });
  const { code, output } = fixture.cli([...FAILING_LAUNCH, "--fresh", "--run", "again"]);
  assert.notEqual(code, 0, output);
  assert.equal(existsSync(path.join(fixture.profile("again"), "data/library.json")), false);
  const token = fixture.state("again").profileToken;
  assert.notEqual(token, "t-own");
  assert.equal(JSON.parse(readFileSync(path.join(fixture.profile("again"), OWNER_NOTE), "utf8")).token, token);
});

test("launch without --fresh keeps using its own marked profile", (t) => {
  const fixture = checkout(t);
  fixture.writeRun("again", { status: "stopped" });
  const { code, output } = fixture.cli([...FAILING_LAUNCH, "--run", "again"]);
  assert.notEqual(code, 0, output);
  assert.ok(existsSync(path.join(fixture.profile("again"), "data/library.json")));
  assert.equal(fixture.state("again").profileToken, "t-own");
});

for (const [name, setup] of [
  ["the ownership note is missing", { note: null }],
  ["the note names another run", { note: { run: "other", token: "t-own" } }],
  ["the note's token is not the record's", { note: { run: "kept", token: "someone-else" } }],
  ["the record has no token (an earlier version)", { state: { profileToken: undefined } }],
]) {
  test(`stop keeps a profile when ${name}`, (t) => {
    const fixture = checkout(t);
    fixture.writeRun("kept", { status: "failed", ...setup.state }, "note" in setup ? { note: setup.note } : {});
    const { code, output } = fixture.cli(["stop", "--run", "kept"]);
    assert.equal(code, 0, output);
    assert.match(output, /"profileRemoved": false/);
    assert.match(output, /"profile": "kept: not made by this run/);
    assert.ok(existsSync(path.join(fixture.profile("kept"), "data/library.json")));
  });
}

test("stop removes a profile whose note matches the record", (t) => {
  const fixture = checkout(t);
  fixture.writeRun("mine", { status: "failed" });
  const { code, output } = fixture.cli(["stop", "--run", "mine"]);
  assert.equal(code, 0, output);
  assert.match(output, /"profileRemoved": true/);
  assert.equal(existsSync(fixture.profile("mine")), false);
});

test("stop --keep-profile removes nothing", (t) => {
  const fixture = checkout(t);
  fixture.writeRun("mine", { status: "failed" });
  const { code, output } = fixture.cli(["stop", "--run", "mine", "--keep-profile"]);
  assert.equal(code, 0, output);
  assert.ok(existsSync(path.join(fixture.profile("mine"), "data/library.json")));
});

test("a profile that is a link is left alone, not followed and not unlinked", { skip: process.platform === "win32" }, (t) => {
  const fixture = checkout(t);
  const elsewhere = path.join(fixture.repo, "elsewhere");
  const kept = dummy(path.join(elsewhere, "keep.txt"));
  writeFileSync(path.join(elsewhere, OWNER_NOTE), JSON.stringify({ run: "desktop", token: "t-own" }));
  mkdirSync(fixture.runRoot("desktop"), { recursive: true });
  writeFileSync(path.join(fixture.runRoot("desktop"), "state.json"), JSON.stringify({ status: "ready", run: "desktop", surface: "desktop", profileToken: "t-own" }));
  symlinkSync(elsewhere, fixture.profile("desktop"));
  const { code, output } = fixture.cli(["stop", "--run", "desktop"]);
  assert.equal(code, 0, output);
  assert.ok(existsSync(kept), output);
  assert.ok(lstatSync(fixture.profile("desktop")).isSymbolicLink(), output);
  const launched = fixture.cli([...FAILING_LAUNCH, "--run", "desktop"]);
  assert.notEqual(launched.code, 0, launched.output);
  assert.match(launched.output, /was not made by sigma-verify/);
  assert.ok(existsSync(kept));
});

test("stop does not signal the recorded processes of a run that already stopped", { skip: process.platform === "win32" }, async (t) => {
  // After a stop the pids in state.json may belong to someone else's processes.
  const fixture = checkout(t);
  const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => bystander.kill("SIGKILL"));
  fixture.writeRun("old", { status: "stopped", surface: "desktop", driverPid: bystander.pid, appPid: bystander.pid });
  const { code, output } = fixture.cli(["stop", "--run", "old"]);
  assert.equal(code, 0, output);
  const exited = once(bystander, "exit").then(() => true);
  const stillRunning = new Promise((resolve) => setTimeout(() => resolve(false), 500));
  assert.equal(await Promise.race([exited, stillRunning]), false, "a process of a stopped run was signalled");
});

test("stop does not signal a live recorded pid that is not this run's process", { skip: process.platform === "win32" }, async (t) => {
  // A run that died without a stop keeps "ready" and its pids; by now another program may hold them.
  const fixture = checkout(t);
  const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => bystander.kill("SIGKILL"));
  fixture.writeRun("crashed", { status: "ready", surface: "web", baseUrl: "http://127.0.0.1:45678", driverPid: bystander.pid, appPid: bystander.pid, webServerPid: bystander.pid });
  const { code, output } = fixture.cli(["stop", "--run", "crashed"]);
  assert.equal(code, 0, output);
  assert.match(output, new RegExp(`pid ${bystander.pid}.*not signalled`));
  const exited = once(bystander, "exit").then(() => true);
  const stillRunning = new Promise((resolve) => setTimeout(() => resolve(false), 500));
  assert.equal(await Promise.race([exited, stillRunning]), false, "a process that is not the run's was signalled");
});

// What sigma-verify records about a process it started: when it began, as `ps` prints it.
function started(pid) {
  return spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).stdout.trim();
}

// A stand-in for one of a run's processes. It ignores the driver's stop request, so only SIGTERM ends it.
async function stayingProcess(t, { args = [], owner } = {}) {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", ...args], {
    stdio: "ignore", env: { ...process.env, ...(owner ? { SIGMA_VERIFY_OWNER: owner } : {}) },
  });
  t.after(() => child.kill("SIGKILL"));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const exited = once(child, "exit").then(([, signal]) => signal);
  return { pid: child.pid, signalled: () => Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve(null), 1_000))]) };
}

const UNIX = { skip: !["darwin", "linux"].includes(process.platform) };

test("stop signals a recorded process that started at the recorded time with this launch's owner mark", UNIX, async (t) => {
  const fixture = checkout(t);
  const driver = await stayingProcess(t, { owner: "stuck:t-own" });
  const app = await stayingProcess(t, { owner: "stuck:t-own" });
  fixture.writeRun("stuck", { status: "ready", surface: "desktop", driverPid: driver.pid, driverStarted: started(driver.pid), appPid: app.pid, appStarted: started(app.pid) });
  const { code, output } = fixture.cli(["stop", "--run", "stuck"]);
  assert.equal(code, 0, output);
  assert.equal(await driver.signalled(), "SIGTERM");
  assert.equal(await app.signalled(), "SIGTERM");
});

for (const [name, setup] of [
  // Reported for #559: the driver's command line alone (`sigma-verify.mjs __driver <run>`) was taken as proof.
  ["has the run's driver command line but not its owner mark", (fixture) => ({ args: [path.join(fixture.repo, ".agents/skills/verify-sigma-studio/scripts/sigma-verify.mjs"), "__driver", "stuck", "{}"], field: "driver" })],
  // Reported for #559: any app of this checkout matched, so another run's app was stopped too.
  ["is another run's app from this checkout", (fixture) => ({ args: [path.join(fixture.repo, "apps/desktop")], owner: "other:t-other", field: "app" })],
  ["carries the mark but started at another time (its number was handed on)", () => ({ owner: "stuck:t-own", field: "app", startedAt: "Thu Jan  1 00:00:00 1970" })],
  ["carries the mark of an earlier launch of this run", () => ({ owner: "stuck:t-earlier", field: "app" })],
]) {
  test(`stop does not signal a recorded process that ${name}`, UNIX, async (t) => {
    const fixture = checkout(t);
    const { args, owner, field, startedAt } = setup(fixture);
    const bystander = await stayingProcess(t, { args, owner });
    fixture.writeRun("stuck", { status: "ready", surface: "desktop", [`${field}Pid`]: bystander.pid, [`${field}Started`]: startedAt ?? started(bystander.pid) });
    const { code, output } = fixture.cli(["stop", "--run", "stuck"]);
    assert.equal(code, 0, output);
    assert.match(output, new RegExp(`pid ${bystander.pid}.*not signalled`));
    assert.equal(await bystander.signalled(), null, "a process that is not this run's was signalled");
  });
}

test("stop does not signal a recorded process of a run recorded without start times (an earlier version)", UNIX, async (t) => {
  const fixture = checkout(t);
  const app = await stayingProcess(t, { owner: "stuck:t-own" });
  fixture.writeRun("stuck", { status: "ready", surface: "desktop", appPid: app.pid });
  const { code, output } = fixture.cli(["stop", "--run", "stuck"]);
  assert.equal(code, 0, output);
  assert.equal(await app.signalled(), null);
});

function tree(root) {
  const entries = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name);
      const stats = lstatSync(file);
      const key = path.relative(root, file);
      if (stats.isDirectory()) { entries[key] = "dir"; walk(file); } else entries[key] = stats.isFile() ? digest(readFileSync(file)) : "link";
    }
  };
  walk(root);
  return entries;
}

test("runs changes nothing, not even for runs it cannot read", { skip: process.platform === "win32" }, (t) => {
  const fixture = checkout(t);
  fixture.writeRun("mine", { status: "failed" });
  dummy(path.join(fixture.profile("unknown"), "data/library.json"));
  fixture.writeRun("old", { status: "stopped", profileToken: undefined }, { note: null });
  mkdirSync(fixture.runRoot("linked"), { recursive: true });
  symlinkSync(path.join(fixture.repo, "apps"), path.join(fixture.runRoot("linked"), "evidence"));
  const before = tree(path.join(fixture.repo, "tmp"));
  const { code, output } = fixture.cli(["runs"]);
  assert.equal(code, 0, output);
  const listed = Object.fromEntries(JSON.parse(output).map((entry) => [entry.run, entry.status]));
  assert.equal(listed.linked, "refused");
  assert.deepEqual(tree(path.join(fixture.repo, "tmp")), before);
});

for (const [command, args] of [
  ["screenshot", ["--out", "../../outside.png"]],
  ["screenshot", ["--out", "/tmp/sigma-verify-outside.png"]],
  ["snapshot", ["--out", "../state.json"]],
  ["pdf", ["--file", "x.pdf", "--render", "../profile/page"]],
  ["dialog", ["--save", "evidence:../state.json"]],
]) {
  test(`${command} ${args.join(" ")} is refused: outputs stay in the evidence folder`, (t) => {
    const fixture = checkout(t);
    fixture.writeRun("mine", { status: "ready" });
    const state = readFileSync(path.join(fixture.runRoot("mine"), "state.json"), "utf8");
    const { code, output } = fixture.cli([command, ...args, "--run", "mine"]);
    assert.notEqual(code, 0, output);
    assert.match(output, /Evidence names must stay inside/);
    assert.equal(readFileSync(path.join(fixture.runRoot("mine"), "state.json"), "utf8"), state);
  });
}

test("an evidence folder that links elsewhere is refused before anything is written", { skip: process.platform === "win32" }, (t) => {
  const fixture = checkout(t);
  fixture.writeRun("mine", { status: "ready" });
  const elsewhere = path.join(fixture.repo, "elsewhere");
  const kept = dummy(path.join(elsewhere, "shot.png"));
  symlinkSync(elsewhere, path.join(fixture.runRoot("mine"), "evidence"));
  for (const args of [["screenshot", "--out", "shot.png"], ["stop"]]) {
    const { code, output } = fixture.cli([...args, "--run", "mine"]);
    assert.notEqual(code, 0, output);
    assert.match(output, /is not a real folder of this checkout/);
  }
  assert.equal(readFileSync(kept, "utf8"), "not the run's\n");
  assert.deepEqual(readdirSync(elsewhere), ["shot.png"]);
});

test("an output that is a link is not written through", { skip: process.platform === "win32" }, (t) => {
  const fixture = checkout(t);
  fixture.writeRun("mine", { status: "ready" });
  const kept = dummy(path.join(fixture.repo, "notes/lesson.sigma"));
  mkdirSync(path.join(fixture.runRoot("mine"), "evidence"), { recursive: true });
  symlinkSync(kept, path.join(fixture.runRoot("mine"), "evidence/shot.png"));
  const { code, output } = fixture.cli(["screenshot", "--out", "shot.png", "--run", "mine"]);
  assert.notEqual(code, 0, output);
  assert.match(output, /not a plain file/);
  assert.equal(readFileSync(kept, "utf8"), "not the run's\n");
});

test("a run record that is a link is neither read nor written", { skip: process.platform === "win32" }, (t) => {
  const fixture = checkout(t);
  const elsewhere = path.join(fixture.repo, "elsewhere.json");
  const record = JSON.stringify({ status: "failed", run: "mine", surface: "desktop", profileToken: "t-own" });
  writeFileSync(elsewhere, record);
  fixture.writeRun("mine", { status: "failed" });
  rmSync(path.join(fixture.runRoot("mine"), "state.json"));
  symlinkSync(elsewhere, path.join(fixture.runRoot("mine"), "state.json"));
  for (const args of [["stop"], [...FAILING_LAUNCH]]) {
    const { code, output } = fixture.cli([...args, "--run", "mine"]);
    assert.notEqual(code, 0, output);
    assert.match(output, /not a plain file/);
  }
  assert.equal(readFileSync(elsewhere, "utf8"), record);
  assert.ok(existsSync(path.join(fixture.profile("mine"), "data/library.json")));
});

test("the command log is never appended through a link", { skip: process.platform === "win32" }, (t) => {
  // Reported for #559: commands.log and driver.log were appended to without checking for a link.
  const fixture = checkout(t);
  fixture.writeRun("mine", { status: "failed" });
  const kept = dummy(path.join(fixture.repo, "notes/lesson.txt"));
  mkdirSync(path.join(fixture.runRoot("mine"), "evidence"), { recursive: true });
  symlinkSync(kept, path.join(fixture.runRoot("mine"), "evidence/commands.log"));
  const { output } = fixture.cli(["stop", "--run", "mine"]);
  assert.match(output, /not a plain file/);
  assert.equal(readFileSync(kept, "utf8"), "not the run's\n");
});

test("launch stops before making anything when the driver log is a link", { skip: process.platform === "win32" }, (t) => {
  const fixture = checkout(t);
  const kept = dummy(path.join(fixture.repo, "notes/lesson.txt"));
  mkdirSync(path.join(fixture.runRoot("mine"), "evidence/logs"), { recursive: true });
  symlinkSync(kept, path.join(fixture.runRoot("mine"), "evidence/logs/driver.log"));
  const { code, output } = fixture.cli([...FAILING_LAUNCH, "--run", "mine"]);
  assert.notEqual(code, 0, output);
  assert.match(output, /not a plain file/);
  assert.equal(readFileSync(kept, "utf8"), "not the run's\n");
  assert.equal(existsSync(fixture.profile("mine")), false);
  assert.equal(existsSync(path.join(fixture.runRoot("mine"), "state.json")), false);
});

test("dialog --save checks a plain path inside the evidence folder like an evidence: name", { skip: process.platform === "win32" }, (t) => {
  // Reported for #559: only evidence:<name> was checked for links; the same place written as a path was not.
  const fixture = checkout(t);
  fixture.writeRun("mine", { status: "ready" });
  const kept = dummy(path.join(fixture.repo, "notes/lesson.sigma"));
  mkdirSync(path.join(fixture.runRoot("mine"), "evidence"), { recursive: true });
  const link = path.join(fixture.runRoot("mine"), "evidence/export.pdf");
  symlinkSync(kept, link);
  for (const save of [link, "evidence:export.pdf"]) {
    const { code, output } = fixture.cli(["dialog", "--save", save, "--run", "mine"]);
    assert.notEqual(code, 0, output);
    assert.match(output, /not a plain file/);
  }
  assert.equal(readFileSync(kept, "utf8"), "not the run's\n");
});

test("dialog --save refuses an existing file outside the evidence folder", (t) => {
  // The stand-in save picker answers at once, so the app would replace the file without asking.
  const fixture = checkout(t);
  fixture.writeRun("mine", { status: "ready" });
  const kept = dummy(path.join(fixture.repo, "notes/lesson.sigma"));
  const { code, output } = fixture.cli(["dialog", "--save", kept, "--run", "mine"]);
  assert.notEqual(code, 0, output);
  assert.match(output, /already exists/);
  assert.equal(readFileSync(kept, "utf8"), "not the run's\n");
});

// ---------- Names the app writes for the stand-in save dialog's answer ----------

const LINKS = { skip: process.platform === "win32" };

test("dialog --save refuses an answer whose PDF name (.pdf added) already exists outside the evidence folder", (t) => {
  // Reported for #559: only the answer was checked, but a PDF export writes the answer with .pdf added.
  const fixture = checkout(t);
  fixture.writeRun("mine", { status: "ready" });
  const kept = dummy(path.join(fixture.repo, "notes/report.pdf"));
  const { code, output } = fixture.cli(["dialog", "--save", path.join(fixture.repo, "notes/report"), "--run", "mine"]);
  assert.notEqual(code, 0, output);
  assert.match(output, /report\.pdf already exists.*adds \.pdf/);
  assert.equal(readFileSync(kept, "utf8"), "not the run's\n");
});

for (const [name, place] of [["a link", (kept, target) => symlinkSync(kept, target)], ["a hard link", (kept, target) => linkSync(kept, target)]]) {
  test(`dialog --save refuses an answer in the evidence folder whose PDF name is ${name}`, LINKS, (t) => {
    const fixture = checkout(t);
    fixture.writeRun("mine", { status: "ready" });
    const kept = dummy(path.join(fixture.repo, "notes/lesson.pdf"));
    const evidence = path.join(fixture.runRoot("mine"), "evidence");
    mkdirSync(evidence, { recursive: true });
    place(kept, path.join(evidence, "report.pdf"));
    for (const save of ["evidence:report", path.join(evidence, "report")]) {
      const { code, output } = fixture.cli(["dialog", "--save", save, "--run", "mine"]);
      assert.notEqual(code, 0, output);
      assert.match(output, /report\.pdf (is not a plain file|has another name)/);
    }
    assert.equal(readFileSync(kept, "utf8"), "not the run's\n");
  });
}

test("the stand-in save dialog checks every name the app writes for an answer (the app's own function)", async () => {
  // The app's PDF name and the tool's list come from two files; this runs both on the same answers.
  const { ensurePdfFilePath } = await import(pathToFileURL(path.join(REPO_ROOT, "apps/desktop/electron/pdf-file-path.ts")).href);
  const { ensureTexZipFilePath } = await import(pathToFileURL(path.join(REPO_ROOT, "apps/desktop/electron/tex-file-path.ts")).href);
  const { namesTheAppMayWrite } = await import(pathToFileURL(path.join(SCRIPTS, "app-save-names.mjs")).href);
  for (const answer of ["/a/report", "/a/report.pdf", "/a/report.PDF", "/a/report.zip", "/a/report.ZIP", "/a/report.sigma", "/a/report.pdf.sigma", "/a/report.", "/a/.pdf", "/a/.zip"]) {
    const names = namesTheAppMayWrite(answer);
    assert.ok(names.includes(answer), `${answer}: a SigmaDoc save writes the answer as it is`);
    assert.ok(names.includes(ensurePdfFilePath(answer)), `${answer}: a PDF export writes ${ensurePdfFilePath(answer)}`);
    assert.ok(names.includes(ensureTexZipFilePath(answer)), `${answer}: a TeX export writes ${ensureTexZipFilePath(answer)}`);
  }
  // The app's save dialogs, and what each writes, are the ones app-save-names.mjs knows. A new one fails here.
  const electron = path.join(REPO_ROOT, "apps/desktop/electron");
  const dialogs = [];
  for (const file of readdirSync(electron, { recursive: true }).filter((name) => /\.ts$/.test(name) && !/\.test\.ts$/.test(name))) {
    walk(parse(path.join(electron, file)), (node, source) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "showSaveDialog") {
        dialogs.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
      }
    });
  }
  assert.deepEqual(dialogs.map((site) => site.replace(/:\d+$/, "")), ["ipc/diagnostics.ts", "ipc/diagnostics.ts", "ipc/file.ts", "ipc/file.ts", "ipc/file.ts"],
    `a save dialog was added or moved (${dialogs.join(", ")}): check the name it writes, then update app-save-names.mjs and this test`);
  const fileIpc = parse(path.join(electron, "ipc/file.ts"));
  for (const [module, name, what] of [["../pdf-file-path", "ensurePdfFilePath", "PDF"], ["../tex-file-path", "ensureTexZipFilePath", "TeX"]]) {
    const imported = moduleUses(fileIpc).filter((use) => use.module === module).flatMap((use) => use.names);
    assert.deepEqual(imported, [name], `the ${what} export names its file with apps/desktop/electron/${module.slice(3)}.ts`);
    const ownCopies = [];
    walk(fileIpc, (node) => {
      if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name?.getText?.(fileIpc) === name) ownCopies.push(node);
    });
    assert.deepEqual(ownCopies, [], `ipc/file.ts has its own copy of ${name}`);
  }
  // The log export (Help > Export Logs…) adds ".zip" with the TeX export's function.
  const diagnosticsIpc = parse(path.join(electron, "ipc/diagnostics.ts"));
  assert.deepEqual(moduleUses(diagnosticsIpc).filter((use) => use.module === "../tex-file-path").flatMap((use) => use.names), ["ensureTexZipFilePath"],
    "the log export names its file with apps/desktop/electron/tex-file-path.ts");
});

// ---------- The run record names the run ----------

for (const [name, recorded] of [["names another run", "other"], ["names no run", undefined]]) {
  test(`stop, launch and doctor use nothing from a record that ${name}`, UNIX, async (t) => {
    // Reported for #559: stop built the owner mark from the record's run, not from the run it was asked to
    // stop, so a record copied from another run's folder let it signal that run's processes.
    const fixture = checkout(t);
    const app = await stayingProcess(t, { owner: `${recorded}:t-own` });
    fixture.writeRun("mine", { run: recorded, status: "ready", surface: "desktop", appPid: app.pid, appStarted: started(app.pid) });
    const record = readFileSync(path.join(fixture.runRoot("mine"), "state.json"), "utf8");
    const results = [["stop"], FAILING_LAUNCH, [...FAILING_LAUNCH, "--fresh"], ["doctor"]].map((args) => fixture.cli([...args, "--run", "mine"]));
    assert.equal(await app.signalled(), null, "a process recorded under another run was signalled");
    assert.ok(existsSync(path.join(fixture.profile("mine"), "data/library.json")), "the profile was deleted");
    assert.equal(readFileSync(path.join(fixture.runRoot("mine"), "state.json"), "utf8"), record);
    for (const { code, output } of results) {
      assert.notEqual(code, 0, output);
      assert.match(output, new RegExp(`is the record of run ${recorded ? `"${recorded}"` : "null"}, not "mine"`));
    }
    const listed = JSON.parse(fixture.cli(["runs"]).output).find((entry) => entry.run === "mine");
    assert.equal(listed.status, "refused");
  });
}

// ---------- Links already there before the run ----------

for (const [name, setup] of [
  // Reported for #559: the driver wrote data/settings.json into the folder the link pointed to.
  ["its data folder links elsewhere", (fixture, elsewhere) => {
    rmSync(path.join(fixture.profile("mine"), "data"), { recursive: true });
    symlinkSync(elsewhere, path.join(fixture.profile("mine"), "data"));
  }],
  ["a file in it has a name elsewhere (a hard link)", (fixture, elsewhere) => {
    rmSync(path.join(fixture.profile("mine"), "data/library.json"));
    linkSync(dummy(path.join(elsewhere, "library.json")), path.join(fixture.profile("mine"), "data/library.json"));
  }],
  // Codex's links to itself are let through only in its own folder and under its own names.
  ["a link named like Codex's is outside Codex's folder", (fixture, elsewhere) => {
    symlinkSync(dummy(path.join(elsewhere, "library.json")), path.join(fixture.profile("mine"), "data/apply_patch"));
  }],
  ["Codex's folder holds a link with another name", (fixture, elsewhere) => {
    const folder = path.join(fixture.profile("mine"), "data/codex-agent-home/tmp/arg0-macos/codex-arg0Ab12Cd");
    mkdirSync(folder, { recursive: true });
    symlinkSync(dummy(path.join(elsewhere, "library.json")), path.join(folder, "config.toml"));
  }],
]) {
  test(`launch refuses a profile used again when ${name}, and writes nothing there`, LINKS, (t) => {
    const fixture = checkout(t);
    fixture.fakeDesktopApp();
    fixture.writeRun("mine", { status: "stopped", surface: "desktop" });
    const elsewhere = path.join(fixture.repo, "notes/data");
    mkdirSync(elsewhere, { recursive: true });
    setup(fixture, elsewhere);
    const before = tree(elsewhere);
    const { code, output } = fixture.cli(["launch", "--run", "mine"]);
    assert.deepEqual(tree(elsewhere), before, "the launch wrote outside the profile");
    assert.equal(fixture.state("mine").status, "stopped");
    assert.notEqual(code, 0, output);
    assert.match(output, /is a link to somewhere else or shares its content with a file outside the profile/);
  });
}

/** What the app leaves in a profile that it may link: Chromium's lock links and Codex's links to itself. */
function appLinks(profile, outside) {
  symlinkSync("host-1234", path.join(profile, "SingletonLock"));
  const codex = dummy(path.join(outside, "codex"));
  for (const [folder, name] of [["arg0-macos/codex-arg0Ab12Cd", "apply_patch"], ["arg0-macos/codex-arg0Ab12Cd", "applypatch"], ["arg0/codex-arg0Zz99Yy", "codex-linux-sandbox"]]) {
    mkdirSync(path.join(profile, "data/codex-agent-home/tmp", folder), { recursive: true });
    symlinkSync(codex, path.join(profile, "data/codex-agent-home/tmp", folder, name));
  }
}

test("launch uses a profile again with Chromium's lock links, Codex's links to itself and the app's own hard links in it", LINKS, (t) => {
  const fixture = checkout(t);
  fixture.fakeDesktopApp();
  fixture.writeRun("mine", { status: "stopped", surface: "desktop" });
  appLinks(fixture.profile("mine"), path.join(fixture.repo, "notes"));
  linkSync(path.join(fixture.profile("mine"), "data/library.json"), path.join(fixture.profile("mine"), "data/library.backup.json"));
  const { code, output } = fixture.cli(["launch", "--run", "mine"]);
  assert.notEqual(code, 0, output);
  assert.match(output, /Launch failed: no app in this checkout/);
});

test("launch stops before the app starts when its downloads folder holds a link", LINKS, (t) => {
  const fixture = checkout(t);
  fixture.fakeDesktopApp();
  const kept = dummy(path.join(fixture.repo, "notes/figure.png"));
  mkdirSync(path.join(fixture.runRoot("mine"), "evidence/downloads"), { recursive: true });
  symlinkSync(kept, path.join(fixture.runRoot("mine"), "evidence/downloads/figure.png"));
  const { code, output } = fixture.cli(["launch", "--run", "mine"]);
  assert.notEqual(code, 0, output);
  assert.match(output, /figure\.png is a link or shares its content with a file elsewhere/);
  assert.equal(readFileSync(kept, "utf8"), "not the run's\n");
});

// ---------- Every start checks first; the stand-in dialog checks when it answers ----------

test("restart checks the profile before the app starts again, and leaves the app running when it refuses", LINKS, (t) => {
  // Reported for #559 (6th review): restart started the app without the check launch makes, so a workspace
  // record that had become a link in the profile was written through when the app started again.
  const fixture = checkout(t);
  fixture.startingDesktopApp();
  try {
    const launched = fixture.cli(["launch", "--run", "mine"]);
    assert.equal(launched.code, 0, launched.output);
    const kept = dummy(path.join(fixture.repo, "notes/workspace.json"));
    const record = path.join(fixture.profile("mine"), "data/workspace.json");
    rmSync(record);
    symlinkSync(kept, record);
    const { code, output } = fixture.cli(["restart", "--run", "mine"]);
    assert.equal(readFileSync(kept, "utf8"), "not the run's\n", "the app wrote through the link when it started again");
    assert.notEqual(code, 0, output);
    assert.match(output, /in the profile is a link to somewhere else/);
    assert.equal(fixture.state("mine").status, "ready", "a refused restart leaves the app running");
  } finally {
    fixture.cli(["stop", "--run", "mine"]);
  }
});

test("restart starts the app again with what the app itself links in the profile (Chromium's locks, Codex's links)", LINKS, (t) => {
  // The real app's Codex links itself in the profile at each start; a restart refused for that would make
  // restart unusable after any AI use.
  const fixture = checkout(t);
  fixture.startingDesktopApp();
  try {
    assert.equal(fixture.cli(["launch", "--run", "mine"]).code, 0);
    appLinks(fixture.profile("mine"), path.join(fixture.repo, "notes"));
    const { code, output } = fixture.cli(["restart", "--run", "mine"]);
    assert.equal(code, 0, output);
    assert.ok(fixture.state("mine").restartedAt, output);
  } finally {
    fixture.cli(["stop", "--run", "mine"]);
  }
});

for (const [name, where, place] of [
  ["outside the evidence folder, a file has appeared at the PDF name", (fixture) => path.join(fixture.repo, "notes/report"), (target) => { dummy(`${target}.pdf`); }],
  ["in the evidence folder, the PDF name has become a hard link", () => "evidence:pdf/report", (target, fixture) => {
    linkSync(dummy(path.join(fixture.repo, "notes/report.pdf")), `${target}.pdf`);
  }],
]) {
  test(`the stand-in save dialog checks the answer again when the app asks, and cancels when ${name}`, LINKS, async (t) => {
    // Reported for #559 (6th review): the names were checked only when dialog --save was set, so a report.pdf
    // that appeared before the app asked was replaced by the PDF export.
    const { ensurePdfFilePath } = await import(pathToFileURL(path.join(REPO_ROOT, "apps/desktop/electron/pdf-file-path.ts")).href);
    const fixture = checkout(t);
    fixture.startingDesktopApp();
    try {
      assert.equal(fixture.cli(["launch", "--run", "mine"]).code, 0);
      const answer = where(fixture);
      const target = answer.startsWith("evidence:") ? path.join(fixture.runRoot("mine"), "evidence", answer.slice("evidence:".length)) : answer;
      mkdirSync(path.dirname(target), { recursive: true });
      const set = fixture.cli(["dialog", "--save", answer, "--run", "mine"]);
      assert.equal(set.code, 0, set.output);
      place(target, fixture);
      const kept = path.join(fixture.repo, "notes/report.pdf");
      const asked = fixture.cli(["main", "--js", "electron.dialog.showSaveDialog({ title: 'PDF' })", "--run", "mine"]);
      assert.equal(asked.code, 0, asked.output);
      const picked = JSON.parse(asked.output);
      // What the PDF export does with an answer (apps/desktop/electron/ipc/file.ts).
      if (!picked.canceled) writeFileSync(ensurePdfFilePath(picked.filePath), "written by the app\n");
      assert.equal(readFileSync(kept, "utf8"), "not the run's\n", "the PDF export replaced a file that appeared after dialog --save");
      assert.deepEqual(picked, { canceled: true });
      const calls = JSON.parse(fixture.cli(["dialog", "--calls", "--run", "mine"]).output);
      assert.match(calls.at(-1).refused, /report\.pdf (already exists|has another name)/);
    } finally {
      fixture.cli(["stop", "--run", "mine"]);
    }
  });
}

test("the stand-in save dialog answers when nothing has appeared since dialog --save", LINKS, (t) => {
  const fixture = checkout(t);
  fixture.startingDesktopApp();
  try {
    assert.equal(fixture.cli(["launch", "--run", "mine"]).code, 0);
    const answer = path.join(fixture.repo, "notes/report");
    mkdirSync(path.dirname(answer), { recursive: true });
    assert.equal(fixture.cli(["dialog", "--save", answer, "--run", "mine"]).code, 0);
    const asked = fixture.cli(["main", "--js", "electron.dialog.showSaveDialog({ title: 'PDF' })", "--run", "mine"]);
    assert.deepEqual(JSON.parse(asked.output), { canceled: false, filePath: answer }, asked.output);
  } finally {
    fixture.cli(["stop", "--run", "mine"]);
  }
});

for (const [name, setup] of [
  ["next-env.d.ts is a link", (fixture, outside) => {
    rmSync(path.join(fixture.repo, NEXT_ENV));
    symlinkSync(dummy(path.join(outside, "next-env.d.ts")), path.join(fixture.repo, NEXT_ENV));
  }],
  ["next-env.d.ts is a hard link", (fixture, outside) => {
    rmSync(path.join(fixture.repo, NEXT_ENV));
    linkSync(dummy(path.join(outside, "next-env.d.ts")), path.join(fixture.repo, NEXT_ENV));
  }],
]) {
  test(`the browser version does not start next dev when ${name}`, LINKS, (t) => {
    // Reported for #559 (6th review): next dev writes next-env.d.ts in the checkout at startup, and wrote
    // through a link that was already there.
    const fixture = checkout(t);
    fixture.fakeDesktopApp();
    const outside = path.join(fixture.repo, "notes");
    mkdirSync(outside, { recursive: true });
    setup(fixture, outside);
    const before = tree(outside);
    const { code, output } = fixture.cli(["launch", "--surface", "web", "--run", "mine"], fixture.fakeNextDev());
    assert.deepEqual(tree(outside), before, "next dev wrote through it");
    assert.notEqual(code, 0, output);
    assert.match(output, /next dev would write through it/);
    assert.match(fixture.cli(["stop", "--run", "mine"]).output, /"nextEnv": "untouched \(next dev did not start\)"/);
  });
}

const nextDevFolder = (fixture, run) => path.join(fixture.profile(run), "next-dev");

test("the browser version does not start next dev when next-env.d.ts holds lines someone added", LINKS, (t) => {
  // Reported for #559 (8th review): next dev writes the whole file again, so a line added by hand was lost.
  const fixture = checkout(t);
  fixture.fakeDesktopApp();
  const edited = `${COMMITTED}import "./src/types/extra.d.ts";\n`;
  fixture.setNextEnv(edited);
  const { code, output } = fixture.cli(["launch", "--surface", "web", "--run", "mine"], fixture.fakeNextDev());
  assert.notEqual(code, 0, output);
  assert.match(output, /holds lines Next\.js does not write/);
  assert.ok(readFileSync(path.join(fixture.repo, NEXT_ENV)).equals(Buffer.from(edited)), "next-env.d.ts changed");
  assert.match(fixture.cli(["stop", "--run", "mine"]).output, /"nextEnv": "untouched \(next dev did not start\)"/);
});

for (const [name, text] of [
  ["next dev wrote it", DEV_WRITTEN],
  ["electron:dev wrote it", COMMITTED.replaceAll("./.next/types/", "./.next-electron/dev/types/")],
  ["an earlier run of this tool left it", COMMITTED.replaceAll("./.next/types/", "./../../tmp/verify/old-run/profile/next-dev/dist/dev/types/")],
  ["it has Windows line endings", COMMITTED.replaceAll("\n", "\r\n")],
]) {
  test(`the browser version starts next dev when ${name}`, LINKS, (t) => {
    const fixture = checkout(t);
    fixture.fakeDesktopApp();
    fixture.setNextEnv(text);
    const { output } = fixture.cli(["launch", "--surface", "web", "--run", "mine"], fixture.fakeNextDev());
    // The stand-in next dev quits once it has written, so the launch fails after it started.
    assert.match(output, /next dev exited/);
    fixture.cli(["stop", "--run", "mine"]);
  });
}


for (const [name, setup] of [
  [".next is a link", (fixture, outside) => {
    dummy(path.join(outside, "build/dev/lock"));
    symlinkSync(path.join(outside, "build"), path.join(fixture.repo, "apps/desktop/.next"));
  }],
  [".next/dev/lock is a link", (fixture, outside) => {
    mkdirSync(path.join(fixture.repo, "apps/desktop/.next/dev"), { recursive: true });
    symlinkSync(dummy(path.join(outside, "lock")), path.join(fixture.repo, "apps/desktop/.next/dev/lock"));
  }],
  [".next/dev/lock is a hard link", (fixture, outside) => {
    mkdirSync(path.join(fixture.repo, "apps/desktop/.next/dev"), { recursive: true });
    linkSync(dummy(path.join(outside, "lock")), path.join(fixture.repo, "apps/desktop/.next/dev/lock"));
  }],
]) {
  test(`the browser version's next dev builds into the run's profile, so nothing goes through when ${name}`, LINKS, (t) => {
    // Reported for #559 (7th review): the start check looked at .next itself but not at what is in it, and
    // next dev writes over files there, through a link that was already there (with the real Next 16.4.6,
    // its server's address went through .next/dev/lock into the file outside).
    const fixture = checkout(t);
    fixture.fakeDesktopApp();
    const outside = path.join(fixture.repo, "notes");
    mkdirSync(outside, { recursive: true });
    setup(fixture, outside);
    const before = tree(outside);
    const { code, output } = fixture.cli(["launch", "--surface", "web", "--run", "mine"], fixture.fakeNextDev());
    assert.deepEqual(tree(outside), before, "next dev wrote through it");
    // The stand-in next dev quits once it has written, so the launch fails after that.
    assert.notEqual(code, 0, output);
    assert.match(output, /next dev exited/);
    assert.equal(readFileSync(path.join(nextDevFolder(fixture, "mine"), "dist/dev/lock"), "utf8"), "written by next dev\n");
    assert.equal(fixture.cli(["stop", "--run", "mine"]).code, 0);
    assert.equal(existsSync(fixture.profile("mine")), false, "stop deletes next dev's output with the profile");
  });
}

test("the browser version's next dev gets its folder, a tsconfig that takes the app's, and no telemetry", LINKS, (t) => {
  const fixture = checkout(t);
  fixture.fakeDesktopApp();
  const appTsconfig = path.join(fixture.repo, "apps/desktop/tsconfig.json");
  writeFileSync(appTsconfig, "{}\n");
  const { output } = fixture.cli(["launch", "--surface", "web", "--run", "mine"], fixture.fakeNextDev());
  const folder = nextDevFolder(fixture, "mine");
  // Relative to apps/desktop, where next dev runs and next.config.ts joins it.
  assert.equal(readFileSync(path.join(folder, "dist/dev/env.txt"), "utf8"), "SIGMA_VERIFY_NEXT_DIR=../../tmp/verify/mine/profile/next-dev\nNEXT_TELEMETRY_DISABLED=1\n", output);
  const { extends: base } = JSON.parse(readFileSync(path.join(folder, "tsconfig.json"), "utf8"));
  // Turbopack resolves a tsconfig's extends only as a relative path.
  assert.equal(path.isAbsolute(base), false, base);
  assert.equal(path.resolve(folder, base), appTsconfig);
  assert.equal(readFileSync(appTsconfig, "utf8"), "{}\n");
  fixture.cli(["stop", "--run", "mine"]);
});

test("a link left in profile/next-dev stops the next start of the browser version", LINKS, (t) => {
  const fixture = checkout(t);
  fixture.fakeDesktopApp();
  const env = fixture.fakeNextDev();
  fixture.cli(["launch", "--surface", "web", "--run", "mine"], env);
  assert.equal(fixture.cli(["stop", "--keep-profile", "--run", "mine"]).code, 0);
  const built = path.join(nextDevFolder(fixture, "mine"), "dist/dev/lock");
  rmSync(built);
  const kept = dummy(path.join(fixture.repo, "notes/lock"));
  symlinkSync(kept, built);
  const { code, output } = fixture.cli(["launch", "--surface", "web", "--run", "mine"], env);
  assert.notEqual(code, 0, output);
  assert.match(output, /in the profile is a link/);
  assert.equal(readFileSync(kept, "utf8"), "not the run's\n");
  fixture.cli(["stop", "--run", "mine"]);
});

// Loads apps/desktop/next.config.ts the way next dev (and next build) does, and prints what decides where they write.
const LOAD_NEXT_CONFIG = `
const { default: loadConfig } = require(require.resolve("next/dist/server/config", { paths: [process.cwd()] }));
const { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } = require(require.resolve("next/constants", { paths: [process.cwd()] }));
(async () => {
  const seen = {};
  for (const [name, phase] of [["dev", PHASE_DEVELOPMENT_SERVER], ["build", PHASE_PRODUCTION_BUILD]]) {
    const config = await loadConfig(phase, process.cwd(), { silent: true });
    seen[name] = { distDir: config.distDir, tsconfigPath: config.typescript.tsconfigPath ?? null };
  }
  process.stdout.write(JSON.stringify(seen));
})();
`;

test("next.config.ts moves next dev's output and tsconfig only for sigma-verify's browser version", () => {
  // Reported for #559 (7th review): next dev wrote in .next, which every run shares. sigma-verify now sets
  // SIGMA_VERIFY_NEXT_DIR, and without it the config is what it was (.next, or .next-electron for electron:dev).
  const env = { ...process.env };
  for (const name of ["SIGMA_VERIFY_NEXT_DIR", "SIGMA_STUDIO_DEV_SESSION", "NEXT_PUBLIC_TARGET"]) delete env[name];
  const load = (extra) => {
    const result = spawnSync(process.execPath, ["-e", LOAD_NEXT_CONFIG], { cwd: path.join(REPO_ROOT, "apps/desktop"), encoding: "utf8", env: { ...env, ...extra } });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.deepEqual(load({}), { dev: { distDir: ".next/dev", tsconfigPath: null }, build: { distDir: ".next", tsconfigPath: null } });
  assert.deepEqual(load({ SIGMA_STUDIO_DEV_SESSION: "s" }).dev, { distDir: ".next-electron/dev", tsconfigPath: null });
  const run = "../../tmp/verify/mine/profile/next-dev";
  assert.deepEqual(load({ SIGMA_VERIFY_NEXT_DIR: run }).dev, { distDir: `${run}/dist/dev`, tsconfigPath: `${run}/tsconfig.json` });
});

for (const log of ["commands.log", "logs/driver.log"]) {
  test(`evidence/${log} that is a hard link to a file elsewhere is never appended to`, LINKS, (t) => {
    // Reported for #559: O_NOFOLLOW stops a link, not a hard link, so the log was appended to the file outside.
    const fixture = checkout(t);
    const kept = dummy(path.join(fixture.repo, "notes/lesson.txt"));
    mkdirSync(path.dirname(path.join(fixture.runRoot("mine"), "evidence", log)), { recursive: true });
    linkSync(kept, path.join(fixture.runRoot("mine"), "evidence", log));
    // stop records itself in commands.log; launch opens driver.log first.
    const { code, output } = fixture.cli([...(log === "commands.log" ? ["stop"] : FAILING_LAUNCH), "--run", "mine"]);
    assert.equal(readFileSync(kept, "utf8"), "not the run's\n", "the log was appended to the file outside");
    assert.notEqual(code, 0, output);
    assert.match(output, /has another name \(a hard link\)/);
  });
}

test("own-files.mjs writes only inside tmp/verify, through real folders, to files with no other name", LINKS, async (t) => {
  const fixture = checkout(t);
  const own = await import(pathToFileURL(path.join(fixture.scripts, "own-files.mjs")).href);
  const evidence = path.join(fixture.runRoot("mine"), "evidence");
  mkdirSync(evidence, { recursive: true });
  const kept = dummy(path.join(fixture.repo, "notes/lesson.txt"));
  const elsewhere = path.join(fixture.repo, "elsewhere");
  mkdirSync(elsewhere);
  const writes = (file) => [
    () => own.writeOwnFile(file, "x"), () => own.writeOwnFile(file, "x", { exclusive: true }), () => own.appendOwnFile(file, "x"),
    () => own.openOwnLog(file), () => own.checkOwnTarget(file),
  ];

  // Outside tmp/verify.
  for (const write of [...writes(kept), () => own.makeOwnFolder(path.join(fixture.repo, "notes/new")), () => own.removeOwnFolder(path.join(fixture.repo, "notes"))]) {
    assert.throws(write, /is outside tmp\/verify of this checkout/);
  }
  // A folder on the way that links elsewhere, written to directly or below it.
  symlinkSync(elsewhere, path.join(evidence, "pdf"));
  for (const write of [...writes(path.join(evidence, "pdf/a.txt")), ...writes(path.join(evidence, "pdf/inner/b.txt")), () => own.makeOwnFolder(path.join(evidence, "pdf/inner"))]) {
    assert.throws(write, /evidence\/pdf is not a real folder of this checkout/);
  }
  assert.throws(() => own.makeOwnFolder(path.join(evidence, "pdf")), /is not a real folder/);
  assert.throws(() => own.removeOwnFolder(path.join(evidence, "pdf")), /is not a real folder/);
  assert.deepEqual(readdirSync(elsewhere), []);
  // The last name a link, or a file with another name.
  symlinkSync(kept, path.join(evidence, "link.txt"));
  for (const write of writes(path.join(evidence, "link.txt"))) assert.throws(write, /not a plain file|EEXIST/);
  linkSync(kept, path.join(evidence, "hard.txt"));
  for (const write of writes(path.join(evidence, "hard.txt"))) assert.throws(write, /has another name \(a hard link\)|EEXIST/);
  assert.equal(readFileSync(kept, "utf8"), "not the run's\n");

  // A plain file of its own is written, appended to and replaced.
  const own1 = path.join(evidence, "notes/new.txt");
  own.makeOwnFolder(path.dirname(own1));
  own.writeOwnFile(own1, "abc");
  own.appendOwnFile(own1, "d");
  assert.equal(readFileSync(own1, "utf8"), "abcd");
  own.writeOwnFile(own1, "e");
  assert.equal(readFileSync(own1, "utf8"), "e");
  assert.throws(() => own.writeOwnFile(own1, "f", { exclusive: true }), /EEXIST/);
  assert.equal(own.checkOwnTarget(path.join(evidence, "fresh.png")), path.join(evidence, "fresh.png"));
});

test("a file own-files.mjs replaces is never seen empty or half written", async (t) => {
  // launch polls state.json while its driver replaces it. The file was cut to nothing first and written
  // after, so a launch that read in between failed with "Unexpected end of JSON input" (CI of #1077).
  const fixture = checkout(t);
  const run = fixture.runRoot("mine");
  mkdirSync(run, { recursive: true });
  const file = path.join(run, "state.json");
  const done = path.join(run, "done");
  const writer = spawn(process.execPath, ["--input-type=module", "-e", `
    import { writeOwnFile } from ${JSON.stringify(pathToFileURL(path.join(fixture.scripts, "own-files.mjs")).href)};
    const [file, done] = process.argv.slice(1);
    for (let i = 0; i < 2000; i += 1) writeOwnFile(file, JSON.stringify({ i, text: "x".repeat(i % 2 ? 10 : 5000) }));
    writeOwnFile(done, "");
  `, file, done], { stdio: ["ignore", "ignore", "pipe"] });
  let errors = "";
  writer.stderr.on("data", (chunk) => { errors += chunk; });
  let ended = false;
  const exit = once(writer, "exit").finally(() => { ended = true; });
  let reads = 0;
  try {
    while (!ended && !existsSync(done)) {
      for (let i = 0; i < 200; i += 1) {
        if (!existsSync(file)) continue;
        const text = readFileSync(file, "utf8");
        assert.doesNotThrow(() => JSON.parse(text), `read ${reads} saw ${text.length} characters`);
        reads += 1;
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
  } finally {
    if (!existsSync(done)) writer.kill();
    await exit;
  }
  assert.equal(writer.exitCode, 0, errors);
  assert.ok(reads > 0);
  assert.deepEqual(readdirSync(run).sort(), ["done", "state.json"], "a temporary file was left behind");
});

// ---------- What the scripts import, read as syntax ----------

const ts = createRequire(import.meta.url)("typescript-compiler-api");

function parse(file, text = readFileSync(file, "utf8")) {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS);
}

function walk(source, visit) {
  const step = (node) => { visit(node, source); ts.forEachChild(node, step); };
  step(source);
}

/**
 * Every module a file loads, from the syntax: imports (with the names taken), re-exports, import() and
 * require (also through createRequire), each with its module name, or null when it is not written as a
 * string. process.binding and process.dlopen count as loading something too.
 */
function moduleUses(source) {
  const requirers = new Set(["require"]);
  walk(source, (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)
      && node.initializer.expression.getText(source) === "createRequire") requirers.add(node.name.text);
  });
  const uses = [];
  walk(source, (node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      uses.push({
        kind: "import", module: node.moduleSpecifier.text,
        whole: Boolean(clause?.name) || Boolean(bindings && ts.isNamespaceImport(bindings)),
        names: bindings && ts.isNamedImports(bindings) ? bindings.elements.map((element) => (element.propertyName ?? element.name).text) : [],
      });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      uses.push({ kind: "re-export", module: node.moduleSpecifier.text, whole: true, names: [] });
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = (ts.isIdentifier(callee) && requirers.has(callee.text))
        || (ts.isCallExpression(callee) && callee.expression.getText(source) === "createRequire");
      if (isImport || isRequire) {
        const [argument] = node.arguments;
        uses.push({
          kind: isImport ? "import()" : "require", whole: true, names: [],
          module: argument && ts.isStringLiteralLike(argument) ? argument.text : null, text: argument?.getText(source) ?? "",
        });
      }
    } else if (ts.isPropertyAccessExpression(node) && node.expression.getText(source) === "process"
      && ["binding", "_linkedBinding", "dlopen"].includes(node.name.text)) {
      uses.push({ kind: `process.${node.name.text}`, module: null, whole: true, names: [], text: node.getText(source) });
    }
  });
  return uses;
}

// node:fs functions that only read; a script other than own-files.mjs takes nothing else from node:fs.
const FS_READS = ["closeSync", "existsSync", "lstatSync", "readdirSync", "readFileSync", "realpathSync", "statSync"];
const isFs = (module) => /^(node:)?fs(\/promises)?$/.test(module ?? "");

/** What a file takes from node:fs beyond `reads`, and every load whose module is not written as a string. */
function fsBeyond(uses, reads, loadsByExpression = []) {
  return uses.flatMap((use) => {
    if (use.module === null) return loadsByExpression.includes(use.text) ? [] : [`${use.kind}(${use.text})`];
    if (!isFs(use.module)) return [];
    if (use.whole || use.kind !== "import") return [`${use.kind} of all of ${use.module}`];
    return use.names.filter((name) => !reads.includes(name)).map((name) => `${name} from ${use.module}`);
  });
}

for (const [name, snippet] of [
  // Reported for #559: the regex looked only for double quotes.
  ["a single-quoted node:fs/promises import", "import { writeFile } from 'node:fs/promises';"],
  ["a double-quoted fs/promises import", 'import { writeFile } from "fs/promises";'],
  ["a renamed import", 'import { readFileSync, writeFileSync as save } from "node:fs";'],
  ["a namespace import", 'import * as fs from "node:fs";'],
  ["a default import", "import fs from 'fs';"],
  ["a re-export", 'export { writeFileSync } from "node:fs";'],
  ["require", 'const { writeFileSync } = require("fs");'],
  ["import()", "const fs = await import('node:fs');"],
  ["a template-literal import()", "const fs = await import(`node:fs/promises`);"],
  ["createRequire called at once", 'import { createRequire } from "node:module"; createRequire(import.meta.url)("node:fs");'],
  ["a require made by createRequire", "import { createRequire } from 'node:module'; const load = createRequire(import.meta.url); load('fs');"],
  ["import() of a name not written as a string", 'const name = "fs"; await import(name);'],
  ["process.binding", 'process.binding("fs");'],
]) {
  test(`the import check catches ${name}`, () => {
    assert.notDeepEqual(fsBeyond(moduleUses(parse("snippet.mjs", snippet)), FS_READS), [], snippet);
  });
}

test("the import check lets read-only node:fs imports through", () => {
  assert.deepEqual(fsBeyond(moduleUses(parse("snippet.mjs", "import { readFileSync, lstatSync as look } from 'node:fs';")), FS_READS), []);
});

// ---------- Every start of the app or the dev server begins with checkBeforeStart ----------

/**
 * Each place in a script that starts the app or the dev server (Electron's launch, Chromium's persistent
 * context, a spawn that runs next), and whether the function it is in begins with checkBeforeStart(...).
 */
function starts(source) {
  const found = [];
  walk(source, (node) => {
    if (!ts.isCallExpression(node)) return;
    const callee = node.expression.getText(source);
    const runsNext = node.arguments.some((arg) => ts.isArrayLiteralExpression(arg) && arg.elements.some((element) => ts.isStringLiteralLike(element) && element.text === "next"));
    if (!/(^|\.)_electron\.launch$/.test(callee) && !/(^|\.)launchPersistentContext$/.test(callee) && !(/(^|\.)spawn(Sync)?$/.test(callee) && runsNext)) return;
    let fn = node.parent;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    const first = fn?.body && ts.isBlock(fn.body) ? fn.body.statements[0] : undefined;
    const checked = Boolean(first && ts.isExpressionStatement(first) && ts.isCallExpression(first.expression) && first.expression.expression.getText(source) === "checkBeforeStart");
    found.push({ start: `${callee} (line ${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1})`, checked });
  });
  return found;
}

for (const [name, snippet] of [
  ["a new function that launches Electron", "async function again() { app = await playwright._electron.launch({}); }"],
  ["a start before the check", "async function startDesktop() { app = await playwright._electron.launch({}); checkBeforeStart(paths, config); }"],
  ["a check that is not the first thing", "async function startDesktop() { const env = {}; checkBeforeStart(paths, config); app = await playwright._electron.launch({ env }); }"],
  ["an arrow function that opens Chromium", "const open = async () => playwright.chromium.launchPersistentContext(dir, {});"],
  ["a handler that spawns next dev", 'const handlers = { async restartWeb() { spawn("pnpm", ["exec", "next", "dev"], {}); } };'],
  ["a check only inside a callback", 'async function startWeb() { setTimeout(() => checkBeforeStart(paths, config)); spawn("pnpm", ["exec", "next", "dev"]); }'],
  ["a start outside any function", "await playwright._electron.launch({});"],
]) {
  test(`the start check catches ${name}`, () => {
    const found = starts(parse("snippet.mjs", snippet));
    assert.ok(found.length > 0 && found.some((item) => !item.checked), snippet);
  });
}

test("the start check lets a start that begins with checkBeforeStart through", () => {
  const found = starts(parse("snippet.mjs", "async function startDesktop(open) { checkBeforeStart(paths, config); app = await playwright._electron.launch({ args: open }); }"));
  assert.deepEqual(found.map((item) => item.checked), [true]);
});

test("every start of the app or the dev server begins with checkBeforeStart (launch, restart, the browser version)", () => {
  // Reported for #559 (6th review): restart and the browser version's next dev started without the check that
  // launch made. A new way to start the app, or a start moved out of startDesktop/startWeb, fails here.
  const found = starts(parse(SCRIPT));
  assert.deepEqual(found.map((item) => item.start.replace(/ \(line \d+\)$/, "")).sort(), ["playwright._electron.launch", "playwright.chromium.launchPersistentContext", "spawn"],
    "a start was added or removed: make it begin with checkBeforeStart, then list it here");
  assert.deepEqual(found.filter((item) => !item.checked).map((item) => item.start), [], "these start without checkBeforeStart");
});

test("every file write goes through own-files.mjs: the skill's scripts take nothing that writes from node:fs", () => {
  // A new write, append, folder, deletion or rename anywhere else fails here; add it to own-files.mjs on purpose.
  const scripts = readdirSync(SCRIPTS).filter((file) => file.endsWith(".mjs")).sort();
  assert.deepEqual(scripts, ["app-save-names.mjs", "own-files.mjs", "sigma-verify.mjs", "stub-problem-library.mjs"],
    "a script was added: decide what it may take from node:fs, then list it here");
  const sources = Object.fromEntries(scripts.map((file) => [file, parse(path.join(SCRIPTS, file))]));
  const uses = Object.fromEntries(scripts.map((file) => [file, moduleUses(sources[file])]));

  // sigma-verify.mjs loads three modules by expression: pdf.js and the e2e prompt handler from this checkout,
  // and the caller's own `run` script. Anything else it loads is written as a string.
  assert.deepEqual(fsBeyond(uses["sigma-verify.mjs"], FS_READS, [
    'pathToFileURL(requireFromApp.resolve("pdfjs-dist/legacy/build/pdf.mjs")).href',
    'pathToFileURL(path.join(APP, "tests/electron/session-prompts.ts")).href',
    "`${pathToFileURL(script).href}?t=${Date.now()}`",
  ]), []);
  assert.deepEqual(uses["sigma-verify.mjs"].filter((use) => use.module === "./own-files.mjs").flatMap((use) => use.names).sort(),
    ["appendOwnFile", "checkOwnPlace", "checkOwnTarget", "makeOwnFolder", "openOwnLog", "removeOwnFolder", "writeOwnFile"]);
  assert.deepEqual(uses["app-save-names.mjs"], [], "app-save-names.mjs only computes names");
  assert.deepEqual(fsBeyond(uses["stub-problem-library.mjs"], []), []);
  // own-files.mjs takes exactly what it needs to write safely.
  assert.deepEqual(uses["own-files.mjs"].filter((use) => isFs(use.module)).map((use) => [use.module, use.whole, use.names.join(",")]),
    [["node:fs", false, "closeSync,constants,fstatSync,lstatSync,mkdirSync,openSync,realpathSync,renameSync,rmSync,writeFileSync,writeSync"]]);
  assert.deepEqual(fsBeyond(uses["own-files.mjs"].filter((use) => !isFs(use.module)), FS_READS), []);

  const exported = [];
  const opened = [];
  walk(sources["own-files.mjs"], (node, source) => {
    if (ts.isExportDeclaration(node) || ts.isExportAssignment(node)) exported.push(`export ${node.getText(source)}`);
    if ((ts.isFunctionDeclaration(node) || ts.isVariableStatement(node)) && node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      exported.push(node.name?.text ?? node.getText(source));
    }
    if (ts.isCallExpression(node) && node.expression.getText(source) === "openSync") opened.push(node.arguments.map((argument) => argument.getText(source)).join(", "));
  });
  assert.deepEqual(exported.sort(), ["appendOwnFile", "checkOwnPlace", "checkOwnTarget", "makeOwnFolder", "openOwnLog", "removeOwnFolder", "writeOwnFile"]);
  assert.deepEqual(opened, ["target, flags | NOFOLLOW, mode"], "own-files.mjs opens files only without following a link");

  // The stand-in save dialog answers only with the path the command passed, checked by dialogSaveTarget when
  // it is set and again when it answers (a refused answer cancels, with no path);
  // deleting is removeOwnFolder, called only by removeProfile after it checks the ownership note.
  const properties = {};
  const removed = [];
  walk(sources["sigma-verify.mjs"], (node, source) => {
    if (ts.isPropertyAssignment(node) && ["save", "filePath"].includes(node.name.getText(source))) {
      (properties[node.name.getText(source)] ??= []).push(node.initializer.getText(source));
    }
    if (ts.isCallExpression(node) && node.expression.getText(source) === "removeOwnFolder") removed.push(node.arguments.map((argument) => argument.getText(source)).join(", "));
  });
  assert.deepEqual(properties.save, ["dialogSaveTarget(paths, options.save)", "dialog.showSaveDialog"]);
  assert.deepEqual(properties.filePath, ["undefined", "undefined", "request.save"]);
  assert.deepEqual(removed, ["paths.profile"]);
});

test("runs lists only run folders", (t) => {
  const fixture = checkout(t);
  fixture.writeRun("one", { status: "stopped" });
  dummy(path.join(fixture.repo, "tmp/verify/.DS_Store"));
  const { code, output } = fixture.cli(["runs"]);
  assert.equal(code, 0, output);
  assert.deepEqual(JSON.parse(output).map((entry) => entry.run), ["one"]);
});

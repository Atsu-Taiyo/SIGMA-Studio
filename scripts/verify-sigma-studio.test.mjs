// The verify-sigma-studio skill (`sigma-verify.mjs`) must delete and overwrite only what its own run made:
// never a person's edit to a tracked file, never a profile some other run or person put there, never
// anything outside tmp/verify/<run>. Every path that deletes or overwrites has a test here:
//   launch / launch --fresh / stop / a launch that fails / runs / evidence outputs / dialog --save / signals.
// Each test copies the script into a throwaway Git checkout, so the real checkout is never touched.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../.agents/skills/verify-sigma-studio/scripts/sigma-verify.mjs", import.meta.url));
const NEXT_ENV = "apps/desktop/next-env.d.ts";
const OWNER_NOTE = ".sigma-verify-owner.json";
// What is committed, and what `next dev` writes over it (Next 16 keeps dev output in .next/dev).
const COMMITTED = '/// <reference types="next" />\nimport "./.next/types/routes.d.ts";\n';
const DEV_WRITTEN = '/// <reference types="next" />\nimport "./.next/dev/types/routes.d.ts";\n';

function checkout(t) {
  const repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), "sigma-verify-cleanup-")));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const script = path.join(repo, ".agents/skills/verify-sigma-studio/scripts/sigma-verify.mjs");
  mkdirSync(path.dirname(script), { recursive: true });
  cpSync(SCRIPT, script);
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
    cli(args, env = {}) {
      const childEnv = { ...process.env, ...env };
      if (!("SIGMA_VERIFY_RUN" in env)) delete childEnv.SIGMA_VERIFY_RUN;
      const result = spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: "utf8", env: childEnv });
      return { code: result.status, output: `${result.stdout}${result.stderr}` };
    },
  };
}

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
        assert.match(output, /must be a folder in this checkout/, output);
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

test("stop does signal a recorded driver that is still this run's", { skip: process.platform === "win32" }, async (t) => {
  const fixture = checkout(t);
  const script = path.join(fixture.repo, ".agents/skills/verify-sigma-studio/scripts/sigma-verify.mjs");
  // Same command line as a real driver of run "stuck"; it ignores the stop request, so only SIGTERM ends it.
  const driver = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", script, "__driver", "stuck", "{}"], { stdio: "ignore" });
  t.after(() => driver.kill("SIGKILL"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  fixture.writeRun("stuck", { status: "ready", surface: "desktop", driverPid: driver.pid });
  const exited = once(driver, "exit");
  const { code, output } = fixture.cli(["stop", "--run", "stuck"]);
  assert.equal(code, 0, output);
  const [, signal] = await exited;
  assert.equal(signal, "SIGTERM");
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
    assert.match(output, /must be a folder in this checkout/);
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

test("the script deletes in one place, and writes only to its own files", () => {
  // Any new delete or overwrite has to be added here on purpose, with a test above.
  const source = readFileSync(SCRIPT, "utf8");
  const deletes = source.match(/\b(rmSync|rm|unlinkSync|unlink|rmdirSync|rmdir|renameSync|rename|truncateSync|cpSync|copyFileSync)\(/g) ?? [];
  assert.deepEqual(deletes, ["rmSync("]);
  assert.match(source, /function removeProfile\(paths, token\) \{[^]*?rmSync\(paths\.profile,[^]*?\n\}/);
  const writes = [...source.matchAll(/writeFileSync\(([^,]+),/g)].map((match) => match[1]);
  assert.deepEqual(writes.sort(), ["entry.image", "out", "path.join(paths.profile", "paths.state", "seed"].sort());
});

test("runs lists only run folders", (t) => {
  const fixture = checkout(t);
  fixture.writeRun("one", { status: "stopped" });
  dummy(path.join(fixture.repo, "tmp/verify/.DS_Store"));
  const { code, output } = fixture.cli(["runs"]);
  assert.equal(code, 0, output);
  assert.deepEqual(JSON.parse(output).map((entry) => entry.run), ["one"]);
});

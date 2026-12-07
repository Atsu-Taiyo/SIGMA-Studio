// The cleanup of the verify-sigma-studio skill (`sigma-verify.mjs stop`) must remove only what its own
// run made: never a person's edit to a tracked file, never anything outside tmp/verify/<run>.
// Each test copies the script into a throwaway Git checkout, so the real checkout is never touched.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../.agents/skills/verify-sigma-studio/scripts/sigma-verify.mjs", import.meta.url));
const NEXT_ENV = "apps/desktop/next-env.d.ts";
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
    writeRun(run, state) {
      mkdirSync(path.join(repo, "tmp/verify", run, "profile/data"), { recursive: true });
      writeFileSync(path.join(repo, "tmp/verify", run, "profile/data/library.json"), "{}");
      writeFileSync(path.join(repo, "tmp/verify", run, "state.json"), JSON.stringify({ run, surface: "web", ...state }));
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

test("stop undoes the run's own next dev rewrite of next-env.d.ts", (t) => {
  const fixture = checkout(t);
  fixture.setNextEnv(DEV_WRITTEN);
  fixture.writeRun("web", { status: "ready", nextEnv: { before: COMMITTED, written: DEV_WRITTEN } });
  const { code, output } = fixture.cli(["stop", "--run", "web"]);
  assert.equal(code, 0, output);
  assert.equal(fixture.nextEnv(), COMMITTED);
  assert.ok(fixture.nextEnvIsClean(), output);
  assert.match(output, /"nextEnv": "restored"/);
  assert.equal(existsSync(path.join(fixture.runRoot("web"), "profile")), false);
});

test("stop keeps a person's edit to next-env.d.ts made after the web launch", (t) => {
  const fixture = checkout(t);
  const edited = `${DEV_WRITTEN}// edited by hand while the run was open\n`;
  fixture.setNextEnv(edited);
  fixture.writeRun("web", { status: "ready", nextEnv: { before: COMMITTED, written: DEV_WRITTEN } });
  const { code, output } = fixture.cli(["stop", "--run", "web"]);
  assert.equal(code, 0, output);
  assert.equal(fixture.nextEnv(), edited);
  assert.match(output, /"nextEnv": "kept/);
  // A second stop (cleanup is often repeated) must not change its mind.
  assert.equal(fixture.cli(["stop", "--run", "web"]).code, 0);
  assert.equal(fixture.nextEnv(), edited);
});

test("stop keeps a person's edit to next-env.d.ts for a run recorded by the earlier version", (t) => {
  // The earlier version recorded only `restoreNextEnv: true` and ran `git checkout --` on any change.
  const fixture = checkout(t);
  const edited = `${COMMITTED}// edited by hand while the run was open\n`;
  fixture.setNextEnv(edited);
  fixture.writeRun("web", { status: "ready", restoreNextEnv: true });
  const { code, output } = fixture.cli(["stop", "--run", "web"]);
  assert.equal(code, 0, output);
  assert.equal(fixture.nextEnv(), edited);
});

test("stop leaves next-env.d.ts alone when the run did not change it", (t) => {
  const fixture = checkout(t);
  const edited = `${COMMITTED}// edited by hand\n`;
  fixture.setNextEnv(edited);
  fixture.writeRun("desktop", { status: "ready", surface: "desktop" });
  assert.equal(fixture.cli(["stop", "--run", "desktop"]).code, 0);
  assert.equal(fixture.nextEnv(), edited);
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

test("a profile that is a link is unlinked, not followed", { skip: process.platform === "win32" }, (t) => {
  const fixture = checkout(t);
  const kept = dummy(path.join(fixture.repo, "elsewhere/keep.txt"));
  mkdirSync(fixture.runRoot("desktop"), { recursive: true });
  writeFileSync(path.join(fixture.runRoot("desktop"), "state.json"), JSON.stringify({ status: "ready", run: "desktop", surface: "desktop" }));
  symlinkSync(path.dirname(kept), path.join(fixture.runRoot("desktop"), "profile"));
  const { code, output } = fixture.cli(["stop", "--run", "desktop"]);
  assert.equal(code, 0, output);
  assert.ok(existsSync(kept), output);
  assert.equal(existsSync(path.join(fixture.runRoot("desktop"), "profile")), false);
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

test("runs lists only run folders", (t) => {
  const fixture = checkout(t);
  fixture.writeRun("one", { status: "stopped" });
  dummy(path.join(fixture.repo, "tmp/verify/.DS_Store"));
  const { code, output } = fixture.cli(["runs"]);
  assert.equal(code, 0, output);
  assert.deepEqual(JSON.parse(output).map((entry) => entry.run), ["one"]);
});

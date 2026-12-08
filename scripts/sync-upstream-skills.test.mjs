import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  BUNDLED_DIR,
  UPSTREAM_DIR,
  applyUnifiedPatch,
  checkUpstreamSkills,
  gitBlobId,
  readManifest,
  updateUpstreamSkills,
  writePatches,
} from "./sync-upstream-skills.mjs";

const manifest = readManifest();
const [skill] = manifest.skills;

/** A copy of the upstream directory and the bundled skills it produces, to break on purpose. */
function sandbox(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "sigma-upstream-skills-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const upstreamDir = path.join(directory, "upstream");
  const bundledDir = path.join(directory, "bundled");
  cpSync(UPSTREAM_DIR, upstreamDir, { recursive: true });
  for (const { bundled } of manifest.skills) {
    mkdirSync(path.join(bundledDir, path.dirname(bundled)), { recursive: true });
    cpSync(path.join(BUNDLED_DIR, bundled), path.join(bundledDir, bundled));
  }
  return { directory, upstreamDir, bundledDir };
}

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

/** A stand-in for the upstream repository holding the copied files, recorded in the sandbox as the copied commit. */
function standInUpstream(directory, upstreamDir) {
  const remote = path.join(directory, "remote");
  mkdirSync(remote);
  git(remote, "init", "--quiet", "--initial-branch=main");
  cpSync(path.join(upstreamDir, manifest.copy), remote, { recursive: true });
  git(remote, "add", "-A");
  git(remote, "commit", "--quiet", "-m", "copied");
  const local = { ...readManifest(upstreamDir), commit: git(remote, "rev-parse", "HEAD").trim() };
  writeFileSync(path.join(upstreamDir, "upstream.json"), `${JSON.stringify(local, null, 2)}\n`);
  return remote;
}

const NEW_RULE = "- **新しい規則**：上流で足した行。";

/** Upstream adds a rule to a part SIGMA did not change; returns the new commit. */
function addUpstreamRule(remote) {
  const skillFile = path.join(remote, skill.upstream);
  writeFileSync(skillFile, readFileSync(skillFile, "utf8").replace("### 必ず書くこと\n\n", `### 必ず書くこと\n\n${NEW_RULE}\n`));
  git(remote, "commit", "--quiet", "-am", "a new rule");
  return git(remote, "rev-parse", "HEAD").trim();
}

test("the copied upstream files and the SIGMA patches reproduce the bundled skills", () => {
  assert.deepEqual(checkUpstreamSkills(), []);
  assert.match(manifest.commit, /^[0-9a-f]{40}$/);
  assert.equal(manifest.license, "MIT");
  assert.ok(manifest.files.LICENSE, "the upstream license travels with the copy");
  // The app ships THIRD_PARTY_NOTICES.md; it must carry the copied license as it is now.
  const license = readFileSync(path.join(UPSTREAM_DIR, manifest.copy, "LICENSE"), "utf8");
  const notices = readFileSync(new URL("../THIRD_PARTY_NOTICES.md", import.meta.url), "utf8");
  assert.ok(notices.includes(`## high-school-skills`) && notices.includes(license), "THIRD_PARTY_NOTICES.md carries the upstream license");
});

test("blob ids are the ones Git gives the same content", (t) => {
  const { directory } = sandbox(t);
  const file = path.join(directory, "sample.md");
  writeFileSync(file, "高校数学\n$x^{2}$\n");
  assert.equal(gitBlobId(readFileSync(file, "utf8")), execFileSync("git", ["hash-object", file], { encoding: "utf8" }).trim());
});

test("an edited copy, a stale bundled skill, a patch that no longer applies and an unrecorded file are all reported", (t) => {
  const { upstreamDir, bundledDir } = sandbox(t);
  const copy = path.join(upstreamDir, manifest.copy, skill.upstream);
  const original = readFileSync(copy, "utf8");

  writeFileSync(copy, original.replace("license: MIT\n", "license: MIT-0\n"));
  const edited = checkUpstreamSkills({ upstreamDir, bundledDir });
  assert.ok(edited.some((problem) => problem.includes("differs from https://github.com/Atsu-Taiyo/high-school-skills")), edited.join("\n"));
  assert.ok(edited.some((problem) => problem.includes("does not apply")), edited.join("\n"));
  writeFileSync(copy, original);

  const bundled = path.join(bundledDir, skill.bundled);
  writeFileSync(bundled, `${readFileSync(bundled, "utf8")}\n追記\n`);
  assert.ok(checkUpstreamSkills({ upstreamDir, bundledDir }).some((problem) => problem.includes("write-patch")));

  writeFileSync(path.join(upstreamDir, manifest.copy, "README.md"), "extra");
  assert.ok(checkUpstreamSkills({ upstreamDir, bundledDir }).some((problem) => problem.includes("not recorded")));
});

test("the patch applier refuses context that does not match instead of guessing", () => {
  const patch = ["--- a/SKILL.md", "+++ b/SKILL.md", "@@ -1,3 +1,3 @@", " 一", "-二", "+弐", " 三", ""].join("\n");
  assert.equal(applyUnifiedPatch("一\n二\n三\n四\n", patch), "一\n弐\n三\n四\n");
  assert.throws(() => applyUnifiedPatch("一\nに\n三\n", patch), /context differs at line 2/);
});

test("update carries the SIGMA changes onto a newer upstream commit, and stops at a conflict", (t) => {
  const { directory, upstreamDir, bundledDir } = sandbox(t);
  const remote = standInUpstream(directory, upstreamDir);
  const newer = addUpstreamRule(remote);

  const result = updateUpstreamSkills({ from: remote, upstreamDir, bundledDir });
  assert.deepEqual(result, { commit: newer, conflicts: [] });
  const merged = readFileSync(path.join(bundledDir, skill.bundled), "utf8");
  assert.ok(merged.includes(NEW_RULE), "the upstream change reaches the bundled skill");
  assert.ok(merged.includes("## SIGMA Studio で書く"), "the SIGMA changes are kept");
  assert.equal(readManifest(upstreamDir).commit, newer);
  assert.deepEqual(checkUpstreamSkills({ upstreamDir, bundledDir }), []);

  // Upstream rewrites a line SIGMA also rewrote: the bundled skill keeps markers and the patch is left alone.
  const skillFile = path.join(remote, skill.upstream);
  writeFileSync(skillFile, readFileSync(skillFile, "utf8").replace(/^description: .*$/m, "description: 上流で書き換えた説明。"));
  git(remote, "commit", "--quiet", "-am", "a new description");
  const patchBefore = readFileSync(path.join(upstreamDir, skill.patch), "utf8");
  const conflicted = updateUpstreamSkills({ from: remote, upstreamDir, bundledDir });
  assert.deepEqual(conflicted.conflicts, [skill.bundled]);
  assert.match(readFileSync(path.join(bundledDir, skill.bundled), "utf8"), /^<<<<<<< SIGMA$/m);
  assert.equal(readFileSync(path.join(upstreamDir, skill.patch), "utf8"), patchBefore);
  assert.throws(() => writePatches({ upstreamDir, bundledDir }), /conflict markers/);
});

test("a checkout with CRLF line endings (core.autocrlf=true) checks, writes the patch and updates as an LF one does", (t) => {
  const { directory, upstreamDir, bundledDir } = sandbox(t);
  const remote = standInUpstream(directory, upstreamDir);
  const lfPatch = readFileSync(path.join(upstreamDir, skill.patch), "utf8");
  // The repository as a Windows checkout (or any clone with core.autocrlf=true) has it.
  const repository = path.join(directory, "repository");
  mkdirSync(repository);
  git(repository, "init", "--quiet");
  cpSync(upstreamDir, path.join(repository, "upstream"), { recursive: true });
  cpSync(bundledDir, path.join(repository, "bundled"), { recursive: true });
  git(repository, "add", "-A");
  git(repository, "commit", "--quiet", "-m", "as committed");
  const checkout = path.join(directory, "checkout");
  git(directory, "clone", "--quiet", "-c", "core.autocrlf=true", repository, checkout);
  const crlf = { upstreamDir: path.join(checkout, "upstream"), bundledDir: path.join(checkout, "bundled") };
  const files = {
    bundled: path.join(crlf.bundledDir, skill.bundled),
    patch: path.join(crlf.upstreamDir, skill.patch),
    copy: path.join(crlf.upstreamDir, manifest.copy, skill.upstream),
    manifest: path.join(crlf.upstreamDir, "upstream.json"),
  };
  for (const file of Object.values(files)) assert.match(readFileSync(file, "utf8"), /\r\n/, `${file} is checked out with CRLF`);

  assert.deepEqual(checkUpstreamSkills(crlf), []);
  writePatches(crlf);
  assert.equal(readFileSync(files.patch, "utf8"), lfPatch, "write-patch records the same LF patch");

  // The same upstream change as on an LF checkout: no conflict, and every file update writes is LF.
  const newer = addUpstreamRule(remote);
  assert.deepEqual(updateUpstreamSkills({ from: remote, ...crlf }), { commit: newer, conflicts: [] });
  const merged = readFileSync(files.bundled, "utf8");
  assert.ok(merged.includes(NEW_RULE), "the upstream change reaches the bundled skill");
  assert.ok(merged.includes("## SIGMA Studio で書く"), "the SIGMA changes are kept");
  for (const file of Object.values(files)) assert.doesNotMatch(readFileSync(file, "utf8"), /\r/, `${file} is written with LF`);
  assert.deepEqual(checkUpstreamSkills(crlf), []);
});

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  BUNDLED_DIR,
  NOTICES_FILE,
  UPSTREAM_DIR,
  applyUnifiedPatch,
  checkLicenseNotices,
  checkUpstreamSkills,
  gitBlobId,
  readManifest,
  readText,
  updateUpstreamSkills,
  writePatches,
} from "./sync-upstream-skills.mjs";

// Files are read for comparison with readText, the script's own reader, which turns CRLF into LF. Only the checks of
// line endings and bytes themselves read files as they are, so the tests give the same result on a CRLF checkout.

const manifest = readManifest();
const [skill] = manifest.skills;

/** Copies a file or a tree with every file as LF text, so a test starts from the same content on any checkout. */
function copyAsLF(source, target) {
  if (statSync(source).isDirectory()) {
    for (const name of readdirSync(source)) copyAsLF(path.join(source, name), path.join(target, name));
    return;
  }
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, readText(source));
}

/** A copy of the upstream directory, the bundled skills it produces and the notices, to break on purpose. */
function sandbox(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "sigma-upstream-skills-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const upstreamDir = path.join(directory, "upstream");
  const bundledDir = path.join(directory, "bundled");
  const noticesFile = path.join(directory, "THIRD_PARTY_NOTICES.md");
  copyAsLF(UPSTREAM_DIR, upstreamDir);
  for (const { bundled } of manifest.skills) copyAsLF(path.join(BUNDLED_DIR, bundled), path.join(bundledDir, bundled));
  copyAsLF(NOTICES_FILE, noticesFile);
  return { directory, upstreamDir, bundledDir, noticesFile };
}

/** What test:scripts checks about the repository: the copy and patches, and the license in the notices. */
function repositoryProblems(dirs) {
  return [...checkUpstreamSkills(dirs), ...checkLicenseNotices(dirs)];
}

/** Every file under the given directories, byte for byte. */
function snapshot(...directories) {
  const files = new Map();
  const walk = (directory) => {
    for (const name of readdirSync(directory)) {
      const file = path.join(directory, name);
      if (statSync(file).isDirectory()) walk(file);
      else files.set(file, readFileSync(file));
    }
  };
  for (const directory of directories) walk(directory);
  return files;
}

/** git with core.autocrlf=false, so files are committed with exactly the line endings the test wrote. */
function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

/** A stand-in for the upstream repository holding the copied files, recorded in the sandbox as the copied commit. */
function standInUpstream(directory, upstreamDir) {
  const remote = path.join(directory, "remote");
  mkdirSync(remote);
  git(remote, "init", "--quiet", "--initial-branch=main");
  copyAsLF(path.join(upstreamDir, manifest.copy), remote);
  git(remote, "add", "-A");
  git(remote, "commit", "--quiet", "-m", "copied");
  const local = { ...readManifest(upstreamDir), commit: git(remote, "rev-parse", "HEAD").trim() };
  writeFileSync(path.join(upstreamDir, "upstream.json"), `${JSON.stringify(local, null, 2)}\n`);
  return remote;
}

const NEW_RULE = "- **新しい規則**：上流で足した行。";

/** Upstream adds a rule to a part SIGMA did not change, with the line endings given; returns the new commit. */
function addUpstreamRule(remote, lineEnding = "\n") {
  const skillFile = path.join(remote, skill.upstream);
  const text = readText(skillFile).replace("### 必ず書くこと\n\n", `### 必ず書くこと\n\n${NEW_RULE}\n`);
  writeFileSync(skillFile, text.replace(/\n/g, lineEnding));
  git(remote, "commit", "--quiet", "-am", "a new rule");
  return git(remote, "rev-parse", "HEAD").trim();
}

test("the copied upstream files and the SIGMA patches reproduce the bundled skills", () => {
  assert.deepEqual(repositoryProblems({}), []);
  assert.match(manifest.commit, /^[0-9a-f]{40}$/);
  assert.equal(manifest.license, "MIT");
  assert.ok(manifest.files.LICENSE, "the upstream license travels with the copy");
});

test("blob ids are the ones Git gives the same content", (t) => {
  const { directory } = sandbox(t);
  const file = path.join(directory, "sample.md");
  writeFileSync(file, "高校数学\n$x^{2}$\n");
  // The same bytes on both sides, as written.
  assert.equal(gitBlobId(readFileSync(file, "utf8")), execFileSync("git", ["hash-object", file], { encoding: "utf8" }).trim());
});

test("an edited copy, a stale bundled skill, a patch that no longer applies, an unrecorded file and a missing license are all reported", (t) => {
  const { upstreamDir, bundledDir, noticesFile } = sandbox(t);
  const copy = path.join(upstreamDir, manifest.copy, skill.upstream);
  const original = readText(copy);

  writeFileSync(copy, original.replace("license: MIT\n", "license: MIT-0\n"));
  const edited = checkUpstreamSkills({ upstreamDir, bundledDir });
  assert.ok(edited.some((problem) => problem.includes("differs from https://github.com/Atsu-Taiyo/high-school-skills")), edited.join("\n"));
  assert.ok(edited.some((problem) => problem.includes("does not apply")), edited.join("\n"));
  writeFileSync(copy, original);

  const bundled = path.join(bundledDir, skill.bundled);
  writeFileSync(bundled, `${readText(bundled)}\n追記\n`);
  assert.ok(checkUpstreamSkills({ upstreamDir, bundledDir }).some((problem) => problem.includes("write-patch")));

  writeFileSync(path.join(upstreamDir, manifest.copy, "README.md"), "extra");
  assert.ok(checkUpstreamSkills({ upstreamDir, bundledDir }).some((problem) => problem.includes("not recorded")));

  assert.deepEqual(checkLicenseNotices({ upstreamDir, noticesFile }), []);
  const license = readText(path.join(upstreamDir, manifest.copy, "LICENSE"));
  writeFileSync(noticesFile, readText(noticesFile).replace(license, license.replace("Permission is hereby granted", "Permission is granted")));
  assert.ok(checkLicenseNotices({ upstreamDir, noticesFile }).some((problem) => problem.includes("does not carry")));
});

test("the patch applier refuses context that does not match instead of guessing", () => {
  const patch = ["--- a/SKILL.md", "+++ b/SKILL.md", "@@ -1,3 +1,3 @@", " 一", "-二", "+弐", " 三", ""].join("\n");
  assert.equal(applyUnifiedPatch("一\n二\n三\n四\n", patch), "一\n弐\n三\n四\n");
  assert.throws(() => applyUnifiedPatch("一\nに\n三\n", patch), /context differs at line 2/);
});

test("update carries the SIGMA changes onto a newer upstream commit, and stops at a conflict", (t) => {
  const { directory, upstreamDir, bundledDir, noticesFile } = sandbox(t);
  const remote = standInUpstream(directory, upstreamDir);
  const newer = addUpstreamRule(remote);

  const result = updateUpstreamSkills({ from: remote, upstreamDir, bundledDir });
  assert.deepEqual(result, { commit: newer, conflicts: [] });
  const merged = readText(path.join(bundledDir, skill.bundled));
  assert.ok(merged.includes(NEW_RULE), "the upstream change reaches the bundled skill");
  assert.ok(merged.includes("## SIGMA Studio で書く"), "the SIGMA changes are kept");
  assert.equal(readManifest(upstreamDir).commit, newer);
  assert.deepEqual(repositoryProblems({ upstreamDir, bundledDir, noticesFile }), []);

  // Upstream rewrites a line SIGMA also rewrote: the bundled skill keeps markers and the patch is left alone.
  const skillFile = path.join(remote, skill.upstream);
  writeFileSync(skillFile, readText(skillFile).replace(/^description: .*$/m, "description: 上流で書き換えた説明。"));
  git(remote, "commit", "--quiet", "-am", "a new description");
  const patchBefore = readText(path.join(upstreamDir, skill.patch));
  const conflicted = updateUpstreamSkills({ from: remote, upstreamDir, bundledDir });
  assert.deepEqual(conflicted.conflicts, [skill.bundled]);
  assert.match(readText(path.join(bundledDir, skill.bundled)), /^<<<<<<< SIGMA$/m);
  assert.equal(readText(path.join(upstreamDir, skill.patch)), patchBefore);
  assert.throws(() => writePatches({ upstreamDir, bundledDir }), /conflict markers/);
});

test("a checkout with CRLF line endings (core.autocrlf=true) checks, writes the patch and updates as an LF one does", (t) => {
  const { directory, upstreamDir, bundledDir, noticesFile } = sandbox(t);
  const remote = standInUpstream(directory, upstreamDir);
  const lfPatch = readText(path.join(upstreamDir, skill.patch));
  // The repository as a Windows checkout (or any clone with core.autocrlf=true) has it.
  const repository = path.join(directory, "repository");
  mkdirSync(repository);
  git(repository, "init", "--quiet");
  copyAsLF(upstreamDir, path.join(repository, "upstream"));
  copyAsLF(bundledDir, path.join(repository, "bundled"));
  copyAsLF(noticesFile, path.join(repository, "THIRD_PARTY_NOTICES.md"));
  git(repository, "add", "-A");
  git(repository, "commit", "--quiet", "-m", "as committed");
  const checkout = path.join(directory, "checkout");
  execFileSync("git", ["clone", "--quiet", "-c", "core.autocrlf=true", repository, checkout], { stdio: "ignore" });
  const crlf = {
    upstreamDir: path.join(checkout, "upstream"),
    bundledDir: path.join(checkout, "bundled"),
    noticesFile: path.join(checkout, "THIRD_PARTY_NOTICES.md"),
  };
  const files = {
    bundled: path.join(crlf.bundledDir, skill.bundled),
    patch: path.join(crlf.upstreamDir, skill.patch),
    copy: path.join(crlf.upstreamDir, manifest.copy, skill.upstream),
    license: path.join(crlf.upstreamDir, manifest.copy, "LICENSE"),
    manifest: path.join(crlf.upstreamDir, "upstream.json"),
    notices: crlf.noticesFile,
  };
  for (const file of Object.values(files)) assert.match(readFileSync(file, "utf8"), /\r\n/, `${file} is checked out with CRLF`);

  assert.deepEqual(repositoryProblems(crlf), []);
  writePatches(crlf);
  assert.equal(readText(files.patch), lfPatch, "write-patch records the same patch");

  // The same upstream change as on an LF checkout: no conflict, and every file update writes is LF.
  const before = new Map(Object.entries(files).map(([name, file]) => [name, readText(file)]));
  const newer = addUpstreamRule(remote);
  assert.deepEqual(updateUpstreamSkills({ from: remote, ...crlf }), { commit: newer, conflicts: [] });
  const merged = readText(files.bundled);
  assert.ok(merged.includes(NEW_RULE), "the upstream change reaches the bundled skill");
  assert.ok(merged.includes("## SIGMA Studio で書く"), "the SIGMA changes are kept");
  const rewritten = Object.keys(files).filter((name) => readText(files[name]) !== before.get(name));
  assert.deepEqual(rewritten.sort(), ["bundled", "copy", "manifest", "patch"]);
  for (const name of rewritten) assert.doesNotMatch(readFileSync(files[name], "utf8"), /\r/, `${files[name]} is written with LF`);
  // LICENSE (unchanged, still CRLF) and THIRD_PARTY_NOTICES.md (never written, CRLF) still agree, so test:scripts passes.
  assert.match(readFileSync(files.notices, "utf8"), /\r\n/);
  assert.deepEqual(repositoryProblems(crlf), []);
});

test("an update from an upstream commit with a CRLF file writes nothing and can be tried again", (t) => {
  const { directory, upstreamDir, bundledDir, noticesFile } = sandbox(t);
  const remote = standInUpstream(directory, upstreamDir);
  const before = snapshot(upstreamDir, bundledDir);

  addUpstreamRule(remote, "\r\n");
  let refusal;
  try {
    updateUpstreamSkills({ from: remote, upstreamDir, bundledDir });
  } catch (error) {
    refusal = error;
  }
  assert.deepEqual(snapshot(upstreamDir, bundledDir), before, "not a byte of the working tree changes");
  assert.match(String(refusal?.message), /CRLF line endings[\s\S]*nothing was written/, "the update is refused with the reason");
  assert.deepEqual(repositoryProblems({ upstreamDir, bundledDir, noticesFile }), [], "the next update is not refused at the door");

  // Upstream stores the file with LF again: the same working tree takes the update.
  const skillFile = path.join(remote, skill.upstream);
  writeFileSync(skillFile, readText(skillFile));
  git(remote, "commit", "--quiet", "-am", "LF again");
  const fixed = git(remote, "rev-parse", "HEAD").trim();
  assert.deepEqual(updateUpstreamSkills({ from: remote, upstreamDir, bundledDir }), { commit: fixed, conflicts: [] });
  assert.ok(readText(path.join(bundledDir, skill.bundled)).includes(NEW_RULE));
  assert.deepEqual(repositoryProblems({ upstreamDir, bundledDir, noticesFile }), []);
});

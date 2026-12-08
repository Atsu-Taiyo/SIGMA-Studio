#!/usr/bin/env node
// Keeps the official skills that are adapted from a public skill repository in step with it.
//
// apps/desktop/electron/official-skills-upstream/ holds, for one upstream repository:
//   upstream.json            the repository, the commit that was copied, and each copied file's Git blob id
//   <copy>/...               the copied files, byte for byte as they are at that commit
//   patches/<skill>.patch    the SIGMA changes to one upstream SKILL.md (a unified diff)
// The bundled skill (apps/desktop/electron/official-skills/<skill>/SKILL.md) is the copy with its patch applied.
//
//   node scripts/sync-upstream-skills.mjs check
//     Offline. The copied files match the recorded blob ids, and each patch applied to its copy gives the bundled skill.
//   node scripts/sync-upstream-skills.mjs update [--ref <commit|branch>] [--from <local clone>]
//     Copies a newer upstream commit (default: the default branch) and carries the SIGMA changes over with a
//     three-way merge. On a conflict the bundled skill keeps conflict markers: resolve them, then run write-patch.
//     The files it may write must be committed, unchanged and writable; it writes all of them or none, and if it cannot
//     put them back itself it prints the git restore command that does.
//   node scripts/sync-upstream-skills.mjs write-patch
//     After editing a bundled skill by hand, records the edit as its patch.
//
// The check needs only Node. update and write-patch also need git (git diff --no-index, git merge-file, git cat-file).
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
export const UPSTREAM_DIR = path.join(ROOT, "apps/desktop/electron/official-skills-upstream");
export const BUNDLED_DIR = path.join(ROOT, "apps/desktop/electron/official-skills");
export const NOTICES_FILE = path.join(ROOT, "THIRD_PARTY_NOTICES.md");

/**
 * Every text this script reads or writes goes through toLF: a checkout may have CRLF (core.autocrlf=true),
 * while hashes, patches and merges compare LF text, and every file the script writes is LF.
 * The working tree is written only by commitFiles; writeScratch is for files in a temporary directory.
 */
function toLF(text) {
  return text.replace(/\r\n/g, "\n");
}

export function readText(file) {
  return toLF(readFileSync(file, "utf8"));
}

function writeScratch(file, text) {
  writeFileSync(file, toLF(text));
}

/** The file operations commitFiles uses, on one object so a test can make one of them fail. */
export const io = { openSync, writeFileSync, fsyncSync, closeSync, renameSync, rmSync };

/**
 * Writes `content` to a new temporary file next to `file`, flushes it and returns its path. The path is added to `temps`
 * before the file is created, so a write that fails part way still leaves it on the list to remove.
 */
function stageNextTo(file, content, mode, temps) {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  temps.push(temp);
  const fd = io.openSync(temp, "wx", mode);
  try {
    io.writeFileSync(fd, content);
    io.fsyncSync(fd);
  } finally {
    io.closeSync(fd);
  }
  return temp;
}

/** Runs `action` and says whether it succeeded. */
function attempt(action) {
  try {
    action();
    return true;
  } catch {
    return false;
  }
}

/** Files that cannot be replaced in place: the file or its folder is read-only, or the folder is missing. */
function writeProblems(files) {
  const problems = [];
  const check = (target, problem) => {
    try {
      accessSync(target, constants.W_OK);
    } catch (error) {
      problems.push(`${path.relative(ROOT, target)}: ${problem} (${error.code})`);
    }
  };
  for (const file of files) if (existsSync(file)) check(file, "the file cannot be written");
  for (const directory of new Set(files.map((file) => path.dirname(file)))) check(directory, "files cannot be created or replaced in this folder");
  return problems;
}

/**
 * The only way this script changes the working tree: all of `writes` ([{ file, text }], written as LF) or none of them.
 * Nothing is written when a target or its folder is read-only. Each new text goes to a temporary file in its target's
 * folder and is flushed; only when every one is written are they renamed over their targets. If anything fails, the
 * files already replaced get their original bytes back and the temporary files are removed. If even that fails (a full
 * disk, say), the error gives the git restore command that puts the files back as committed.
 */
function commitFiles(writes) {
  const blocked = writeProblems(writes.map(({ file }) => file));
  if (blocked.length > 0) throw new Error(`Cannot write these, so nothing was changed:\n${blocked.join("\n")}`);
  const temps = [];
  const replaced = [];
  let failing;
  try {
    const staged = writes.map(({ file, text }) => {
      failing = file;
      const original = existsSync(file) ? { bytes: readFileSync(file), mode: statSync(file).mode & 0o7777 } : undefined;
      return { file, original, temp: stageNextTo(file, toLF(text), original?.mode ?? 0o666, temps) };
    });
    for (const entry of staged) {
      failing = entry.file;
      io.renameSync(entry.temp, entry.file);
      replaced.push(entry);
    }
  } catch (error) {
    const notPutBack = replaced.reverse().filter(({ file, original }) => !attempt(() => {
      if (original === undefined) io.rmSync(file, { force: true });
      else io.renameSync(stageNextTo(file, original.bytes, original.mode, temps), file);
    })).map(({ file }) => file);
    const leftOver = temps.filter((temp) => !attempt(() => io.rmSync(temp, { force: true })));
    const reason = `Could not write ${path.relative(ROOT, failing)}: ${error.message}`;
    if (notPutBack.length === 0 && leftOver.length === 0) {
      throw new Error(`${reason}; nothing was changed. Fix the cause and run the same command again.`, { cause: error });
    }
    throw new Error([
      `${reason}; some files could not be put back.`,
      ...(notPutBack.length > 0 ? [`Put these back as committed: ${restoreCommand(notPutBack)}`] : []),
      ...(leftOver.length > 0 ? [`Delete these temporary files: ${leftOver.map((temp) => shellQuote(temp)).join(" ")}`] : []),
      "Then fix the cause and run the same command again.",
    ].join("\n"), { cause: error });
  }
}

/** Patches and comparisons treat a missing final newline as present, so diffs never carry "No newline" markers. */
function withFinalNewline(text) {
  return text.endsWith("\n") ? text : `${text}\n`;
}

/** The id Git gives a file's content (`git hash-object`), so the copy can be matched to the upstream tree offline. */
export function gitBlobId(text) {
  const body = Buffer.from(text, "utf8");
  return createHash("sha1").update(`blob ${body.length}\0`).update(body).digest("hex");
}

export function readManifest(upstreamDir = UPSTREAM_DIR) {
  return JSON.parse(readText(path.join(upstreamDir, "upstream.json")));
}

function listFiles(directory, prefix = "") {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? listFiles(path.join(directory, entry.name), relative) : [relative];
  });
}

/**
 * Applies a unified diff to `text` and fails on anything but an exact match.
 * Patches here are generated by write-patch and must apply as they are, so there is no fuzz:
 * a hunk whose context differs means the copy or the patch was edited by hand.
 */
export function applyUnifiedPatch(text, patch) {
  const source = withFinalNewline(text).split("\n");
  const lines = patch.split("\n");
  const output = [];
  let cursor = 0;
  let index = lines.findIndex((line) => line.startsWith("@@ "));
  if (index < 0) return text;
  while (index < lines.length && lines[index].startsWith("@@ ")) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[index]);
    if (!header) throw new Error(`Unreadable hunk header: ${lines[index]}`);
    const oldStart = Number(header[1]);
    const oldCount = header[2] === undefined ? 1 : Number(header[2]);
    const start = oldCount === 0 ? oldStart : oldStart - 1;
    if (start < cursor) throw new Error(`Hunks overlap at line ${oldStart}`);
    output.push(...source.slice(cursor, start));
    cursor = start;
    index += 1;
    for (; index < lines.length && !lines[index].startsWith("@@ "); index += 1) {
      const line = lines[index];
      if (line === "" && index === lines.length - 1) break;
      const kind = line[0];
      const body = line.slice(1);
      if (kind === " " || kind === "-") {
        if (source[cursor] !== body) {
          throw new Error(`Patch context differs at line ${cursor + 1}: expected ${JSON.stringify(body)}, found ${JSON.stringify(source[cursor])}`);
        }
        cursor += 1;
        if (kind === " ") output.push(body);
      } else if (kind === "+") {
        output.push(body);
      } else {
        throw new Error(`Unreadable patch line: ${JSON.stringify(line)}`);
      }
    }
  }
  output.push(...source.slice(cursor));
  return output.join("\n");
}

/**
 * Everything check looks at, as LF text: the manifest, every file in the copy, and each skill's patch and bundled skill.
 * check reads it from disk; update builds the next one in memory and writes it only when it checks.
 */
function readState({ upstreamDir, bundledDir }) {
  const manifest = readManifest(upstreamDir);
  const copyDir = path.join(upstreamDir, manifest.copy);
  const readIfPresent = (file) => (existsSync(file) ? readText(file) : undefined);
  return {
    manifest,
    copy: new Map((existsSync(copyDir) ? listFiles(copyDir) : []).map((file) => [file, readText(path.join(copyDir, file))])),
    patches: new Map((manifest.skills ?? []).map((skill) => [skill.patch, readIfPresent(path.join(upstreamDir, skill.patch))])),
    bundled: new Map((manifest.skills ?? []).map((skill) => [skill.bundled, readIfPresent(path.join(bundledDir, skill.bundled))])),
  };
}

/** The copy holds exactly the recorded files, each with its recorded blob id. */
function copyProblems({ manifest, copy }) {
  const problems = [];
  if (!/^[0-9a-f]{40}$/.test(manifest.commit ?? "")) problems.push(`upstream.json: commit must be a full 40-character id, got ${JSON.stringify(manifest.commit)}`);
  const recorded = Object.keys(manifest.files ?? {}).sort();
  for (const file of [...copy.keys()].sort().filter((name) => !recorded.includes(name))) {
    problems.push(`${manifest.copy}/${file}: not recorded in upstream.json (copy only files listed there)`);
  }
  for (const file of recorded) {
    const text = copy.get(file);
    if (text === undefined) {
      problems.push(`${manifest.copy}/${file}: missing`);
      continue;
    }
    const actual = gitBlobId(text);
    if (actual !== manifest.files[file]) {
      problems.push(`${manifest.copy}/${file}: differs from ${manifest.repository} at ${manifest.commit} (blob ${actual}, recorded ${manifest.files[file]}). Do not edit the copy; change the patch instead.`);
    }
  }
  return problems;
}

/** Each patch applies to its copied file and gives the bundled skill. Skills in `skip` (left in conflict) are not checked. */
function patchProblems({ manifest, copy, patches, bundled }, skip = new Set()) {
  const problems = [];
  for (const skill of manifest.skills ?? []) {
    if (skip.has(skill.bundled)) continue;
    if (!Object.hasOwn(manifest.files ?? {}, skill.upstream)) {
      problems.push(`${skill.patch}: its upstream file ${skill.upstream} is not in files`);
      continue;
    }
    const upstreamText = copy.get(skill.upstream);
    if (upstreamText === undefined) continue; // reported by copyProblems
    const patch = patches.get(skill.patch);
    if (patch === undefined) {
      problems.push(`${skill.patch}: missing. Run: node scripts/sync-upstream-skills.mjs write-patch`);
      continue;
    }
    let expected;
    try {
      expected = applyUnifiedPatch(upstreamText, patch);
    } catch (error) {
      problems.push(`${skill.patch}: does not apply to ${manifest.copy}/${skill.upstream}: ${error.message}`);
      continue;
    }
    const text = bundled.get(skill.bundled);
    if (text === undefined || withFinalNewline(text) !== expected) {
      problems.push(`official-skills/${skill.bundled}: differs from ${skill.upstream} with ${skill.patch} applied. After editing the bundled skill, run: node scripts/sync-upstream-skills.mjs write-patch`);
    }
  }
  return problems;
}

/** Writes the files of `next` whose text differs from `current`, all or none (commitFiles). Returns the paths written. */
function writeState(next, current, { upstreamDir, bundledDir }) {
  const copyDir = path.join(upstreamDir, next.manifest.copy);
  const manifestText = (manifest) => `${JSON.stringify(manifest, null, 2)}\n`;
  const writes = [
    ...[...next.copy].map(([file, text]) => [path.join(copyDir, file), text, current.copy.get(file)]),
    ...[...next.patches].map(([file, text]) => [path.join(upstreamDir, file), text, current.patches.get(file)]),
    ...[...next.bundled].map(([file, text]) => [path.join(bundledDir, file), text, current.bundled.get(file)]),
    [path.join(upstreamDir, "upstream.json"), manifestText(next.manifest), manifestText(current.manifest)],
  ];
  const changed = writes.filter(([, text, previous]) => text !== undefined && text !== previous).map(([file, text]) => ({ file, text }));
  commitFiles(changed);
  return changed.map(({ file }) => file);
}

/** Problems with the copy and the patches; empty when everything agrees. Offline. */
export function checkUpstreamSkills({ upstreamDir = UPSTREAM_DIR, bundledDir = BUNDLED_DIR } = {}) {
  const state = readState({ upstreamDir, bundledDir });
  return [...copyProblems(state), ...patchProblems(state)];
}

/** THIRD_PARTY_NOTICES.md carries the copied LICENSE as it is now, compared as LF text like everything else. */
export function checkLicenseNotices({ upstreamDir = UPSTREAM_DIR, noticesFile = NOTICES_FILE } = {}) {
  const manifest = readManifest(upstreamDir);
  const licenseFile = path.join(upstreamDir, manifest.copy, "LICENSE");
  const notices = path.basename(noticesFile);
  if (!Object.hasOwn(manifest.files ?? {}, "LICENSE") || !existsSync(licenseFile)) return [`upstream.json: the upstream LICENSE must travel with the copy (files.LICENSE)`];
  if (!existsSync(noticesFile)) return [`${notices}: missing`];
  const text = readText(noticesFile);
  const problems = [];
  if (!text.includes(`## ${manifest.copy}`)) problems.push(`${notices}: has no "## ${manifest.copy}" section`);
  if (!text.includes(readText(licenseFile))) problems.push(`${notices}: does not carry ${manifest.copy}/LICENSE as it is now. Copy the license text into its section.`);
  return problems;
}

function git(args, options = {}) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
}

/** A word for a POSIX shell (or PowerShell): bare when it is plain, otherwise single-quoted. */
function shellQuote(word) {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}

/** The git work tree holding `files`, and their paths in it, with forward slashes as git prints them. */
function gitWorkTree(files) {
  const top = realpathSync(git(["-C", path.dirname(files[0]), "rev-parse", "--show-toplevel"], { stdio: ["ignore", "pipe", "ignore"] }).trim());
  const inTree = (file) => path.relative(top, path.join(realpathSync(path.dirname(file)), path.basename(file))).split(path.sep).join("/");
  return { top, paths: files.map(inTree) };
}

/** The git command that puts `files` back as they are committed. */
function restoreCommand(files) {
  try {
    const { top, paths } = gitWorkTree(files);
    return ["git", "-C", top, "restore", "--", ...paths].map(shellQuote).join(" ");
  } catch {
    return ["git", "restore", "--", ...files].map(shellQuote).join(" ");
  }
}

/**
 * update writes only files that are committed and unchanged (in the index and the working tree), so that
 * `git restore` always takes them back to where the update started. Returns what stands in the way.
 */
function gitProblems(files) {
  let tree;
  try {
    tree = gitWorkTree(files);
  } catch {
    return [`${path.relative(ROOT, path.dirname(files[0]))}: not in a git work tree. update needs one, so that git restore can undo it.`];
  }
  const { top, paths } = tree;
  const inside = paths.filter((file) => !file.startsWith("../"));
  const list = (...args) => git(["--literal-pathspecs", "-C", top, ...args, "--", ...inside]).split("\0").filter(Boolean);
  const tracked = new Set(inside.length > 0 ? list("ls-files", "-z") : []);
  const changed = new Set((inside.length > 0 ? list("status", "--porcelain", "-z", "--untracked-files=all") : []).map((entry) => entry.slice(3)));
  return paths.flatMap((file) => {
    if (file.startsWith("../")) return [`${file}: outside the git work tree ${top}`];
    if (!tracked.has(file)) return [`${file}: not committed to git. Commit it before updating, so that git restore can undo the update.`];
    if (changed.has(file)) return [`${file}: has uncommitted changes. Commit or restore it before updating, so that git restore can undo the update.`];
    return [];
  });
}

/** Every file update may write: the copied files, each skill's patch and bundled skill, and upstream.json. */
function updateTargets(manifest, { upstreamDir, bundledDir }) {
  return [
    ...Object.keys(manifest.files ?? {}).map((file) => path.join(upstreamDir, manifest.copy, file)),
    ...(manifest.skills ?? []).flatMap((skill) => [path.join(upstreamDir, skill.patch), path.join(bundledDir, skill.bundled)]),
    path.join(upstreamDir, "upstream.json"),
  ];
}

/** A unified diff from the upstream SKILL.md to the bundled one, with stable a/SKILL.md, b/SKILL.md names. */
function diffSkill(upstreamText, bundledText) {
  const work = mkdtempSync(path.join(os.tmpdir(), "sigma-skill-diff-"));
  try {
    mkdirSync(path.join(work, "a"));
    mkdirSync(path.join(work, "b"));
    writeScratch(path.join(work, "a/SKILL.md"), withFinalNewline(upstreamText));
    writeScratch(path.join(work, "b/SKILL.md"), withFinalNewline(bundledText));
    const result = spawnSync("git", ["diff", "--no-index", "--no-color", "--no-ext-diff", "--diff-algorithm=histogram", "-U3", "a/SKILL.md", "b/SKILL.md"], { cwd: work, encoding: "utf8" });
    if (result.status !== 0 && result.status !== 1) throw new Error(result.stderr);
    const body = result.stdout.split("\n");
    const first = body.findIndex((line) => line.startsWith("@@ "));
    return first < 0 ? "" : toLF(["--- a/SKILL.md", "+++ b/SKILL.md", ...body.slice(first)].join("\n"));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The patch from an upstream SKILL.md to its bundled skill, confirmed with the applier check uses. */
function makePatch(upstreamText, bundledText, skill) {
  if (/^(<{7}|={7}|>{7})( |$)/m.test(bundledText)) throw new Error(`official-skills/${skill.bundled} still has conflict markers`);
  const patch = diffSkill(upstreamText, bundledText);
  if (applyUnifiedPatch(upstreamText, patch) !== withFinalNewline(bundledText)) throw new Error(`${skill.patch} would not reproduce official-skills/${skill.bundled}`);
  return patch;
}

export function writePatches({ upstreamDir = UPSTREAM_DIR, bundledDir = BUNDLED_DIR } = {}) {
  const current = readState({ upstreamDir, bundledDir });
  const next = { ...current, patches: new Map(current.patches) };
  for (const skill of current.manifest.skills) {
    next.patches.set(skill.patch, makePatch(current.copy.get(skill.upstream), current.bundled.get(skill.bundled), skill));
  }
  const written = writeState(next, current, { upstreamDir, bundledDir });
  console.log(written.length > 0 ? written.map((file) => `wrote ${path.relative(ROOT, file)}`).join("\n") : "The patches already match the bundled skills.");
}

/** A three-way merge of LF texts in `scratch`: ours = bundled skill, base = the old copy, theirs = the new upstream. */
function mergeSkill(scratch, inputs) {
  for (const [name, text] of Object.entries(inputs)) writeScratch(path.join(scratch, `${name}.md`), text);
  const merged = spawnSync("git", ["merge-file", "-p", "-L", "SIGMA", "-L", "previous upstream", "-L", "new upstream", "ours.md", "base.md", "theirs.md"], { cwd: scratch, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (merged.status < 0 || merged.status === null || merged.status > 127) throw new Error(merged.stderr);
  return { text: toLF(merged.stdout), conflicted: merged.status > 0 };
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (name === "--ref" || name === "--from") options[name.slice(2)] = argv[++index];
    else throw new Error(`Unknown option ${name}`);
  }
  return options;
}

/**
 * Copies a newer upstream commit and carries the SIGMA changes over. The new copy, manifest, bundled skills and patches
 * are built in memory and checked as check would; only then are they written (commitFiles). A refusal writes nothing, so
 * it can be retried. A skill left in conflict is written with markers and keeps its old patch until write-patch.
 */
export function updateUpstreamSkills({ ref, from, upstreamDir = UPSTREAM_DIR, bundledDir = BUNDLED_DIR } = {}) {
  const dirs = { upstreamDir, bundledDir };
  const current = readState(dirs);
  const { manifest } = current;
  // Every file the update may write is committed, unchanged and writable, so a failure part way is undone by commitFiles
  // or, failing that, by the git restore command it prints; and the copy and patches check.
  const targets = updateTargets(manifest, dirs);
  const problems = [...gitProblems(targets), ...writeProblems(targets), ...copyProblems(current), ...patchProblems(current)];
  if (problems.length > 0) throw new Error(`Fix these before updating; nothing was written:\n${problems.join("\n")}`);
  const scratch = mkdtempSync(path.join(os.tmpdir(), "sigma-skill-upstream-"));
  try {
    // A local clone is read as it is (no fetch), so it can be used offline.
    const source = from ? path.resolve(from) : path.join(scratch, "clone");
    if (!from) git(["clone", "--quiet", "--filter=blob:none", manifest.repository, source]);
    const commit = git(["-C", source, "rev-parse", "--verify", `${ref ?? "HEAD"}^{commit}`]).trim();
    if (commit === manifest.commit) {
      console.log(`Already at ${commit}.`);
      return { commit, conflicts: [] };
    }
    console.log(`Updating ${manifest.repository} ${manifest.commit.slice(0, 7)} -> ${commit.slice(0, 7)}`);
    const changed = git(["-C", source, "diff", "--stat", manifest.commit, commit, "--", ...new Set(manifest.skills.map((skill) => path.posix.dirname(skill.upstream)))]);
    if (changed.trim()) console.log(`Upstream changes in the adapted skills (review references/ and scripts/ too; only SKILL.md is carried over):\n${changed}`);

    const next = { manifest: { ...manifest, commit, files: {} }, copy: new Map(), patches: new Map(current.patches), bundled: new Map(current.bundled) };
    for (const file of Object.keys(manifest.files)) {
      // The copy is LF and its blob id is the upstream one, so an upstream file stored with CRLF cannot be copied.
      const text = git(["-C", source, "cat-file", "blob", `${commit}:${file}`]);
      if (text.includes("\r")) {
        throw new Error(`${file} at ${commit.slice(0, 7)} has CRLF line endings. The copy is kept as LF and must match the upstream blob id, so this commit cannot be copied; nothing was written. Ask upstream to store the file with LF.`);
      }
      next.copy.set(file, text);
      next.manifest.files[file] = git(["-C", source, "rev-parse", `${commit}:${file}`]).trim();
    }
    const conflicts = [];
    for (const skill of manifest.skills) {
      const merged = mergeSkill(scratch, { ours: current.bundled.get(skill.bundled), base: current.copy.get(skill.upstream), theirs: next.copy.get(skill.upstream) });
      next.bundled.set(skill.bundled, merged.text);
      if (merged.conflicted) conflicts.push(skill.bundled);
      else next.patches.set(skill.patch, makePatch(next.copy.get(skill.upstream), merged.text, skill));
    }
    const nextProblems = [...copyProblems(next), ...patchProblems(next, new Set(conflicts))];
    if (nextProblems.length > 0) throw new Error(`The update to ${commit.slice(0, 7)} does not check, so nothing was written:\n${nextProblems.join("\n")}`);
    writeState(next, current, dirs);
    return { commit, conflicts };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [command = "check", ...rest] = process.argv.slice(2);
  try {
    if (command === "check") {
      const problems = [...checkUpstreamSkills(), ...checkLicenseNotices()];
      if (problems.length > 0) {
        console.error(problems.join("\n"));
        process.exit(1);
      }
      const manifest = readManifest();
      console.log(`Official skills match ${manifest.repository} at ${manifest.commit.slice(0, 7)} with their SIGMA patches, and ${path.basename(NOTICES_FILE)} carries its license.`);
    } else if (command === "write-patch") {
      writePatches();
    } else if (command === "update") {
      const { conflicts } = updateUpstreamSkills(parseArgs(rest));
      // The upstream LICENSE may have changed with the commit; THIRD_PARTY_NOTICES.md is not written here.
      for (const problem of checkLicenseNotices()) console.error(problem);
      if (conflicts.length > 0) {
        console.error(`Conflicts in ${conflicts.map((file) => `official-skills/${file}`).join(", ")}. Resolve the markers, then run: node scripts/sync-upstream-skills.mjs write-patch`);
        process.exit(1);
      }
      console.log("Done. Run the official skill tests: pnpm --filter @sigma-studio/desktop exec vitest run electron/official-skills.test.ts");
    } else {
      console.error("Usage: node scripts/sync-upstream-skills.mjs [check | update [--ref <ref>] [--from <clone>] | write-patch]");
      process.exit(2);
    }
  } catch (error) {
    // A refusal or a failed write: the reason, which says whether anything was changed, without a stack trace.
    console.error(error.message);
    process.exit(1);
  }
}

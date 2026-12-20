#!/usr/bin/env node
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_EXTENSIONS = /\.(?:[cm]?[jt]sx?|json)$/i;
const BUILD_TEXT_EXTENSIONS = /\.(?:[cm]?js|map|html|css|json|txt)$/i;
const PRIVATE_FILE_EXTENSIONS = /\.(?:prt|sdw|cab|pdf|ttf|otf|woff2?)$/i;
const BUNDLED_PUBLIC_FONT = /^apps\/desktop\/(?:out|\.next)\/(?:_next\/)?static\/media\/(?:KaTeX_|m-plus-1p-|noto-(?:sans-symbols|serif-jp)-|stix-two-math-)[^/]+\.(?:ttf|otf|woff2?)$/i;
// OpenType bytes decoded from the pinned, redistributable Fontsource packages.
// A same-named local/system font must still fail the private material audit.
const TEX_PROJECT_FONT_HASHES = new Map([
  ["m-plus-1p-400.ttf", "15e125e61cf696ed5acc4dea6f900a4139f12764c6cf32ba2cebd8a694a9af67"],
  ["m-plus-1p-500.ttf", "6b468cf34d8dd0af2a62f3f634c7c3b27282f855b6a40673eb3223b27d83b1c8"],
  ["m-plus-1p-700.ttf", "e11bc5257ccdb5a6ae5c21fb53ff4f56c1ec80c0c1087d70856994ef2b786619"],
  ["noto-sans-symbols-400.ttf", "e088f4a2e4c53b03506a1f0a06aeeaf6903edf7394ae9918a680a0b2fab53485"],
  ["noto-serif-jp-400.ttf", "40be5aaf503462127867fa9f55cf744ce76aafba2c26dfa4ba7fb7c110a4b51d"],
  ["noto-serif-jp-500.ttf", "097d8df94a645d89a94fedd01dd0318e583e58a82c5f90f58314ad3d9e5335ca"],
  ["noto-serif-jp-700.ttf", "b90e69b52cfcec2ce4b50a057ffeade2d16e7394247ad17b108d55903a614520"],
  ["stix-two-math-400.ttf", "cce23a5b5a3f0365a26c6ff43eb65ce45ad79ea6c3f8233997083723f32cd35d"],
]);
function isPublicTexFont(relativePath, absolutePath) {
  if (path.posix.dirname(relativePath) !== "apps/desktop/dist-electron/tex-fonts") return false;
  const expected = TEX_PROJECT_FONT_HASHES.get(path.basename(absolutePath));
  return expected && createHash("sha256").update(readFileSync(absolutePath)).digest("hex") === expected;
}
const PRIVATE_PATHS = [
  /^(?:tmp|outputs?|materials|corpus|research)\//i,
  /(?:^|\/)private(?:-conversion)?\//i,
];
// Dependency names only. Ordinary UI copy mentioning the supported file type remains
// public; no source-document fingerprints live here.
const PRIVATE_CONTENT = [
  /(?:^|[\s"'])fontkit(?:[\s"'/]|$)/im,
];
const MAX_TEXT_BYTES = 32 * 1024 * 1024;

// Product- and file-specific rules never live in this public file. A maintainer can
// supply them locally as JSON ({ "paths": [regex...], "content": [regex...] }) named by
// SIGMA_PRIVATE_AUDIT_RULES. A bad file throws, so the gate fails closed.
let externalRulesCache;
function externalRules() {
  const file = process.env.SIGMA_PRIVATE_AUDIT_RULES ?? "";
  if (externalRulesCache?.file === file) return externalRulesCache.rules;
  const compile = (list) => (Array.isArray(list) ? list : []).map((source) => new RegExp(source, "i"));
  const parsed = file ? JSON.parse(readFileSync(file, "utf8")) : {};
  const rules = { paths: compile(parsed.paths), content: compile(parsed.content) };
  externalRulesCache = { file, rules };
  return rules;
}

export function privatePathReason(relativePath) {
  const normalized = relativePath.replaceAll("\\", "/");
  if (PRIVATE_FILE_EXTENSIONS.test(normalized)) return "source material or font file";
  if ([...PRIVATE_PATHS, ...externalRules().paths].some((pattern) => pattern.test(normalized))) return "private converter path";
  return undefined;
}

export function privateContentReason(content) {
  const text = Buffer.isBuffer(content) ? content.toString("utf8") : content;
  if ([...PRIVATE_CONTENT, ...externalRules().content].some((pattern) => pattern.test(text))) return "private converter import or dependency";
  return undefined;
}

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
}

function stagedEntries(cwd) {
  return git(cwd, "ls-files", "--stage", "-z").toString("utf8").split("\0").filter(Boolean).map((line) => {
    const match = /^(\d{6}) ([0-9a-f]+) (\d)\t([\s\S]+)$/.exec(line);
    if (!match) throw new Error("Could not read Git index entry");
    return { mode: match[1], oid: match[2], stage: Number(match[3]), name: match[4] };
  });
}

function trackedEntries(cwd) {
  try {
    return git(cwd, "ls-tree", "-r", "-z", "HEAD").toString("utf8").split("\0").filter(Boolean).map((line) => {
      const match = /^(\d{6}) blob ([0-9a-f]+)\t([\s\S]+)$/.exec(line);
      if (!match) throw new Error("Could not read Git tree entry");
      return { mode: match[1], oid: match[2], stage: 0, name: match[3] };
    });
  } catch (error) {
    // A fresh repository has no HEAD; its index is still audited by --staged.
    if (error?.status === 128) return [];
    throw error;
  }
}

export function auditGitEntries(entries, readBlob) {
  const findings = [];
  for (const entry of entries) {
    const reason = privatePathReason(entry.name);
    if (reason) {
      findings.push(`${entry.name}: ${reason}`);
      continue;
    }
    if (entry.stage !== 0) {
      findings.push(`${entry.name}: unresolved index stage`);
      continue;
    }
    if (entry.mode !== "100644" && entry.mode !== "100755") continue;
    if (!SOURCE_EXTENSIONS.test(entry.name) || entry.name === "scripts/audit-private-conversion.mjs") continue;
    const blob = readBlob(entry.oid);
    if (blob.length > MAX_TEXT_BYTES) {
      findings.push(`${entry.name}: source file exceeds audit limit`);
      continue;
    }
    const contentReason = privateContentReason(blob);
    if (contentReason) findings.push(`${entry.name}: ${contentReason}`);
  }
  return findings;
}

function auditGit(cwd, mode) {
  const entries = mode === "staged" ? stagedEntries(cwd) : trackedEntries(cwd);
  return auditGitEntries(entries, (oid) => git(cwd, "cat-file", "blob", oid));
}

// Bound both the metadata request and the total buffered payload. A single
// larger blob still fits under the existing 32 MiB source limit.
const MAX_BATCH_OBJECTS = 2048;
const TARGET_BATCH_BYTES = 8 * 1024 * 1024;

function catFileBatch(cwd, option, entries) {
  const input = entries.map(({ oid }) => oid + "\n").join("");
  return execFileSync("git", ["cat-file", option], { cwd, input, maxBuffer: 64 * 1024 * 1024 });
}

function auditBlobBatch(cwd, entries, report) {
  if (!entries.length) return;
  const output = catFileBatch(cwd, "--batch", entries);
  let offset = 0;
  for (const { oid, name, size } of entries) {
    const header = Buffer.from(`${oid} blob ${size}\n`);
    const start = offset + header.length;
    const end = start + size;
    if (!output.subarray(offset, start).equals(header) || output[end] !== 10) {
      throw new Error(`Invalid Git blob response for ${oid}`);
    }
    const reason = privateContentReason(output.subarray(start, end));
    if (reason) report(name, reason);
    offset = end + 1;
  }
  if (offset !== output.length) throw new Error("Unexpected trailing Git blob data");
}

function auditObjectBatch(cwd, entries, report) {
  if (!entries.length) return;
  const lines = catFileBatch(cwd, "--batch-check", entries).toString("utf8").split("\n");
  if (lines.pop() !== "" || lines.length !== entries.length) throw new Error("Invalid Git object count");
  let pending = [];
  let bytes = 0;
  function flush() {
    auditBlobBatch(cwd, pending, report);
    pending = [];
    bytes = 0;
  }
  for (const [index, { oid, name }] of entries.entries()) {
    const match = /^([0-9a-f]+) (blob|tree|commit|tag) (\d+)$/.exec(lines[index]);
    if (!match || match[1] !== oid || !Number.isSafeInteger(Number(match[3]))) {
      throw new Error(`Invalid Git object response for ${oid}`);
    }
    if (match[2] !== "blob") continue;
    const size = Number(match[3]);
    if (bytes + size > TARGET_BATCH_BYTES) flush();
    if (size > MAX_TEXT_BYTES) {
      report(name, "source file exceeds audit limit");
      continue;
    }
    pending.push({ oid, name, size });
    bytes += size;
  }
  flush();
}

function gitRecords(output, delimiter) {
  const records = output.toString("utf8").split(delimiter);
  if (records.pop() !== "") throw new Error("Truncated Git history output");
  return records;
}

export function auditPushedRefs(cwd, input) {
  const findings = [];
  const checkedBlobs = new Set();
  for (const line of input.split("\n").filter(Boolean)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 4) throw new Error("Could not read pre-push refs");
    const [localRef, localOid, , remoteOid] = fields;
    if (/^0+$/.test(localOid)) continue; // Deleting a remote ref sends no new objects.
    // A new public branch can expose commits already known to a different,
    // private remote. Audit its entire reachable history in that case.
    const range = /^0+$/.test(remoteOid)
      ? [localOid]
      : [localOid, `^${remoteOid}`];
    const changedPaths = gitRecords(git(cwd, "log", "-m", "--format=", "--name-only", "-z", ...range), "\0")
      .map((name) => name.replace(/^\n+/, "")).filter(Boolean);
    for (const name of changedPaths) {
      const reason = privatePathReason(name);
      if (reason) findings.push(`${localRef}: ${name}: ${reason}`);
    }
    const objects = gitRecords(git(cwd, "rev-list", "--objects", ...range), "\n");
    const report = (name, reason) => findings.push(`${localRef}: ${name}: ${reason}`);
    const entries = [];
    for (const object of objects) {
      const separator = object.indexOf(" ");
      if (separator < 0) continue; // Commit objects have no path.
      const oid = object.slice(0, separator);
      const name = object.slice(separator + 1);
      if (!SOURCE_EXTENSIONS.test(name) || name === "scripts/audit-private-conversion.mjs" || checkedBlobs.has(oid)) continue;
      checkedBlobs.add(oid);
      entries.push({ oid, name });
      if (entries.length === MAX_BATCH_OBJECTS) {
        auditObjectBatch(cwd, entries, report);
        entries.length = 0;
      }
    }
    auditObjectBatch(cwd, entries, report);
  }
  return findings;
}

function visitBuildFiles(directory, visit) {
  if (!existsSync(directory)) return false;
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    const absolutePath = path.join(directory, item.name);
    if (item.isDirectory()) visitBuildFiles(absolutePath, visit);
    else if (item.isFile()) visit(absolutePath, false);
    else if (item.isSymbolicLink()) visit(absolutePath, true);
  }
  return true;
}

export function auditPublicBuildArtifacts(root = REPOSITORY_ROOT) {
  const findings = [];
  const desktop = path.join(root, "apps/desktop");
  let foundOutput = false;
  // `.next/dev` and `.next/cache` are local development state, never packaged.
  for (const directory of ["dist-electron", "out", ".next/server", ".next/static", ".next/standalone"]) {
    foundOutput = visitBuildFiles(path.join(desktop, directory), (absolutePath, isSymlink) => {
      const relativePath = path.relative(root, absolutePath).replaceAll(path.sep, "/");
      if (isSymlink) {
        findings.push(`${relativePath}: uninspectable build symlink`);
        return;
      }
      const pathReason = (BUNDLED_PUBLIC_FONT.test(relativePath) || isPublicTexFont(relativePath, absolutePath)) ? undefined : privatePathReason(relativePath);
      if (pathReason) {
        findings.push(`${relativePath}: ${pathReason}`);
        return;
      }
      // Generated maps and chunks may be large; reject uninspectable text rather
      // than silently accepting an output that this gate did not examine.
      if (!BUILD_TEXT_EXTENSIONS.test(relativePath)) return;
      const size = lstatSync(absolutePath).size;
      if (size > MAX_TEXT_BYTES) {
        findings.push(`${relativePath}: build text exceeds audit limit`);
        return;
      }
      const contentReason = privateContentReason(readFileSync(absolutePath));
      if (contentReason) findings.push(`${relativePath}: ${contentReason}`);
    }) || foundOutput;
  }
  if (!foundOutput) findings.push("No public build output found");
  return findings;
}

function main() {
  const modes = process.argv.slice(2);
  if (!modes.length || modes.some((mode) => !["--staged", "--tracked", "--build", "--pushed"].includes(mode))) {
    console.error("Usage: node scripts/audit-private-conversion.mjs [--staged] [--tracked] [--build] [--pushed]");
    process.exitCode = 2;
    return;
  }
  // pnpm workspace scripts run from apps/desktop. Audit the whole repository,
  // so build paths and private-path rules keep the same meaning at any depth.
  const cwd = git(process.cwd(), "rev-parse", "--show-toplevel").toString("utf8").trim();
  const findings = [...new Set(modes.flatMap((mode) => mode === "--build"
    ? auditPublicBuildArtifacts(cwd)
    : mode === "--pushed"
      ? auditPushedRefs(cwd, readFileSync(0, "utf8"))
      : auditGit(cwd, mode.slice(2))))];
  if (findings.length) {
    for (const finding of findings.slice(0, 20)) console.error(`Blocked: ${finding}`);
    if (findings.length > 20) console.error(`Blocked: ${findings.length - 20} additional finding(s)`);
    process.exitCode = 1;
  } else {
    console.log(`Private conversion audit passed (${modes.join(", ")}).`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

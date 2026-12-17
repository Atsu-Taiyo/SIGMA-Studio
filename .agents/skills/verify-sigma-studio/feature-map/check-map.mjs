#!/usr/bin/env node
// A review aid only: no test execution, report promotion, or writes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

const root = resolve(import.meta.dirname, "../../../..");
const skill = ".agents/skills/verify-sigma-studio/";
const mapPath = skill + "feature-map/feature-map.json";
const schemaPath = skill + "feature-map/feature-map.schema.json";
const runner = skill + "cli-proof/prove.mjs";
const probeInputs = (f) => [runner, skill + "cli-proof/fixtures/" +
  (f.probe === "reference" ? "inline-reference.json" : "output-profiles.json")];
const read = (path) => readFileSync(join(root, path), "utf8");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 ** 2 });
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const guide = (id) => skill + "features/" + id + ".md";
export const map = JSON.parse(read(mapPath));
const schema = JSON.parse(read(schemaPath));

function list(values, name, allowEmpty = false) {
  assert(Array.isArray(values) && (allowEmpty || values.length), "missing " + name);
  assert(values.every((v) => typeof v === "string" && v.trim()), "blank " + name);
  assert.equal(new Set(values).size, values.length, "duplicate " + name);
}

function checkPrefix(path) {
  assert(/^[\w./-]+$/.test(path) && !path.startsWith("/") && !path.split("/").includes(".."), path);
  const absolute = join(root, path);
  if (!existsSync(absolute)) {
    assert(!path.endsWith("/") && existsSync(dirname(absolute)) &&
      readdirSync(dirname(absolute)).some((f) => f.startsWith(basename(absolute))), "stale prefix: " + path);
  }
}

export function checkGuides(features, files) {
  const expected = features.filter((f) => f.stage === "guide").map((f) => f.id + ".md").sort();
  const links = [...files["README.md"].matchAll(/^- \[[^\]]+\]\(\.\/([^)]+\.md)\)/gm)].map((m) => m[1]);
  assert.deepEqual(links.sort(), expected, "guide index drift");
  assert.deepEqual(Object.keys(files).filter((p) => p !== "README.md").sort(), expected, "guide file drift");
  for (const f of features.filter((f) => f.stage === "guide")) {
    const doc = files[f.id + ".md"].replaceAll("\r\n", "\n");
    const sections = doc.split(/^## (.+)$/gm);
    assert.deepEqual(sections.filter((_, i) => i % 2), [
      "Sub-features", "How to get to it (user POV)", "Driving it with sigma-verify", "Gotchas",
    ], "guide headings: " + f.id);
    assert.deepEqual([...sections[2].matchAll(/^- \x60([\w-]+)\x60/gm)].map((m) => m[1]), f.subFeatures,
      "sub-feature drift: " + f.id);
    assert(sections[4].trim() && sections[6].trim().startsWith("Preconditions:"), "guide steps: " + f.id);
  }
}

export function validate(m, today = new Date().toISOString().slice(0, 10)) {
  for (const key of Object.keys(m)) assert(Object.hasOwn(schema.properties, key), "unknown field: " + key);
  for (const key of ["schemaVersion", "repository", "baselineJob"]) assert.equal(m[key], schema.properties[key].const);
  if ("$schema" in m) assert.equal(m.$schema, schema.properties.$schema.const);
  list(m.escalatePrefixes, "escalatePrefixes");
  m.escalatePrefixes.forEach(checkPrefix);
  const ids = m.features.map((f) => f.id);
  const subs = m.features.flatMap((f) => f.subFeatures);
  list([...ids, ...subs], "feature or sub-feature ID");
  const def = schema.$defs.feature.properties;
  for (const f of m.features) {
    for (const key of Object.keys(f)) assert(Object.hasOwn(def, key), "unknown field: " + key);
    for (const key of ["title", "owner", "invariant", "oracle", "negativeControl", "knownGap"])
      assert(typeof f[key] === "string" && f[key].trim(), f.id + ": missing " + key);
    for (const key of ["entryPoints", "subFeatures", "sourcePrefixes", "targetOS"]) list(f[key], f.id + ": " + key);
    for (const key of ["stage", "priority"]) assert(def[key].enum.includes(f[key]), f.id + ": " + key);
    assert([f.id, ...f.subFeatures].every((id) => /^[a-z][a-z0-9-]+$/.test(id)), "invalid ID");
    assert(f.targetOS.every((os) => def.targetOS.items.enum.includes(os)), "targetOS: " + f.id);
    assert(f.stage === "probe" ? def.probe.enum.includes(f.probe) : !("probe" in f), "probe: " + f.id);
    f.sourcePrefixes.forEach(checkPrefix);
    list(f.alsoCheck, "alsoCheck", true);
    for (const id of f.alsoCheck) assert(ids.includes(id) && id !== f.id, "invalid dependency: " + id);
    list(f.relatedTests, "relatedTests", true);
    if (!f.relatedTests.length) {
      const { until, reason } = f.deferred ?? {};
      assert(!("assertion" in f) && Object.keys(f.deferred ?? {}).length === 2 && typeof reason === "string" && reason.trim() && /^\d{4}-\d{2}-\d{2}$/.test(until) &&
        Number.isFinite(Date.parse(until)) && new Date(until).toISOString().slice(0, 10) === until && until >= today,
        "missing or expired deferral: " + f.id);
      continue;
    }
    for (const path of f.relatedTests) {
      assert(/^(apps\/desktop\/|tests\/public-browser\/)[\w./-]+\.(test|spec)\.tsx?$/.test(path) &&
        !path.includes("..") && existsSync(join(root, path)), "missing test: " + path);
    }
    const { file, contains } = f.assertion ?? {};
    assert(!("deferred" in f) && Object.keys(f.assertion ?? {}).length === 2 && f.relatedTests.includes(file) && typeof contains === "string" && contains.trim()
      && read(file).includes(contains), "assertion drift: " + f.id);
  }
  const names = readdirSync(join(root, skill, "features")).filter((f) => f.endsWith(".md"));
  checkGuides(m.features, Object.fromEntries(names.map((file) => [file, read(skill + "features/" + file)])));
  return { features: ids.length, subFeatures: subs.length, guides: names.length - 1, executed: false };
}

// Rename detection is an optimization for matching moved specs. D+A also visits both names.
export function changes(raw) {
  const parts = raw.split("\0");
  assert.equal(parts.pop(), "");
  const paths = new Set(), renames = new Map();
  for (let i = 0; i < parts.length;) {
    const status = parts[i++], path = parts[i++];
    paths.add(path);
    if (status.startsWith("R")) {
      renames.set(path, parts[i]);
      paths.add(parts[i++]);
    }
  }
  return { paths: [...paths], renames };
}

function lostTargets(before, after, renames) {
  const lost = [];
  for (const old of before.features) {
    const next = after.features.find((f) => f.id === old.id);
    if (!next) { lost.push(old.id); continue; }
    for (const field of ["subFeatures", "alsoCheck", "relatedTests"]) {
      for (const item of old[field]) {
        const target = field === "relatedTests" ? renames.get(item) ?? item : item;
        if (!next[field].includes(target)) lost.push(old.id + ": " + item);
      }
    }
    if (old.assertion && (old.assertion.contains !== next.assertion?.contains ||
      (renames.get(old.assertion.file) ?? old.assertion.file) !== next.assertion?.file)) lost.push(old.id + ": assertion");
  }
  return lost;
}

function candidateCommand(f) {
  if (f.probe) return { available: probeInputs(f).every((file) => existsSync(join(root, file))), command:
    "node " + runner + " " + f.probe + ' "$CLI" "$NEW_OUTPUT_DIR"' };
  if (!f.assertion) return null;
  if (f.assertion.file.startsWith("tests/public-browser/")) return { command: "pnpm run test:public-browser" };
  const file = f.assertion.file.slice("apps/desktop/".length);
  const base = "pnpm --filter @sigma-studio/desktop exec ";
  if (/\.test\.tsx?$/.test(file)) return { command: base + "vitest run " + file };
  const lane = file.match(/^tests\/(electron|cli)\//)?.[1];
  return { command: base + "playwright test " + (lane ? "--config playwright." + lane + ".config.ts " : "") + file };
}

export function select(current, paths, previous = current, renames = new Map()) {
  list(paths, "change paths");
  const maps = previous && previous !== current ? [previous, current] : [current];
  const rows = maps.flatMap((m) => m.features);
  const selected = new Set(), wide = [], needsClassification = [];
  for (const path of paths) {
    const common = maps.some((m) => m.escalatePrefixes.some((p) => path.startsWith(p)));
    const hits = rows.filter((f) => f.sourcePrefixes.some((p) => path.startsWith(p)) ||
      f.relatedTests.includes(path) || (f.stage === "guide" && path === guide(f.id)));
    if (common) wide.push(path);
    else if (!hits.length) needsClassification.push(path);
    for (const f of hits) selected.add(f.id);
  }
  if (!previous || wide.length || needsClassification.length) for (const row of rows) selected.add(row.id);
  // Set iteration also visits newly inserted neighbours, including those only in the previous map.
  for (const id of selected) for (const f of rows) if (f.id === id) for (const next of f.alsoCheck) selected.add(next);
  return {
    planOnly: true, keepBaseline: current.baselineJob, missingBaseMap: !previous, wide, needsClassification,
    lostTargets: previous ? lostTargets(previous, current, renames) : [],
    features: current.features.filter((f) => selected.has(f.id)).map((f) => ({
      ...f, guide: f.stage === "guide" ? guide(f.id) : null, example: candidateCommand(f), executed: false,
    })),
  };
}

function diff(base) {
  assert(/^[a-f0-9]{40}$/.test(base), "provide a full base commit SHA");
  const { paths, renames } = changes(git("diff", "--name-status", "--find-renames", "-z", base, "HEAD", "--"));
  const previous = git("ls-tree", "--name-only", base, "--", mapPath) ? JSON.parse(git("show", base + ":" + mapPath)) : null;
  return { base, head: git("rev-parse", "HEAD").trim(), dirty: Boolean(git("status", "--porcelain").trim()),
    ...select(map, paths, previous, renames) };
}

// Fingerprint explicit inputs; never open paths from the supplied record or infer a verdict from a file's presence.
export function capture(id, boundary, fixture, ...artifacts) {
  const f = map.features.find((f) => f.id === id);
  assert(f && boundary?.trim() && fixture && artifacts.length, "capture ID BOUNDARY FIXTURE EVIDENCE...");
  const inputs = [mapPath, schemaPath, skill + "feature-map/check-map.mjs", ...f.relatedTests];
  if (f.stage === "guide") inputs.push(guide(id), skill + "scripts/sigma-verify.mjs");
  if (f.probe) inputs.push(...probeInputs(f).filter((path) => existsSync(join(root, path))));
  return {
    feature: id, boundary, candidate: git("rev-parse", "HEAD").trim(),
    dirty: Boolean(git("status", "--porcelain").trim()),
    env: { platform: process.platform, arch: process.arch, node: process.version },
    inputs: Object.fromEntries(inputs.map((path) => [path, sha(join(root, path))])),
    fixture: sha(fixture), artifacts: artifacts.map(sha), accepted: false,
  };
}

export function compare(old, now) {
  const sameInputs = !now.dirty && isDeepStrictEqual(old, now);
  return { status: sameInputs ? "REVIEW_REQUIRED" : "STALE_OR_DIRTY", accepted: false };
}

if (import.meta.main) {
  const [mode = "validate", ...args] = process.argv.slice(2);
  const checked = validate(map);
  let result;
  switch (mode) {
    case "validate": result = checked; break;
    case "select": result = select(map, args); break;
    case "diff": result = diff(args[0]); break;
    case "capture": result = capture(...args); break;
    case "compare": result = compare(JSON.parse(readFileSync(args[0], "utf8")), capture(...args.slice(1))); break;
    default: throw Error("validate | select PATH... | diff BASE_SHA | capture [args] | compare RECORD [args]");
  }
  console.log(JSON.stringify(result, null, 2));
  if (result.lostTargets?.length || result.status === "STALE_OR_DIRTY") process.exitCode = 1;
}

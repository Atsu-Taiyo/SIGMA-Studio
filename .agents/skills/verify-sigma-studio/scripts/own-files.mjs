// Every file sigma-verify.mjs writes, appends to, creates or deletes goes through this module, and no other
// script of the skill imports anything from node:fs that writes (scripts/verify-sigma-studio.test.mjs reads
// their imports and requires as syntax and checks both). Each function here checks, before it touches
// anything, that the place is inside tmp/verify of this checkout and that every folder on the way is a real
// folder, not a link. A file is opened without following a link, and written only when it has no other
// name (a hard link): a link put there, early or long ago, is refused, not written through.
import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const RUNS = path.join(REPO, "tmp/verify");
// Windows has no O_NOFOLLOW; there the file is checked just before it is opened.
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

const refused = (place, why) => new Error(`${place} ${why}; not writing through it`);

/**
 * Throws unless `place` is inside tmp/verify of this checkout and every folder from the checkout down to
 * its parent that exists is a real folder at that place (not a link, not a file). Returns `place`.
 */
export function checkOwnPlace(place) {
  const target = path.resolve(place);
  const relative = path.relative(RUNS, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw refused(target, "is outside tmp/verify of this checkout");
  const realRepo = realpathSync(REPO);
  const parts = path.relative(REPO, path.dirname(target)).split(path.sep);
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const folder = path.join(REPO, ...parts.slice(0, depth));
    let stats;
    try { stats = lstatSync(folder); } catch (error) { if (error.code === "ENOENT") break; throw error; }
    if (!stats.isDirectory() || realpathSync(folder) !== path.join(realRepo, ...parts.slice(0, depth))) {
      throw refused(folder, "is not a real folder of this checkout (a link or a file)");
    }
  }
  return target;
}

/**
 * Throws unless `file` can be handed to something else that writes it (the app, Playwright, a run script):
 * an own place (see checkOwnPlace) holding nothing yet, or a plain file with no other name.
 */
export function checkOwnTarget(file) {
  const target = checkOwnPlace(file);
  let stats;
  try { stats = lstatSync(target); } catch (error) { if (error.code === "ENOENT") return target; throw error; }
  if (!stats.isFile()) throw refused(target, "is not a plain file");
  if (stats.nlink !== 1) throw refused(target, "has another name (a hard link)");
  return target;
}

function open(file, flags, mode) {
  const target = checkOwnPlace(file);
  if (!NOFOLLOW) {
    try { if (!lstatSync(target).isFile()) throw refused(target, "is not a plain file"); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  let fd;
  try {
    fd = openSync(target, flags | NOFOLLOW, mode);
  } catch (error) {
    if (error.code === "ELOOP" || error.code === "EMLINK") throw refused(target, "is not a plain file");
    throw error;
  }
  // Checked on what was opened, before anything is written or cut: a hard link shares its content with a
  // name elsewhere, which this would change.
  const stats = fstatSync(fd);
  if (!stats.isFile() || stats.nlink !== 1) {
    closeSync(fd);
    throw refused(target, stats.isFile() ? "has another name (a hard link)" : "is not a plain file");
  }
  return fd;
}

/**
 * Replaces a plain file (or creates it). With `exclusive`, fails if anything is already there.
 * The file is replaced in one step: another process reading it (launch polls the state.json its driver
 * writes) sees all of the old content or all of the new, never an empty or half-written file.
 */
export function writeOwnFile(file, data, { exclusive = false, mode = 0o644 } = {}) {
  if (exclusive) return writeNewFile(file, data, mode);
  const target = checkOwnTarget(file);
  const next = `${target}.${process.pid}-${randomBytes(6).toString("hex")}.tmp`;
  writeNewFile(next, data, mode);
  try { renameSync(next, target); } catch (error) { rmSync(next, { force: true }); throw error; }
}

function writeNewFile(file, data, mode) {
  const fd = open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, mode);
  try { writeFileSync(fd, data); } finally { closeSync(fd); }
}

/** Appends to a plain file (or creates it). */
export function appendOwnFile(file, data) {
  const fd = openOwnLog(file);
  try { writeSync(fd, data); } finally { closeSync(fd); }
}

/** Opens a plain file for appending, for a child process's output. The caller closes it. */
export function openOwnLog(file) {
  return open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND, 0o644);
}

/** Creates a folder (and its parents). With `exclusive`, creates only that folder and fails if it exists. */
export function makeOwnFolder(folder, { exclusive = false } = {}) {
  const target = checkOwnPlace(folder);
  mkdirSync(target, { recursive: !exclusive });
  if (!lstatSync(target).isDirectory()) throw refused(target, "is not a real folder");
}

/** Deletes a folder and everything in it. The caller has checked that this run made it. */
export function removeOwnFolder(folder) {
  const target = checkOwnPlace(folder);
  if (!lstatSync(target).isDirectory()) throw refused(target, "is not a real folder");
  rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

// Every file sigma-verify.mjs writes, appends to, creates or deletes goes through this module, and
// sigma-verify.mjs imports nothing from node:fs that writes (scripts/verify-sigma-studio.test.mjs checks
// both). The caller decides where (only inside tmp/verify/<run>, checked folder by folder); these
// functions make sure the last step never follows a link, so a link put there is refused, not written through.
import { closeSync, constants, lstatSync, mkdirSync, openSync, rmSync, writeSync } from "node:fs";

// Windows has no O_NOFOLLOW; there the file is checked just before it is opened.
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

function refuseLink(file) {
  if (NOFOLLOW) return;
  try {
    if (!lstatSync(file).isFile()) throw new Error(`${file} is not a plain file; not writing through it`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function open(file, flags, mode) {
  refuseLink(file);
  try {
    return openSync(file, flags | NOFOLLOW, mode);
  } catch (error) {
    if (error.code === "ELOOP" || error.code === "EMLINK") throw new Error(`${file} is not a plain file; not writing through it`);
    throw error;
  }
}

/** Replaces a plain file (or creates it). With `exclusive`, fails if anything is already there. */
export function writeOwnFile(file, data, { exclusive = false, mode = 0o644 } = {}) {
  const fd = open(file, constants.O_WRONLY | constants.O_CREAT | (exclusive ? constants.O_EXCL : constants.O_TRUNC), mode);
  try { writeSync(fd, data); } finally { closeSync(fd); }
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
  mkdirSync(folder, { recursive: !exclusive });
}

/** Deletes a folder and everything in it. The caller has checked that this run made it. */
export function removeOwnFolder(folder) {
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

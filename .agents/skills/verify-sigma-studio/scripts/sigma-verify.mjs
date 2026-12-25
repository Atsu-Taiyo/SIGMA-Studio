#!/usr/bin/env node
// Launch, drive and observe SIGMA Studio the way a user does, and keep the evidence.
// Usage and the verification rules are in ../SKILL.md. Run `sigma-verify.mjs help` for the command list.
//
// `launch` starts a background driver that owns one app instance (Playwright's Electron or
// Chromium launcher, the same one the repository's e2e specs use). Every other command talks to
// that driver over 127.0.0.1 with a per-run token, so an agent can look, decide and act step by step.
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
// Read-only: every write, append, new folder and deletion goes through ./own-files.mjs.
import { closeSync, existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { namesTheAppMayWrite } from "./app-save-names.mjs";
import { appendOwnFile, checkOwnPlace, checkOwnTarget, makeOwnFolder, openOwnLog, removeOwnFolder, writeOwnFile } from "./own-files.mjs";

const SCRIPT = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(SCRIPT), "../../../..");
const APP = path.join(REPO, "apps/desktop");
const RUNS = path.join(REPO, "tmp/verify");
const requireFromApp = createRequire(path.join(APP, "package.json"));
const VIEWPORT = { width: 1400, height: 900 };
const READY_TIMEOUT_MS = 240_000;
const NEXT_ENV = path.join(REPO, "apps/desktop/next-env.d.ts");
// A run id names one folder directly under tmp/verify: never ".", "..", a hidden name or a path.
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const HELP = `sigma-verify <command> [--run <id>] [options]

Instance
  launch [--surface desktop|web] [--dev-url <url>] [--open <file>]... [--locale ja|en] [--show] [--fresh]
  doctor                     read-only health check of the run
  restart [--open <file>]... quit the app the way a user does and start it again on the same profile
  stop [--keep-profile]      quit the app, stop the driver, delete the profile this run made; evidence stays
  runs                       list runs under tmp/verify

Look
  snapshot [--out <name>] [--within <selector>]     ARIA tree (roles and accessible names)
  screenshot --out <name> [--within <selector>] [--full]
  read <locator>             count, visibility and text of the matches
  saved [--file <fileId>] [--json]                  materials as stored on disk (desktop)
  pdf --file <path> [--render <name>]               pages, paper size, text and fonts of a PDF; --render writes <name>-p<N>.png

Act
  click|dblclick|rightclick|hover|focus|check <locator> [--modifiers Shift,ControlOrMeta] [--position x,y]
  drag <locator> --from x,y --to x,y     pointer drag inside the first match (e.g. draw a shape on .page-canvas)
  fill <locator> --value <text>
  press --key <key> [<locator>]     e.g. Enter, ControlOrMeta+C, Shift+ArrowLeft
  type --text <text>                real key events into the focused element
  wait <locator> [--state visible|hidden|attached|detached] [--timeout <ms>]
  assert <locator> --visible|--hidden|--text <t>|--count <n>|--attr <name=value>
    With another locator, --text is literal content expected inside it. By itself it locates text (visible by default).
  dialog --save <path> | --open <path>[,<path>...] | --cancel | --reset | --calls  [--focus-return]
  eval --js <expression>            renderer (read state; do not use it to perform the user's action)
  main --js <expression>            Electron main process; receives \`electron\`
  run <script.mjs> [--arg k=v]...   default export receives { app, page, expect, locate, evidence, log, args }

Locator options (pick one): --role <role> --name <name|/regex/> | --testid <id> | --label <text>
  | --placeholder <text> | --text <text|/regex/> | --selector <playwright selector>
  modifiers: --exact --nth <i> --within <playwright selector>
Outputs (--out, --render, evidence:<name>) are names inside the evidence folder; names that leave it are refused.
pdf --file reads a path, or a name in the evidence folder.
A profile is used, replaced (--fresh) or deleted only when its ownership note names this run and the run's token.
Every start (launch, restart, the browser version's next dev) first checks the profile, the downloads folder and next-env.d.ts.
The browser version's next dev builds into the profile (profile/next-dev), not apps/desktop/.next.
dialog --save checks the names the app may write when it is set and again when the picker answers; a refused answer cancels.
Evidence: tmp/verify/<run>/evidence/.`;

// ---------- argument parsing ----------

const BOOLEAN_FLAGS = new Set([
  "show", "fresh", "exact", "full", "json", "visible", "hidden", "cancel", "reset", "calls", "focus-return", "keep-profile",
]);
const REPEATABLE = new Set(["open", "arg"]);

const ASSERT_OPTIONS = new Set([
  "run", "json", "timeout", "role", "name", "testid", "label", "placeholder", "text", "selector",
  "exact", "nth", "within", "visible", "hidden", "attr", "count",
]);

function parseArgs(argv, command) {
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) { positional.push(token); continue; }
    const key = token.slice(2);
    if (command === "assert" && (!ASSERT_OPTIONS.has(key) || Object.hasOwn(options, key))) {
      throw new Error("assert needs known, non-repeated options: " + token);
    }
    const value = BOOLEAN_FLAGS.has(key) ? true : argv[++index];
    if (value === undefined) throw new Error(`--${key} needs a value`);
    if (REPEATABLE.has(key)) (options[key] ??= []).push(value);
    else options[key] = value;
  }
  return { positional, options };
}

// ---------- run folders ----------

function runPaths(run) {
  if (typeof run !== "string" || !RUN_ID.test(run)) {
    throw new Error(`Run id must start with a letter or digit, then letters, digits, dot, dash or underscore: ${JSON.stringify(run)}`);
  }
  const root = path.join(RUNS, run);
  // Covers tmp, tmp/verify, the run folder, evidence and evidence/logs, where logs and evidence go.
  checkOwnPlace(path.join(root, "evidence/logs/driver.log"));
  return {
    root,
    state: path.join(root, "state.json"),
    profile: path.join(root, "profile"),
    evidence: path.join(root, "evidence"),
    logs: path.join(root, "evidence/logs"),
    driverLog: path.join(root, "evidence/logs/driver.log"),
  };
}

// Everything a run reads, writes and deletes lives under tmp/verify/<run>. own-files.mjs checks, for each
// write, that every folder on the way (tmp, tmp/verify, tmp/verify/<run>, and below it) is a real folder
// at that place in this checkout, not a link to somewhere else.

// A profile this script creates carries this note: the run it was made for and a random token that the
// run's record keeps too. Only a profile whose note matches is ever deleted.
const OWNER_NOTE = ".sigma-verify-owner.json";

function lexists(file) {
  try { lstatSync(file); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

/** The ownership note of the profile, or null unless the profile is a real folder holding a readable note. */
function profileOwner(paths) {
  try {
    if (!lstatSync(paths.profile).isDirectory()) return null;
    const note = path.join(paths.profile, OWNER_NOTE);
    if (!lstatSync(note).isFile()) return null;
    const owner = JSON.parse(readFileSync(note, "utf8"));
    return typeof owner?.run === "string" && typeof owner?.token === "string" ? owner : null;
  } catch {
    return null;
  }
}

/**
 * Whether the profile is this run's own: a real folder whose ownership note names this run and the token
 * that the run's record keeps. Both must match; a note alone (or a record alone) is not enough.
 */
function ownsProfile(paths, token) {
  const owner = profileOwner(paths);
  return Boolean(token) && owner?.run === path.basename(paths.root) && owner.token === token;
}

/** Creates tmp/verify/<run>/profile with its ownership note. Fails if anything is already there. */
function createProfile(paths) {
  makeOwnFolder(paths.root);
  makeOwnFolder(paths.profile, { exclusive: true });
  const token = randomBytes(16).toString("hex");
  writeOwnFile(path.join(paths.profile, OWNER_NOTE), JSON.stringify({ run: path.basename(paths.root), token, createdAt: new Date().toISOString() }), { exclusive: true });
  return token;
}

/**
 * Deletes tmp/verify/<run>/profile only when it is a real folder whose ownership note names this run and
 * the token in the run's record. Anything else (no note, another run's note, a link) stays, and the
 * answer says why.
 */
function removeProfile(paths, token) {
  if (path.dirname(paths.profile) !== paths.root || path.dirname(paths.root) !== RUNS) throw new Error(`Refusing to delete ${paths.profile}`);
  checkOwnPlace(paths.profile);
  if (!lexists(paths.profile)) return "absent";
  if (!ownsProfile(paths, token)) {
    return "kept: not made by this run (its ownership note is missing or does not match the run's record)";
  }
  removeOwnFolder(paths.profile);
  return "removed";
}

// Chromium's lock links in a profile (the app's and the browser version's); they name a host and process,
// not a file, and Chromium never writes through them.
const CHROMIUM_LINKS = new Set(["SingletonLock", "SingletonSocket", "SingletonCookie", "RunningChromeVersion"]);
// Codex, the app's AI agent (its CODEX_HOME is data/codex-agent-home), links its own program under these names
// in tmp/arg0*/codex-arg0*/ at each start, to run itself as them; it runs them and writes nothing through them.
const CODEX_ALIASES = new Set(["apply_patch", "applypatch", "codex-linux-sandbox"]);

/** The links a profile may hold: Chromium's lock links, and Codex's links to itself in its own folder. */
function profileMayLink(profile, link) {
  const parts = path.relative(profile, link).split(path.sep);
  if (CHROMIUM_LINKS.has(parts.at(-1))) return true;
  return parts.length === 6 && parts[0] === "data" && parts[1] === "codex-agent-home" && parts[2] === "tmp"
    && /^arg0(-[a-z0-9]+)?$/.test(parts[3]) && parts[4].startsWith("codex-arg0") && CODEX_ALIASES.has(parts[5]);
}

/**
 * A folder the app writes into again (a profile used again, the downloads folder) must hold only what the
 * app made there, or the app would write through it: no link to somewhere else (other than those `allowed`
 * says the app makes and never writes through; see profileMayLink), and no file that also has a name outside
 * the folder (a hard link; the app links files inside its own data, which is fine). Returns the first such
 * entry, or null.
 */
function foreignLink(root, allowed = () => false) {
  const inside = new Map();
  const linked = [];
  const stack = [root];
  while (stack.length) {
    const folder = stack.pop();
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      const stats = lstatSync(full);
      if (stats.isSymbolicLink()) {
        if (!allowed(full)) return full;
      } else if (stats.isDirectory()) {
        stack.push(full);
      } else if (stats.nlink > 1) {
        const key = `${stats.dev}:${stats.ino}`;
        inside.set(key, (inside.get(key) ?? 0) + 1);
        linked.push({ full, key, nlink: stats.nlink });
      }
    }
  }
  return linked.find(({ key, nlink }) => inside.get(key) < nlink)?.full ?? null;
}

const notOwnedProfile = (paths) => new Error(`${paths.profile} was not made by sigma-verify for run "${path.basename(paths.root)}" (its ownership note is missing or does not match the run's record), so it is left alone. Use another run name, or move it away yourself.`);

/** Throws when the profile holds a link to somewhere else or a file that also has a name outside it. */
function checkProfileContents(paths) {
  const foreign = foreignLink(paths.profile, (link) => profileMayLink(paths.profile, link));
  if (foreign) {
    throw new Error(`${foreign} in the profile is a link to somewhere else or shares its content with a file outside the profile, so the app would write through it. Use --fresh, another run name, or move it away yourself.`);
  }
}

// The browser version's next dev writes its build output and its tsconfig into this folder of the profile
// (next.config.ts reads SIGMA_VERIFY_NEXT_DIR), so it is this run's own and checkBeforeStart walks it with
// the rest of the profile. The only file it still writes in this checkout is next-env.d.ts, on every start.
const nextDevFolder = (paths) => path.join(paths.profile, "next-dev");
// Next joins these to apps/desktop; Turbopack resolves a tsconfig's extends only as a relative path.
const relativeForNext = (from, to) => path.relative(from, to).split(path.sep).join("/");

/**
 * Every start of the app or of the dev server goes through this, right before it (launch, restart, the
 * browser version's next dev; the source check in verify-sigma-studio.test.mjs fails a start that does not).
 * The profile must be this run's own and hold nothing that leads outside it; the downloads folder the app
 * writes into must hold no link; next-env.d.ts, which next dev writes in this checkout, must be a plain
 * file with no other name.
 */
function checkBeforeStart(paths, { surface, devUrl, profileToken }) {
  if (!ownsProfile(paths, profileToken)) throw notOwnedProfile(paths);
  checkProfileContents(paths);
  if (surface === "desktop") {
    const downloads = path.join(paths.evidence, "downloads");
    makeOwnFolder(downloads);
    const foreignDownload = foreignLink(downloads);
    if (foreignDownload) throw new Error(`${foreignDownload} is a link or shares its content with a file elsewhere, and the app saves downloads next to it. Move it away yourself.`);
  }
  if (surface === "web" && !devUrl && lexists(NEXT_ENV)) {
    const stats = lstatSync(NEXT_ENV);
    if (!stats.isFile() || stats.nlink !== 1) {
      throw new Error(`${NEXT_ENV} is ${stats.isFile() ? "a hard link (it has another name)" : "a link or not a plain file"}, and next dev would write through it. Put the plain file back yourself (git checkout -- ${path.relative(REPO, NEXT_ENV)}), or use --dev-url.`);
    }
    if (!writtenByNext(readFileSync(NEXT_ENV, "utf8"))) {
      throw new Error(`${NEXT_ENV} holds lines Next.js does not write, and next dev would write the whole file again and drop them. Move the types you added to a .d.ts file of your own, or use --dev-url.`);
    }
  }
}

// The output folders whose types next-env.d.ts imports when Next.js writes it here: next build (.next),
// next dev (.next/dev), electron:dev (.next-electron/dev), and this tool's browser version (a run's
// profile/next-dev/dist/dev, which stays in the file until it is put back by hand).
const NEXT_TYPE_FOLDERS = /^(\.next|\.next\/dev|\.next-electron\/dev|\.\.\/\.\.\/tmp\/verify\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/profile\/next-dev\/dist\/dev)$/;

/**
 * Whether `text` is next-env.d.ts as Next.js 16 writes it for this app (writeAppTypeDeclarations: image
 * imports on, an app folder and no pages folder) with one of NEXT_TYPE_FOLDERS, in either line ending.
 * Next writes the whole file again whenever it differs, so anything else holds someone's lines.
 */
function writtenByNext(text) {
  const folder = /^import "\.\/(.+)\/types\/routes\.d\.ts";\r?$/m.exec(text)?.[1];
  if (!folder || !NEXT_TYPE_FOLDERS.test(folder)) return false;
  const lines = [
    '/// <reference types="next" />',
    '/// <reference types="next/image-types/global" />',
    `import "./${folder}/types/routes.d.ts";`,
    `import "./${folder}/types/root-params.d.ts";`,
    "",
    "// NOTE: This file should not be edited",
    "// see https://nextjs.org/docs/app/api-reference/config/typescript for more information.",
  ];
  return ["\n", "\r\n"].some((eol) => text === lines.join(eol) + eol);
}

// Every process a run starts (the driver, the app, the browser version's dev server) carries this
// variable, set to "<run>:<profile token>": it names this run's launch and no other.
const OWNER_VARIABLE = "SIGMA_VERIFY_OWNER";
const ownerMark = (run, token) => `${run}:${token}`;

/** When a live process started, as `ps` prints it, or null where that cannot be read (Windows, gone). */
function processStarted(pid) {
  if (!pid || process.platform === "win32") return null;
  const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
  return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : null;
}

/** Whether a live process was started with OWNER_VARIABLE set to `mark`. False when that cannot be read. */
function processHasOwner(pid, mark) {
  const entry = `${OWNER_VARIABLE}=${mark}`;
  if (process.platform === "linux") {
    try { return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(entry); } catch { return false; }
  }
  if (process.platform !== "darwin") return false;
  const result = spawnSync("ps", ["-wwE", "-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  return result.status === 0 && ` ${result.stdout.trim()} `.includes(` ${entry} `);
}

/**
 * Whether a recorded process is still the one this run started: alive, started at the recorded time (so the
 * number was not handed to another process), and carrying this launch's owner mark.
 */
function isRunProcess(pid, started, mark) {
  return isAlive(pid) && Boolean(started) && processStarted(pid) === started && processHasOwner(pid, mark);
}

function fileDigest(file) {
  try { return createHash("sha256").update(readFileSync(file)).digest("hex"); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

/**
 * next dev rewrites the tracked next-env.d.ts at startup. Nothing here can tell its write from a person's
 * edit, so the file is never written back: stop only says whether it differs from before the launch.
 */
function nextEnvReport(state) {
  if (!state || state.surface !== "web" || state.devUrl) return "untouched";
  // A launch that failed before next dev started (checkBeforeStart refused it, say) left the file alone.
  if (state.status === "failed" && !state.webServerPid) return "untouched (next dev did not start)";
  if (state.nextEnvBefore === undefined) return "not checked (recorded by an earlier version); left as is";
  if (fileDigest(NEXT_ENV) === state.nextEnvBefore) return "unchanged";
  return "changed since launch and left as is (next dev points its imports at this run's profile/next-dev, which stop deletes): check git diff -- apps/desktop/next-env.d.ts and put back only next dev's lines yourself";
}

/**
 * The run's record, or null when there is none. A record naming another run (a folder copied or renamed,
 * or an old record) is refused: its processes, port and profile are not this run's.
 */
function readState(paths) {
  if (!lexists(paths.state)) return null;
  if (!lstatSync(paths.state).isFile()) throw new Error(`${paths.state} is not a plain file; not using it as the run's record`);
  const state = JSON.parse(readFileSync(paths.state, "utf8"));
  const run = path.basename(paths.root);
  if (state?.run !== run) {
    throw new Error(`${paths.state} is the record of run ${JSON.stringify(state?.run ?? null)}, not "${run}", so nothing in it is used, stopped or deleted. Use another run name, or move it away yourself.`);
  }
  return state;
}

function writeState(paths, state) {
  writeOwnFile(paths.state, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
}

/** A file inside the run's evidence folder. Names that leave it are refused, so outputs never replace other files. */
function evidencePath(paths, name) {
  const target = path.resolve(paths.evidence, String(name));
  const relative = path.relative(paths.evidence, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Evidence names must stay inside ${paths.evidence}: ${name}`);
  }
  // Nothing there yet, or a plain file with no other name: the app, Playwright or a run script may write it.
  checkOwnTarget(target);
  makeOwnFolder(path.dirname(target));
  return target;
}

/**
 * Where the stand-in save dialog answers. Each name the app may write for the answer is checked (a PDF
 * export adds ".pdf" and a TeX export ".zip"; see app-save-names.mjs), not only the answer. A name in the evidence folder, however
 * it is written (`evidence:<name>` or a plain path), passes the same checks as any evidence output.
 * Anywhere else, only a name where nothing exists yet: the stand-in never asks before the app replaces a file.
 */
function dialogSaveTarget(paths, value) {
  if (!value) return undefined;
  const answer = value.startsWith("evidence:") ? path.resolve(paths.evidence, value.slice("evidence:".length)) : path.resolve(value);
  for (const name of namesTheAppMayWrite(answer)) {
    const relative = path.relative(paths.evidence, name);
    if (value.startsWith("evidence:") || (relative && !relative.startsWith("..") && !path.isAbsolute(relative))) {
      evidencePath(paths, relative);
    } else if (lexists(name)) {
      const added = name === answer ? "" : ` (a ${name.endsWith(".zip") ? "TeX export adds .zip" : "PDF export adds .pdf"} to the answer)`;
      throw new Error(`${name} already exists, and the app would replace it without asking${added}: the stand-in picker answers at once. Pick a new path, or an evidence:<name>.`);
    }
  }
  return answer;
}

function journal(paths, line) {
  makeOwnFolder(paths.evidence);
  appendOwnFile(path.join(paths.evidence, "commands.log"), `${new Date().toISOString()} ${line}\n`);
}

// ---------- CLI side ----------

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function call(paths, command, payload = {}) {
  const state = readState(paths);
  if (!state || state.status !== "ready") {
    throw new Error(`Run "${path.basename(paths.root)}" is not ready (${state?.status ?? "no state"}). Run launch first, or doctor.`);
  }
  const response = await fetch(`http://127.0.0.1:${state.port}/${command}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${state.token}` },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(Number(payload.timeout ?? 0) + 300_000),
  });
  const body = await response.json();
  if (!response.ok || body.error) throw new Error(body.error ?? `HTTP ${response.status}`);
  return body.result;
}

async function launch(paths, options) {
  const run = path.basename(paths.root);
  const existing = readState(paths);
  if (existing && isAlive(existing.driverPid)) {
    throw new Error(`Run "${run}" already has a driver (pid ${existing.driverPid}). Use doctor, or stop it first.`);
  }
  // A profile already there is used (or, with --fresh, deleted) only when it is this run's own: its
  // ownership note names this run and the token in the run's record. Otherwise stop before writing anything.
  const profileThere = lexists(paths.profile);
  if (profileThere && !ownsProfile(paths, existing?.profileToken)) throw notOwnedProfile(paths);
  // A profile used again (not --fresh, which deletes it without following links) must not lead outside. The
  // driver checks again right before the app starts (checkBeforeStart); this only answers before it is spawned.
  if (profileThere && !options.fresh) checkProfileContents(paths);
  const surface = options.surface ?? "desktop";
  if (!["desktop", "web"].includes(surface)) throw new Error("--surface must be desktop or web");
  if (surface === "desktop" && !options["dev-url"]) {
    for (const file of ["out/index.html", "dist-electron/main.cjs"]) {
      if (!existsSync(path.join(APP, file))) {
        throw new Error(`apps/desktop/${file} is missing. Build first: pnpm --filter @sigma-studio/desktop run electron:prepare`);
      }
    }
  }
  // The driver's log is opened before anything else is made, so a log that is a link stops the launch here.
  makeOwnFolder(paths.logs);
  const log = openOwnLog(paths.driverLog);
  let profileToken = profileThere ? existing.profileToken : undefined;
  let driver;
  try {
    if (options.fresh && profileToken) {
      removeProfile(paths, profileToken);
      profileToken = undefined;
    }
    profileToken ??= createProfile(paths);
    driver = startDriver(paths, options, surface, profileToken, log);
  } finally {
    closeSync(log);
  }
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const state = readState(paths);
    if (state?.status === "ready") return state;
    if (state?.status === "failed" || !isAlive(driver.pid)) {
      const tail = existsSync(paths.driverLog) ? readFileSync(paths.driverLog, "utf8").split("\n").slice(-30).join("\n") : "";
      throw new Error(`Launch failed: ${state?.error ?? "driver exited"}\n${tail}`);
    }
  }
  throw new Error(`The app was not ready within ${READY_TIMEOUT_MS / 1000}s. See ${paths.driverLog}`);
}

function startDriver(paths, options, surface, profileToken, log) {
  const run = path.basename(paths.root);
  const config = {
    surface,
    devUrl: options["dev-url"] ?? null,
    open: (options.open ?? []).map((file) => path.resolve(file)),
    locale: options.locale ?? "ja",
    show: Boolean(options.show),
    profileToken,
  };
  writeState(paths, { status: "starting", run, surface, profileToken, startedAt: new Date().toISOString() });
  // The driver, and the app and dev server it starts, inherit this launch's owner mark.
  const driver = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", SCRIPT, "__driver", run, JSON.stringify(config)], {
    cwd: REPO, detached: true, stdio: ["ignore", log, log], env: { ...process.env, [OWNER_VARIABLE]: ownerMark(run, profileToken) },
  });
  driver.unref();
  return driver;
}

function newestMtime(directory) {
  let newest = 0;
  const stack = [directory];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else newest = Math.max(newest, statSync(full).mtimeMs);
    }
  }
  return newest;
}

async function doctor(paths) {
  const checks = [];
  const check = (ok, label, detail = "") => checks.push({ ok, label, detail });
  const state = readState(paths);
  check(Boolean(state), "run state exists", paths.state);
  if (!state) return checks;
  check(state.status === "ready", "driver reports ready", state.status + (state.error ? `: ${state.error}` : ""));
  check(isAlive(state.driverPid), "driver process is alive", `pid ${state.driverPid}`);
  let status = null;
  try { status = await call(paths, "status"); } catch (error) { check(false, "driver answers", error.message); }
  if (status) {
    check(true, "driver answers on its own port with this run's token", `127.0.0.1:${state.port}`);
    if (state.surface === "desktop") check(status.appPid === state.appPid && isAlive(status.appPid), "app process is the one this run started", `pid ${status.appPid}`);
    else if (state.webServerPid) check(isAlive(state.webServerPid), "web dev server this run started is alive", `pid ${state.webServerPid}`);
    const expectedRoot = state.surface === "desktop" && !state.devUrl ? pathToFileURL(path.join(APP, "out")).href : state.baseUrl;
    check(Boolean(status.url?.startsWith(expectedRoot)), "window shows this checkout's renderer", status.url);
    if (state.surface === "desktop") {
      const version = JSON.parse(readFileSync(path.join(APP, "package.json"), "utf8")).version;
      check(status.version === version, "app version matches apps/desktop/package.json", `${status.version} / ${version}`);
      check(path.resolve(status.userData) === path.resolve(paths.profile), "app data is this run's disposable profile", status.userData);
      if (!state.devUrl) {
        const built = Math.min(statSync(path.join(APP, "out/index.html")).mtimeMs, statSync(path.join(APP, "dist-electron/main.cjs")).mtimeMs);
        const sources = Math.max(...["src", "electron", "mcp"].map((dir) => newestMtime(path.join(APP, dir))));
        check(built >= sources, "static build is newer than every source file", built >= sources
          ? "" : "rebuild: pnpm --filter @sigma-studio/desktop run electron:prepare, then restart");
      }
    }
    check(!status.splash, "startup splash is gone");
    check(!status.crashed, "no crash screen", status.crashed ? "data-testid=app-crash-screen is shown" : "");
    check(status.pageErrors.length === 0, "no uncaught renderer errors since launch", status.pageErrors.slice(-3).join(" | "));
  }
  return checks;
}

async function stop(paths, options) {
  const state = readState(paths);
  // Without a record this script started nothing here, so there is nothing of its own to stop or delete.
  if (!state) return { stopped: false, reason: `no record of run "${path.basename(paths.root)}"; nothing was deleted` };
  // A recorded process is this run's only while it was started at the recorded time (its number was not
  // handed on) and carries this launch's owner mark. The driver is asked first and closes what it started;
  // a process still alive after that gets SIGTERM, but only when both match. Nothing is signalled after an
  // earlier stop, and nothing by name: other SIGMA Studio windows belong to someone else.
  const leftRunning = [];
  if (state.status !== "stopped") {
    const mark = ownerMark(state.run, state.profileToken);
    const ours = (pid, started) => Boolean(state.profileToken) && isRunProcess(pid, started, mark);
    if (ours(state.driverPid, state.driverStarted)) {
      let asked = false;
      try { await call(paths, "stop", {}); asked = true; } catch (error) { console.error(`Driver did not stop cleanly: ${error.message}`); }
      const deadline = Date.now() + (asked ? 30_000 : 0);
      while (isAlive(state.driverPid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const recorded = [
      { pid: state.driverPid, started: state.driverStarted },
      { pid: state.appPid, started: state.appStarted },
      { pid: state.webServerPid, started: state.webServerStarted, group: true },
    ];
    for (const { pid, started, group } of recorded) {
      if (!isAlive(pid)) continue;
      if (!ours(pid, started)) { leftRunning.push(pid); continue; }
      try { process.kill(group && process.platform !== "win32" ? -pid : pid, "SIGTERM"); } catch { /* already gone */ }
    }
  }
  const nextEnv = nextEnvReport(state);
  writeState(paths, { ...state, status: "stopped", stoppedAt: state.stoppedAt ?? new Date().toISOString() });
  const profile = options["keep-profile"] ? "kept (--keep-profile)" : removeProfile(paths, state.profileToken);
  return {
    evidence: paths.evidence, profileRemoved: profile === "removed", profile, nextEnv,
    ...(leftRunning.length ? { leftRunning: `pid ${[...new Set(leftRunning)].join(", ")} not signalled: could not confirm it is this run's process` } : {}),
  };
}

function listRuns() {
  if (!existsSync(RUNS)) return [];
  return readdirSync(RUNS)
    .filter((run) => RUN_ID.test(run) && lstatSync(path.join(RUNS, run)).isDirectory())
    .map((run) => {
      try {
        const paths = runPaths(run);
        const state = readState(paths);
        return { run, status: state?.status ?? "unknown", surface: state?.surface, driverAlive: isAlive(state?.driverPid), evidence: paths.evidence };
      } catch (error) {
        return { run, status: "refused", reason: error.message };
      }
    });
}

function textOf(node) {
  if (!node || typeof node !== "object") return "";
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (node.type === "text") return node.text ?? "";
  if (typeof node.tex === "string") return `$${node.tex}$`;
  const parts = [];
  for (const key of ["title", "children", "blocks", "content", "lead", "prompt", "hints", "solution", "items", "rows", "cells"]) {
    if (Array.isArray(node[key])) parts.push(textOf(node[key]));
  }
  const text = parts.join("");
  return ["paragraph", "heading", "listItem", "codeBlock"].includes(node.type) ? `${text}\n` : text;
}

function savedMaterials(paths, options) {
  // Only this run's own profile is evidence of what this run saved.
  if (!ownsProfile(paths, readState(paths)?.profileToken)) {
    throw new Error(`${paths.profile} is not this run's profile (its ownership note is missing or does not match the run's record).`);
  }
  const dataDir = path.join(paths.profile, "data");
  const libraryFile = checkOwnPlace(path.join(dataDir, "library.json"));
  if (!lexists(libraryFile)) throw new Error(`${libraryFile} does not exist (web runs keep materials in the browser; use eval).`);
  if (!lstatSync(libraryFile).isFile()) throw new Error(`${libraryFile} is not a plain file; not reading it`);
  const library = JSON.parse(readFileSync(libraryFile, "utf8"));
  const workspaces = new Map(library.workspaces.map((workspace) => [workspace.id, workspace.name]));
  return library.files
    .filter((file) => !file.deletedAt && (!options.file || file.fileId === options.file))
    .map((file) => {
      const documentFile = checkOwnPlace(path.join(dataDir, file.documentPath));
      const document = lexists(documentFile) && lstatSync(documentFile).isFile() ? JSON.parse(readFileSync(documentFile, "utf8")) : null;
      const blocks = document?.content ?? [];
      const types = {};
      for (const block of blocks) types[block.type] = (types[block.type] ?? 0) + 1;
      return {
        fileId: file.fileId,
        title: file.title,
        workspace: workspaces.get(file.workspaceId) ?? file.workspaceId,
        revision: file.revision,
        updatedAt: file.updatedAt,
        documentFile,
        blocks: types,
        overlayShapes: document?.pageLayout?.overlay?.overlaySnapshot?.shapes?.length ?? 0,
        text: textOf(blocks).trim().slice(0, options.file ? 4000 : 300),
        ...(options.json && options.file ? { document } : {}),
      };
    });
}

/** Fonts as the PDF declares them. Type3 fonts carry their glyph outlines inside the PDF. */
function pdfFonts(bytes) {
  const { PDFDocument, PDFName, PDFDict, PDFArray } = requireFromApp("pdf-lib");
  return PDFDocument.load(bytes, { updateMetadata: false }).then((document) => {
    const lookup = (value) => (value ? document.context.lookup(value) : undefined);
    const field = (dict, key) => dict?.get(PDFName.of(key));
    const name = (value) => value?.toString().replace(/^\//, "");
    const hasFile = (descriptor) => ["FontFile", "FontFile2", "FontFile3"].some((key) => descriptor?.has(PDFName.of(key)));
    const fonts = new Map();
    for (const [, object] of document.context.enumerateIndirectObjects()) {
      if (!(object instanceof PDFDict) || name(field(object, "Type")) !== "Font") continue;
      const subtype = name(field(object, "Subtype"));
      if (subtype?.startsWith("CIDFontType")) continue;
      let descriptor = lookup(field(object, "FontDescriptor"));
      if (subtype === "Type0") {
        const descendants = lookup(field(object, "DescendantFonts"));
        descriptor = lookup(field(lookup(descendants instanceof PDFArray ? descendants.get(0) : undefined), "FontDescriptor"));
      }
      const fontName = name(field(object, "BaseFont")) ?? name(field(descriptor, "FontName")) ?? "(unnamed)";
      const key = `${fontName}|${subtype}`;
      const entry = fonts.get(key) ?? { name: fontName, subtype, embedded: subtype === "Type3" || hasFile(descriptor), objects: 0 };
      entry.objects += 1;
      fonts.set(key, entry);
    }
    return [...fonts.values()].sort((a, b) => a.name.localeCompare(b.name));
  });
}

async function pdfInfo(file, renderPrefix) {
  const bytes = readFileSync(file);
  const { getDocument } = await import(pathToFileURL(requireFromApp.resolve("pdfjs-dist/legacy/build/pdf.mjs")).href);
  const { createCanvas } = requireFromApp("@napi-rs/canvas");
  const loading = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const pdf = await loading.promise;
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const page = await pdf.getPage(number);
      const [x0, y0, x1, y1] = page.view;
      const mm = (points) => Math.round(points / 72 * 25.4 * 10) / 10;
      const text = (await page.getTextContent()).items.map((item) => item.str ?? "").join("").replace(/\s+/g, " ").trim();
      const entry = { page: number, widthMm: mm(x1 - x0), heightMm: mm(y1 - y0), text: text.slice(0, 1000) };
      if (renderPrefix) {
        const viewport = page.getViewport({ scale: 2 });
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const context = canvas.getContext("2d");
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas: null, canvasContext: context, viewport }).promise;
        entry.image = `${renderPrefix}-p${number}.png`;
        writeOwnFile(entry.image, canvas.toBuffer("image/png"));
      }
      pages.push(entry);
      page.cleanup();
    }
    return { file, bytes: bytes.length, pageCount: pdf.numPages, pages, fonts: await pdfFonts(bytes) };
  } finally {
    await loading.destroy();
  }
}

function point(value) {
  if (value === undefined) return undefined;
  const [x, y] = String(value).split(",").map(Number);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`Expected x,y but got ${value}`);
  return { x, y };
}

function locatorPayload(options) {
  const keys = ["role", "name", "testid", "label", "placeholder", "text", "selector", "exact", "nth", "within"];
  return Object.fromEntries(keys.filter((key) => options[key] !== undefined).map((key) => [key, options[key]]));
}

function print(value) {
  console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "__driver") return runDriver(rest[0], JSON.parse(rest[1]));
  if (!command || command === "help" || command === "--help") { console.log(HELP); return; }
  const { positional, options } = parseArgs(rest, command);
  const paths = runPaths(options.run ?? process.env.SIGMA_VERIFY_RUN ?? "default");
  const locator = locatorPayload(options);
  const summary = `${command} ${rest.join(" ")}`.trim();
  let result;
  switch (command) {
    case "launch": {
      const state = await launch(paths, options);
      result = { run: state.run, surface: state.surface, url: state.url, appPid: state.appPid, profile: paths.profile, evidence: paths.evidence };
      break;
    }
    case "doctor": {
      const checks = await doctor(paths);
      for (const item of checks) console.log(`${item.ok ? "OK " : "NG "} ${item.label}${item.detail ? `  (${item.detail})` : ""}`);
      const healthy = checks.every((item) => item.ok);
      console.log(healthy ? "HEALTHY: this instance is worth driving." : "UNHEALTHY: fix the NG lines (or stop and launch again) before driving.");
      journal(paths, `${summary} -> ${healthy ? "healthy" : "unhealthy"}`);
      if (!healthy) process.exitCode = 1;
      return;
    }
    case "restart": result = await call(paths, "restart", { open: (options.open ?? []).map((file) => path.resolve(file)) }); break;
    case "stop": result = await stop(paths, options); break;
    case "runs": result = listRuns(); break;
    case "snapshot": {
      const out = options.out ? evidencePath(paths, options.out) : null;
      result = await call(paths, "snapshot", { within: options.within });
      if (out) writeOwnFile(out, `${result}\n`);
      break;
    }
    case "screenshot": {
      if (!options.out) throw new Error("screenshot needs --out <name.png>");
      result = await call(paths, "screenshot", { out: evidencePath(paths, options.out), within: options.within, full: Boolean(options.full) });
      break;
    }
    case "read": result = await call(paths, "read", { locator }); break;
    case "saved": result = savedMaterials(paths, options); break;
    case "pdf": {
      if (!options.file) throw new Error("pdf needs --file <path>");
      const file = path.isAbsolute(options.file) || existsSync(options.file) ? path.resolve(options.file) : path.join(paths.evidence, options.file);
      result = await pdfInfo(file, options.render ? evidencePath(paths, options.render) : null);
      break;
    }
    case "click": case "dblclick": case "rightclick": case "hover": case "focus": case "check":
      result = await call(paths, "act", { action: command, locator, modifiers: options.modifiers?.split(","), position: point(options.position) });
      break;
    case "drag":
      if (!options.from || !options.to) throw new Error("drag needs --from x,y and --to x,y");
      result = await call(paths, "drag", { locator, from: point(options.from), to: point(options.to) });
      break;
    case "fill":
      if (options.value === undefined) throw new Error("fill needs --value");
      result = await call(paths, "act", { action: "fill", locator, value: options.value });
      break;
    case "press":
      if (!options.key) throw new Error("press needs --key");
      result = await call(paths, "press", { key: options.key, locator: Object.keys(locator).length ? locator : null });
      break;
    case "type":
      if (options.text === undefined) throw new Error("type needs --text");
      result = await call(paths, "type", { text: options.text });
      break;
    case "wait": result = await call(paths, "wait", { locator, state: options.state ?? "visible", timeout: Number(options.timeout ?? 30_000) }); break;
    case "assert": {
      // --text has two uses. Never let the expected content replace the actual target
      // (e.g. a tab with that text could satisfy an assertion about an empty editor).
      if (positional.length || (options.name !== undefined && !options.role) || options.within?.trim() === "") {
        throw new Error("assert needs a valid locator: --name requires --role, --within requires a selector, no positional arguments");
      }
      if (options.timeout !== undefined && (!Number.isSafeInteger(Number(options.timeout)) || Number(options.timeout) <= 0)) {
        throw new Error("assert needs a positive --timeout");
      }
      const targets = ["role", "testid", "label", "placeholder", "selector"].filter((key) => locator[key] !== undefined);
      if (targets.length > 1 || targets.some((key) => !locator[key].trim())) throw new Error("assert needs one non-empty locator");
      const text = targets.length ? options.text : undefined;
      if (targets.length) delete locator.text;
      if (options.text !== undefined && !options.text.trim()) throw new Error("assert needs non-empty --text");
      if (options.attr !== undefined && options.attr.indexOf("=") < 1) throw new Error("assert needs --attr name=value");
      if (options.count !== undefined && !/^\d+$/.test(options.count)) throw new Error("assert needs a non-negative --count");
      if (options.visible && options.hidden) throw new Error("assert needs either --visible or --hidden, not both");
      const implicit = !options.visible && !options.hidden && text === undefined && options.count === undefined && !options.attr;
      if (implicit && !locator.text) throw new Error("assert needs --visible, --hidden, --text, --count or --attr");
      result = await call(paths, "assert", {
        locator, text, visible: Boolean(options.visible || implicit), hidden: Boolean(options.hidden),
        count: options.count === undefined ? undefined : Number(options.count), attr: options.attr, timeout: Number(options.timeout ?? 15_000),
      });
      break;
    }
    case "dialog": {
      result = await call(paths, "dialog", {
        save: dialogSaveTarget(paths, options.save),
        open: options.open?.flatMap((value) => value.split(",")).map((file) => path.resolve(file)),
        cancel: Boolean(options.cancel), reset: Boolean(options.reset), calls: Boolean(options.calls), focusReturn: Boolean(options["focus-return"]),
      });
      break;
    }
    case "eval": result = await call(paths, "eval", { js: options.js }); break;
    case "main": result = await call(paths, "main", { js: options.js }); break;
    case "run": {
      if (!positional[0]) throw new Error("run needs a script path");
      const args = Object.fromEntries((options.arg ?? []).map((pair) => { const at = pair.indexOf("="); return [pair.slice(0, at), pair.slice(at + 1)]; }));
      result = await call(paths, "run", { script: path.resolve(positional[0]), args });
      break;
    }
    default:
      throw new Error(`Unknown command "${command}". Run: sigma-verify.mjs help`);
  }
  if (!["runs"].includes(command)) journal(paths, `${summary} -> ${typeof result === "string" ? `${result.split("\n").length} lines` : JSON.stringify(result)?.slice(0, 300)}`);
  print(result ?? "ok");
}

// ---------- driver side (one background process per run) ----------

async function runDriver(run, config) {
  const paths = runPaths(run);
  const playwright = requireFromApp("@playwright/test");
  const token = randomBytes(24).toString("hex");
  const pageErrors = [];
  let app = null;
  let browser = null;
  let page = null;
  let webServer = null;
  let baseUrl = null;
  let restarting = false;
  // next-env.d.ts as it was before this run's next dev started, so stop can say whether it changed.
  let nextEnvBefore;
  const log = (line) => appendOwnFile(paths.driverLog, `${new Date().toISOString()} ${line}\n`);
  const consoleLog = path.join(paths.logs, "renderer-console.log");

  async function handlePrompts(target) {
    const { handleSessionPrompts } = await import(pathToFileURL(path.join(APP, "tests/electron/session-prompts.ts")).href);
    await handleSessionPrompts(target);
  }

  function watchPage(target) {
    target.on("console", (message) => appendOwnFile(consoleLog, `${new Date().toISOString()} [${message.type()}] ${message.text()}\n`));
    target.on("pageerror", (error) => {
      pageErrors.push(error.message);
      appendOwnFile(consoleLog, `${new Date().toISOString()} [pageerror] ${error.stack ?? error.message}\n`);
    });
  }

  async function waitForApp(target) {
    if (config.surface === "desktop") await target.waitForFunction(() => Boolean(window.desktopAPI?.storage), null, { timeout: 120_000 });
    await target.locator("[data-startup-splash]").first().waitFor({ state: "detached", timeout: 120_000 }).catch(() => {});
    await target.locator(".page-flow .ProseMirror, [data-testid=document-open-failure], [data-testid=app-crash-screen], main").first()
      .waitFor({ state: "visible", timeout: 120_000 });
  }

  async function startDesktop(open) {
    checkBeforeStart(paths, config);
    const seed = path.join(paths.profile, "data/settings.json");
    if (!lexists(seed)) {
      // The same file the app writes on first run; it pins the UI language so names in the map match.
      makeOwnFolder(path.dirname(seed));
      writeOwnFile(seed, JSON.stringify({ uiLocale: config.locale }), { exclusive: true });
    }
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.SIGMA_STUDIO_DEV_SERVER_URL;
    // Hidden only on a Mac: on Linux and Windows a hidden window draws several times more slowly.
    const hidden = !config.show && process.platform === "darwin";
    Object.assign(env, {
      SIGMA_STUDIO_USER_DATA_DIR: paths.profile,
      SIGMA_STUDIO_LAUNCH_HIDDEN: hidden ? "1" : "0",
      SIGMA_HEADLESS: hidden ? "1" : "0",
      SIGMA_BACKGROUND_TEST: hidden ? "1" : "0",
      SIGMA_SHOW_WINDOW: hidden ? "0" : "1",
      // No sign-in or sharing server unless the run says so: a verification must not touch real shared materials.
      SIGMA_COLLABORATION_URL: process.env.SIGMA_VERIFY_COLLABORATION_URL ?? "",
      SIGMA_SUPABASE_URL: process.env.SIGMA_VERIFY_SUPABASE_URL ?? "",
      SIGMA_SUPABASE_ANON_KEY: process.env.SIGMA_VERIFY_SUPABASE_ANON_KEY ?? "",
    });
    if (config.devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = config.devUrl;
    // What the app puts in Downloads (exported images and videos, the in-app browser's files) lands in the
    // run's evidence/downloads instead of the person's Downloads folder (checkBeforeStart made and checked it).
    const downloads = path.join(paths.evidence, "downloads");
    app = await playwright._electron.launch({ args: [APP, ...open], cwd: APP, env });
    const child = app.process();
    const mainLog = path.join(paths.logs, "main-process.log");
    child.stdout?.on("data", (chunk) => appendOwnFile(mainLog, chunk));
    child.stderr?.on("data", (chunk) => appendOwnFile(mainLog, chunk));
    app.on("close", () => {
      if (shuttingDown || restarting) return;
      log("the app quit by itself");
      writeState(paths, { ...stateNow(), status: "app-exited" });
    });
    await app.evaluate(({ app: electronApp }, folder) => electronApp.setPath("downloads", folder), downloads);
    page = await app.firstWindow();
    if (hidden) {
      try {
        const cdp = await page.context().newCDPSession(page);
        const applyFocus = () => cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
        await applyFocus();
        page.on("framenavigated", (frame) => {
          if (frame === page.mainFrame()) void applyFocus();
        });
        page.once("close", () => {
          void cdp.detach().catch(() => {});
        });
      } catch { /* best-effort focus emulation */ }
    }
    watchPage(page);
    await (await app.browserWindow(page)).evaluate((win, size) => win.setContentSize(size.width, size.height), VIEWPORT);
    await handlePrompts(page);
    await waitForApp(page);
    return child.pid;
  }

  async function startWeb() {
    checkBeforeStart(paths, config);
    if (config.devUrl) baseUrl = config.devUrl;
    else {
      nextEnvBefore = fileDigest(NEXT_ENV);
      // next dev's output (profile/next-dev/dist) and the tsconfig it reads and may add settings to, which
      // takes everything from the app's own; Next writes the tsconfig it is pointed at, never tsconfig.json.
      const nextDir = nextDevFolder(paths);
      makeOwnFolder(nextDir);
      writeOwnFile(path.join(nextDir, "tsconfig.json"), `${JSON.stringify({ extends: relativeForNext(nextDir, path.join(APP, "tsconfig.json")) }, null, 2)}\n`);
      const port = await freePort();
      baseUrl = `http://127.0.0.1:${port}`;
      const serverLog = openOwnLog(path.join(paths.logs, "web-dev-server.log"));
      webServer = spawn(process.platform === "win32" ? "pnpm.cmd" : "pnpm", ["exec", "next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
        cwd: APP, stdio: ["ignore", serverLog, serverLog], detached: process.platform !== "win32",
        // Telemetry off: next dev otherwise keeps its settings in the user's own folder, outside this run.
        env: { ...process.env, SIGMA_STUDIO_DEV_SESSION: "", SIGMA_VERIFY_NEXT_DIR: relativeForNext(APP, nextDir), NEXT_TELEMETRY_DISABLED: "1" },
      });
      closeSync(serverLog);
      const deadline = Date.now() + 180_000;
      for (;;) {
        if (webServer.exitCode !== null) throw new Error("next dev exited; see evidence/logs/web-dev-server.log");
        try { if ((await fetch(baseUrl)).ok) break; } catch { /* not listening yet */ }
        if (Date.now() > deadline) throw new Error("next dev did not answer within 180s");
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    browser = await playwright.chromium.launchPersistentContext(path.join(paths.profile, "browser"), {
      headless: !config.show, locale: config.locale === "en" ? "en-US" : "ja-JP", viewport: VIEWPORT,
    });
    page = browser.pages()[0] ?? await browser.newPage();
    watchPage(page);
    await handlePrompts(page);
    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    return browser.browser()?.process?.()?.pid ?? null;
  }

  function locate(query) {
    const scope = query.within ? page.locator(query.within).first() : page;
    const matcher = (value) => {
      const regex = typeof value === "string" ? /^\/(.*)\/([a-z]*)$/s.exec(value) : null;
      return regex ? new RegExp(regex[1], regex[2]) : value;
    };
    const exact = Boolean(query.exact);
    let target;
    if (query.role) target = scope.getByRole(query.role, query.name === undefined ? {} : { name: matcher(query.name), exact });
    else if (query.testid) target = scope.getByTestId(query.testid);
    else if (query.label) target = scope.getByLabel(matcher(query.label), { exact });
    else if (query.placeholder) target = scope.getByPlaceholder(matcher(query.placeholder), { exact });
    else if (query.text) target = scope.getByText(matcher(query.text), { exact });
    else if (query.selector) target = scope.locator(query.selector);
    else throw new Error("Give a locator: --role/--name, --testid, --label, --placeholder, --text or --selector");
    return query.nth === undefined ? target : target.nth(Number(query.nth));
  }

  async function status() {
    const result = {
      url: page?.url() ?? null,
      appPid: app?.process().pid ?? null,
      splash: page ? await page.locator("[data-startup-splash]").count() > 0 : null,
      crashed: page ? await page.getByTestId("app-crash-screen").count() > 0 : null,
      pageErrors,
    };
    if (app) {
      Object.assign(result, await app.evaluate(({ app: electronApp }) => ({ version: electronApp.getVersion(), userData: electronApp.getPath("userData") })));
    }
    return result;
  }

  const handlers = {
    status,
    async snapshot({ within }) {
      return (within ? page.locator(within).first() : page.locator("body")).ariaSnapshot();
    },
    async screenshot({ out, within, full }) {
      if (within) await page.locator(within).first().screenshot({ path: out, animations: "disabled" });
      else await page.screenshot({ path: out, fullPage: full, animations: "disabled" });
      return out;
    },
    async read({ locator }) {
      const target = locate(locator);
      const count = await target.count();
      const first = count ? target.first() : null;
      return {
        count,
        visible: first ? await first.isVisible() : false,
        texts: (await target.allInnerTexts()).slice(0, 20).map((text) => text.slice(0, 500)),
        value: first ? await first.inputValue().catch(() => undefined) : undefined,
      };
    },
    async act({ action, locator, value, modifiers, position }) {
      const target = locate(locator);
      const options = { ...(modifiers ? { modifiers } : {}), ...(position ? { position } : {}) };
      if (action === "click") await target.click(options);
      else if (action === "dblclick") await target.dblclick(options);
      else if (action === "rightclick") await target.click({ ...options, button: "right" });
      else if (action === "hover") await target.hover(options);
      else if (action === "focus") await target.focus();
      else if (action === "check") await target.check();
      else if (action === "fill") await target.fill(value);
      return "ok";
    },
    async drag({ locator, from, to }) {
      const box = await locate(locator).first().boundingBox();
      if (!box) throw new Error("The drag target is not visible");
      await page.mouse.move(box.x + from.x, box.y + from.y);
      await page.mouse.down();
      await page.mouse.move(box.x + to.x, box.y + to.y, { steps: 12 });
      await page.mouse.up();
      return "ok";
    },
    async press({ key, locator }) {
      if (locator) await locate(locator).press(key);
      else await page.keyboard.press(key);
      return "ok";
    },
    async type({ text }) {
      await page.keyboard.type(text);
      return "ok";
    },
    async wait({ locator, state, timeout }) {
      await locate(locator).first().waitFor({ state, timeout });
      return "ok";
    },
    async assert({ locator, visible, hidden, text, count, attr, timeout }) {
      const { expect } = playwright;
      const target = locate(locator);
      if (visible) await expect(target.first()).toBeVisible({ timeout });
      if (hidden) await expect(target.first()).toBeHidden({ timeout });
      if (text !== undefined) await expect(target.first()).toContainText(text, { timeout });
      if (count !== undefined) await expect(target).toHaveCount(count, { timeout });
      if (attr) {
        const at = attr.indexOf("=");
        await expect(target.first()).toHaveAttribute(attr.slice(0, at), attr.slice(at + 1), { timeout });
      }
      return "pass";
    },
    // The stand-in save dialog asks this right when it answers (not only when it is set): every name the
    // app may write for the answer is checked again, as dialog --save did.
    async checkSaveAnswer({ answer }) {
      return dialogSaveTarget(paths, answer);
    },
    async dialog({ save, open, cancel, reset, calls, focusReturn }) {
      if (!app) throw new Error("dialog only applies to the desktop surface");
      if (calls) return app.evaluate(() => globalThis.__sigmaVerifyDialogCalls ?? []);
      const check = { url: `http://127.0.0.1:${server.address().port}/checkSaveAnswer`, token };
      return app.evaluate(({ dialog, BrowserWindow }, request) => {
        const store = globalThis;
        store.__sigmaVerifyDialogCalls ??= [];
        store.__sigmaVerifyOriginalDialogs ??= { save: dialog.showSaveDialog, open: dialog.showOpenDialog };
        if (request.reset) {
          dialog.showSaveDialog = store.__sigmaVerifyOriginalDialogs.save;
          dialog.showOpenDialog = store.__sigmaVerifyOriginalDialogs.open;
          return "native dialogs restored";
        }
        // Stands in for the OS file picker only. Like a Windows picker, it can hand the focus back
        // to the window when it closes (#549); a macOS save sheet does not.
        const answer = (kind) => async (...args) => {
          const owner = args[0] instanceof BrowserWindow ? args[0] : BrowserWindow.getAllWindows()[0];
          const options = (args[0] instanceof BrowserWindow ? args[1] : args[0]) ?? {};
          store.__sigmaVerifyDialogCalls.push({ kind, title: options.title, defaultPath: options.defaultPath, filters: options.filters, at: new Date().toISOString() });
          if (request.focusReturn && owner) {
            await owner.webContents.executeJavaScript('window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")); 0');
          }
          if (request.cancel) return kind === "save" ? { canceled: true, filePath: undefined } : { canceled: true, filePaths: [] };
          if (kind === "save") {
            // Checked again now: a file may have appeared at one of the names since dialog --save was set.
            // A refused answer (or no answer from the driver) cancels, so the app writes nothing.
            let refused = null;
            try {
              const response = await fetch(request.check.url, {
                method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${request.check.token}` },
                body: JSON.stringify({ answer: request.save }),
              });
              const body = await response.json();
              if (!response.ok || body.error) refused = body.error ?? `HTTP ${response.status}`;
            } catch (error) {
              refused = `the check could not be asked: ${error.message}`;
            }
            if (refused) {
              store.__sigmaVerifyDialogCalls.at(-1).refused = refused;
              return { canceled: true, filePath: undefined };
            }
            return { canceled: false, filePath: request.save };
          }
          return { canceled: false, filePaths: request.open };
        };
        if (request.save || request.cancel) dialog.showSaveDialog = answer("save");
        if (request.open || request.cancel) dialog.showOpenDialog = answer("open");
        return request.cancel ? "pickers will cancel" : `pickers answer ${request.save ?? request.open.join(", ")}`;
      }, { save, open, cancel, reset, focusReturn, check });
    },
    async eval({ js }) {
      return page.evaluate(`(async () => (${js}))()`);
    },
    async main({ js }) {
      if (!app) throw new Error("main only applies to the desktop surface");
      return app.evaluate((electron, source) => new Function("electron", `return (async () => (${source}))();`)(electron), js);
    },
    async run({ script, args }) {
      const module = await import(`${pathToFileURL(script).href}?t=${Date.now()}`);
      const lines = [];
      const result = await module.default({
        app, browser, page, expect: playwright.expect, locate, args,
        evidence: (name) => evidencePath(paths, name),
        log: (line) => { lines.push(String(line)); journal(paths, `  run: ${line}`); },
      });
      return { result: result ?? null, log: lines };
    },
    async restart({ open }) {
      if (!app) throw new Error("restart only applies to the desktop surface");
      // Refused while the app still runs, so a refused restart leaves it running. startDesktop checks again.
      checkBeforeStart(paths, config);
      restarting = true;
      try {
        await app.close();
      } finally {
        restarting = false;
      }
      let appPid;
      try {
        appPid = await startDesktop(open ?? []);
      } catch (error) {
        writeState(paths, { ...stateNow(), status: "failed", error: error.message });
        throw error;
      }
      const state = { ...stateNow(), appPid, appStarted: processStarted(appPid), url: page.url(), restartedAt: new Date().toISOString() };
      writeState(paths, state);
      return { appPid, url: state.url };
    },
    async stop() {
      setTimeout(() => shutdown(0), 50);
      return "stopping";
    },
  };

  function stateNow() {
    return readState(paths) ?? {};
  }

  let shuttingDown = false;
  // When each process this run started began, so stop can tell it from a later process given the same number.
  function startTimes(appPid) {
    return { driverStarted: processStarted(process.pid), appStarted: processStarted(appPid), webServerStarted: processStarted(webServer?.pid) };
  }

  async function shutdown(code) {
    if (shuttingDown) return;
    shuttingDown = true;
    log("shutting down");
    try { await app?.close(); } catch (error) { log(`app close: ${error.message}`); }
    try { await browser?.close(); } catch (error) { log(`browser close: ${error.message}`); }
    if (webServer && webServer.exitCode === null) {
      try { process.kill(process.platform === "win32" ? webServer.pid : -webServer.pid, "SIGTERM"); } catch { /* gone */ }
    }
    process.exit(code);
  }
  process.on("SIGTERM", () => shutdown(0));
  process.on("SIGINT", () => shutdown(0));

  const server = createServer(async (request, response) => {
    let payload = {};
    try {
      if (request.headers.authorization !== `Bearer ${token}`) throw Object.assign(new Error("bad token"), { status: 403 });
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      payload = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      const handler = handlers[request.url.slice(1)];
      if (!handler) throw Object.assign(new Error(`unknown command ${request.url}`), { status: 404 });
      const result = await handler(payload);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ result }));
    } catch (error) {
      log(`${request.url} failed: ${error.stack ?? error.message}`);
      response.writeHead(error.status ?? 500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: error.message }));
    }
  });

  try {
    makeOwnFolder(paths.logs);
    const appPid = config.surface === "desktop" ? await startDesktop(config.open) : await startWeb();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const gitRev = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO, encoding: "utf8" }).stdout.trim();
    writeState(paths, {
      status: "ready", run, surface: config.surface, devUrl: config.devUrl, baseUrl, url: page.url(),
      driverPid: process.pid, appPid, webServerPid: webServer?.pid ?? null, ...startTimes(appPid), nextEnvBefore, profileToken: config.profileToken, port: server.address().port, token,
      profile: paths.profile, evidence: paths.evidence, repo: REPO, gitRev, startedAt: new Date().toISOString(),
    });
    log(`ready pid=${appPid} url=${page.url()}`);
  } catch (error) {
    log(`launch failed: ${error.stack ?? error.message}`);
    const appPid = app?.process().pid ?? null;
    writeState(paths, { ...stateNow(), status: "failed", error: error.message, driverPid: process.pid, appPid, webServerPid: webServer?.pid ?? null, ...startTimes(appPid), nextEnvBefore });
    await shutdown(1);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

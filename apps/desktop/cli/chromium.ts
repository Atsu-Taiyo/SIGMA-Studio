import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { buildCliChildEnv } from "../electron/cli-child-env";
import { AgentCliError, redactAgentSecrets, redactUrlCredentials, type AgentSecretRedactor } from "./agent-client";

declare const __SIGMA_CLI_PLAYWRIGHT_VERSION__: string | undefined;

/**
 * The Playwright release whose browser build the CLI is tested with (the version in the lockfile).
 * Its installer is the official way to get Chromium for Testing's headless shell onto a VM.
 */
export const PLAYWRIGHT_VERSION = typeof __SIGMA_CLI_PLAYWRIGHT_VERSION__ === "string" ? __SIGMA_CLI_PLAYWRIGHT_VERSION__ : "1.66.0";
export const CHROMIUM_INSTALL_COMMAND = `npx -y playwright@${PLAYWRIGHT_VERSION} install --with-deps --only-shell chromium`;
export const CHROMIUM_INSTALL_SHELL_COMMAND = `npx -y playwright@${PLAYWRIGHT_VERSION} install --only-shell chromium`;
export const CHROMIUM_INSTALL_DEPS_COMMAND = `npx -y playwright@${PLAYWRIGHT_VERSION} install-deps chromium`;

/** The variables the search reads; `process.env` by default. */
type Environment = Readonly<Record<string, string | undefined>>;

/** Explicit path to a Chromium or Chrome executable. Checked first. */
export const CHROMIUM_ENV = "SIGMA_CHROMIUM";

/** Slow hosts may spend most of the first export in the browser handshake or
 * loading scripts. Give each stage the same bounded, interruptible wait. */
export function pdfLoadTimeoutMs() {
  const configured = process.env.SIGMA_PDF_LOAD_TIMEOUT_MS;
  if (configured === undefined) return 180_000;
  const ms = Number(configured);
  if (!Number.isSafeInteger(ms) || ms < 60_000 || ms > 900_000) {
    throw new AgentCliError("INVALID_INPUT", "PDF 表示部品の読み込み時間の指定が正しくありません。",
      "SIGMA_PDF_LOAD_TIMEOUT_MS に 60000〜900000 の整数をミリ秒で指定するか、設定を外してください。");
  }
  return ms;
}

class CdpTimeout extends Error {}

export type ChromiumSource = "env" | "playwright" | "puppeteer" | "path" | "system";

export interface ChromiumSearchOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  includeSystemPaths?: boolean;
  getUid?: () => number | undefined;
}

export interface ChromiumInspection {
  available: boolean;
  executable: string | null;
  source: ChromiumSource | null;
  platform: NodeJS.Platform;
  arch: string;
  installCommand: string;
  installCommandWithoutDeps: string;
  installDepsCommand: string;
  searched: string[];
  errorCode?: string;
  errorMessage?: string;
}

export interface ChromiumInstallOptions {
  env?: Environment;
  platform?: NodeJS.Platform;
  arch?: string;
  includeSystemPaths?: boolean;
  getUid?: () => number | undefined;
  force?: boolean;
  withDeps?: boolean;
  withoutDeps?: boolean;
  dryRun?: boolean;
  verify?: boolean;
  runInstaller?: (command: string, args: string[], env: Environment) => { status: number | null; stderr?: string; error?: Error };
}

export interface ChromiumInstallResult {
  installed: boolean;
  alreadyInstalled: boolean;
  dryRun?: boolean;
  executable: string | null;
  source: ChromiumSource | null;
  command: string;
  platform: NodeJS.Platform;
  arch: string;
  withDeps: boolean;
  installDepsCommand?: string;
  verified?: { product: string; userAgent: string };
  /** `--with-deps` found the Chromium in place unable to start, installed the OS libraries (`command`) and launched it again. */
  depsInstalled?: boolean;
  warnings?: string[];
}

export function chromiumInstallCommand(platform: NodeJS.Platform = process.platform, options: { withDeps?: boolean } = {}): string {
  const withDeps = platform === "linux" && options.withDeps !== false;
  return `npx -y playwright@${PLAYWRIGHT_VERSION} install ${withDeps ? "--with-deps " : ""}--only-shell chromium`;
}

const PLAYWRIGHT_EXECUTABLES: Record<string, string[][]> = {
  "linux-x64": [["chrome-headless-shell-linux64", "chrome-headless-shell"], ["chrome-linux64", "chrome"], ["chrome-linux", "chrome"]],
  "linux-arm64": [["chrome-headless-shell-linux-arm64", "chrome-headless-shell"], ["chrome-linux-arm64", "chrome"], ["chrome-linux", "chrome"]],
  "darwin-arm64": [
    ["chrome-headless-shell-mac-arm64", "chrome-headless-shell"],
    ["chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
    ["chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"],
    ["chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"],
  ],
  "darwin-x64": [
    ["chrome-headless-shell-mac-x64", "chrome-headless-shell"],
    ["chrome-mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
    ["chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"],
  ],
};
const PUPPETEER_EXECUTABLES: Record<string, { shell: string[]; chrome: string[] }> = {
  "linux-x64": {
    shell: ["chrome-headless-shell-linux64", "chrome-headless-shell"],
    chrome: ["chrome-linux64", "chrome"],
  },
  "linux-arm64": {
    shell: ["chrome-headless-shell-linux-arm64", "chrome-headless-shell"],
    chrome: ["chrome-linux-arm64", "chrome"],
  },
  "darwin-arm64": {
    shell: ["chrome-headless-shell-mac-arm64", "chrome-headless-shell"],
    chrome: ["chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
  },
  "darwin-x64": {
    shell: ["chrome-headless-shell-mac-x64", "chrome-headless-shell"],
    chrome: ["chrome-mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
  },
};
const PATH_EXECUTABLES = [
  "chrome-headless-shell",
  "chromium",
  "chromium-browser",
  "google-chrome",
  "google-chrome-stable",
  "microsoft-edge",
  "microsoft-edge-stable",
  "brave-browser",
  "chrome",
];
const MAC_SYSTEM_APPLICATIONS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/opt/homebrew/bin/chromium",
  "/usr/local/bin/chromium",
];
const MAC_USER_APPLICATIONS = [
  ["Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"],
  ["Applications", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
  ["Applications", "Chromium.app", "Contents", "MacOS", "Chromium"],
];
const LINUX_SYSTEM_EXECUTABLES = [
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/microsoft-edge",
  "/usr/bin/microsoft-edge-stable",
  "/usr/bin/brave-browser",
  "/snap/bin/chromium",
];

// PDF rendering needs the host's font and locale settings. Authentication stays in the CLI process.
const CHROMIUM_ENV_KEYS = [
  "PATH", "Path", "HOME", "USER", "LOGNAME", "TMPDIR", "TMP", "TEMP", "LANG", "LANGUAGE",
  "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_DATA_DIRS", "XDG_RUNTIME_DIR",
  "FONTCONFIG_FILE", "FONTCONFIG_PATH", "FONTCONFIG_SYSROOT",
] as const;
const WINDOWS_CHROMIUM_ENV_KEYS = ["APPDATA", "LOCALAPPDATA", "SystemRoot", "USERPROFILE", "WINDIR"] as const;
// Playwright installer needs browser cache, mirror, proxy, and npm cache settings, never CLI or provider secrets.
// The Playwright variables are the ones https://playwright.dev/docs/browsers lists for Chromium; `ALL_PROXY`
// is the fallback proxy Playwright's `getProxyForUrl` (proxy-from-env) reads after `HTTPS_PROXY`.
const CHROMIUM_INSTALLER_ENV_KEYS = [
  ...CHROMIUM_ENV_KEYS,
  "PLAYWRIGHT_BROWSERS_PATH", "PLAYWRIGHT_DOWNLOAD_HOST", "PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST",
  "PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT", "PLAYWRIGHT_SKIP_BROWSER_GC", "NO_COLOR", "CI",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "npm_config_cache", "npm_config_registry",
] as const;

function buildAllowedInstallerEnv(sourceEnv: Environment): NodeJS.ProcessEnv {
  if (sourceEnv === process.env) {
    return buildCliChildEnv(CHROMIUM_INSTALLER_ENV_KEYS, WINDOWS_CHROMIUM_ENV_KEYS, []);
  }
  const allowed: Record<string, string | undefined> = {
    NODE_ENV: sourceEnv.NODE_ENV ?? "production",
  };
  for (const key of CHROMIUM_INSTALLER_ENV_KEYS) {
    const value = sourceEnv[key];
    if (typeof value === "string" && value.length > 0) allowed[key] = value;
  }
  if (process.platform === "win32") {
    for (const key of WINDOWS_CHROMIUM_ENV_KEYS) {
      const value = sourceEnv[key];
      if (typeof value === "string" && value.length > 0) allowed[key] = value;
    }
  }
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (key.startsWith("LC_") && typeof value === "string" && value.length > 0) {
      allowed[key] = value;
    }
  }
  return allowed as NodeJS.ProcessEnv;
}

/** The installer's output names mirror and proxy URLs, credentials included; those never leave the CLI. */
function createEnvSecretRedactor(env: Environment): AgentSecretRedactor {
  const token = env.SIGMA_AGENT_TOKEN?.trim();
  return (text: string) => {
    const masked = token ? text.replaceAll(token, "[SIGMA_AGENT_TOKEN]") : text;
    return redactUrlCredentials(redactAgentSecrets(masked));
  };
}

function executable(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function playwrightCacheRoots(env: Environment, platform: NodeJS.Platform, includeSystemPaths: boolean): string[] {
  const home = env.HOME || os.homedir();
  if (env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== "0") {
    return [env.PLAYWRIGHT_BROWSERS_PATH];
  }
  if (platform === "darwin") {
    return [path.join(home, "Library", "Caches", "ms-playwright")];
  }
  const roots = [path.join(env.XDG_CACHE_HOME || path.join(home, ".cache"), "ms-playwright")];
  if (includeSystemPaths) roots.push("/ms-playwright");
  return [...new Set(roots)];
}

/**
 * Browsers installed by `playwright install`, newest revision first, the headless shell before full
 * Chromium. Like Playwright, `PLAYWRIGHT_BROWSERS_PATH` replaces the default cache directory.
 */
function playwrightBrowsers(env: Environment, platform: NodeJS.Platform, arch: string, includeSystemPaths: boolean): { found: string[]; roots: string[] } {
  const roots = playwrightCacheRoots(env, platform, includeSystemPaths);
  const layouts = PLAYWRIGHT_EXECUTABLES[`${platform}-${arch}`] ?? [];
  const found: Array<{ file: string; shell: boolean; revision: number }> = [];
  for (const root of roots) {
    let names: string[] = [];
    try {
      names = readdirSync(root);
    } catch {
      // No browsers installed this way.
    }
    for (const name of names) {
      const match = /^(chromium_headless_shell|chromium)-(\d+)$/.exec(name);
      if (!match) continue;
      for (const layout of layouts) {
        const file = path.join(root, name, ...layout);
        if (executable(file)) found.push({ file, shell: match[1] === "chromium_headless_shell", revision: Number(match[2]) });
      }
    }
  }
  return {
    roots,
    found: found
      .sort((left, right) => Number(right.shell) - Number(left.shell) || right.revision - left.revision)
      .map(({ file }) => file),
  };
}

function puppeteerBrowsers(env: Environment, platform: NodeJS.Platform, arch: string): { found: string[]; roots: string[] } {
  const home = env.HOME || os.homedir();
  const root = env.PUPPETEER_CACHE_DIR?.trim() || path.join(env.XDG_CACHE_HOME || path.join(home, ".cache"), "puppeteer");
  const layout = PUPPETEER_EXECUTABLES[`${platform}-${arch}`];
  if (!layout) return { found: [], roots: [root] };
  const found: Array<{ file: string; shell: boolean; version: string }> = [];
  for (const [dir, isShell, parts] of [
    ["chrome-headless-shell", true, layout.shell],
    ["chrome", false, layout.chrome],
  ] as const) {
    const parent = path.join(root, dir);
    let entries: string[] = [];
    try {
      entries = readdirSync(parent);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const file = path.join(parent, entry, ...parts);
      if (executable(file)) found.push({ file, shell: isShell, version: entry });
    }
  }
  return {
    roots: [root],
    found: found
      .sort((left, right) => Number(right.shell) - Number(left.shell) || right.version.localeCompare(left.version, undefined, { numeric: true }))
      .map(({ file }) => file),
  };
}

function pathBrowsers(env: Environment): string[] {
  const directories = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  return PATH_EXECUTABLES.flatMap((name) => directories.map((directory) => path.join(directory, name)).filter(executable));
}

function systemBrowsers(env: Environment, platform: NodeJS.Platform): string[] {
  const home = env.HOME || os.homedir();
  if (platform === "darwin") {
    const candidates = [
      ...MAC_USER_APPLICATIONS.map((parts) => path.join(home, ...parts)),
      ...MAC_SYSTEM_APPLICATIONS,
    ];
    return candidates.filter(executable);
  }
  if (platform === "linux") {
    return LINUX_SYSTEM_EXECUTABLES.filter(executable);
  }
  return [];
}

/**
 * Inspects Chromium availability across explicit config, Playwright/Puppeteer caches, PATH, and
 * standard OS install locations. Never downloads anything.
 */
export function inspectChromium(env: Environment = process.env, options: ChromiumSearchOptions = {}): ChromiumInspection {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const includeSystemPaths = options.includeSystemPaths ?? (env.SIGMA_CHROMIUM_DISABLE_SYSTEM_SEARCH !== "1");
  const isRoot = (options.getUid ?? process.getuid)?.() === 0;
  const installCommand = chromiumInstallCommand(platform, { withDeps: platform === "linux" && isRoot });
  const installCommandWithoutDeps = chromiumInstallCommand(platform, { withDeps: false });
  const installDepsCommand = CHROMIUM_INSTALL_DEPS_COMMAND;
  const searched: string[] = [];

  const explicit = env[CHROMIUM_ENV]?.trim();
  if (explicit) {
    searched.push(`${CHROMIUM_ENV}=${explicit}`);
    if (executable(explicit)) {
      return {
        available: true, executable: explicit, source: "env", platform, arch,
        installCommand, installCommandWithoutDeps, installDepsCommand, searched,
      };
    }
    return {
      available: false, executable: null, source: null, platform, arch,
      installCommand, installCommandWithoutDeps, installDepsCommand, searched,
      errorCode: "CHROMIUM_NOT_FOUND",
      errorMessage: `${CHROMIUM_ENV} に指定した Chromium を実行できません: ${explicit}`,
    };
  }

  const pw = playwrightBrowsers(env, platform, arch, includeSystemPaths);
  searched.push(...pw.roots.map((root) => `playwright:${root}`));
  if (pw.found[0]) {
    return {
      available: true, executable: pw.found[0], source: "playwright", platform, arch,
      installCommand, installCommandWithoutDeps, installDepsCommand, searched,
    };
  }

  const pptr = puppeteerBrowsers(env, platform, arch);
  searched.push(...pptr.roots.map((root) => `puppeteer:${root}`));
  if (pptr.found[0]) {
    return {
      available: true, executable: pptr.found[0], source: "puppeteer", platform, arch,
      installCommand, installCommandWithoutDeps, installDepsCommand, searched,
    };
  }

  searched.push("PATH");
  const fromPath = pathBrowsers(env);
  if (fromPath[0]) {
    return {
      available: true, executable: fromPath[0], source: "path", platform, arch,
      installCommand, installCommandWithoutDeps, installDepsCommand, searched,
    };
  }

  if (includeSystemPaths) {
    searched.push(platform === "darwin" ? "system:/Applications" : "system:/usr/bin");
    const fromSystem = systemBrowsers(env, platform);
    if (fromSystem[0]) {
      return {
        available: true, executable: fromSystem[0], source: "system", platform, arch,
        installCommand, installCommandWithoutDeps, installDepsCommand, searched,
      };
    }
  }

  return {
    available: false, executable: null, source: null, platform, arch,
    installCommand, installCommandWithoutDeps, installDepsCommand, searched,
    errorCode: "CHROMIUM_NOT_FOUND",
    errorMessage: "PDF の書き出しに使う Chromium が見つかりません。",
  };
}

/**
 * Finds an installed Chromium. `pdf` and `preview` never download one automatically: a missing
 * browser ends the command with actionable setup instructions (`setup-chromium` or Playwright CLI).
 */
export function findChromium(env: Environment = process.env, options: ChromiumSearchOptions = {}): string {
  const inspection = inspectChromium(env, options);
  if (inspection.available && inspection.executable) return inspection.executable;
  throw chromiumMissing(inspection.errorMessage ?? "PDF の書き出しに使う Chromium が見つかりません。");
}

function chromiumMissing(message: string): AgentCliError {
  return new AgentCliError("CHROMIUM_NOT_FOUND", message);
}

/** Launches the detected Chromium executable briefly to verify it starts and speaks CDP. */
export async function verifyChromiumExecutable(file: string): Promise<{ product: string; userAgent: string }> {
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "sigma-chromium-check-"));
  let browser: Chromium | undefined;
  try {
    browser = await Chromium.launch(file, userDataDir);
    const version = await browser.send("Browser.getVersion", {}, undefined, 15_000) as { product?: string; userAgent?: string };
    return {
      product: typeof version.product === "string" ? version.product : "unknown",
      userAgent: typeof version.userAgent === "string" ? version.userAgent : "",
    };
  } finally {
    await browser?.close();
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

/**
 * Explicitly installs Playwright's Chromium headless shell (for `sigma setup-chromium` and
 * `install-sigma.sh`). Installer logs go to stderr so CLI stdout stays pure JSON.
 *
 * Privilege policy on Linux:
 * - When already running as root (uid 0, e.g. container), `--with-deps` is used by default unless `--without-deps` is passed.
 * - When NOT running as root, never escalate with `sudo` automatically: install `--only-shell` only and guide the user
 *   to the 1-line `install-deps` command. `--with-deps` is passed for non-root only when explicitly requested by the user.
 * - An explicit `--with-deps` also repairs a Chromium that is already in place but cannot start: it installs the OS
 *   libraries (`install-deps`) and launches the browser again. Without it, a failed launch only names the command.
 */
export async function installChromium(options: ChromiumInstallOptions = {}): Promise<ChromiumInstallResult> {
  if (options.withDeps && options.withoutDeps) {
    throw new AgentCliError("INVALID_INPUT", "--with-deps と --without-deps は同時に指定できません。");
  }
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const isRoot = (options.getUid ?? process.getuid)?.() === 0;
  const searchOptions: ChromiumSearchOptions = {
    platform,
    arch,
    includeSystemPaths: options.includeSystemPaths,
    getUid: options.getUid,
  };
  const existing = inspectChromium(env, searchOptions);
  const warnings: string[] = [];

  const childEnv = buildAllowedInstallerEnv(env);
  const redact = createEnvSecretRedactor(env);
  const run = options.runInstaller ?? ((cmd: string, cmdArgs: string[], cmdEnv: Environment) => {
    const result = spawnSync(cmd, cmdArgs, {
      env: cmdEnv as NodeJS.ProcessEnv,
      // Keep stdout clean for JSON callers; Playwright progress goes to stderr with secrets redacted.
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      timeout: 600_000,
    });
    const safeStdout = result.stdout ? redact(result.stdout) : "";
    const safeStderr = result.stderr ? redact(result.stderr) : "";
    if (safeStdout) process.stderr.write(safeStdout);
    if (safeStderr) process.stderr.write(safeStderr);
    return { status: result.status, stderr: safeStderr || safeStdout, error: result.error };
  });
  const runPlaywright = (args: string[], command: string, action: string): void => {
    const outcome = run(process.platform === "win32" ? "npx.cmd" : "npx", args, childEnv);
    if (outcome.error || outcome.status !== 0) {
      const rawDetail = outcome.error?.message || outcome.stderr?.trim().split("\n").slice(-5).join(" / ") || `exit ${outcome.status ?? "unknown"}`;
      throw new AgentCliError("CHROMIUM_INSTALL_FAILED", `${action}に失敗しました（${command}）: ${redact(rawDetail)}`);
    }
  };

  if (existing.available && existing.executable && !options.force) {
    const inPlace = {
      installed: false,
      alreadyInstalled: true,
      executable: existing.executable,
      source: existing.source,
      platform,
      arch,
    };
    const repairDeps = platform === "linux" && options.withDeps === true;
    if (!options.verify && !repairDeps) return { ...inPlace, command: existing.installCommand, withDeps: false };
    let verified: { product: string; userAgent: string };
    try {
      verified = await verifyChromiumExecutable(existing.executable);
    } catch (error) {
      if (!repairDeps) throw error;
      if (options.dryRun) return { ...inPlace, dryRun: true, command: CHROMIUM_INSTALL_DEPS_COMMAND, withDeps: true };
      runPlaywright(["-y", `playwright@${PLAYWRIGHT_VERSION}`, "install-deps", "chromium"], CHROMIUM_INSTALL_DEPS_COMMAND, "OS の共有ライブラリの導入");
      verified = await verifyChromiumExecutable(existing.executable).catch((retryError: unknown) => {
        const detail = retryError instanceof Error ? retryError.message : String(retryError);
        throw new AgentCliError("CHROMIUM_LAUNCH_FAILED", `OS の共有ライブラリを導入した後も Chromium を起動できませんでした（${CHROMIUM_INSTALL_DEPS_COMMAND}）。${detail}`);
      });
      return { ...inPlace, command: CHROMIUM_INSTALL_DEPS_COMMAND, withDeps: true, depsInstalled: true, verified };
    }
    return { ...inPlace, command: existing.installCommand, withDeps: false, verified };
  }

  let withDeps = false;
  if (platform === "linux") {
    if (options.withDeps) {
      withDeps = true;
    } else if (options.withoutDeps) {
      withDeps = false;
    } else if (isRoot) {
      withDeps = true;
    } else {
      withDeps = false;
      warnings.push(
        `非 root ユーザーのため sudo を使わずヘッドレスシェルのみを導入します。OS の共有ライブラリが必要な場合は、次のコマンドを実行してください: ${CHROMIUM_INSTALL_DEPS_COMMAND}`,
      );
    }
  }
  const installDepsCommand = platform === "linux" && !withDeps ? CHROMIUM_INSTALL_DEPS_COMMAND : undefined;
  const command = chromiumInstallCommand(platform, { withDeps });
  const args = ["-y", `playwright@${PLAYWRIGHT_VERSION}`, "install", ...(withDeps ? ["--with-deps"] : []), "--only-shell", "chromium"];

  if (options.dryRun) {
    return {
      installed: false,
      alreadyInstalled: false,
      dryRun: true,
      executable: existing.executable,
      source: existing.source,
      command,
      platform,
      arch,
      withDeps,
      ...(installDepsCommand ? { installDepsCommand } : {}),
      ...(warnings.length ? { warnings } : {}),
    };
  }

  runPlaywright(args, command, "Chromium の導入");

  const after = inspectChromium(env, searchOptions);
  if (!after.available || !after.executable) {
    throw new AgentCliError(
      "CHROMIUM_INSTALL_FAILED",
      `Chromium の導入コマンドは完了しましたが、実行ファイルを見つけられませんでした。${CHROMIUM_ENV} に実行ファイルのパスを指定してください。`,
    );
  }
  if (installDepsCommand && !options.runInstaller) {
    process.stderr.write(`OS の共有ライブラリが必要な場合は次を実行してください: ${installDepsCommand}\n`);
  }
  const verified = options.verify ? await verifyChromiumExecutable(after.executable) : undefined;
  return {
    installed: true,
    alreadyInstalled: false,
    executable: after.executable,
    source: after.source,
    command,
    platform,
    arch,
    withDeps,
    ...(installDepsCommand ? { installDepsCommand } : {}),
    ...(verified ? { verified } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

/**
 * Switches for an automated, offline headless browser. Taken from Playwright's defaults for
 * Chromium (`chromiumSwitches.ts`), minus the ones about windows, sync and updaters that do not
 * apply here. Name resolution is disabled outright: every request the page makes is either
 * answered from the CLI's own bundle or refused (`pdf-export.ts`).
 */
function chromiumArguments(userDataDir: string): string[] {
  return [
    "--headless",
    "--remote-debugging-pipe",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-field-trial-config",
    "--disable-background-networking",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-breakpad",
    "--disable-component-update",
    "--disable-component-extensions-with-background-pages",
    "--disable-default-apps",
    "--disable-extensions",
    "--disable-sync",
    "--disable-hang-monitor",
    "--disable-features=PaintHolding,MediaRouter,OptimizationHints,NetworkTimeServiceQuerying,AvoidCorsURLLoaderRestartOnRedirect,HttpsUpgrades",
    "--metrics-recording-only",
    "--password-store=basic",
    "--use-mock-keychain",
    "--hide-scrollbars",
    "--mute-audio",
    "--force-color-profile=srgb",
    "--force-device-scale-factor=1",
    "--font-render-hinting=none",
    "--host-resolver-rules=MAP * ~NOTFOUND",
    "about:blank",
  ];
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message: string };
  sessionId?: string;
}

type CdpListener = (params: Record<string, unknown>, sessionId: string | undefined) => void;

type SupervisedExit = { code: number | null; signal: NodeJS.Signals | null } | { error: string };

/** Runs in the detached group leader. Keeping this in the bundle lets a standalone sigma.cjs launch it. */
const CHROMIUM_SUPERVISOR = `
const { spawn } = require("node:child_process");
const { closeSync } = require("node:fs");
const signalGroup = (signal) => process.kill(-process.pid, signal);
const killGroup = () => signalGroup("SIGKILL");

// Only the CLI has the other end of the IPC channel. It closes even when the CLI is killed.
process.once("disconnect", killGroup);
if (!process.connected) killGroup();
// Stay alive during the grace period so an IPC disconnect can still stop the group.
process.on("SIGTERM", () => {});
process.on("message", (signal) => {
  if (signal === "SIGTERM" || signal === "SIGKILL") signalGroup(signal);
});

const [file, ...args] = process.argv.slice(1);
const browser = spawn(file, args, { stdio: ["ignore", "ignore", "inherit", 3, 4] });
browser.once("spawn", () => {
  closeSync(3);
  closeSync(4);
});

function report(status, sent) {
  if (process.connected) process.send(status, sent);
  else killGroup();
}
browser.once("exit", (code, signal) => report({ code, signal }, killGroup));
browser.once("error", (error) => {
  // Keep the CDP descriptors until the CLI gets the spawn error and requests shutdown.
  report({ error: error.message }, (sendError) => {
    if (sendError) killGroup();
  });
});
`;

/**
 * A Chrome DevTools Protocol connection over `--remote-debugging-pipe` (fd 3 in, fd 4 out,
 * NUL-delimited JSON). Only what printing a page needs.
 */
export class Chromium {
  private nextId = 0;
  private readonly pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void; method: string }>();
  private readonly listeners = new Map<string, Set<CdpListener>>();
  private readonly exitListeners = new Set<(error: Error) => void>();
  private buffer = "";
  private exited: Error | null = null;
  /** Whether the process and every pipe to it (which processes it started may hold) have closed. */
  private closed = false;
  private ending: Promise<void> | undefined;
  private readonly stderr: string[] = [];

  private constructor(private readonly process: ChildProcess, private readonly input: Writable, output: Readable, private readonly supervised: boolean) {
    process.once("close", () => { this.closed = true; });
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => this.receive(chunk));
    process.stderr?.setEncoding("utf8");
    process.stderr?.on("data", (chunk: string) => {
      this.stderr.push(chunk);
      if (this.stderr.length > 50) this.stderr.shift();
    });
    const exited = (code: number | null, signal: NodeJS.Signals | null) => {
      this.fail(new Error(`Chromium が終了しました (${signal ?? code})。${this.diagnostics()}`));
    };
    process.on("message", (value) => {
      const status = value as SupervisedExit;
      if ("error" in status) {
        this.fail(new Error(status.error));
        this.stopProcess("SIGKILL");
      } else {
        exited(status.code, status.signal);
      }
    });
    process.on("exit", (code, signal) => {
      // The supervisor can exit before Node delivers its final IPC message. Use its own status as a fallback.
      if (process.connected) process.once("disconnect", () => exited(code, signal));
      else exited(code, signal);
    });
    process.on("error", (error) => this.fail(error));
    input.on("error", (error) => this.fail(error));
  }

  /**
   * `signal` stops the launch: Chromium is ended without waiting for it to answer (`terminate`), and the
   * launch fails with the signal's reason.
   *
   * For a macOS or Linux export (`signal` provided), the supervisor launches Chromium in its own group.
   * The CLI requests shutdown over IPC. If the CLI exits early, IPC disconnects and the supervisor stops
   * its group, including any browser started by a launcher script without `exec`.
   */
  static async launch(file: string, userDataDir: string, signal?: AbortSignal): Promise<Chromium> {
    signal?.throwIfAborted();
    const timeoutMs = pdfLoadTimeoutMs();
    const supervised = Boolean(signal) && (process.platform === "darwin" || process.platform === "linux");
    const args = chromiumArguments(userDataDir);
    const env = buildCliChildEnv(CHROMIUM_ENV_KEYS, WINDOWS_CHROMIUM_ENV_KEYS, []);
    const child = supervised
      ? spawn(process.execPath, ["-e", CHROMIUM_SUPERVISOR, "--", file, ...args], {
        stdio: ["ignore", "ignore", "pipe", "pipe", "pipe", "ipc"], detached: true, env,
      })
      : spawn(file, args, { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], env });
    const browser = new Chromium(child, child.stdio[3] as Writable, child.stdio[4] as Readable, supervised);
    const stop = () => void browser.terminate();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      await browser.send("Browser.getVersion", {}, undefined, timeoutMs);
    } catch (error) {
      if (signal?.aborted) {
        await browser.terminate();
        throw signal.reason;
      }
      await browser.close();
      if (error instanceof CdpTimeout) {
        throw new AgentCliError("CHROMIUM_LAUNCH_TIMEOUT", error.message);
      }
      throw new AgentCliError("CHROMIUM_LAUNCH_FAILED", `Chromium を起動できませんでした: ${file}。${error instanceof Error ? error.message : String(error)}`);
    } finally {
      signal?.removeEventListener("abort", stop);
    }
    return browser;
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 120_000): Promise<Record<string, unknown>> {
    if (this.exited) return Promise.reject(this.exited);
    const id = ++this.nextId;
    const message: CdpMessage = { id, method, params, ...(sessionId ? { sessionId } : {}) };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CdpTimeout(`Chromium が ${method} に ${Math.round(timeoutMs / 1000)} 秒以内に応答しませんでした。`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
        method,
      });
      this.input.write(JSON.stringify(message) + "\0");
    });
  }

  /**
   * Calls `listener` with the reason once Chromium has ended or been stopped (at once if it already has),
   * for a wait on a notification that would otherwise last until its own timeout.
   */
  onExit(listener: (error: Error) => void): () => void {
    if (this.exited) {
      listener(this.exited);
      return () => undefined;
    }
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  on(method: string, listener: CdpListener): () => void {
    let set = this.listeners.get(method);
    if (!set) this.listeners.set(method, set = new Set());
    set.add(listener);
    return () => set!.delete(listener);
  }

  /** Asks Chromium to close over CDP, and ends it (`settle`) if it has not ended within 5 seconds. */
  close(): Promise<void> {
    return this.ending ??= (async () => {
      if (!this.exited) {
        await this.send("Browser.close", {}, undefined, 5_000).catch(() => undefined);
      }
      await this.settle(5_000);
    })();
  }

  /**
   * Ends Chromium without asking it over CDP, which one that is still starting may not answer: SIGTERM,
   * then SIGKILL if it has not ended within 2 seconds (`settle`). What is waiting for an answer fails at once.
   */
  terminate(): Promise<void> {
    this.fail(new Error("Chromium を止めました。"));
    return this.ending ??= (async () => {
      if (!this.closed) this.stopProcess("SIGTERM");
      await this.settle(2_000);
    })();
  }

  /**
   * Waits `graceMs` for Chromium to end and its pipes to close, then sends SIGKILL. Pipes still open 2 seconds
   * after that, held by a process the signal did not reach, are let go, so the CLI does not wait for it.
   */
  private async settle(graceMs: number): Promise<void> {
    if (await this.ended(graceMs)) return;
    this.stopProcess("SIGKILL");
    if (await this.ended(2_000)) return;
    if (this.supervised && this.process.connected) this.process.disconnect();
    for (const stream of this.process.stdio) stream?.destroy();
    this.process.unref();
  }

  private ended(timeoutMs: number): Promise<boolean> {
    if (this.closed) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        this.process.off("close", done);
        resolve(false);
      }, timeoutMs);
      this.process.once("close", done);
    });
  }

  private stopProcess(signal: "SIGTERM" | "SIGKILL"): void {
    const child = this.process;
    if (!this.supervised) {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
      return;
    }
    // A pipe can outlive the supervisor. Only the supervisor can signal its own group.
    if (!child.connected) return;
    child.send(signal, (error) => {
      if (error && child.connected) child.disconnect();
    });
  }

  private receive(chunk: string): void {
    this.buffer += chunk;
    let end: number;
    while ((end = this.buffer.indexOf("\0")) !== -1) {
      const raw = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      const message = JSON.parse(raw) as CdpMessage;
      if (message.id !== undefined) {
        const pending = this.pending.get(message.id);
        if (!pending) continue;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message}`));
        else pending.resolve(message.result ?? {});
      } else if (message.method) {
        for (const listener of this.listeners.get(message.method) ?? []) listener(message.params ?? {}, message.sessionId);
      }
    }
  }

  private fail(error: Error): void {
    if (this.exited) return;
    this.exited = error;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    for (const listener of this.exitListeners) listener(error);
    this.exitListeners.clear();
  }

  private diagnostics(): string {
    const text = redactAgentSecrets(this.stderr.join("").trim());
    return text ? ` ${text.split("\n").slice(-5).join(" / ")}` : "";
  }
}

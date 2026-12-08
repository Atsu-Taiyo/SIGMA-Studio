import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { buildCliChildEnv } from "../electron/cli-child-env";
import { AgentCliError } from "./agent-client";

declare const __SIGMA_CLI_PLAYWRIGHT_VERSION__: string | undefined;

/**
 * The Playwright release whose browser build the CLI is tested with (the version in the lockfile).
 * Its installer is the official way to get Chromium for Testing's headless shell onto a VM.
 */
const PLAYWRIGHT_VERSION = typeof __SIGMA_CLI_PLAYWRIGHT_VERSION__ === "string" ? __SIGMA_CLI_PLAYWRIGHT_VERSION__ : "1.65.2";
export const CHROMIUM_INSTALL_COMMAND = `npx -y playwright@${PLAYWRIGHT_VERSION} install --with-deps --only-shell chromium`;

/** The variables the search reads; `process.env` by default. */
type Environment = Readonly<Record<string, string | undefined>>;

/** Explicit path to a Chromium or Chrome executable. Checked first. */
export const CHROMIUM_ENV = "SIGMA_CHROMIUM";

const PLAYWRIGHT_EXECUTABLES: Record<string, string[][]> = {
  "linux-x64": [["chrome-headless-shell-linux64", "chrome-headless-shell"], ["chrome-linux64", "chrome"], ["chrome-linux", "chrome"]],
  "linux-arm64": [["chrome-headless-shell-linux-arm64", "chrome-headless-shell"], ["chrome-linux-arm64", "chrome"], ["chrome-linux", "chrome"]],
  "darwin-arm64": [["chrome-headless-shell-mac-arm64", "chrome-headless-shell"], ["chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"]],
  "darwin-x64": [["chrome-headless-shell-mac-x64", "chrome-headless-shell"], ["chrome-mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"]],
};
const PATH_EXECUTABLES = ["chrome-headless-shell", "chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome"];
const MAC_APPLICATIONS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];
// PDF rendering needs the host's font and locale settings. Authentication stays in the CLI process.
const CHROMIUM_ENV_KEYS = [
  "PATH", "Path", "HOME", "USER", "LOGNAME", "TMPDIR", "TMP", "TEMP", "LANG", "LANGUAGE",
  "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_DATA_DIRS", "XDG_RUNTIME_DIR",
  "FONTCONFIG_FILE", "FONTCONFIG_PATH", "FONTCONFIG_SYSROOT",
] as const;
const WINDOWS_CHROMIUM_ENV_KEYS = ["APPDATA", "LOCALAPPDATA", "SystemRoot", "USERPROFILE", "WINDIR"] as const;

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Browsers installed by `playwright install`, newest revision first, the headless shell before full
 * Chromium. Like Playwright, `PLAYWRIGHT_BROWSERS_PATH` replaces the default cache directory.
 */
function playwrightBrowsers(env: Environment): string[] {
  const home = env.HOME || os.homedir();
  const root = env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== "0"
    ? env.PLAYWRIGHT_BROWSERS_PATH
    : process.platform === "darwin"
      ? path.join(home, "Library", "Caches", "ms-playwright")
      : path.join(env.XDG_CACHE_HOME || path.join(home, ".cache"), "ms-playwright");
  const layouts = PLAYWRIGHT_EXECUTABLES[`${process.platform}-${process.arch}`] ?? [];
  const found: Array<{ file: string; shell: boolean; revision: number }> = [];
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
  return found
    .sort((left, right) => Number(right.shell) - Number(left.shell) || right.revision - left.revision)
    .map(({ file }) => file);
}

function pathBrowsers(env: Environment): string[] {
  const directories = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const found = PATH_EXECUTABLES.flatMap((name) => directories.map((directory) => path.join(directory, name)).filter(executable));
  return process.platform === "darwin" ? [...found, ...MAC_APPLICATIONS.filter(executable)] : found;
}

/**
 * Finds an installed Chromium. The CLI never downloads one: a missing browser ends the command
 * with the one official command that installs it.
 */
export function findChromium(env: Environment = process.env): string {
  const explicit = env[CHROMIUM_ENV]?.trim();
  if (explicit) {
    if (executable(explicit)) return explicit;
    throw chromiumMissing(`${CHROMIUM_ENV} に指定した Chromium を実行できません: ${explicit}`);
  }
  const file = [...playwrightBrowsers(env), ...pathBrowsers(env)][0];
  if (!file) throw chromiumMissing("PDF の書き出しに使う Chromium が見つかりません。");
  return file;
}

function chromiumMissing(message: string): AgentCliError {
  return new AgentCliError("CHROMIUM_NOT_FOUND", message);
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

/**
 * A Chrome DevTools Protocol connection over `--remote-debugging-pipe` (fd 3 in, fd 4 out,
 * NUL-delimited JSON). Only what printing a page needs.
 */
export class Chromium {
  private nextId = 0;
  private readonly pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void; method: string }>();
  private readonly listeners = new Map<string, Set<CdpListener>>();
  private buffer = "";
  private exited: Error | null = null;
  private readonly stderr: string[] = [];

  private constructor(private readonly process: ChildProcess, private readonly input: Writable, output: Readable) {
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => this.receive(chunk));
    process.stderr?.setEncoding("utf8");
    process.stderr?.on("data", (chunk: string) => {
      this.stderr.push(chunk);
      if (this.stderr.length > 50) this.stderr.shift();
    });
    process.on("exit", (code, signal) => this.fail(new Error(`Chromium が終了しました (${signal ?? code})。${this.diagnostics()}`)));
    process.on("error", (error) => this.fail(error));
    input.on("error", (error) => this.fail(error));
  }

  static async launch(file: string, userDataDir: string): Promise<Chromium> {
    const child = spawn(file, chromiumArguments(userDataDir), {
      stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
      detached: false,
      env: buildCliChildEnv(CHROMIUM_ENV_KEYS, WINDOWS_CHROMIUM_ENV_KEYS, []),
    });
    const browser = new Chromium(child, child.stdio[3] as Writable, child.stdio[4] as Readable);
    try {
      await browser.send("Browser.getVersion", {}, undefined, 30_000);
    } catch (error) {
      await browser.close();
      throw new AgentCliError("CHROMIUM_LAUNCH_FAILED", `Chromium を起動できませんでした: ${file}。${error instanceof Error ? error.message : String(error)}`);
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
        reject(new Error(`Chromium が ${method} に ${Math.round(timeoutMs / 1000)} 秒以内に応答しませんでした。`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
        method,
      });
      this.input.write(JSON.stringify(message) + "\0");
    });
  }

  on(method: string, listener: CdpListener): () => void {
    let set = this.listeners.get(method);
    if (!set) this.listeners.set(method, set = new Set());
    set.add(listener);
    return () => set!.delete(listener);
  }

  async close(): Promise<void> {
    if (!this.exited) {
      await this.send("Browser.close", {}, undefined, 5_000).catch(() => undefined);
    }
    if (this.process.exitCode === null && this.process.signalCode === null) {
      const exited = new Promise((resolve) => this.process.once("exit", resolve));
      const timer = setTimeout(() => this.process.kill("SIGKILL"), 5_000);
      await exited;
      clearTimeout(timer);
    }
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
  }

  private diagnostics(): string {
    const text = this.stderr.join("").trim();
    return text ? ` ${text.split("\n").slice(-5).join(" / ")}` : "";
  }
}

import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SigmaDocument } from "@/features/document";
import {
  CHROMIUM_INSTALL_COMMAND,
  CHROMIUM_INSTALL_DEPS_COMMAND,
  Chromium,
  chromiumInstallCommand,
  findChromium,
  inspectChromium,
  installChromium,
  pdfLoadTimeoutMs,
  PLAYWRIGHT_VERSION,
} from "./chromium";
import { AgentCliError } from "./agent-client";
import * as locks from "../electron/file-lock-native";
import { inlineStoredImages, navigatePrintPage, preparePngDirectory, shortAnswerReport, writePngPages } from "./pdf-export";
import { describeFailure } from "./server-failure";
import { readEmbeddedArchive, unpackPrintAssets } from "./print-assets";

type PackedFile = { path: string; bytes: Buffer };
const printAssetScripts = () => import(pathToFileURL(path.resolve(__dirname, "../scripts/sigma-print-assets.mjs")).href) as Promise<{
  isPrintAsset: (file: string) => boolean;
  packPrintAssets: (files: PackedFile[]) => Buffer;
  PRINT_ARCHIVE_PREFIX: string;
  PRINT_ARCHIVE_SUFFIX: string;
}>;

let directory: string;

it("counts omitted short answers once, independently of solutions, and only on teacher pages", () => {
  const document: SigmaDocument = {
    version: "2.0", docId: "short_answers", metadata: { title: "小テスト" },
    outputProfiles: { student: {}, teacher: { showSolutions: true }, answerBook: { onlySolutions: true, includeAnswers: true } },
    content: [{
      type: "boxBlock", styleId: "itembox", id: "box",
      blocks: ["answer", "solution", "both"].map(id => ({
        type: "problem", id, tags: [], lead: [], hints: [],
        prompt: [{ type: "paragraph", id: id + "_prompt", children: [{ type: "text", text: "問題" }] }],
        answer: id === "solution" ? undefined : { type: id === "answer" ? "text" : "math", expected: "42" },
        solution: id === "answer" ? [] : [{ type: "paragraph", id: id + "_solution", children: [{ type: "text", text: "解説" }] }],
      })),
    }],
  };
  const omitted = { omittedShortAnswers: { count: 2, problemIds: ["answer", "both"] } };
  expect(shortAnswerReport(document, "teacher")).toEqual(omitted);
  expect(shortAnswerReport(document, "student")).toEqual({});
  expect(shortAnswerReport(document, "answerBook")).toEqual({});
  document.outputProfiles.teacher = { includeAnswers: true, showSolutions: true };
  expect(shortAnswerReport(document, "teacher")).toEqual(omitted);
  document.outputProfiles.teacher = { onlySolutions: true, includeAnswers: true };
  expect(shortAnswerReport(document, "teacher")).toEqual({ omittedShortAnswers: { count: 0, problemIds: [] } });
});

it("allows a slow Chromium startup but keeps navigation bounded", () => {
  vi.stubEnv("SIGMA_PDF_LOAD_TIMEOUT_MS", undefined);
  expect(pdfLoadTimeoutMs()).toBe(180_000);
  expect(describeFailure(new AgentCliError("CHROMIUM_LAUNCH_TIMEOUT", "slow"))).toMatchObject({
    retryable: true, nextAction: expect.stringContaining("SIGMA_PDF_LOAD_TIMEOUT_MS"),
  });
  vi.stubEnv("SIGMA_PDF_LOAD_TIMEOUT_MS", "300000");
  expect(pdfLoadTimeoutMs()).toBe(300_000);
  for (const value of ["", "60001.5", "900001", "Infinity", "-1"]) {
    vi.stubEnv("SIGMA_PDF_LOAD_TIMEOUT_MS", value);
    expect(() => pdfLoadTimeoutMs()).toThrow(AgentCliError);
  }
});

it("waits for a slow first load, ignores other sessions and removes listeners on timeout", async () => {
  vi.stubEnv("SIGMA_PDF_LOAD_TIMEOUT_MS", undefined);
  vi.useFakeTimers();
  try {
    let loaded: Parameters<Chromium["on"]>[1] | undefined;
    const remove = vi.fn();
    const send = vi.fn(async () => ({}));
    const browser: Pick<Chromium, "send" | "on" | "onExit"> = {
      send, on: (_, listener) => { loaded = listener; return remove; }, onExit: () => remove,
    };
    const first = navigatePrintPage(browser, "print", "about:blank");
    expect(send).toHaveBeenCalledWith("Page.navigate", { url: "about:blank" }, "print", 180_000);
    loaded?.({}, "another");
    await vi.advanceTimersByTimeAsync(65_000);
    expect(remove).not.toHaveBeenCalled();
    loaded?.({}, "print");
    await first;
    expect(remove).toHaveBeenCalledTimes(2);
    vi.stubEnv("SIGMA_PDF_LOAD_TIMEOUT_MS", "60000");
    const timeout = expect(navigatePrintPage(browser, "print", "about:blank")).rejects.toMatchObject({
      code: "PDF_LAYOUT_FAILED", nextAction: expect.stringContaining("SIGMA_PDF_LOAD_TIMEOUT_MS"),
    });
    await vi.advanceTimersByTimeAsync(60_000);
    await timeout;
    expect(remove).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

beforeEach(() => {
  directory = mkdtempSync(path.join(os.tmpdir(), "sigma-pdf-export-"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

function fakeExecutable(...parts: string[]): string {
  const file = path.join(directory, ...parts);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "#!/bin/sh\n");
  chmodSync(file, 0o755);
  return file;
}

/** Where `playwright install` puts each browser (playwright-core `registry/index.ts`). */
const PLAYWRIGHT_LAYOUTS: Record<string, { shell: string[]; chromium: string[] }> = {
  "linux-x64": { shell: ["chrome-headless-shell-linux64", "chrome-headless-shell"], chromium: ["chrome-linux64", "chrome"] },
  "linux-arm64": { shell: ["chrome-headless-shell-linux-arm64", "chrome-headless-shell"], chromium: ["chrome-linux-arm64", "chrome"] },
  "darwin-arm64": {
    shell: ["chrome-headless-shell-mac-arm64", "chrome-headless-shell"],
    chromium: ["chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
  },
};
const layout = PLAYWRIGHT_LAYOUTS[`${process.platform}-${process.arch}`];

it.skipIf(!layout)("uses Playwright's newest headless shell before full Chromium and before PATH", () => {
  const browsers = path.join(directory, "ms-playwright");
  const bin = path.join(directory, "bin");
  fakeExecutable("bin", "chromium");
  fakeExecutable("ms-playwright", "chromium-1300", ...layout!.chromium);
  fakeExecutable("ms-playwright", "chromium_headless_shell-1200", ...layout!.shell);
  const newest = fakeExecutable("ms-playwright", "chromium_headless_shell-1255", ...layout!.shell);
  const env = {
    HOME: directory,
    PATH: bin,
    PLAYWRIGHT_BROWSERS_PATH: browsers,
    PUPPETEER_CACHE_DIR: path.join(directory, "empty-puppeteer"),
    SIGMA_CHROMIUM_DISABLE_SYSTEM_SEARCH: "1",
  };
  expect(findChromium(env)).toBe(newest);
  rmSync(path.join(browsers, "chromium_headless_shell-1200"), { recursive: true });
  rmSync(path.join(browsers, "chromium_headless_shell-1255"), { recursive: true });
  expect(findChromium(env)).toBe(path.join(browsers, "chromium-1300", ...layout!.chromium));
  rmSync(browsers, { recursive: true });
  expect(findChromium(env)).toBe(path.join(bin, "chromium"));
  // XDG_CACHE_HOME holds Playwright's cache on Linux when PLAYWRIGHT_BROWSERS_PATH is not set.
  if (process.platform === "linux") {
    const cached = fakeExecutable("cache", "ms-playwright", "chromium_headless_shell-1255", ...layout!.shell);
    expect(findChromium({
      HOME: directory,
      PATH: bin,
      XDG_CACHE_HOME: path.join(directory, "cache"),
      PUPPETEER_CACHE_DIR: path.join(directory, "empty-puppeteer"),
      SIGMA_CHROMIUM_DISABLE_SYSTEM_SEARCH: "1",
    })).toBe(cached);
  }
});

it("uses SIGMA_CHROMIUM as given, and names the install command when it cannot run", () => {
  const chrome = fakeExecutable("custom", "chrome");
  expect(findChromium({ HOME: directory, PATH: "", SIGMA_CHROMIUM: chrome })).toBe(chrome);
  expect(() => findChromium({ HOME: directory, PATH: "", SIGMA_CHROMIUM: path.join(directory, "missing") })).toThrow(
    expect.objectContaining({ code: "CHROMIUM_NOT_FOUND", message: expect.stringContaining("SIGMA_CHROMIUM") }),
  );
  expect(CHROMIUM_INSTALL_COMMAND).toMatch(/^npx -y playwright@\d+\.\d+\.\d+ install --with-deps --only-shell chromium$/u);
});

it("stops with CHROMIUM_NOT_FOUND when no Chromium is installed", () => {
  const empty = path.join(directory, "empty");
  expect(() => findChromium({
    HOME: empty,
    PATH: empty,
    XDG_CACHE_HOME: empty,
    PLAYWRIGHT_BROWSERS_PATH: empty,
    PUPPETEER_CACHE_DIR: empty,
    SIGMA_CHROMIUM_DISABLE_SYSTEM_SEARCH: "1",
  })).toThrow(
    expect.objectContaining({ code: "CHROMIUM_NOT_FOUND" }),
  );
});

it("reports structured Chromium inspection and platform-aware install commands when system search is disabled", () => {
  const empty = path.join(directory, "empty");
  const env = {
    HOME: empty,
    PATH: empty,
    XDG_CACHE_HOME: empty,
    PLAYWRIGHT_BROWSERS_PATH: empty,
    PUPPETEER_CACHE_DIR: empty,
    SIGMA_CHROMIUM_DISABLE_SYSTEM_SEARCH: "1",
  };
  const missing = inspectChromium(env);
  expect(missing).toMatchObject({
    available: false,
    executable: null,
    source: null,
    errorCode: "CHROMIUM_NOT_FOUND",
  });
  expect(() => findChromium(env)).toThrow(expect.objectContaining({ code: "CHROMIUM_NOT_FOUND" }));
  expect(chromiumInstallCommand("darwin")).toMatch(/^npx -y playwright@\d+\.\d+\.\d+ install --only-shell chromium$/u);
  expect(chromiumInstallCommand("linux")).toMatch(/^npx -y playwright@\d+\.\d+\.\d+ install --with-deps --only-shell chromium$/u);
  expect(chromiumInstallCommand("linux", { withDeps: false })).toMatch(/^npx -y playwright@\d+\.\d+\.\d+ install --only-shell chromium$/u);
});

it.skipIf(!layout)("finds Puppeteer cache browsers when Playwright cache is empty", () => {
  const empty = path.join(directory, "empty");
  const puppeteerDir = path.join(directory, "puppeteer");
  const shell = fakeExecutable("puppeteer", "chrome-headless-shell", "v135.0.0", ...layout!.shell);
  const env = {
    HOME: empty,
    PATH: empty,
    PLAYWRIGHT_BROWSERS_PATH: empty,
    PUPPETEER_CACHE_DIR: puppeteerDir,
    SIGMA_CHROMIUM_DISABLE_SYSTEM_SEARCH: "1",
  };
  expect(inspectChromium(env)).toMatchObject({ available: true, executable: shell, source: "puppeteer" });
});

it.skipIf(!layout)("installChromium skips download when present, supports dryRun, installs into clean cache, and reports failures", async () => {
  const browsers = path.join(directory, "clean-playwright");
  const empty = path.join(directory, "empty");
  const env = {
    HOME: empty,
    PATH: empty,
    XDG_CACHE_HOME: empty,
    PLAYWRIGHT_BROWSERS_PATH: browsers,
    PUPPETEER_CACHE_DIR: empty,
    SIGMA_CHROMIUM_DISABLE_SYSTEM_SEARCH: "1",
  };

  const dry = await installChromium({ env, dryRun: true, withoutDeps: true });
  expect(dry).toMatchObject({ installed: false, alreadyInstalled: false, dryRun: true, withDeps: false });
  expect(dry.command).toMatch(/--only-shell chromium$/u);

  let invokedArgs: string[] = [];
  const installed = await installChromium({
    env,
    withoutDeps: true,
    runInstaller: (_cmd, args) => {
      invokedArgs = args;
      fakeExecutable("clean-playwright", "chromium_headless_shell-1255", ...layout!.shell);
      return { status: 0 };
    },
  });
  expect(invokedArgs).toContain("--only-shell");
  expect(invokedArgs).toContain("chromium");
  expect(installed).toMatchObject({
    installed: true,
    alreadyInstalled: false,
    source: "playwright",
    executable: path.join(browsers, "chromium_headless_shell-1255", ...layout!.shell),
  });

  const second = await installChromium({
    env,
    runInstaller: () => { throw new Error("should not run when already installed"); },
  });
  expect(second).toMatchObject({ installed: false, alreadyInstalled: true, source: "playwright" });

  await expect(installChromium({
    env,
    force: true,
    runInstaller: () => ({ status: 1, stderr: "simulated network error" }),
  })).rejects.toMatchObject({
    code: "CHROMIUM_INSTALL_FAILED",
    message: expect.stringContaining("simulated network error"),
  });
});

it("never calls sudo on non-root Linux even when passwordless sudo exists, unless --with-deps is explicitly passed (and keeps --with-deps for root)", async () => {
  const fakeBin = path.join(directory, "fake-bin");
  const sudoLog = path.join(directory, "sudo-called.log");
  const npxLog = path.join(directory, "npx-called.log");
  const browsers = path.join(directory, "linux-playwright");
  const empty = path.join(directory, "empty");
  mkdirSync(fakeBin, { recursive: true });

  // Fake passwordless sudo: always succeeds (exit 0) and records every call.
  const fakeSudo = path.join(fakeBin, "sudo");
  writeFileSync(fakeSudo, `#!/bin/sh\necho "$@" >> ${JSON.stringify(sudoLog)}\nexit 0\n`);
  chmodSync(fakeSudo, 0o755);

  // Fake npx: mimics Playwright — invokes `sudo` only when `--with-deps` is passed, then places a linux-x64 headless shell.
  const fakeNpx = path.join(fakeBin, "npx");
  const targetShell = path.join(browsers, "chromium_headless_shell-1255", "chrome-headless-shell-linux64", "chrome-headless-shell");
  writeFileSync(fakeNpx, [
    "#!/bin/sh",
    'PATH="/usr/bin:/bin:$PATH"',
    `echo "$@" >> ${JSON.stringify(npxLog)}`,
    'for arg in "$@"; do',
    '  if [ "$arg" = "--with-deps" ]; then',
    `    ${JSON.stringify(fakeSudo)} apt-get install -y fake-deps`,
    "  fi",
    "done",
    `mkdir -p ${JSON.stringify(path.dirname(targetShell))}`,
    `printf '#!/bin/sh\\nexit 0\\n' > ${JSON.stringify(targetShell)}`,
    `chmod 755 ${JSON.stringify(targetShell)}`,
    "exit 0",
  ].join("\n") + "\n");
  chmodSync(fakeNpx, 0o755);

  // Keep PATH restricted to fakeBin so host /usr/bin/chromium on Linux runners is not discovered as already installed.
  const env = {
    HOME: empty,
    PATH: fakeBin,
    XDG_CACHE_HOME: empty,
    PLAYWRIGHT_BROWSERS_PATH: browsers,
    PUPPETEER_CACHE_DIR: empty,
    SIGMA_CHROMIUM_DISABLE_SYSTEM_SEARCH: "1",
  };

  // 1) Non-root WITHOUT --with-deps (passwordless sudo present): must NOT call sudo, installs --only-shell, guides install-deps.
  const nonRootDefault = await installChromium({
    env,
    platform: "linux",
    arch: "x64",
    getUid: () => 1000,
  });
  expect(nonRootDefault).toMatchObject({
    installed: true,
    withDeps: false,
    installDepsCommand: CHROMIUM_INSTALL_DEPS_COMMAND,
    executable: targetShell,
    warnings: [expect.stringContaining(CHROMIUM_INSTALL_DEPS_COMMAND)],
  });
  expect(existsSync(sudoLog)).toBe(false);
  expect(readFileSync(npxLog, "utf8")).not.toContain("--with-deps");
  expect(readFileSync(npxLog, "utf8")).toContain("--only-shell chromium");

  // 2) Non-root WITH explicit --with-deps: passes --with-deps and invokes sudo as requested.
  rmSync(browsers, { recursive: true, force: true });
  rmSync(npxLog, { force: true });
  const nonRootExplicit = await installChromium({
    env,
    platform: "linux",
    arch: "x64",
    getUid: () => 1000,
    withDeps: true,
  });
  expect(nonRootExplicit).toMatchObject({
    installed: true,
    withDeps: true,
    executable: targetShell,
  });
  expect(nonRootExplicit.installDepsCommand).toBeUndefined();
  expect(readFileSync(npxLog, "utf8")).toContain("--with-deps");
  expect(existsSync(sudoLog)).toBe(true);
  expect(readFileSync(sudoLog, "utf8")).toContain("apt-get");

  // 3) Root (uid 0) WITHOUT flags: keeps --with-deps by default (e.g. Docker container).
  rmSync(browsers, { recursive: true, force: true });
  rmSync(npxLog, { force: true });
  rmSync(sudoLog, { force: true });
  const rootDefault = await installChromium({
    env,
    platform: "linux",
    arch: "x64",
    getUid: () => 0,
  });
  expect(rootDefault).toMatchObject({ installed: true, withDeps: true });
  expect(readFileSync(npxLog, "utf8")).toContain("--with-deps");

  // 4) Root WITH --without-deps: omits --with-deps.
  rmSync(browsers, { recursive: true, force: true });
  rmSync(npxLog, { force: true });
  rmSync(sudoLog, { force: true });
  const rootWithoutDeps = await installChromium({
    env,
    platform: "linux",
    arch: "x64",
    getUid: () => 0,
    withoutDeps: true,
  });
  expect(rootWithoutDeps).toMatchObject({ installed: true, withDeps: false, installDepsCommand: CHROMIUM_INSTALL_DEPS_COMMAND });
  expect(existsSync(sudoLog)).toBe(false);
  expect(readFileSync(npxLog, "utf8")).not.toContain("--with-deps");

  // 5) Specifying both --with-deps and --without-deps fails with INVALID_INPUT.
  await expect(installChromium({ env, platform: "linux", arch: "x64", withDeps: true, withoutDeps: true })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
});

it("does not treat a directory as an executable Chromium binary", () => {
  const dir = path.join(directory, "not-a-binary");
  mkdirSync(dir, { recursive: true });
  const env = {
    HOME: directory,
    PATH: "",
    PLAYWRIGHT_BROWSERS_PATH: directory,
    PUPPETEER_CACHE_DIR: directory,
    SIGMA_CHROMIUM: dir,
    SIGMA_CHROMIUM_DISABLE_SYSTEM_SEARCH: "1",
  };
  expect(inspectChromium(env)).toMatchObject({ available: false, executable: null, errorCode: "CHROMIUM_NOT_FOUND" });
  expect(() => findChromium(env)).toThrow(expect.objectContaining({ code: "CHROMIUM_NOT_FOUND" }));
});

it("strips tokens and provider secrets from Chromium launch and setup-chromium subprocesses and redacts installer logs", async () => {
  const secretToken = "sga_" + "z".repeat(43);
  const surrogateToken = "muse-secret-surrogate-token-999";

  // 1) Chromium.launch: real child script dumps its env and echoes a token to stderr before exiting.
  const launchEnvDump = path.join(directory, "chromium-launch-env.txt");
  const fakeChrome = path.join(directory, "fake-chrome");
  writeFileSync(fakeChrome, `#!/bin/sh\nenv > ${JSON.stringify(launchEnvDump)}\necho "leaked ${secretToken}" >&2\nexit 1\n`);
  chmodSync(fakeChrome, 0o755);

  vi.stubEnv("SIGMA_AGENT_TOKEN", secretToken);
  vi.stubEnv("OPENAI_API_KEY", "sk-provider-secret");
  vi.stubEnv("UNRELATED_SECRET", "unrelated-secret-value");
  vi.stubEnv("FONTCONFIG_PATH", directory);
  vi.stubEnv("LC_ALL", "ja_JP.UTF-8");

  await expect(Chromium.launch(fakeChrome, directory)).rejects.toMatchObject({
    code: "CHROMIUM_LAUNCH_FAILED",
    message: expect.not.stringContaining(secretToken),
  });
  const launchEnv = readFileSync(launchEnvDump, "utf8");
  expect(launchEnv).toContain(`FONTCONFIG_PATH=${directory}`);
  expect(launchEnv).toContain("LC_ALL=ja_JP.UTF-8");
  expect(launchEnv).not.toContain("SIGMA_AGENT_TOKEN=");
  expect(launchEnv).not.toContain(secretToken);
  expect(launchEnv).not.toContain("OPENAI_API_KEY=");
  expect(launchEnv).not.toContain("UNRELATED_SECRET=");

  // 2) installChromium: real fake npx dumps its env and prints tokens to stderr before failing.
  const fakeBin = path.join(directory, "secret-bin");
  const npxEnvDump = path.join(directory, "npx-env.txt");
  const empty = path.join(directory, "empty-cache");
  mkdirSync(fakeBin, { recursive: true });
  const fakeNpx = path.join(fakeBin, "npx");
  writeFileSync(fakeNpx, `#!/bin/sh\n/usr/bin/env > ${JSON.stringify(npxEnvDump)}\necho "stdout ${secretToken} ${surrogateToken}"\necho "stderr ${secretToken} ${surrogateToken}" >&2\nexit 1\n`);
  chmodSync(fakeNpx, 0o755);

  const stderrChunks: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
    stderrChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  });

  await expect(installChromium({
    env: {
      PATH: fakeBin,
      HOME: empty,
      XDG_CACHE_HOME: empty,
      PLAYWRIGHT_BROWSERS_PATH: empty,
      PUPPETEER_CACHE_DIR: empty,
      SIGMA_CHROMIUM_DISABLE_SYSTEM_SEARCH: "1",
      SIGMA_AGENT_TOKEN: surrogateToken,
      OPENAI_API_KEY: "sk-provider-secret",
      UNRELATED_SECRET: "unrelated-secret-value",
    },
    platform: "linux",
    arch: "x64",
    getUid: () => 1000,
  })).rejects.toMatchObject({
    code: "CHROMIUM_INSTALL_FAILED",
    message: expect.stringContaining("[SIGMA_AGENT_TOKEN]"),
  });

  const npxEnv = readFileSync(npxEnvDump, "utf8");
  expect(npxEnv).toContain(`PLAYWRIGHT_BROWSERS_PATH=${empty}`);
  expect(npxEnv).not.toContain("SIGMA_AGENT_TOKEN=");
  expect(npxEnv).not.toContain(surrogateToken);
  expect(npxEnv).not.toContain("OPENAI_API_KEY=");
  expect(npxEnv).not.toContain("UNRELATED_SECRET=");

  const capturedStderr = stderrChunks.join("");
  expect(capturedStderr).not.toContain(secretToken);
  expect(capturedStderr).not.toContain(surrogateToken);
  expect(capturedStderr).toContain("[SIGMA_AGENT_TOKEN]");
});

it("hides mirror and proxy credentials from the installer's log and error, and gives the installer the Chromium mirror", async () => {
  const mirror = "https://mirror-user:mirror-pass@mirror.example/playwright";
  const chromiumMirror = "https://chromium-user:chromium-pass@chromium-mirror.example/cft";
  const proxy = "http://proxy-user:proxy-p@ss@proxy.example:8080";
  const secrets = ["mirror-user", "mirror-pass", "chromium-user", "chromium-pass", "proxy-user", "proxy-p@ss"];
  const fakeBin = path.join(directory, "mirror-bin");
  const npxEnvDump = path.join(directory, "mirror-npx-env.txt");
  const empty = path.join(directory, "mirror-empty");
  mkdirSync(fakeBin, { recursive: true });
  // What Playwright prints when a mirror refuses the download (playwright-core `downloadBrowserWithProgressBar`
  // and `oopDownloadBrowserMain`): the URL it tried, credentials included.
  const zip = `${chromiumMirror}/builds/cft/148.0.7778.5/linux64/chrome-headless-shell-linux64.zip`;
  writeFileSync(path.join(fakeBin, "npx"), [
    "#!/bin/sh",
    `/usr/bin/env > ${JSON.stringify(npxEnvDump)}`,
    `echo "Downloading Chrome Headless Shell 148.0.7778.5 (playwright chromium-headless-shell v1255) from ${zip}"`,
    `echo "using proxy ${proxy}" >&2`,
    `echo "Error: Download failed: server returned code 404 body 'Not Found'. URL: ${zip}" >&2`,
    "exit 1",
  ].join("\n") + "\n");
  chmodSync(path.join(fakeBin, "npx"), 0o755);
  const stderrChunks: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
    stderrChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  });

  const failure = await installChromium({
    env: {
      PATH: fakeBin, HOME: empty, XDG_CACHE_HOME: empty, PLAYWRIGHT_BROWSERS_PATH: empty, PUPPETEER_CACHE_DIR: empty,
      SIGMA_CHROMIUM_DISABLE_SYSTEM_SEARCH: "1",
      PLAYWRIGHT_DOWNLOAD_HOST: mirror,
      PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST: chromiumMirror,
      HTTPS_PROXY: proxy,
      ALL_PROXY: proxy,
    },
    platform: "linux",
    arch: "x64",
    getUid: () => 1000,
  }).then(() => { throw new Error("the install should fail"); }, (error: unknown) => error as { code: string; message: string });
  expect(failure).toMatchObject({ code: "CHROMIUM_INSTALL_FAILED", message: expect.stringContaining("URL: https://[REDACTED]@chromium-mirror.example/cft/") });
  const log = stderrChunks.join("");
  expect(log).toContain("from https://[REDACTED]@chromium-mirror.example/cft/");
  expect(log).toContain("using proxy http://[REDACTED]@proxy.example:8080");
  for (const secret of secrets) {
    expect(failure.message, secret).not.toContain(secret);
    expect(log, secret).not.toContain(secret);
  }

  // The installer itself gets the mirrors and proxies as given: Playwright reads the Chromium mirror first.
  const npxEnv = readFileSync(npxEnvDump, "utf8");
  expect(npxEnv).toContain(`PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST=${chromiumMirror}`);
  expect(npxEnv).toContain(`PLAYWRIGHT_DOWNLOAD_HOST=${mirror}`);
  expect(npxEnv).toContain(`ALL_PROXY=${proxy}`);
});

/**
 * A Chromium in place that cannot start until `install-deps` has run (a missing OS library), then speaks
 * just enough CDP over `--remote-debugging-pipe` for `verifyChromiumExecutable`.
 */
function chromiumNeedingDeps(): { executable: string; installDeps: () => void; removeDeps: () => void } {
  const marker = path.join(directory, "os-deps-installed");
  const cdp = path.join(directory, "fake-cdp.cjs");
  writeFileSync(cdp, `const net = require("node:net");
const input = new net.Socket({ fd: 3, readable: true, writable: false });
const output = new net.Socket({ fd: 4, readable: false, writable: true });
let buffer = "";
input.setEncoding("utf8");
input.on("data", (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf("\\0")) !== -1) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    const result = message.method === "Browser.getVersion" ? { product: "FakeChromium/1", userAgent: "FakeChromium" } : {};
    output.write(JSON.stringify({ id: message.id, result }) + "\\0");
    if (message.method === "Browser.close") output.end(() => process.exit(0));
  }
});
input.on("end", () => process.exit(0));
`);
  const executable = fakeExecutable("deps-chromium", "chrome-headless-shell");
  writeFileSync(executable, [
    "#!/bin/sh",
    `if [ ! -f ${JSON.stringify(marker)} ]; then`,
    '  echo "chrome-headless-shell: error while loading shared libraries: libnss3.so: cannot open shared object file" >&2',
    "  exit 127",
    "fi",
    `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(cdp)} "$@"`,
  ].join("\n") + "\n");
  return {
    executable,
    installDeps: () => writeFileSync(marker, ""),
    removeDeps: () => rmSync(marker, { force: true }),
  };
}

/** A Chromium that starts and never answers on the CDP pipe; `ignoreTerm` makes it ignore SIGTERM too. */
function silentChromium(name: string, ignoreTerm: boolean): { executable: string; pidFile: string } {
  const pidFile = path.join(directory, `${name}.pid`);
  const executable = fakeExecutable(name, "chrome-headless-shell");
  writeFileSync(executable, ["#!/bin/sh", ...(ignoreTerm ? ["trap '' TERM"] : []), `echo $$ > ${JSON.stringify(pidFile)}`, "exec /bin/sleep 600"].join("\n") + "\n");
  return { executable, pidFile };
}

it("a stop while Chromium starts ends it without waiting for an answer, even one that ignores SIGTERM", async () => {
  for (const ignoreTerm of [false, true]) {
    const chromium = silentChromium(ignoreTerm ? "stubborn-chromium" : "silent-chromium", ignoreTerm);
    const controller = new AbortController();
    const launch = Chromium.launch(chromium.executable, directory, controller.signal);
    launch.catch(() => undefined);
    await vi.waitFor(() => expect(existsSync(chromium.pidFile) && readFileSync(chromium.pidFile, "utf8").trim()).toBeTruthy(), { timeout: 10_000 });
    const pid = Number(readFileSync(chromium.pidFile, "utf8"));
    const reason = new AgentCliError("INTERRUPTED", "止めました");
    const started = performance.now();
    controller.abort(reason);
    await expect(launch).rejects.toBe(reason);
    // SIGTERM ends it at once; one that ignores SIGTERM gets SIGKILL 2 seconds later.
    expect(performance.now() - started).toBeLessThan(ignoreTerm ? 4_000 : 1_000);
    // Chromium can be reaped after its supervisor when SIGKILL reaches the whole group.
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 1_000 });
  }
}, 30_000);

it("a stop while Chromium starts also ends what a launcher script started without exec, even one that ignores SIGTERM", async () => {
  // The script waits for the browser it started; that browser never answers, ignores SIGTERM and never ends by itself.
  const browserPidFile = path.join(directory, "launched-browser.pid");
  const browser = path.join(directory, "launched-browser.cjs");
  writeFileSync(browser, `process.on("SIGTERM", () => undefined);
require("node:fs").writeFileSync(${JSON.stringify(browserPidFile)}, String(process.pid));
setInterval(() => undefined, 60_000);
`);
  const chromium = silentChromium("launcher-chromium", false);
  writeFileSync(chromium.executable, [
    "#!/bin/sh",
    `echo $$ > ${JSON.stringify(chromium.pidFile)}`,
    `${JSON.stringify(process.execPath)} ${JSON.stringify(browser)} "$@"`,
    "exit $?",
  ].join("\n") + "\n");
  const controller = new AbortController();
  const launch = Chromium.launch(chromium.executable, directory, controller.signal);
  launch.catch(() => undefined);
  let pids: number[] = [];
  try {
    await vi.waitFor(() => expect(existsSync(browserPidFile) && readFileSync(browserPidFile, "utf8").trim()).toBeTruthy(), { timeout: 10_000 });
    pids = [Number(readFileSync(chromium.pidFile, "utf8")), Number(readFileSync(browserPidFile, "utf8"))];
    expect(pids[0]).not.toBe(pids[1]);
    const reason = new AgentCliError("INTERRUPTED", "止めました");
    const started = performance.now();
    controller.abort(reason);
    await expect(launch).rejects.toBe(reason);
    // The launcher can end on SIGTERM before the browser. The whole group must still stop.
    expect(performance.now() - started).toBeLessThan(4_000);
    for (const pid of pids) await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 1_000 });
  } finally {
    for (const pid of pids) {
      try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    }
  }
}, 30_000);

it.skipIf(process.platform !== "darwin" && process.platform !== "linux")("does not signal the old group when a pipe stays open after the supervisor exits", async () => {
  const supervisorPidFile = path.join(directory, "supervisor.pid");
  const release = path.join(directory, "release-pipe");
  const cdp = path.join(directory, "chromium-with-retained-pipe.cjs");
  const holder = `const fs = require("node:fs");
const stop = ${JSON.stringify(release)};
setInterval(() => {
  if (fs.existsSync(stop) || !fs.existsSync(${JSON.stringify(directory)})) process.exit(0);
}, 50);
setTimeout(() => process.exit(0), 20_000).unref();
`;
  writeFileSync(cdp, `const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const { Socket } = require("node:net");
writeFileSync(${JSON.stringify(supervisorPidFile)}, String(process.ppid));
// This process escapes the supervisor's group but holds its stderr open.
spawn(process.execPath, ["-e", ${JSON.stringify(holder)}], {
  detached: true, stdio: ["ignore", "ignore", "inherit"],
}).unref();
const input = new Socket({ fd: 3, readable: true, writable: false });
const output = new Socket({ fd: 4, readable: false, writable: true });
let buffer = "";
input.setEncoding("utf8").on("data", (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf("\\0")) !== -1) {
    const { id, method } = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    output.write(JSON.stringify({ id, result: {} }) + "\\0");
    if (method === "Browser.close") output.end(() => process.exit(0));
  }
});
`);
  const executable = fakeExecutable("retained-pipe", "chromium");
  writeFileSync(executable, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cdp)} "$@"\n`);

  // Capture numeric group signals in the CLI process instead of delivering them to any group.
  const kill = process.kill;
  const groupSignals: Array<{ pid: number; signal?: string | number }> = [];
  vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (pid >= 0) return kill(pid, signal);
    groupSignals.push({ pid, signal });
    return true;
  });

  try {
    const browser = await Chromium.launch(executable, directory, new AbortController().signal);
    const supervisorPid = Number(readFileSync(supervisorPidFile, "utf8"));
    let finished = false;
    const started = performance.now();
    const closing = browser.close().then(() => { finished = true; });
    await vi.waitFor(() => expect(() => kill(supervisorPid, 0)).toThrow(), { timeout: 3_000 });
    expect(finished, "stderr is still held open after the supervisor has exited").toBe(false);
    await closing;
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(groupSignals).toEqual([]);
  } finally {
    writeFileSync(release, "");
  }
}, 15_000);

it.skipIf(process.platform !== "darwin" && process.platform !== "linux")("reports a browser spawn error from the supervisor", async () => {
  await expect(Chromium.launch(path.join(directory, "missing-chromium"), directory, new AbortController().signal))
    .rejects.toMatchObject({ code: "CHROMIUM_LAUNCH_FAILED", message: expect.stringContaining("ENOENT") });
});

it("repairs a Chromium in place that cannot start only when --with-deps is given: installs the OS libraries and launches it again", async () => {
  const chromium = chromiumNeedingDeps();
  const empty = path.join(directory, "deps-empty");
  const env = {
    HOME: empty, PATH: empty, XDG_CACHE_HOME: empty, PLAYWRIGHT_BROWSERS_PATH: empty, PUPPETEER_CACHE_DIR: empty,
    SIGMA_CHROMIUM: chromium.executable, SIGMA_CHROMIUM_DISABLE_SYSTEM_SEARCH: "1",
  };
  const linux = { env, platform: "linux" as const, arch: "x64", getUid: () => 1000 };
  const calls: string[][] = [];
  const runInstaller = (_command: string, args: string[]) => {
    calls.push(args);
    if (args.includes("install-deps")) chromium.installDeps();
    return { status: 0 };
  };

  // Without --with-deps, nothing is installed: a plain run keeps the browser as found, --verify stops at the launch.
  expect(await installChromium({ ...linux, runInstaller })).toMatchObject({ installed: false, alreadyInstalled: true, withDeps: false });
  await expect(installChromium({ ...linux, verify: true, runInstaller })).rejects.toMatchObject({ code: "CHROMIUM_LAUNCH_FAILED" });
  // A dry run says what --with-deps would run.
  expect(await installChromium({ ...linux, withDeps: true, dryRun: true, runInstaller })).toMatchObject({
    dryRun: true, alreadyInstalled: true, withDeps: true, command: CHROMIUM_INSTALL_DEPS_COMMAND,
  });
  expect(calls).toEqual([]);

  // With --with-deps (install-sigma.sh --with-deps passes it on with --verify), install-deps runs and the launch is checked again.
  for (const verify of [false, true]) {
    chromium.removeDeps();
    calls.length = 0;
    expect(await installChromium({ ...linux, withDeps: true, verify, runInstaller })).toMatchObject({
      installed: false,
      alreadyInstalled: true,
      executable: chromium.executable,
      withDeps: true,
      depsInstalled: true,
      command: CHROMIUM_INSTALL_DEPS_COMMAND,
      verified: { product: "FakeChromium/1" },
    });
    expect(calls).toEqual([["-y", `playwright@${PLAYWRIGHT_VERSION}`, "install-deps", "chromium"]]);
  }

  // A browser that starts is only checked; nothing is installed.
  calls.length = 0;
  const working = await installChromium({ ...linux, withDeps: true, runInstaller });
  expect(working).toMatchObject({ alreadyInstalled: true, withDeps: false, verified: { product: "FakeChromium/1" } });
  expect(working.depsInstalled).toBeUndefined();
  expect(calls).toEqual([]);

  // install-deps failing, or the browser still not starting after it, ends with the command that was run.
  chromium.removeDeps();
  await expect(installChromium({ ...linux, withDeps: true, runInstaller: () => ({ status: 1, stderr: "sudo: a password is required" }) })).rejects.toMatchObject({
    code: "CHROMIUM_INSTALL_FAILED",
    message: expect.stringMatching(/install-deps chromium[\s\S]*sudo: a password is required/u),
  });
  await expect(installChromium({ ...linux, withDeps: true, runInstaller: () => ({ status: 0 }) })).rejects.toMatchObject({
    code: "CHROMIUM_LAUNCH_FAILED",
    message: expect.stringContaining(CHROMIUM_INSTALL_DEPS_COMMAND),
  });
}, 60_000);

it("keeps page numbers when only changed PNGs are published", async () => {
  const folder = path.join(directory, "changes");
  const files = await writePngPages(folder, 4, async index => index === 2 ? Buffer.from("changed") : undefined);
  expect(files).toEqual([path.join(folder, "page-3.png")]);
  expect(readdirSync(folder)).toEqual(["page-3.png"]);
});

it("publishes only one of two PNG exports to the same new folder at once, and never a mix of their pages", async () => {
  for (let round = 0; round < 12; round += 1) {
    const folder = path.join(directory, `concurrent-${round}`);
    // Both exports finish capturing before either publishes, so they race for the folder itself.
    let captured = 0;
    let release!: () => void;
    const bothCaptured = new Promise<void>((resolve) => { release = resolve; });
    const exportPages = (label: string, count: number) => writePngPages(folder, count, async (index) => {
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 5));
      if (index === count - 1 && ++captured === 2) release();
      if (index === count - 1) await bothCaptured;
      return Buffer.from(`${label}-${index + 1}`);
    });
    const [twoPages, onePage] = await Promise.allSettled([exportPages("two", 2), exportPages("one", 1)]);
    const fulfilled = [twoPages, onePage].filter((outcome) => outcome.status === "fulfilled");
    const rejected = [twoPages, onePage].filter((outcome) => outcome.status === "rejected");
    expect(fulfilled, `round ${round}`).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ code: "INVALID_OUTPUT" });
    const winner = twoPages.status === "fulfilled" ? { label: "two", files: twoPages.value } : { label: "one", files: (onePage as PromiseFulfilledResult<string[]>).value };
    // The folder holds the winner's pages and nothing else: no page of the other, no staging folder.
    expect(readdirSync(folder).sort(), `round ${round}`).toEqual(winner.files.map((file) => path.basename(file)).sort());
    for (const [index, file] of winner.files.entries()) {
      expect(readFileSync(file, "utf8")).toBe(`${winner.label}-${index + 1}`);
    }
  }
});

it("reuses an unlocked PNG publication file left by a stopped writer", async () => {
  writeFileSync(path.join(directory, ".sigma-pending-publish.lock"), "");
  const folder = await preparePngDirectory(directory);
  const files = await writePngPages(folder, 1, async () => Buffer.from("retry"));
  expect(readFileSync(files[0], "utf8")).toBe("retry");
  expect(readdirSync(folder)).toEqual(["page-1.png"]);
});

it("does not publish or remove a replacement when the opened lock has been unlinked", async () => {
  const file = path.join(directory, ".sigma-pending-publish.lock");
  const tryLock = locks.tryLockFileDescriptor;
  vi.spyOn(locks, "tryLockFileDescriptor").mockImplementationOnce(fd => {
    // A previous owner removes its file after we open it. A new writer creates another.
    rmSync(file);
    writeFileSync(file, "");
    return tryLock(fd);
  });
  await expect(writePngPages(directory, 1, async () => Buffer.from("stale"))).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  expect(readdirSync(directory)).toEqual([path.basename(file)]);
});

it("never mixes concurrent comparisons that changed disjoint pages", async () => {
  for (let round = 0; round < 12; round++) {
    const folder = path.join(directory, `compare-${round}`);
    mkdirSync(folder);
    const ready = Promise.withResolvers<void>();
    let waiting = 0;
    const compare = (changed: number) => writePngPages(folder, 2, async index => {
      if (index !== changed) return;
      if (++waiting === 2) ready.resolve();
      await ready.promise;
      return Buffer.from(`material-${changed}`);
    });
    const results = await Promise.allSettled([compare(0), compare(1)]);
    const winner = results.findIndex(result => result.status === "fulfilled");
    expect(winner).toBeGreaterThanOrEqual(0);
    expect(results[1 - winner]).toMatchObject({ status: "rejected", reason: { code: "INVALID_OUTPUT" } });
    const page = `page-${winner + 1}.png`;
    expect(readdirSync(folder)).toEqual([page]);
    expect(readFileSync(path.join(folder, page), "utf8")).toBe(`material-${winner}`);
  }
});

it("refuses to publish PNGs on a volume without locking and suggests another destination", async () => {
  const folder = path.join(directory, "no-lock");
  mkdirSync(folder);
  const lock = vi.spyOn(locks, "tryLockFileDescriptor").mockImplementationOnce(() => {
    throw Object.assign(new Error("unavailable"), { code: "ENOTSUP" });
  });
  try {
    await expect(writePngPages(folder, 1, async () => Buffer.from("png"))).rejects.toMatchObject({
      code: "INVALID_OUTPUT", nextAction: expect.stringContaining("--png-dir"),
    });
    // A writer that never acquired the lock cannot safely unlink it.
    expect(readdirSync(folder)).toEqual([".sigma-pending-publish.lock"]);
    expect(await preparePngDirectory(folder)).toBe(folder);
  } finally { lock.mockRestore(); }
});

it("leaves no page, staging folder or created folder behind when a PNG export fails", async () => {
  const failing = (index: number) => index === 1 ? Promise.reject(new Error("capture failed")) : Promise.resolve(Buffer.from("page"));
  const fresh = path.join(directory, "failed-fresh");
  await expect(writePngPages(fresh, 3, failing)).rejects.toThrow("capture failed");
  expect(existsSync(fresh)).toBe(false);

  const existing = path.join(directory, "failed-existing");
  mkdirSync(existing);
  await expect(writePngPages(existing, 3, failing)).rejects.toThrow("capture failed");
  expect(readdirSync(existing)).toEqual([]);

  // A file that arrives while the pages are captured stops the export before it publishes anything.
  await expect(writePngPages(existing, 2, async (index) => {
    if (index === 1) writeFileSync(path.join(existing, "notes.txt"), "someone else's");
    return Buffer.from("page");
  })).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  expect(readdirSync(existing)).toEqual(["notes.txt"]);
});

it("takes back the pages it published when the PDF cannot be saved after them, so the same export can run again", async () => {
  const pages = (index: number) => Promise.resolve(Buffer.from(`page-${index + 1}`));
  const pdfNotSaved = () => Promise.reject(new AgentCliError("INVALID_OUTPUT", "PDF を書き込めませんでした: /locked/preview.pdf（EACCES）"));

  const fresh = path.join(directory, "pdf-not-saved-fresh");
  await expect(writePngPages(fresh, 2, pages, pdfNotSaved)).rejects.toMatchObject({ code: "INVALID_OUTPUT", message: expect.stringContaining("PDF") });
  expect(existsSync(fresh)).toBe(false);
  // Once the PDF can be saved, the same export succeeds; the PDF is saved only after every page is in place.
  let pagesAtCommit: string[] = [];
  const files = await writePngPages(fresh, 2, pages, async () => { pagesAtCommit = readdirSync(fresh).filter((name) => name.endsWith(".png")).sort(); });
  expect(files).toEqual([path.join(fresh, "page-1.png"), path.join(fresh, "page-2.png")]);
  expect(pagesAtCommit).toEqual(["page-1.png", "page-2.png"]);
  expect(readdirSync(fresh).sort()).toEqual(["page-1.png", "page-2.png"]);

  // A folder that was there before stays, empty.
  const existing = path.join(directory, "pdf-not-saved-existing");
  mkdirSync(existing);
  await expect(writePngPages(existing, 1, pages, pdfNotSaved)).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  expect(readdirSync(existing)).toEqual([]);
  expect(await writePngPages(existing, 1, pages, async () => undefined)).toEqual([path.join(existing, "page-1.png")]);
});

it("preparePngDirectory rejects non-empty directories so stale preview pages cannot mix with new output", async () => {
  const freshDir = path.join(directory, "fresh-pngs");
  expect(await preparePngDirectory(freshDir)).toBe(freshDir);

  const emptyDir = path.join(directory, "empty-pngs");
  mkdirSync(emptyDir, { recursive: true });
  expect(await preparePngDirectory(emptyDir)).toBe(emptyDir);

  // What other exports are still writing here (page images, a PDF before its rename) is not published yet.
  mkdirSync(path.join(emptyDir, ".sigma-pending-AbC123"));
  writeFileSync(path.join(emptyDir, ".sigma-pending-4242-preview.pdf"), "%PDF-");
  expect(await preparePngDirectory(emptyDir)).toBe(emptyDir);

  writeFileSync(path.join(emptyDir, "page-2.png"), "stale");
  const refused = await preparePngDirectory(emptyDir).catch((error: unknown) => error);
  expect(refused).toMatchObject({ code: "INVALID_OUTPUT" });
  // It cannot be retried as it is: what to delete, or to use another folder.
  expect(describeFailure(refused)).toMatchObject({
    retryable: false,
    nextAction: expect.stringMatching(/--png-dir にまだ無いフォルダか空のフォルダ[\s\S]*（page-2\.png）が要らなければ、それを消して/u),
  });
});

it("puts each stored image in the material as a data URL and leaves the ones it cannot read", async () => {
  const known = `sigma-doc-storage://${"a".repeat(64)}`;
  const unknown = `sigma-doc-storage://${"b".repeat(64)}`;
  // An image added after sharing began: the app's shared session names it by a random UUID.
  const added = "sigma-doc-storage://3f2b8c1e-5d4a-4e6b-9c7d-0a1b2c3d4e5f";
  const material = {
    version: "2.0", docId: "doc", metadata: { title: "画像" }, content: [],
    pageLayout: { overlay: { overlaySnapshot: { version: 1, shapes: [], assets: {
      first: { id: "first", type: "image", props: { src: known } },
      again: { id: "again", type: "image", props: { src: known } },
      later: { id: "later", type: "image", props: { src: added } },
      lost: { id: "lost", type: "image", props: { src: unknown } },
      caption: { id: "caption", type: "image", props: { src: `see ${known}` } },
    } } } },
  } as unknown as SigmaDocument;
  const reads: string[] = [];
  const result = await inlineStoredImages(material, async (source) => {
    reads.push(source);
    if (source === known) return "data:image/png;base64,AAAA";
    return source === added ? "data:image/svg+xml;base64,PHN2Zy8+" : undefined;
  });
  const assets = (result as unknown as { pageLayout: { overlay: { overlaySnapshot: { assets: Record<string, { props: { src: string } }> } } } })
    .pageLayout.overlay.overlaySnapshot.assets;
  expect(Object.fromEntries(Object.entries(assets).map(([key, asset]) => [key, asset.props.src]))).toEqual({
    first: "data:image/png;base64,AAAA", again: "data:image/png;base64,AAAA", later: "data:image/svg+xml;base64,PHN2Zy8+",
    lost: unknown, caption: `see ${known}`,
  });
  expect(reads.sort()).toEqual([added, known, unknown]);
  expect(JSON.stringify(material)).not.toContain("data:image");
});

it("packs only what printing needs and reads it back from the end of sigma.cjs", async () => {
  const { isPrintAsset, packPrintAssets, PRINT_ARCHIVE_PREFIX, PRINT_ARCHIVE_SUFFIX } = await printAssetScripts();
  expect(["print.html", "pdf-blank.html", "_next/static/chunks/app.js", "_next/static/css/app.css", "_next/static/media/font.woff2"]
    .filter(isPrintAsset)).toHaveLength(5);
  expect(["index.html", "_next/static/media/font.woff", "_next/static/media/font.ttf", "_next/static/chunks/app.js.map", "fonts/x.woff2"]
    .filter(isPrintAsset)).toEqual([]);

  const files = [
    { path: "print.html", bytes: Buffer.from("<!doctype html><title>印刷</title>") },
    { path: "_next/static/media/m.woff2", bytes: Buffer.from([0, 1, 2, 255]) },
  ];
  const encoded = packPrintAssets(files).toString("base64");
  const archive = { length: encoded.length, sha256: createHash("sha256").update(encoded).digest("hex"), prefix: PRINT_ARCHIVE_PREFIX, suffix: PRINT_ARCHIVE_SUFFIX };
  const bundle = path.join(directory, "sigma.cjs");
  writeFileSync(bundle, `"use strict";\nconsole.log(1);${PRINT_ARCHIVE_PREFIX}${encoded}${PRINT_ARCHIVE_SUFFIX}`);
  const assets = unpackPrintAssets(readEmbeddedArchive(bundle, archive));
  expect([...assets.keys()]).toEqual(["print.html", "_next/static/media/m.woff2"]);
  expect(assets.get("print.html")).toMatchObject({ type: "text/html; charset=utf-8", bytes: files[0].bytes });
  expect(assets.get("_next/static/media/m.woff2")).toMatchObject({ type: "font/woff2", bytes: files[1].bytes });

  writeFileSync(bundle, `"use strict";${PRINT_ARCHIVE_PREFIX}${encoded.slice(0, -4)}AAAA${PRINT_ARCHIVE_SUFFIX}`);
  expect(() => readEmbeddedArchive(bundle, archive)).toThrow(expect.objectContaining({ code: "PDF_ASSETS_MISSING" }));
});

it("install-sigma.sh places verified sigma.cjs atomically on macOS and Linux, checks Chromium, and runs setup-chromium when missing", async () => {
  const scriptPath = path.resolve(__dirname, "install-sigma.sh");
  const certPath = path.join(directory, "cert.pem");
  const keyPath = path.join(directory, "key.pem");
  const openssl = spawnSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", keyPath, "-out", certPath, "-days", "1",
    "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
  ], { encoding: "utf8" });
  if (openssl.status !== 0) return;

  const markerFile = path.join(directory, "setup-called.txt");
  const doctorArgsFile = path.join(directory, "doctor-args.txt");
  const fakeCliScript = [
    "const fs = require('node:fs');",
    "const args = process.argv.slice(2);",
    `if (args[0] === 'doctor') { fs.writeFileSync(${JSON.stringify(doctorArgsFile)}, args.join(' ')); process.exit(process.env.FAKE_HAS_CHROMIUM === '1' ? 0 : 1); }`,
    `if (args[0] === 'setup-chromium') {`,
    `  fs.writeFileSync(${JSON.stringify(markerFile)}, args.join(' '));`,
    "  if (process.env.FAKE_SETUP_FAIL === '1') {",
    "    console.log(JSON.stringify({ ok: false, error: { code: 'CHROMIUM_INSTALL_FAILED', message: '一時的なネットワーク失敗', nextAction: '接続を確認して再実行してください' } }));",
    "    process.exit(1);",
    "  }",
    "  console.log(JSON.stringify({ ok: true, installed: true }));",
    "  process.exit(0);",
    "}",
    "process.exit(0);",
  ].join("\n");
  const payload = Buffer.from(fakeCliScript, "utf8");
  const digest = createHash("sha256").update(payload).digest("hex");
  const otherPayload = Buffer.from("// different cli build\n", "utf8");
  const otherDigest = createHash("sha256").update(otherPayload).digest("hex");

  const httpsServer = createHttpsServer(
    { key: readFileSync(keyPath), cert: readFileSync(certPath) },
    (req, res) => { res.writeHead(200).end(req.url === "/other.cjs" ? otherPayload : payload); },
  );
  httpsServer.listen(0, "127.0.0.1");
  await once(httpsServer, "listening");
  const port = (httpsServer.address() as AddressInfo).port;
  const assetUrl = `https://127.0.0.1:${port}/sigma.cjs`;
  const otherAssetUrl = `https://127.0.0.1:${port}/other.cjs`;

  try {
    const baseEnv = { ...process.env, CURL_CA_BUNDLE: certPath };
    const runInstall = (args: string[], envOverrides: Record<string, string> = {}) =>
      new Promise<{ status: number; stdout: string; stderr: string }>((resolve) => {
        execFile("sh", [scriptPath, ...args], { env: { ...baseEnv, ...envOverrides }, timeout: 30_000 }, (error, stdout, stderr) => {
          resolve({ status: typeof error?.code === "number" ? error.code : error ? 1 : 0, stdout, stderr });
        });
      });

    // 1. Transient Chromium setup failure prints reason + nextAction, and re-running the exact same command resumes without overwriting sigma.cjs.
    const dest1 = path.join(directory, "install-1", "sigma.cjs");
    const failedSetup = await runInstall([assetUrl, digest, dest1], { FAKE_HAS_CHROMIUM: "0", FAKE_SETUP_FAIL: "1" });
    expect(failedSetup.status).toBe(1);
    expect(existsSync(dest1)).toBe(true);
    expect(readFileSync(doctorArgsFile, "utf8")).toContain("--chromium-only");
    expect(readFileSync(doctorArgsFile, "utf8")).toContain("--verify-chromium");
    expect(failedSetup.stderr).toContain("一時的なネットワーク失敗");
    expect(failedSetup.stderr).toContain("接続を確認して再実行してください");
    const inodeBeforeRetry = statSync(dest1).ino;

    rmSync(markerFile, { force: true });
    const retriedSetup = await runInstall([assetUrl, digest, dest1], { FAKE_HAS_CHROMIUM: "0", FAKE_SETUP_FAIL: "0" });
    expect(retriedSetup.status, `${retriedSetup.stdout}\n${retriedSetup.stderr}`).toBe(0);
    expect(statSync(dest1).ino).toBe(inodeBeforeRetry);
    expect(readFileSync(markerFile, "utf8")).toBe("setup-chromium --verify");

    // 1b. Explicit --with-deps forwards --with-deps to `setup-chromium`.
    rmSync(markerFile, { force: true });
    const dest1b = path.join(directory, "install-1b", "sigma.cjs");
    const run1b = await runInstall(["--with-deps", assetUrl, digest, dest1b], { FAKE_HAS_CHROMIUM: "0" });
    expect(run1b.status, `${run1b.stdout}\n${run1b.stderr}`).toBe(0);
    expect(readFileSync(markerFile, "utf8")).toBe("setup-chromium --with-deps --verify");

    // 1c. Passing both --with-deps and --without-deps is rejected with exit 2.
    const destConflict = path.join(directory, "install-conflict", "sigma.cjs");
    const runConflict = await runInstall(["--with-deps", "--without-deps", assetUrl, digest, destConflict]);
    expect(runConflict.status).toBe(2);
    expect(existsSync(destConflict)).toBe(false);

    // 2. A verified new release atomically replaces an older regular sigma.cjs.
    const replaceOld = await runInstall(["--skip-chromium", otherAssetUrl, otherDigest, dest1]);
    expect(replaceOld.status, `${replaceOld.stdout}\n${replaceOld.stderr}`).toBe(0);
    expect(readFileSync(dest1)).toEqual(otherPayload);

    // 2b. A failed checksum leaves the prior version intact.
    const oldPayload = Buffer.from("// old cli build\n", "utf8");
    const protectedDest = path.join(directory, "install-protected", "sigma.cjs");
    mkdirSync(path.dirname(protectedDest), { recursive: true });
    writeFileSync(protectedDest, oldPayload);
    const badReplacement = await runInstall(["--skip-chromium", assetUrl, "0".repeat(64), protectedDest]);
    expect(badReplacement.status).toBe(1);
    expect(readFileSync(protectedDest)).toEqual(oldPayload);

    // 2c. A destination symlink and its target are never replaced or followed.
    const linkTarget = path.join(directory, "install-protected", "target.txt");
    const sidecar = path.join(directory, "install-protected", "notes.txt");
    const symlinkDest = path.join(directory, "install-protected", "sigma-link.cjs");
    writeFileSync(linkTarget, oldPayload);
    writeFileSync(sidecar, "keep this file\n");
    symlinkSync(linkTarget, symlinkDest);
    const refuseSymlink = await runInstall(["--skip-chromium", otherAssetUrl, otherDigest, symlinkDest]);
    expect(refuseSymlink.status).toBe(1);
    expect(lstatSync(symlinkDest).isSymbolicLink()).toBe(true);
    expect(readFileSync(linkTarget)).toEqual(oldPayload);
    expect(readFileSync(sidecar, "utf8")).toBe("keep this file\n");

    // 3. --skip-chromium skips Chromium check/setup.
    rmSync(markerFile, { force: true });
    rmSync(doctorArgsFile, { force: true });
    const dest2 = path.join(directory, "install-2", "sigma.cjs");
    const run2 = await runInstall(["--skip-chromium", assetUrl, digest, dest2], { FAKE_HAS_CHROMIUM: "0" });
    expect(run2.status, `${run2.stdout}\n${run2.stderr}`).toBe(0);
    expect(existsSync(dest2)).toBe(true);
    expect(existsSync(markerFile)).toBe(false);
    expect(existsSync(doctorArgsFile)).toBe(false);

    // 4. Bad checksum fails cleanly and does not create or execute destination.
    const dest3 = path.join(directory, "install-3", "sigma.cjs");
    const badHash = await runInstall(["--skip-chromium", assetUrl, "0".repeat(64), dest3]);
    expect(badHash.status).toBe(1);
    expect(existsSync(dest3)).toBe(false);
  } finally {
    httpsServer.close();
  }
});

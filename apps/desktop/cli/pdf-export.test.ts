import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
} from "./chromium";
import { inlineStoredImages, preparePngDirectory } from "./pdf-export";
import { readEmbeddedArchive, unpackPrintAssets } from "./print-assets";

type PackedFile = { path: string; bytes: Buffer };
const printAssetScripts = () => import(pathToFileURL(path.resolve(__dirname, "../scripts/sigma-print-assets.mjs")).href) as Promise<{
  isPrintAsset: (file: string) => boolean;
  packPrintAssets: (files: PackedFile[]) => Buffer;
  PRINT_ARCHIVE_PREFIX: string;
  PRINT_ARCHIVE_SUFFIX: string;
}>;

let directory: string;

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

it("preparePngDirectory rejects non-empty directories so stale preview pages cannot mix with new output", async () => {
  const freshDir = path.join(directory, "fresh-pngs");
  expect(await preparePngDirectory(freshDir)).toBe(freshDir);

  const emptyDir = path.join(directory, "empty-pngs");
  mkdirSync(emptyDir, { recursive: true });
  expect(await preparePngDirectory(emptyDir)).toBe(emptyDir);

  writeFileSync(path.join(emptyDir, "page-2.png"), "stale");
  await expect(preparePngDirectory(emptyDir)).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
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

    // 2. Existing destination with a DIFFERENT digest is NOT overwritten.
    const overwriteAttempt = await runInstall(["--skip-chromium", otherAssetUrl, otherDigest, dest1]);
    expect(overwriteAttempt.status).toBe(1);
    expect(readFileSync(dest1)).toEqual(payload);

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

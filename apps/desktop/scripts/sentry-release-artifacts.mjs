#!/usr/bin/env node
/**
 * エラーの記録 (Sentry) で、落ちた場所をソースの行に戻すための材料を送る。配布の手順 (release.yml と
 * build-windows-store.yml) からだけ呼ぶ。`SENTRY_AUTH_TOKEN` が無ければ何も送らずに終わる (失敗にしない)。
 *
 *   node scripts/sentry-release-artifacts.mjs sourcemaps
 *     electron:prepare の後、electron-builder の前に呼ぶ。dist-electron と out のソースマップを送り
 *     (sentry-cli が JS に debug ID を書き込む)、送ったかどうかに関わらず .map を消して配布物に入れない。
 *   node scripts/sentry-release-artifacts.mjs debug-files <フォルダ>
 *     electron-builder が組み立てた後 (afterPack) に呼ぶ。Windows の実行ファイル・DLL・PDB の
 *     デバッグ情報を送る。Electron 本体の記号は Sentry の Electron 記号サーバーから引かれる。
 *
 * 必要な環境変数: SENTRY_AUTH_TOKEN (無ければ飛ばす)、SENTRY_ORG、SENTRY_PROJECT。
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SENTRY_CLI_VERSION = "4.9.0";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const version = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
// electron/crash-reporting-options.ts の sentryReleaseName と同じ形。
const release = `sigma-studio@${version}`;

export function sentryUploadConfig(env = process.env) {
  const token = (env.SENTRY_AUTH_TOKEN ?? "").trim();
  if (!token) return null;
  const org = (env.SENTRY_ORG ?? "").trim();
  const project = (env.SENTRY_PROJECT ?? "").trim();
  if (!org || !project) throw new Error("SENTRY_AUTH_TOKEN is set, but SENTRY_ORG and SENTRY_PROJECT are also required.");
  return { org, project };
}

function sentryCli(args) {
  const command = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const result = spawnSync(command, [`--package=@sentry/cli@${SENTRY_CLI_VERSION}`, "dlx", "sentry-cli", ...args], {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) throw new Error(`sentry-cli ${args[0]} ${args[1] ?? ""} failed (${result.status ?? result.signal})`);
}

export function removeSourceMaps(directory) {
  let removed = 0;
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) removed += removeSourceMaps(target);
    else if (entry.name.endsWith(".map")) {
      rmSync(target, { force: true });
      removed += 1;
    }
  }
  return removed;
}

function uploadSourceMaps() {
  const directories = ["dist-electron", "out"].map(name => path.join(root, name)).filter((directory) => {
    try {
      return statSync(directory).isDirectory();
    } catch {
      return false;
    }
  });
  try {
    const config = sentryUploadConfig();
    if (!config) {
      console.log("[sentry] SENTRY_AUTH_TOKEN is not set; skipping the source map upload.");
      return;
    }
    for (const directory of directories) {
      sentryCli(["sourcemaps", "upload", `${config.org}/${config.project}`, directory, "--release", release, "--allow-empty"]);
    }
  } finally {
    // 送れなかったときも、ソースマップは配布物に入れない。
    const removed = directories.reduce((count, directory) => count + removeSourceMaps(directory), 0);
    if (removed) console.log(`[sentry] removed ${removed} source maps from the build output`);
  }
}

export function uploadDebugFiles(directory) {
  const config = sentryUploadConfig();
  if (!config) {
    console.log("[sentry] SENTRY_AUTH_TOKEN is not set; skipping the debug file upload.");
    return;
  }
  sentryCli(["debug-files", "upload", `${config.org}/${config.project}`, directory, "--type", "pe", "--type", "pdb", "--type", "breakpad"]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, directory] = process.argv.slice(2);
  if (command === "sourcemaps") uploadSourceMaps();
  else if (command === "debug-files" && directory) uploadDebugFiles(path.resolve(directory));
  else {
    console.error("usage: sentry-release-artifacts.mjs sourcemaps | debug-files <directory>");
    process.exit(2);
  }
}

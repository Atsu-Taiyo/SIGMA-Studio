import path from "node:path";

import { createCurrentLocaleTranslator } from "@/lib/i18n";

import { spawnCliProcess } from "./cli-spawn";

const te = createCurrentLocaleTranslator("error");

/**
 * AI CLI (Claude Code / Codex / Antigravity) をアプリの中から最新にする。
 *
 * 3 つとも自前の `update` サブコマンドを持ち、インストール方法 (ネイティブ版・npm・Homebrew・
 * スタンドアロン版) に合わせた更新はその中で済む。だからアプリは「各 CLI の `update` を、ターミナルで
 * 打ったときと同じ条件で走らせる」だけにして、パッケージマネージャを自分で選ばない。
 *
 * 引数はここで固定する (`update` と `--version` だけ)。レンダラから受け取るのは「更新して」という
 * 合図だけで、コマンドも引数も受け取らない (`cli-spawn.ts` の XSS→任意コマンド実行の防ぎと同じ考え)。
 */

/** 更新に使う bin と環境。bin は各クライアントが見つけて検証済みのもの。 */
export interface CliUpdateTarget {
  bin: string;
  env: NodeJS.ProcessEnv;
}

export interface CliUpdateResult {
  ok: boolean;
  /** 更新の前後のバージョン。読めなければ null。 */
  previousVersion: string | null;
  currentVersion: string | null;
  /** 前後とも読めて、違っていた。 */
  updated: boolean;
  /** CLI の出力の末尾。失敗したときに理由を見せるため。 */
  output: string;
  error: string | null;
}

export interface CliUpdater {
  /** 更新に使う bin と環境。CLI が見つからなければ null。 */
  getUpdateTarget(): Promise<CliUpdateTarget | null>;
  /** AI が実行中なら true。実行中の CLI を入れ替えないよう、そのあいだは更新を始めない。 */
  isBusy(): boolean;
  /**
   * 更新の前後に呼ぶ。前では新しい起動を止め、常駐プロセスがあれば止める (Windows では動いている
   * exe を上書きできない)。後ではキャッシュを捨て、次の起動から新しい版を使わせる。
   */
  beginUpdate(): void;
  endUpdate(): void;
}

export const CLI_VERSION_TIMEOUT_MS = 15_000;
/** npm 経由の更新はネットワークしだいで数分かかる。応答待ちで止まったときだけ打ち切る長さにする。 */
export const CLI_UPDATE_TIMEOUT_MS = 10 * 60_000;
const OUTPUT_TAIL_LENGTH = 4000;

/**
 * `--version` の出力からバージョンを取り出す。
 * - Claude Code: `2.1.337 (Claude Code)`
 * - Codex: `codex-cli 0.174.0`
 * - Antigravity: `1.5.25`
 */
export function parseCliVersion(output: string): string | null {
  const match = stripAnsi(output).match(/\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/u);
  return match?.[1] ?? null;
}

/**
 * bin のあるフォルダを PATH の先頭へ足す。npm で入れた Codex は `#!/usr/bin/env node` で動き、
 * `update` は同じフォルダの `npm` を呼ぶ。Finder から開いたアプリの PATH には mise や nvm の
 * フォルダが無いので、足さないと更新だけが失敗する。
 */
export function withBinDirOnPath(
  env: NodeJS.ProcessEnv,
  bin: string,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  if (!pathApi.isAbsolute(bin)) {
    return env;
  }
  const pathKey = platform === "win32" ? "Path" : "PATH";
  const current = (platform === "win32" ? env.Path ?? env.PATH : env.PATH) ?? "";
  const entries = current.split(pathApi.delimiter).filter(Boolean);
  const binDir = pathApi.dirname(bin);
  const next: NodeJS.ProcessEnv = {
    ...env,
    [pathKey]: [binDir, ...entries.filter((entry) => entry !== binDir)].join(pathApi.delimiter),
  };
  if (platform === "win32") {
    delete next.PATH;
  }
  return next;
}

interface CliCommandOutcome {
  code: number | null;
  output: string;
  timedOut: boolean;
  launchError: Error | null;
}

function runCliCommand(target: CliUpdateTarget, args: readonly string[], timeoutMs: number): Promise<CliCommandOutcome> {
  return new Promise<CliCommandOutcome>((resolve) => {
    let child: ReturnType<typeof spawnCliProcess>;
    try {
      child = spawnCliProcess(target.bin, args, {
        env: withBinDirOnPath(target.env, target.bin),
        stdio: "pipe",
        windowsHide: true,
      });
    } catch (error) {
      // Windows の `.cmd` で表せない引数などは spawn する前に throw される。
      resolve({ code: null, output: "", timedOut: false, launchError: error instanceof Error ? error : new Error(String(error)) });
      return;
    }
    let output = "";
    let settled = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      finish(null, null);
    }, timeoutMs);
    const finish = (code: number | null, launchError: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, output, timedOut, launchError });
    };
    // 対話の確認を出す CLI があっても、入力を閉じておけば待ち続けずに終わる。
    child.stdin.on("error", () => {});
    child.stdin.end();
    const append = (data: Buffer) => {
      output = `${output}${data.toString()}`.slice(-64_000);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.on("error", (error) => finish(null, error));
    child.on("close", (code) => finish(code, null));
  });
}

export async function readCliVersion(target: CliUpdateTarget, timeoutMs = CLI_VERSION_TIMEOUT_MS): Promise<string | null> {
  const outcome = await runCliCommand(target, ["--version"], timeoutMs);
  if (outcome.code !== 0) {
    return null;
  }
  return parseCliVersion(outcome.output);
}

export async function runCliUpdate(
  target: CliUpdateTarget,
  options: { timeoutMs?: number; versionTimeoutMs?: number } = {},
): Promise<CliUpdateResult> {
  const versionTimeoutMs = options.versionTimeoutMs ?? CLI_VERSION_TIMEOUT_MS;
  const previousVersion = await readCliVersion(target, versionTimeoutMs);
  const outcome = await runCliCommand(target, ["update"], options.timeoutMs ?? CLI_UPDATE_TIMEOUT_MS);
  const currentVersion = await readCliVersion(target, versionTimeoutMs);
  const output = tailOutput(outcome.output);
  const error = outcome.launchError
    ? te("electron.cli.updateLaunchFailed", { detail: outcome.launchError.message })
    : outcome.timedOut
      ? te("electron.cli.updateTimedOut")
      : outcome.code !== 0
        ? te("electron.cli.updateFailed", { code: String(outcome.code ?? "-") })
        : null;
  return {
    ok: error === null,
    previousVersion,
    currentVersion,
    updated: previousVersion !== null && currentVersion !== null && previousVersion !== currentVersion,
    output,
    error,
  };
}

export function cliUpdateFailure(error: string): CliUpdateResult {
  return { ok: false, previousVersion: null, currentVersion: null, updated: false, output: "", error };
}

function tailOutput(output: string): string {
  const text = stripAnsi(output).replace(/\r\n?/gu, "\n").trim();
  return text.length > OUTPUT_TAIL_LENGTH ? text.slice(-OUTPUT_TAIL_LENGTH) : text;
}

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/gu, "").replace(/\u001b\][^\u0007]*\u0007/gu, "");
}

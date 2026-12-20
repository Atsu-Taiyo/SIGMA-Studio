import { rmSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

import type { App, CrashReporter, WebContents } from "electron";
import JSZip from "jszip";

import type { DesktopDiagnosticsState } from "@/lib/diagnostics/diagnostics-bridge";
import { createReportScrubContext, type ReportScrubContext } from "@/lib/diagnostics/report-scrub";

import { keepCrashDump, moveCrashDumps } from "./crash-dump-files";
import {
  crashReportingTags,
  decideCrashReporting,
  resolveSentryDsn,
  type CrashReportingDecision,
} from "./crash-reporting-options";
import type { SentryHandle, StartSentryInput } from "./crash-reporting-sentry";
import { isCrashReportingEnabled, readDesktopSettingsSync, writeDesktopSettings } from "./desktop-settings";
import { diagnosticsLogDirectory, setChildProcessExitSink, startDiagnosticsLog, writeDiagnosticsLog } from "./diagnostics-log";

/**
 * 落ちたときとエラーの記録。手元のログ (diagnostics-log.ts) と、送るエラーの記録 (Sentry) を
 * main の最初に始める。Sentry の DSN はビルド時に `SIGMA_SENTRY_DSN` から埋め込む
 * (scripts/build-electron.mjs)。無ければ何も送らない。
 */

declare const __SIGMA_SENTRY_DSN__: string | undefined;
const BUILT_SENTRY_DSN = typeof __SIGMA_SENTRY_DSN__ === "string" ? __SIGMA_SENTRY_DSN__ : "";

/**
 * 送らない起動で minidump を残すフォルダ (userData の下)。Sentry は始まるときに既定の `Crashpad` にある
 * minidump をすべて送って消すので、送らない約束で残した分が後の起動で送られないよう、別の場所にする。
 */
export const LOCAL_CRASH_DUMPS_DIR_NAME = "CrashpadLocal";

/** Sentry が minidump を読むフォルダ (Electron の既定) と、終わらなかった起動の記録 (userData の下)。 */
const SENTRY_CRASH_DUMPS_DIR_NAME = "Crashpad";
const SENTRY_SESSION_FILE = path.join("sentry", "session.json");

export type CrashReportingState = DesktopDiagnosticsState;

let decision: CrashReportingDecision = { active: false, reason: "no-dsn" };
let enabled = true;
let noticeShown = false;
let handle: SentryHandle | null = null;
let settingsDirectory = "";
let userDataDirectory = "";
/** この起動の途中で設定をオフにした時刻。 */
let disabledAt = 0;
let scrubContext: ReportScrubContext = { homeDirs: [], userNames: [] };
let initDurationMs = 0;
let sentryLoadMs = 0;

function osUserName(): string | null {
  try {
    return os.userInfo().username;
  } catch {
    return process.env.USER ?? process.env.USERNAME ?? null;
  }
}

/**
 * main の最初 (userData を決めて単一起動を確かめた直後、ready より前) に呼ぶ。Sentry は ready の前に
 * 始めないと、画面からの受け口 (sentry-ipc://) とネイティブのクラッシュの記録 (crashReporter) を張れない。
 */
export function startCrashReporting(input: {
  app: App;
  crashReporter: Pick<CrashReporter, "start">;
  userDataPath: string;
  settingsDir: string;
  distribution: "direct" | "store";
}): void {
  const started = performance.now();
  settingsDirectory = input.settingsDir;
  userDataDirectory = input.userDataPath;
  scrubContext = createReportScrubContext({ homeDir: os.homedir(), userName: osUserName() });
  startDiagnosticsLog({ directory: path.join(input.userDataPath, "logs"), scrubContext });

  const settings = readDesktopSettingsSync(input.settingsDir);
  enabled = isCrashReportingEnabled(settings);
  noticeShown = settings.crashReportsNoticeShown === true;
  if (!enabled) withholdCrashesWhileDisabled();
  const dsn = resolveSentryDsn({ built: BUILT_SENTRY_DSN, isPackaged: input.app.isPackaged, env: process.env });
  decision = decideCrashReporting({ dsn, isPackaged: input.app.isPackaged, env: process.env, enabledSetting: enabled });
  const version = input.app.getVersion();
  if (decision.active) {
    try {
      // 送る設定のときだけ Sentry を読む。main.cjs と同じ dist-electron/ にある別の束で、build-electron.mjs が
      // この指定を束ねずに残す (SENTRY_BUNDLE)。
      const loadStarted = performance.now();
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- 送らない起動では読まないため、実行時に読む。
      const sentry = require("./crash-reporting-sentry.cjs") as { startSentry(input: StartSentryInput): SentryHandle };
      sentryLoadMs = performance.now() - loadStarted;
      handle = sentry.startSentry({
        dsn,
        version,
        tags: crashReportingTags({ version, platform: process.platform, arch: process.arch, channel: input.distribution }),
        scrubContext,
        isEnabled: () => enabled,
        keepDump: (fileName, data) => keepCrashDump(path.join(input.userDataPath, LOCAL_CRASH_DUMPS_DIR_NAME), fileName, data),
      });
      setChildProcessExitSink((name, exit) => {
        handle?.captureMessage(`${name} exited unexpectedly`, "error", {
          "child.process": name,
          "child.exit": String(exit.signal ?? exit.code ?? "unknown"),
        });
      });
    } catch (error) {
      decision = { active: false, reason: "no-dsn" };
      // Sentry が crashReporter を始めた後の失敗かもしれないので、ここで手元用には始め直さない。
      console.error("[desktop] crash reporting could not start", error);
    }
  } else {
    // crashReporter は1つの起動で1度だけ始められる。送る起動では Sentry が始める。
    try {
      input.app.setPath("crashDumps", path.join(input.userDataPath, LOCAL_CRASH_DUMPS_DIR_NAME));
      input.crashReporter.start({ uploadToServer: false, compress: true });
    } catch (error) {
      console.error("[desktop] local crash dumps could not start", error);
    }
  }
  initDurationMs = performance.now() - started;
  writeDiagnosticsLog(
    "info",
    `[desktop] Sigma Studio ${version} (${process.platform} ${os.release()} ${process.arch}, Electron ${process.versions.electron})`
      + ` crash reporting: ${decision.active ? "on" : decision.reason} (${initDurationMs.toFixed(1)} ms`
      + `${decision.active ? `, of which loading Sentry ${sentryLoadMs.toFixed(1)} ms` : ""})`,
  );
}

/**
 * 画面 (信頼済みの窓) の警告とエラーをログに残す。アプリ内ブラウザなど外のページは残さない。
 * 窓の中身が消えた理由は、どの窓 (PDF の出力窓などを含む) でも残す。
 */
export function logRendererConsole(contents: WebContents, isTrusted: (url: string) => boolean): void {
  contents.on("render-process-gone", (_event, details) => {
    let scheme = "unknown";
    try {
      scheme = new URL(contents.getURL()).protocol.replace(/:$/u, "");
    } catch {
      // 読み込み前に消えた窓
    }
    // console.error は端末と手元のログの両方に出る。
    console.error(`[desktop] renderer gone: reason=${details.reason} exitCode=${details.exitCode} page=${scheme}`);
  });
  contents.on("console-message", (event) => {
    const { level, message, sourceId, lineNumber } = event;
    if (level !== "warning" && level !== "error") return;
    if (!isTrusted(contents.getURL())) return;
    const source = sourceId ? ` (${path.basename(sourceId.split(/[?#]/u)[0] ?? "")}:${lineNumber})` : "";
    writeDiagnosticsLog(level === "error" ? "error" : "warn", `[renderer] ${message}${source}`);
  });
}

export function crashReportingInitDurationMs(): number {
  return initDurationMs;
}

export function crashReportingState(): CrashReportingState {
  return {
    active: decision.active,
    inactiveReason: decision.active ? null : decision.reason,
    enabled,
    noticePending: decision.active && enabled && !noticeShown,
  };
}

/**
 * 設定がオフの間に落ちた記録を、後でオンに戻しても送らないようにする。前の起動が途中でオフになって落ちると、
 * Sentry が読むフォルダに minidump が、sentry/ に終わらなかった起動の記録が残り、次に Sentry が始まるときに送られる。
 * minidump は手元用のフォルダへ移し、起動の記録は消す。
 */
function withholdCrashesWhileDisabled(): void {
  moveCrashDumps(path.join(userDataDirectory, SENTRY_CRASH_DUMPS_DIR_NAME), path.join(userDataDirectory, LOCAL_CRASH_DUMPS_DIR_NAME), disabledAt);
  // Sentry が動いている起動では、この起動の記録に使っている。
  if (handle) return;
  try {
    rmSync(path.join(userDataDirectory, SENTRY_SESSION_FILE), { force: true });
  } catch (error) {
    console.error("[desktop] the previous session record could not be removed", error);
  }
}

/** 設定を切り替える。切ったらこの起動のうちから何も送らない。入れたときは、この起動で動いていなければ次の起動から送る。 */
export async function setCrashReportingEnabled(next: boolean): Promise<CrashReportingState> {
  if (enabled && !next) disabledAt = handle ? Date.now() : 0;
  if (!enabled && next) withholdCrashesWhileDisabled();
  enabled = next;
  await writeDesktopSettings(settingsDirectory, { crashReportsEnabled: next });
  writeDiagnosticsLog("info", `[desktop] crash reporting setting: ${next ? "on" : "off"}`);
  return crashReportingState();
}

export async function acknowledgeCrashReportingNotice(): Promise<CrashReportingState> {
  noticeShown = true;
  await writeDesktopSettings(settingsDirectory, { crashReportsNoticeShown: true });
  return crashReportingState();
}

/** 終わる前に、送り残しを少しだけ待つ。 */
export async function flushCrashReports(timeoutMs = 1500): Promise<void> {
  await handle?.flush(timeoutMs).catch(() => false);
}

export interface DiagnosticsAboutInput {
  version: string;
  locale: string;
}

/** 書き出す zip に入れる版の情報。利用者を特定できる値 (ユーザー名・PC名・パス) は入れない。 */
export function diagnosticsAbout(input: DiagnosticsAboutInput): Record<string, unknown> {
  return {
    app: "Sigma Studio",
    version: input.version,
    platform: process.platform,
    osRelease: os.release(),
    arch: process.arch,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    locale: input.locale,
    crashReporting: crashReportingState(),
    exportedAt: new Date().toISOString(),
  };
}

/** ログと版の情報を zip にして書く。 */
export async function writeDiagnosticsArchive(destination: string, about: Record<string, unknown>): Promise<void> {
  const zip = new JSZip();
  zip.file("about.json", `${JSON.stringify(about, null, 2)}\n`);
  const directory = diagnosticsLogDirectory();
  if (directory) {
    const names = await readdir(directory).catch(() => [] as string[]);
    for (const name of names.filter((item) => item.endsWith(".log")).sort()) {
      const content = await readFile(path.join(directory, name)).catch(() => null);
      if (content) zip.file(`logs/${name}`, content);
    }
  }
  const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  await writeFile(destination, bytes);
}

export function diagnosticsArchiveFileName(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `SigmaStudio-logs-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.zip`;
}

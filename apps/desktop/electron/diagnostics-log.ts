import { existsSync, readdirSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";
import { format } from "node:util";

import log from "electron-log/node";

import { scrubReportText, type ReportScrubContext } from "@/lib/diagnostics/report-scrub";

/**
 * 手元に残すログ (userData/logs)。送らない。利用者が「ヘルプ > Export Logs…」か設定の「ログを出力する」で zip にして渡す。
 *
 * 残すもの: main の console.warn / console.error、画面 (renderer) の警告とエラー、
 * 窓や子プロセスが消えた理由 (render-process-gone / child-process-gone)、Codex と PDF の子プロセスの終わり方。
 * 書く前に、パスのユーザー名・メール・トークン・引用された中身を消す (`report-scrub.ts`)。
 *
 * 日ごとのファイル (sigma-studio-YYYY-MM-DD.log)。1つが LOG_FILE_MAX_BYTES を超えたら
 * `.old.log` へ送り (electron-log の既定)、LOG_RETENTION_DAYS より古い日と、合計が
 * LOG_TOTAL_MAX_BYTES を超えた分を古い順に消す。
 */

export const LOG_FILE_MAX_BYTES = 1024 * 1024;
export const LOG_RETENTION_DAYS = 7;
export const LOG_TOTAL_MAX_BYTES = 16 * 1024 * 1024;
const LOG_FILE_PATTERN = /^sigma-studio-(\d{4}-\d{2}-\d{2})(?:\.old)?\.log$/u;
const MAX_LINE_LENGTH = 4000;

type LogLevel = "info" | "warn" | "error";

let logsDirectory: string | null = null;
let scrubContext: ReportScrubContext = { homeDirs: [], userNames: [] };

function localDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function diagnosticsLogFileName(date: Date): string {
  return `sigma-studio-${localDate(date)}.log`;
}

/** 古い日のログと、上限を超えた分を消す。消したファイルの名前を返す。 */
export function pruneDiagnosticsLogs(directory: string, now: Date, options: { retentionDays?: number; totalMaxBytes?: number } = {}): string[] {
  const retentionDays = options.retentionDays ?? LOG_RETENTION_DAYS;
  const totalMaxBytes = options.totalMaxBytes ?? LOG_TOTAL_MAX_BYTES;
  if (!existsSync(directory)) return [];
  const oldest = new Date(now);
  oldest.setDate(oldest.getDate() - (retentionDays - 1));
  const oldestDay = localDate(oldest);
  const files = readdirSync(directory).flatMap((name) => {
    const match = LOG_FILE_PATTERN.exec(name);
    if (!match) return [];
    try {
      return [{ name, day: match[1]!, size: statSync(path.join(directory, name)).size }];
    } catch {
      return [];
    }
  });
  const removed: string[] = [];
  const remove = (name: string) => {
    try {
      unlinkSync(path.join(directory, name));
      removed.push(name);
    } catch {
      // 使用中などで消せないものは次の起動で消す。
    }
  };
  const kept = [];
  for (const file of files) {
    if (file.day < oldestDay) remove(file.name);
    else kept.push(file);
  }
  // 新しい順に数え、上限を超えた古い分を消す。今日のファイルは残す。
  kept.sort((a, b) => (a.day === b.day ? (a.name.includes(".old") ? 1 : -1) : b.day.localeCompare(a.day)));
  let total = 0;
  const today = localDate(now);
  for (const file of kept) {
    total += file.size;
    if (total > totalMaxBytes && file.day !== today) remove(file.name);
  }
  return removed;
}

function formatArgs(args: unknown[]): string {
  const text = format(...args.map((arg) => (arg instanceof Error ? arg.stack ?? `${arg.name}: ${arg.message}` : arg)));
  return scrubReportText(text, scrubContext, MAX_LINE_LENGTH);
}

export function writeDiagnosticsLog(level: LogLevel, ...args: unknown[]): void {
  if (!logsDirectory) return;
  try {
    log[level](formatArgs(args));
  } catch {
    // ログが書けなくてもアプリは止めない。
  }
}

/**
 * ログを始める。main の最初 (Sentry より前) に呼ぶ。console.warn / console.error は
 * これまでどおり端末にも出し、同じ内容をファイルにも書く。
 */
export function startDiagnosticsLog(input: { directory: string; scrubContext: ReportScrubContext; now?: Date }): void {
  if (logsDirectory) return;
  logsDirectory = input.directory;
  scrubContext = input.scrubContext;
  log.transports.console.level = false;
  log.transports.file.level = "info";
  log.transports.file.maxSize = LOG_FILE_MAX_BYTES;
  // 日が変わったら次の行から新しいファイルへ書く (electron-log は1行ごとにこのパスを引く)。
  log.transports.file.resolvePathFn = () => path.join(input.directory, diagnosticsLogFileName(new Date()));
  pruneDiagnosticsLogs(input.directory, input.now ?? new Date());
  for (const level of ["warn", "error"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
      writeDiagnosticsLog(level, ...args);
    };
  }
}

export function diagnosticsLogDirectory(): string | null {
  return logsDirectory;
}

export type DiagnosticsChildProcess = "codex-app-server" | "pdf-reader";

export interface ChildProcessExit {
  code: number | null;
  signal: NodeJS.Signals | string | null;
  /** 結果を返す前・止める前に終わった (落ちた) か。 */
  unexpected: boolean;
}

type ChildProcessExitSink = (name: DiagnosticsChildProcess, exit: ChildProcessExit) => void;
let childProcessExitSink: ChildProcessExitSink | null = null;

/** エラーの記録 (Sentry) が動いているときに、子プロセスの落ち方を送る先。 */
export function setChildProcessExitSink(sink: ChildProcessExitSink | null): void {
  childProcessExitSink = sink;
}

/** Codex と PDF の子プロセスの終わり方を残す。落ちたときは警告にし、エラーの記録にも送る。 */
export function reportChildProcessExit(name: DiagnosticsChildProcess, exit: ChildProcessExit): void {
  const detail = `code=${exit.code ?? "null"} signal=${exit.signal ?? "null"}`;
  writeDiagnosticsLog(exit.unexpected ? "warn" : "info", `[desktop] ${name} exited${exit.unexpected ? " unexpectedly" : ""} (${detail})`);
  if (exit.unexpected) {
    try {
      childProcessExitSink?.(name, exit);
    } catch {
      // 送れなくても止めない。
    }
  }
}

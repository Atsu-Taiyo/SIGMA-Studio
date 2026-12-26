import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it, vi } from "vitest";

import { createReportScrubContext } from "@/lib/diagnostics/report-scrub";

import {
  diagnosticsLogFileName,
  pruneDiagnosticsLogs,
  reportChildProcessExit,
  setChildProcessExitSink,
  startDiagnosticsLog,
  writeDiagnosticsLog,
} from "./diagnostics-log";

const roots: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sigma-diagnostics-log-"));
  roots.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

describe("pruneDiagnosticsLogs", () => {
  it("removes days past the retention and the oldest files past the size cap, keeping today", () => {
    const dir = tempDir();
    const write = (name: string, bytes: number) => writeFileSync(path.join(dir, name), "x".repeat(bytes));
    write("sigma-studio-2026-12-01.log", 10);
    write("sigma-studio-2026-12-12.log", 10);
    write("sigma-studio-2026-12-17.log", 600);
    write("sigma-studio-2026-12-18.old.log", 600);
    write("sigma-studio-2026-12-18.log", 300);
    write("sigma-studio-2026-12-19.log", 900);
    write("unrelated.txt", 10);
    const removed = pruneDiagnosticsLogs(dir, new Date(2026, 11, 19, 12), { retentionDays: 7, totalMaxBytes: 1500 });
    expect(removed.sort()).toEqual(["sigma-studio-2026-12-01.log", "sigma-studio-2026-12-12.log", "sigma-studio-2026-12-17.log", "sigma-studio-2026-12-18.old.log"]);
    expect(readdirSync(dir).sort()).toEqual(["sigma-studio-2026-12-18.log", "sigma-studio-2026-12-19.log", "unrelated.txt"]);
  });
});

describe("startDiagnosticsLog", () => {
  it("writes main warnings and errors to a daily file with user names, emails and tokens removed", () => {
    const dir = tempDir();
    const original = { warn: console.warn, error: console.error };
    const shown = vi.fn();
    console.warn = shown;
    console.error = shown;
    try {
      startDiagnosticsLog({ directory: dir, scrubContext: createReportScrubContext({ homeDir: "/Users/hanako", userName: "hanako" }) });
      console.warn("[desktop] renderer process gone", { reason: "crashed", exitCode: 3221225477 });
      console.error(new Error("open /Users/hanako/Documents/x.sigma failed for hanako@example.com"));
      console.log("not kept");
      writeDiagnosticsLog("info", "token sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA");
      const sink = vi.fn();
      setChildProcessExitSink(sink);
      reportChildProcessExit("pdf-reader", { code: null, signal: "SIGSEGV", unexpected: true });
      reportChildProcessExit("codex-app-server", { code: 0, signal: null, unexpected: false });
      setChildProcessExitSink(null);
      expect(sink).toHaveBeenCalledTimes(1);
      expect(sink).toHaveBeenCalledWith("pdf-reader", { code: null, signal: "SIGSEGV", unexpected: true });
    } finally {
      console.warn = original.warn;
      console.error = original.error;
    }
    // 端末にも今までどおり出す。
    expect(shown).toHaveBeenCalledTimes(2);
    const log = readFileSync(path.join(dir, diagnosticsLogFileName(new Date())), "utf8");
    expect(log).toContain("[warn]");
    expect(log).toContain("renderer process gone { reason: 'crashed', exitCode: 3221225477 }");
    expect(log).toContain("open /Users/~/Documents/x.sigma failed for [email]");
    expect(log).toContain("token [token]");
    expect(log).toContain("pdf-reader exited unexpectedly (code=null signal=SIGSEGV)");
    expect(log).toContain("codex-app-server exited (code=0 signal=null)");
    expect(log).not.toContain("hanako");
    expect(log).not.toContain("not kept");
  });
});

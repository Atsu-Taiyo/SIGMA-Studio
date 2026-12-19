import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { appendProcessGoneLog } from "./process-gone-log";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe("appendProcessGoneLog", () => {
  it("appends one JSON line per crash with the reason and exit code", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "process-gone-"));
    dirs.push(dir);
    const logs = path.join(dir, "logs");
    appendProcessGoneLog(logs, "child", { type: "GPU", reason: "crashed", exitCode: -1073741819 }, new Date("2026-12-19T00:00:00Z"));
    appendProcessGoneLog(logs, "renderer", { reason: "oom", exitCode: 3 }, new Date("2026-12-19T00:00:01Z"));
    const lines = readFileSync(path.join(logs, "process-gone.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(lines).toEqual([
      { at: "2026-12-19T00:00:00.000Z", kind: "child", type: "GPU", reason: "crashed", exitCode: -1073741819 },
      { at: "2026-12-19T00:00:01.000Z", kind: "renderer", reason: "oom", exitCode: 3 },
    ]);
  });

  it("rotates a log that grew too large and never throws", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "process-gone-"));
    dirs.push(dir);
    writeFileSync(path.join(dir, "process-gone.jsonl"), "x".repeat(300 * 1024));
    appendProcessGoneLog(dir, "child", { type: "Utility", reason: "killed" });
    expect(existsSync(path.join(dir, "process-gone.jsonl.old"))).toBe(true);
    expect(readFileSync(path.join(dir, "process-gone.jsonl"), "utf8")).toContain("Utility");
    expect(() => appendProcessGoneLog(path.join(dir, "process-gone.jsonl", "nope"), "child", {})).not.toThrow();
  });
});

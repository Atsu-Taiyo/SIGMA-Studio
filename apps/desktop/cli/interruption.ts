import os from "node:os";
import { AgentCliError } from "./agent-client";

export type InterruptSignal = "SIGHUP" | "SIGINT" | "SIGTERM";

const SIGNALS: readonly InterruptSignal[] = ["SIGHUP", "SIGINT", "SIGTERM"];

/** The status a shell reports for a process a signal stopped. */
export function signalExitCode(signal: InterruptSignal): number {
  return 128 + os.constants.signals[signal];
}

const runs = new Set<AbortController>();
let received: InterruptSignal | undefined;
let stoppedBy: InterruptSignal | undefined;
let receivedHangup = false;
let endProcessAfterRuns = false;

function interrupted(signal: InterruptSignal): AgentCliError {
  return new AgentCliError("INTERRUPTED", `${signal} を受けたため、書き出しを中断しました。この実行で書き出したものは片付けてあります。`);
}

function onSignal(signal: InterruptSignal): void {
  // A second signal does not wait for the cleanup.
  if (received) process.exit(signalExitCode(signal));
  received = signal;
  if (signal === "SIGHUP") receivedHangup = true;
  for (const run of runs) run.abort(interrupted(signal));
}

/**
 * Runs an export that writes files so that SIGHUP, SIGINT and SIGTERM let it clean up: the signal aborts
 * `signal`, the export stops at its next check (a write in progress finishes first) and takes back
 * what it wrote, and the run fails with INTERRUPTED. The CLI then ends with the signal's status
 * (`interruptedExitCode`). An export that has already put its output in place succeeds. Outside these
 * runs the signals keep their default behaviour.
 */
export async function interruptible<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const run = new AbortController();
  if (!runs.size) for (const signal of SIGNALS) process.on(signal, onSignal);
  runs.add(run);
  if (received) run.abort(interrupted(received));
  try {
    return await task(run.signal);
  } catch (error) {
    if (!run.signal.aborted) throw error;
    stoppedBy = received;
    throw run.signal.reason;
  } finally {
    runs.delete(run);
    if (!runs.size) {
      for (const signal of SIGNALS) process.off(signal, onSignal);
      const signal = received;
      received = undefined;
      // Nothing else ends the MCP server: the signal does, now with its default behaviour.
      if (signal && endProcessAfterRuns) process.kill(process.pid, signal);
    }
  }
}

/** For a long-running process (the MCP server): a signal that stopped an export then ends the process. */
export function endProcessAfterInterruptedRuns(): void {
  endProcessAfterRuns = true;
}

/** The exit status for a CLI run whose export a signal stopped. */
export function interruptedExitCode(): number | undefined {
  return stoppedBy ? signalExitCode(stoppedBy) : undefined;
}

/** The CLI may have lost its terminal even if the export had already published its output. */
export function terminalHungUp(): boolean {
  return receivedHangup;
}

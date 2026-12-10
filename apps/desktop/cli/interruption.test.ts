import { afterEach, expect, it, vi } from "vitest";

/** The interruption module afresh (what a signal did, and the MCP server's setting, are its own state). */
async function load() {
  vi.resetModules();
  const [interruption, failure, client] = await Promise.all([import("./interruption"), import("./server-failure"), import("./agent-client")]);
  return { ...interruption, describeFailure: failure.describeFailure, AgentCliError: client.AgentCliError };
}

/** The handler `interruptible` added for `signal`, called as the process would (other listeners are left alone). */
function deliver(signal: "SIGHUP" | "SIGINT" | "SIGTERM", before: Set<NodeJS.SignalsListener>): void {
  const added = process.listeners(signal).filter((listener) => !before.has(listener));
  expect(added).toHaveLength(1);
  added[0]!(signal);
}

const listeners = () => ({
  SIGHUP: new Set(process.listeners("SIGHUP")),
  SIGINT: new Set(process.listeners("SIGINT")),
  SIGTERM: new Set(process.listeners("SIGTERM")),
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("names the statuses a shell gives a process SIGHUP, SIGINT and SIGTERM stopped", async () => {
  const { signalExitCode } = await load();
  expect(signalExitCode("SIGHUP")).toBe(129);
  expect(signalExitCode("SIGINT")).toBe(130);
  expect(signalExitCode("SIGTERM")).toBe(143);
});

it("a failure with no signal keeps its own error, and the handlers are gone afterwards", async () => {
  const { AgentCliError, interruptible, interruptedExitCode } = await load();
  const before = listeners();
  const own = new AgentCliError("INVALID_OUTPUT", "書き込めません");
  await expect(interruptible(async () => { throw own; })).rejects.toBe(own);
  expect(process.listeners("SIGHUP")).toEqual([...before.SIGHUP]);
  expect(process.listeners("SIGTERM")).toEqual([...before.SIGTERM]);
  expect(process.listeners("SIGINT")).toEqual([...before.SIGINT]);
  expect(interruptedExitCode()).toBeUndefined();
});

it.each(["SIGINT", "SIGHUP"] as const)("a run already past its output succeeds when it receives %s", async (signal) => {
  const { interruptible, interruptedExitCode, terminalHungUp } = await load();
  const before = listeners();
  await expect(interruptible(async () => {
    deliver(signal, before[signal]);
    return "written";
  })).resolves.toBe("written");
  expect(interruptedExitCode()).toBeUndefined();
  expect(terminalHungUp()).toBe(signal === "SIGHUP");
});

it("SIGTERM lets the run finish the write in progress and clean up, then fails it as INTERRUPTED with status 143", async () => {
  const { AgentCliError, describeFailure, interruptible, interruptedExitCode } = await load();
  const before = listeners();
  const steps: string[] = [];
  const error = await interruptible(async (signal) => {
    try {
      const write = new Promise<void>((resolve) => setTimeout(resolve, 20)).then(() => { steps.push("written"); });
      deliver("SIGTERM", before.SIGTERM);
      expect(signal.aborted).toBe(true);
      await write;
      signal.throwIfAborted();
      steps.push("published");
    } finally {
      steps.push("cleaned up");
    }
  }).catch((caught: unknown) => caught);
  expect(steps).toEqual(["written", "cleaned up"]);
  expect(error).toBeInstanceOf(AgentCliError);
  expect(describeFailure(error)).toMatchObject({ code: "INTERRUPTED", retryable: true, message: expect.stringContaining("SIGTERM") });
  expect(interruptedExitCode()).toBe(143);
  // Afterwards the signals do what they did before.
  expect(process.listeners("SIGTERM")).toEqual([...before.SIGTERM]);
  expect(process.listeners("SIGINT")).toEqual([...before.SIGINT]);
});

it("the MCP server, which nothing else ends, is ended by the signal once the stopped export has cleaned up", async () => {
  const { endProcessAfterInterruptedRuns, interruptible } = await load();
  const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
  endProcessAfterInterruptedRuns();
  const before = listeners();
  let cleanedUp = false;
  await expect(interruptible(async (signal) => {
    try {
      deliver("SIGTERM", before.SIGTERM);
      signal.throwIfAborted();
    } finally {
      expect(kill).not.toHaveBeenCalled();
      cleanedUp = true;
    }
  })).rejects.toMatchObject({ code: "INTERRUPTED" });
  expect(cleanedUp).toBe(true);
  expect(kill).toHaveBeenCalledWith(process.pid, "SIGTERM");
  expect(process.listeners("SIGTERM")).toEqual([...before.SIGTERM]);
});

it("a second signal does not wait for the cleanup", async () => {
  const { interruptible } = await load();
  const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
  const before = listeners();
  await expect(interruptible(async (signal) => {
    deliver("SIGINT", before.SIGINT);
    deliver("SIGINT", before.SIGINT);
    signal.throwIfAborted();
  })).rejects.toMatchObject({ code: "INTERRUPTED" });
  expect(exit).toHaveBeenCalledWith(130);
});

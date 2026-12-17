import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { LISTED_TIME_RESOLUTION_MS, SYNC_PROTOCOL_ACTIONS, type DeviceProtocolAction } from "./sync-protocol";

/**
 * The protocol model (`formal/shared-sync`) and the code name the same moves. A move added to one and not the other,
 * or one the app stops reporting, would leave the proofs about a protocol the app does not run.
 */
const root = path.resolve(__dirname, "../../../../../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const model = read("formal/shared-sync/SharedSync/Model.lean");
const trace = read("formal/shared-sync/SharedSync/Trace.lean");
const sessions = read("apps/desktop/electron/collaboration/sessions.ts");
const traceTest = read("apps/desktop/electron/collaboration/sync-trace.test.ts");
const catalog = read("apps/desktop/electron/collaboration/catalog.ts");
const DEVICE_ACTIONS: readonly DeviceProtocolAction[] = ["edit", "ack", "refuse", "release", "connect", "disconnect", "push", "sync", "restart"];

it("names the model's moves in the model's order", () => {
  const names = /def actionNames : List String :=\s*\[([^\]]*)\]/.exec(model)?.[1];
  expect(names).toBeDefined();
  expect([...names!.matchAll(/"([a-z]+)"/g)].map((match) => match[1])).toEqual([...SYNC_PROTOCOL_ACTIONS]);
  const inductive = /inductive Action where([\s\S]*?)deriving/.exec(model)?.[1];
  expect([...inductive!.matchAll(/^\s*\| ([a-z]+)/gm)].map((match) => match[1])).toEqual([...SYNC_PROTOCOL_ACTIONS]);
  const named = /def Action\.name : Action → String([\s\S]*?)\n\n/.exec(model)?.[1];
  expect([...named!.matchAll(/\| \.([a-z]+)[^=]*=> "([a-z]+)"/g)].map((match) => [match[1], match[2]]))
    .toEqual(SYNC_PROTOCOL_ACTIONS.map((action) => [action, action]));
});

it("has the trace checker read every move but the passing of time, which it makes itself", () => {
  const handled = new Set([...trace.matchAll(/\| "([a-z]+)" =>/g)].map((match) => match[1]));
  for (const action of SYNC_PROTOCOL_ACTIONS.filter((action) => action !== "tick")) expect(handled).toContain(action);
  expect(handled).toContain("listed");
});

it("reports every move of a device from the sessions, and no other", () => {
  const reported = new Set([
    ...[...sessions.matchAll(/this\.traced\("([a-z]+)"/g)].map((match) => match[1]),
    ...[...sessions.matchAll(/this\.contentChanged\(fileId, "([a-z]+)"/g)].map((match) => match[1]),
  ]);
  expect([...reported].sort()).toEqual([...DEVICE_ACTIONS].sort());
  for (const action of reported) expect(SYNC_PROTOCOL_ACTIONS).toContain(action);
  // The server's moves come from the loopback server of the trace test, which stands for the sharing server.
  for (const action of ["accept", "poll"]) expect(traceTest).toContain(`action: "${action}"`);
});

it("saves the content time at the minute the model proves the list never goes back by", () => {
  expect(/def listedResolution : Nat := (\d+)/.exec(model)?.[1]).toBe(String(LISTED_TIME_RESOLUTION_MS));
  // The catalog decides when to save with the shared constant, not a number of its own.
  const recorded = /private async contentChanged\([\s\S]*?\n  \}/.exec(catalog)?.[0];
  expect(recorded).toContain("LISTED_TIME_RESOLUTION_MS");
  expect(recorded).not.toMatch(/\b60_?000\b/);
});

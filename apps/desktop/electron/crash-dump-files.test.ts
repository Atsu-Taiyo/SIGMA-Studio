import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { keepCrashDump, moveCrashDumps } from "./crash-dump-files";

let root: string;
let sentry: string;
let local: string;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "sigma-dumps-"));
  sentry = path.join(root, "Crashpad");
  local = path.join(root, "CrashpadLocal");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function writeDump(directory: string, name: string, modified = Date.now()): string {
  mkdirSync(path.join(sentry, directory), { recursive: true });
  const file = path.join(sentry, directory, name);
  writeFileSync(file, name);
  utimesSync(file, modified / 1000, modified / 1000);
  return file;
}
const kept = () => readdirSync(local, { recursive: true }).map(String).filter(name => name.endsWith(".dmp")).map(name => path.basename(name)).sort();

describe("moveCrashDumps", () => {
  it("moves finished dumps from every folder Sentry reads", () => {
    const files = [writeDump("completed", "a.dmp"), writeDump("pending", "b.dmp"), writeDump("reports", "c.dmp")];
    moveCrashDumps(sentry, local);
    expect(files.some(file => existsSync(file))).toBe(false);
    expect(kept()).toEqual(["a.dmp", "b.dmp", "c.dmp"]);
  });

  it("leaves dumps written before the given time for Sentry", () => {
    const before = writeDump("completed", "on.dmp", 1_000_000);
    writeDump("completed", "off.dmp", 3_000_000);
    moveCrashDumps(sentry, local, 2_000_000);
    expect(existsSync(before)).toBe(true);
    expect(kept()).toEqual(["off.dmp"]);
  });

  it("does nothing when there is no crash folder", () => {
    moveCrashDumps(sentry, local);
    expect(existsSync(local)).toBe(false);
  });
});

it("keeps the bytes of a dump and only the newest 20", () => {
  for (let index = 0; index < 25; index += 1) keepCrashDump(local, `${index}.dmp`, Buffer.from([1, 2, index]));
  expect(kept()).toHaveLength(20);
  const name = readdirSync(local, { recursive: true }).map(String).find(file => file.endsWith(".dmp"))!;
  expect(readFileSync(path.join(local, name)).subarray(0, 2)).toEqual(Buffer.from([1, 2]));
});

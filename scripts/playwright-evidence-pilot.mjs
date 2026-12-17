#!/usr/bin/env node
// An opt-in, local observation lane. This does not change the Required CI dependency graph.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { audit } from "./playwright-evidence.mjs";

const [output, flag] = process.argv.slice(2);
assert(output && (!flag || flag === "--list"), "playwright-evidence-pilot.mjs NEW_DIR [--list]");
const cwd = resolve(import.meta.dirname, "../apps/desktop");
const cli = createRequire(join(cwd, "package.json")).resolve("@playwright/test/cli");
const plan = {
  run: randomUUID(), sha: execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim(),
  os: process.platform, arch: process.arch, total: 1,
  requiredFiles: ["undo-menu.spec.ts", "selection-format-retention.spec.ts", "shared-peer-return.spec.ts"],
};
const out = resolve(output);
mkdirSync(out); // Refuse an earlier run, including an empty directory.
const save = (name, value) => writeFileSync(join(out, name), JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
save("plan.json", plan);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("SIGMA_")));
const collect = (name, ...extra) => {
  const path = join(out, name);
  const child = spawnSync(process.execPath, [cli, "test", "--config", "playwright.electron.config.ts",
    "--reporter=list,../../scripts/playwright-evidence-reporter.mjs", "--output", join(out, "playwright"),
    ...plan.requiredFiles.map((file) => "tests/electron/" + file), ...extra], {
    stdio: "inherit", cwd, env: { ...env, SIGMA_PW_REPORT: path, SIGMA_PW_RUN: plan.run },
  });
  if (child.status !== 0 || !existsSync(path)) process.exitCode = 1;
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
};
const list = collect("list.json", "--list");
if (flag === "--list") {
  const files = new Set(list?.tests.map((t) => t.file));
  if (!plan.requiredFiles.every((file) => files.has(file))) process.exitCode = 1;
  console.log("Discovery only; no test execution.");
} else {
  const ready = ["dist-electron/main.cjs", "out/index.html"].every((file) => existsSync(join(cwd, file)));
  if (!ready) console.error("Run pnpm --filter @sigma-studio/desktop run electron:prepare first.");
  const reports = !ready || process.exitCode ? [] : [collect("shard-1.json")];
  const result = audit(plan, list, reports);
  save("audit.json", result);
  console.log(JSON.stringify(result, null, 2));
  if (result.status === "INCOMPLETE") process.exitCode = 1;
}

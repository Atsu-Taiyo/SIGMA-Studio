#!/usr/bin/env node
// One command for both detectors: control → screens → boxes → report.
// Usage (from the repo root): pnpm run layout:audit -- [--run <name>] [--only screens|boxes] [--cases N] [--seed N]
//   [--shrink-ms N] [--no-pdf] [--groups a,b] [--known <ids.json>]
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildReport } from "./report.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const DESKTOP = path.join(ROOT, "apps/desktop");
const args = process.argv.slice(2);
const option = (name, fallback) => { const index = args.indexOf(`--${name}`); return index >= 0 ? args[index + 1] : fallback; };
const run = option("run", "default");
if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(run) || run.includes("..")) throw new Error(`bad run name: ${run}`);
const only = option("only");
if (!existsSync(path.join(DESKTOP, "dist-electron/main.cjs")) || !existsSync(path.join(DESKTOP, "out/index.html"))) {
  console.error("Build first: pnpm --filter @sigma-studio/desktop run electron:prepare");
  process.exit(2);
}
const env = {
  ...process.env,
  SIGMA_LAYOUT_AUDIT_RUN: run,
  ...(option("cases") ? { SIGMA_LAYOUT_AUDIT_CASES: option("cases") } : {}),
  ...(option("seed") ? { SIGMA_LAYOUT_AUDIT_SEED: option("seed") } : {}),
  ...(option("shrink-ms") ? { SIGMA_LAYOUT_AUDIT_SHRINK_MS: option("shrink-ms") } : {}),
  ...(args.includes("--no-pdf") ? { SIGMA_LAYOUT_AUDIT_PDF: "0" } : {}),
  ...(option("groups") ? { SIGMA_LAYOUT_AUDIT_GROUPS: option("groups") } : {}),
};
const playwright = (spec) => spawnSync("pnpm", ["exec", "playwright", "test", "--config", "playwright.layout-audit.config.ts", spec], { cwd: DESKTOP, env, stdio: "inherit" }).status;
// The detector's own control must pass before its findings mean anything.
if (playwright("control") !== 0) process.exit(1);
if (only !== "boxes") playwright("screens");
if (only !== "screens") playwright("boxes");
const dir = path.join(ROOT, "tmp/layout-audit", run);
const report = buildReport(dir, option("known"));
console.log(`report: ${path.join(dir, "report.html")}\n${JSON.stringify(report.summary)}`);

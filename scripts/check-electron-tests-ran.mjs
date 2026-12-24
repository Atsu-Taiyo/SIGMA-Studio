#!/usr/bin/env node
// The last real-app job of a full run (`electron-tests-ran` in checks.yml). A test that skips itself looks green in its own
// job, so this reads the reports of all of them and fails unless each test really ran in at least one.
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NOT_RUN_IN_CI } from "../apps/desktop/tests/electron/groups.ts";
import { testsInReport } from "./ci-summarize-playwright.mjs";

/** The spec files no report knows, and the tests every report skipped, except those `notRun` gives a reason for. */
export function findTestsThatNeverRan({ files, reports, notRun = NOT_RUN_IN_CI }) {
  const tests = new Map();
  for (const { file, name, results, annotations } of reports.flatMap((report) => [...testsInReport(report)])) {
    const known = tests.get(name) ?? { file, name, ran: false, why: "" };
    known.ran ||= results.some(({ status }) => status !== "skipped");
    known.why ||= annotations.find(({ type }) => type === "skip" || type === "fixme")?.description ?? "";
    tests.set(name, known);
  }
  const seen = new Set([...tests.values()].map(({ file }) => file));
  const isListed = (file, name) => notRun.some((entry) => entry.file === file && name.includes(entry.title ?? ""));
  return [
    ...files.filter((file) => !seen.has(file) && !isListed(file, "")).map((file) => ({ name: file, why: "どの組の記録にも無い" })),
    ...[...tests.values()].filter(({ file, name, ran }) => !ran && !isListed(file, name)).map(({ name, why }) => ({ name, why })),
  ];
}

function main() {
  const specs = fileURLToPath(new URL("../apps/desktop/tests/electron", import.meta.url));
  const [directory] = process.argv.slice(2);
  const list = (from, ending) => readdirSync(from, { recursive: true }).filter((name) => name.endsWith(ending));
  const files = list(specs, ".spec.ts").map((file) => file.split(path.sep).join("/"));
  const reports = list(directory, ".json").map((name) => JSON.parse(readFileSync(path.join(directory, name), "utf8")));
  const missing = findTestsThatNeverRan({ files, reports });
  const summary = missing.length === 0
    ? `### 実アプリの試験 ${files.length} ファイルは、理由を書いて外したもの以外、すべて1回は動きました`
    : [
      `### 一度も動いていない実アプリの試験が ${missing.length} 件あります`,
      "",
      ...missing.map(({ name, why }) => `- ${name}${why ? ` (${why})` : ""}`),
      "",
      "どの組で流すかは `apps/desktop/tests/electron/groups.ts` に書きます。CI で流さないなら、同じファイルの `NOT_RUN_IN_CI` に理由を書いてください。",
    ].join("\n");
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  if (missing.length > 0) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

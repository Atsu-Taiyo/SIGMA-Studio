#!/usr/bin/env node
// The last real-app job of a full run (`electron-tests-ran` in checks.yml). A test that skips itself looks green in its own
// job, and one that no job picked is in no report at all. So this takes the list of all real-app tests (`--list` without a
// group), reads the reports of all jobs, and fails unless each listed test really ran in at least one.
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NOT_RUN_IN_CI } from "../apps/desktop/tests/electron/groups.ts";
import { testsInReport } from "./ci-summarize-playwright.mjs";

/**
 * The tests of `list` that no report has, or that every report skipped, except those `notRun` gives a reason for. The list
 * could itself leave out a file, so every spec file (`files`) has to have a test in it.
 */
export function findTestsThatNeverRan({ files, list, reports, notRun = NOT_RUN_IN_CI }) {
  const reported = new Map();
  for (const { name, results, annotations } of reports.flatMap((report) => [...testsInReport(report)])) {
    const known = reported.get(name) ?? { ran: false, why: "" };
    known.ran ||= results.some(({ status }) => status !== "skipped");
    known.why ||= annotations.find(({ type }) => type === "skip" || type === "fixme")?.description ?? "";
    reported.set(name, known);
  }
  const tests = [...testsInReport(list)];
  const listedFiles = new Set(tests.map(({ file }) => file));
  const hasReason = ({ file, name }) => notRun.some((entry) => entry.file === file && name.includes(entry.title ?? ""));
  return [
    ...files.filter((file) => !listedFiles.has(file)).map((file) => ({ name: file, why: "試験の一覧に、このファイルの試験が無い" })),
    ...tests.filter((test) => !reported.get(test.name)?.ran && !hasReason(test))
      .map(({ name }) => ({ name, why: reported.get(name)?.why ?? "どの組の記録にも無い" })),
  ];
}

function main() {
  const [listPath, directory] = process.argv.slice(2);
  const read = (file) => JSON.parse(readFileSync(file, "utf8"));
  const find = (from, ending) => readdirSync(from, { recursive: true }).filter((name) => name.endsWith(ending));
  const specs = fileURLToPath(new URL("../apps/desktop/tests/electron", import.meta.url));
  const files = find(specs, ".spec.ts").map((file) => file.split(path.sep).join("/"));
  const list = read(listPath);
  const missing = findTestsThatNeverRan({ files, list, reports: find(directory, ".json").map((name) => read(path.join(directory, name))) });
  const summary = missing.length === 0
    ? `### 実アプリの試験 ${[...testsInReport(list)].length} 件は、理由を書いて外したもの以外、すべて1回は動きました`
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

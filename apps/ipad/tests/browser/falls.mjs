import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Names the tests which fell at the first try in a run of the CI (`ipad.yml`), from the reports of its parts:
 * `node falls.mjs <folder>`. One which passed at the second try leaves the run green, but is named each time. When this
 * many fell, it is not only a few unsteady tests any more, and the run is red in any case.
 */
const MANY = 4;
const [folder] = process.argv.slice(2);
const [waiting, mended] = readFileSync(new URL("unsteady.md", import.meta.url), "utf8").split("\n## 直した");

/** What was wrong, in one line: what Playwright says first, then what it expected and what it got. */
function reason({ error, errors }) {
  const lines = (error ?? errors[0])?.message?.replace(/\u001b\[[\d;]*m/g, "").split("\n").map(line => line.trim()).filter(Boolean) ?? [];
  const values = lines.slice(1).filter(line => /^(Locator|Expected|Received|Error):/.test(line)), changes = lines.filter(line => /^[-+] (?! *(Expected|Received))/.test(line));
  return [lines[0], ...values.length ? values : changes.slice(0, 2)].join(" / ").replace(/\s+/g, " ").slice(0, 240);
}
/** What a test has written down about its fall (`fall-record.ts`). Nobody would look for it in the reports of a run which came out green. */
const records = ({ attachments }) => attachments.filter(({ contentType, body }) => contentType === "text/plain" && body).map(({ body }) => Buffer.from(body, "base64").toString());
const reports = existsSync(folder) ? readdirSync(folder, { recursive: true }).filter(name => name.endsWith(".json")).map(name => JSON.parse(readFileSync(join(folder, name), "utf8"))) : [];
const fallen = [];
let ran = 0;
function read({ specs = [], suites = [] }, names) {
  for (const { title, file, line, tests } of specs) for (const { results } of tests) {
    if (results.some(({ status }) => status !== "skipped")) ran++;
    if (!["failed", "timedOut", "interrupted"].includes(results[0]?.status)) continue;
    fallen.push({ title, name: `${file}:${line} ${[...names, title].join(" › ")}`, why: reason(results[0]), records: records(results[0]), then: results.length < 2 ? "していない" : results.at(-1).status === "passed" ? "通った" : "また落ちた" });
  }
  for (const suite of suites) read(suite, [...names, suite.title]);
}
for (const { suites } of reports) for (const file of suites) read(file, []);

const cell = text => text.replace(/[|<>*_`[\]\\]/g, sign => "\\" + sign);
const told = !reports.length ? ["### 試験の結果がありません"] : !fallen.length ? [`### ${ran}件すべてが、1回目で通りました`] : [
  `### ${ran}件のうち、1回目に落ちた試験: ${fallen.length}件`, "",
  "| 試験 | 落ちた理由 | 流し直し | [一覧](unsteady.md) |".replace("unsteady.md", `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/blob/${process.env.GITHUB_SHA}/apps/ipad/tests/browser/unsteady.md`), "|---|---|---|---|",
  ...fallen.map(({ title, name, why, then }) => `| ${cell(name)} | ${cell(why)} | ${then} | ${waiting.includes(title) ? "まだ直していない" : mended.includes(title) ? "**直したのに落ちた**" : "**載っていない**"} |`),
  ...fallen.length < MANY ? [] : ["", `${MANY}件以上落ちたので、流し直しで通っていても赤にします。`],
  ...fallen.flatMap(({ name, records }) => records.flatMap(record => ["", `${cell(name)} が落ちたときの記録:`, "", "```text", record, "```"])),
];
console.log(told.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, told.join("\n") + "\n");
if (!reports.length || fallen.length >= MANY) process.exitCode = 1;

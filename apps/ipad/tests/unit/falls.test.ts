import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

const WAITING = "one which waits", MENDED = "one which was mended", wrong = "Error: \u001b[2mexpect(\u001b[22mreceived).toBe(expected)\n\nExpected: 8\nReceived: 4 | 5\n\nCall Log:\n- Timeout";
/** What the tests of one part came to, each a list of its tries, as Playwright writes it. `record`: what a test writes down when it falls. */
const report = (tests: Record<string, string[]>, record?: string) => ({ suites: [{ title: "a.spec.ts", specs: [], suites: [{ title: "a group", specs: Object.entries(tests).map(([title, tries], line) =>
  ({ title, file: "a.spec.ts", line, tests: [{ results: tries.map((status, i) => ({ status, errors: [], ...status === "passed" ? { attachments: [] } : { error: { message: wrong }, attachments: [
    { name: "screenshot", contentType: "image/png", path: "/a.png" }, ...record ? [{ name: "a record", contentType: "text/plain", body: Buffer.from(`${record}, try ${i + 1}`).toString("base64") }] : []] } })) }] })) }] }] });
/** What is said of a run with these parts, and whether it makes the run red. */
function told(...parts: object[]) {
  const folder = mkdtempSync(join(tmpdir(), "falls-")), summary = join(folder, "summary.md");
  // The script reads the list beside it.
  copyFileSync(join(import.meta.dirname, "../browser/falls.mjs"), join(folder, "falls.mjs"));
  writeFileSync(join(folder, "unsteady.md"), `## まだ直していない\n\n| \`a.spec.ts\` ${WAITING} |\n\n## 直した\n\n| \`a.spec.ts\` ${MENDED} |\n`);
  for (const [i, part] of parts.entries()) { mkdirSync(join(folder, "reports", `ipad-report-${i}`), { recursive: true }); writeFileSync(join(folder, "reports", `ipad-report-${i}`, "ipad-report.json"), JSON.stringify(part)); }
  const { status } = spawnSync(process.execPath, [join(folder, "falls.mjs"), join(folder, "reports")], { env: { ...process.env, GITHUB_STEP_SUMMARY: summary } });
  return { red: status !== 0, summary: readFileSync(summary, "utf8") };
}

test("a run in which all passed at the first try says so", () => {
  expect(told(report({ one: ["passed"], two: ["passed"] }), report({ three: ["passed"], left: ["skipped"] }))).toEqual({ red: false, summary: "### 3件すべてが、1回目で通りました\n" });
});
test("what fell at the first try is named with its reason, and with what is known of it", () => {
  const { red, summary } = told(report({ [MENDED]: ["passed"], [WAITING]: ["failed", "passed"] }), report({ "a new one": ["timedOut", "failed"], "a changed one": ["failed"] }));
  expect(red).toBe(false);
  expect(summary).toContain("4件のうち、1回目に落ちた試験: 3件");
  expect(summary).toContain(`| a.spec.ts:1 a group › ${WAITING} | Error: expect(received).toBe(expected) / Expected: 8 / Received: 4 \\| 5 | 通った | まだ直していない |`);
  expect(summary).toMatch(/a new one .*\| また落ちた \| \*\*載っていない\*\* \|/);
  expect(summary).toMatch(/a changed one .*\| していない \|/);
  expect(told(report({ [MENDED]: ["failed", "passed"] })).summary).toMatch(/one which was mended .*\| 通った \| \*\*直したのに落ちた\*\* \|/);
});
test("what a test has written down about its first fall is shown below", () => {
  const { summary } = told(report({ "a box": ["failed", "failed"], "a line": ["passed"] }, "書ける箱: 1"), report({ another: ["failed", "passed"] }));
  expect(summary).toContain("\n\na.spec.ts:0 a group › a box が落ちたときの記録:\n\n```text\n書ける箱: 1, try 1\n```\n");
  expect(summary.match(/落ちたときの記録/g)).toHaveLength(1);
});
test("many of them make the run red, though all passed at the second try, and so does a run without results", () => {
  const falls = { one: ["failed", "passed"], two: ["failed", "passed"] };
  expect(told(report(falls), report({ three: ["failed", "passed"] })).red).toBe(false);
  expect(told(report(falls), report(falls)).red).toBe(true);
  expect(told().red).toBe(true);
});

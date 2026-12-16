import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runSigma } from "./sigma";

interface LintIssue {
  rule: string;
  problemId?: string;
  blockId: string;
  expected: string;
  actual: string;
}

interface LintFile {
  relativePath: string;
  readPath: string;
  fileId: string;
  revision: number;
  revisionBefore: number;
  revisionAfter: number;
  unchanged: boolean;
  issueCount: number;
  issuesByRule: Record<string, number>;
  issues: LintIssue[];
}

interface LintData {
  directory?: string;
  recursive?: boolean;
  file?: { fileId: string; revision: number };
  relativePath?: string;
  rules: { terms: unknown[]; exceptions: unknown[] };
  ruleSummary?: Record<string, unknown>;
  exceptions: unknown[];
  count?: number;
  issueCount?: number;
  issues?: LintIssue[];
  issuesByRule?: Record<string, number>;
  revisionBefore?: number;
  revisionAfter?: number;
  unchanged?: boolean;
  files: LintFile[];
  counts: Record<string, number>;
  skipped: Array<{ relativePath: string; reason: string; message?: string }>;
}

const local = (...args: string[]) => runSigma(["local", ...args]);
const lintData = (result: Awaited<ReturnType<typeof runSigma>>) =>
  (result?.output as { ok: boolean; data: LintData }).data;

function replaceText(value: unknown, from: string, to: string): unknown {
  if (typeof value === "string") return value.split(from).join(to);
  if (Array.isArray(value)) return value.map((item) => replaceText(item, from, to));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceText(item, from, to)]));
  }
  return value;
}

let directory: string;

async function revisionOf(file: string) {
  const read = await local("read", file);
  return (read?.output as { data: { file: { revision: number } } }).data.file.revision;
}

async function createDocument(file: string, title: string) {
  const created = await local("create", file, "--title", title);
  expect(created?.output).toMatchObject({ ok: true });
}

async function addParagraph(file: string, markdown: string) {
  const inserted = await local("call", file, "insert_content", "--input", JSON.stringify({
    expectedRevision: await revisionOf(file), targetId: "END_OF_DOCUMENT", content: { format: "markdown", markdown },
  }));
  expect(inserted?.output).toMatchObject({ ok: true });
}

async function addProblem(file: string, prompt: string, solution: string) {
  const created = await local("call", file, "edit_problem", "--input", JSON.stringify({
    expectedRevision: await revisionOf(file),
    edit: { action: "create", targetId: "END_OF_DOCUMENT", prompt: [prompt], solution: [solution] },
  }));
  expect(created?.output).toMatchObject({ ok: true });
}

beforeEach(async () => {
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  vi.stubEnv("SIGMA_COLLABORATION_URL", "invalid");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("network"); }));
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-local-consistency-"));
});

afterEach(async () => {
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
  expect(requests).toBe(0);
});

it("reports rule summary, identities, ids, expected and actual values, and exceptions without writing", async () => {
  const file = path.join(directory, "lesson.sigma");
  await createDocument(file, "一貫性");
  await addParagraph(file, "従って進む。");
  await addProblem(file, "次の式を解け。", "従って解く。");

  const before = await readFile(file);
  const entriesBefore = await readdir(directory, { recursive: true });
  const first = await local("lint", file);
  expect(first).toMatchObject({ output: { ok: true, data: {
    file: { fileId: expect.any(String), revision: expect.any(Number) },
    relativePath: "lesson.sigma",
    rules: { terms: expect.any(Array), exceptions: [] },
    ruleSummary: { terms: expect.any(Number), notation: expect.any(Number), exceptions: 0 },
    issuesByRule: { terms: 2 },
    exceptions: [],
    unchanged: true,
    files: [{ relativePath: "lesson.sigma", readPath: file, fileId: expect.any(String), unchanged: true, issuesByRule: { terms: 2 } }],
    skipped: [],
  } } });
  const data = lintData(first);
  expect(await readFile(file)).toEqual(before);
  expect(await readdir(directory, { recursive: true })).toEqual(entriesBefore);
  expect(data.revisionBefore).toBe(data.revisionAfter);
  expect(data.files.every(entry => entry.unchanged && entry.revisionBefore === entry.revisionAfter)).toBe(true);

  const bodyIssue = data.issues?.find(issue => issue.rule === "terms" && issue.problemId === undefined);
  const problemIssue = data.issues?.find(issue => issue.rule === "terms" && issue.problemId !== undefined);
  expect(bodyIssue).toMatchObject({ blockId: expect.any(String), expected: "したがって", actual: "従って" });
  expect(problemIssue).toMatchObject({
    problemId: expect.any(String), blockId: expect.any(String), expected: "したがって", actual: "従って",
  });
  if (!bodyIssue || !problemIssue?.problemId) throw new Error("expected terms findings");

  const initialFile = data.files[0]!;
  const rulesFile = path.join(directory, "rules.json");
  const exceptions = [
    { rule: "terms", problemId: problemIssue.problemId },
    { rule: "terms", blockId: bodyIssue.blockId },
  ];
  await writeFile(rulesFile, JSON.stringify({ exceptions }));
  const entriesWithRules = await readdir(directory, { recursive: true });

  const second = await local("lint", file, "--input-file", rulesFile);
  const secondData = lintData(second);
  expect(secondData.issues?.filter(issue => issue.rule === "terms")).toEqual([]);
  expect(secondData.issuesByRule?.terms ?? 0).toBe(0);
  expect(secondData.exceptions).toEqual(exceptions);
  expect(secondData.ruleSummary).toMatchObject({ exceptions: 2 });
  expect(secondData.unchanged).toBe(true);
  expect(secondData.files).toEqual([
    expect.objectContaining({
      unchanged: true,
      revisionBefore: initialFile.revisionBefore,
      revisionAfter: initialFile.revisionAfter,
    }),
  ]);
  expect(await readFile(file)).toEqual(before);
  expect(await readdir(directory, { recursive: true })).toEqual(entriesWithRules);
});

it("reports corrected findings and scans directories with relative paths and skipped files without writing", async () => {
  const root = path.join(directory, "materials");
  const file = path.join(root, "ok.sigma");
  const nested = path.join(root, "nested", "deep.sigma");
  await mkdir(path.dirname(nested), { recursive: true });
  await createDocument(file, "修正前");
  await addParagraph(file, "従って進む。");
  await createDocument(nested, "深い教材");
  await addParagraph(nested, "従って深く進む。");
  await writeFile(path.join(root, "broken.sigma"), "{");
  await writeFile(path.join(root, "notes.txt"), "検査対象外");

  const filesBefore = await Promise.all([readFile(file), readFile(nested)]);
  const entriesBefore = await readdir(root, { recursive: true });

  const flat = await local("lint", root);
  expect(flat).toMatchObject({ output: { ok: true, data: {
    directory: root,
    recursive: false,
    count: 1,
    issueCount: 1,
    issuesByRule: { terms: 1 },
    counts: { files: 1, issues: 1, skipped: 1, unreadable: 1, outsideLinks: 0, links: 0, unsupported: 0 },
    files: [{
      relativePath: "ok.sigma",
      issueCount: 1,
      issuesByRule: { terms: 1 },
      issues: [expect.objectContaining({ rule: "terms", expected: "したがって", actual: "従って" })],
    }],
    skipped: [expect.objectContaining({ relativePath: "broken.sigma", reason: "unreadable" })],
  } } });
  expect(flat?.exitCode).toBeUndefined();

  const recursive = await local("lint", root, "--recursive");
  const recursiveData = lintData(recursive);
  expect(recursiveData).toMatchObject({ recursive: true, count: 2, issueCount: 2, issuesByRule: { terms: 2 } });
  expect(recursiveData.files.map(entry => entry.relativePath).sort()).toEqual(["nested/deep.sigma", "ok.sigma"]);
  expect(recursiveData.files.map(entry => entry.issuesByRule)).toEqual([{ terms: 1 }, { terms: 1 }]);
  expect(recursiveData.files.every(entry => entry.unchanged && entry.revisionBefore === entry.revisionAfter)).toBe(true);
  expect(recursiveData.skipped).toEqual([expect.objectContaining({ relativePath: "broken.sigma", reason: "unreadable" })]);
  expect(recursiveData.ruleSummary).toMatchObject({ terms: expect.any(Number), exceptions: 0 });
  expect(await Promise.all([readFile(file), readFile(nested)])).toEqual(filesBefore);
  expect(await readdir(root, { recursive: true })).toEqual(entriesBefore);

  const doc = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify(replaceText(doc, "従って", "したがって"), null, 2) + "\n");
  const fixedBefore = await readFile(file);
  const fixed = await local("lint", file);
  expect(fixed).toMatchObject({ output: { ok: true, data: {
    issueCount: 0,
    issues: [],
    unchanged: true,
    files: [{ relativePath: "ok.sigma", issueCount: 0, issues: [], unchanged: true }],
  } } });
  const fixedData = lintData(fixed);
  expect(fixedData.issuesByRule).toEqual({});
  expect(fixedData.files[0]?.issuesByRule).toEqual({});
  expect(await readFile(file)).toEqual(fixedBefore);
});

it("rejects unsupported flags and malformed rules, and exposes lint help and an example", async () => {
  const file = path.join(directory, "lesson.sigma");
  await createDocument(file, "一貫性");
  const before = await readFile(file);
  for (const args of [
    ["lint", file, "--allow-loss"],
    ["lint", file, "--dry-run"],
    ["lint", file, "--revision", "1"],
    ["lint", file, "--scope", "all"],
    ["lint", file, "--yes"],
    ["lint", file, "extra"],
    ["lint"],
  ]) {
    await expect(runSigma(["local", ...args])).rejects.toMatchObject({ code: "INVALID_INPUT" });
  }
  const rulesFile = path.join(directory, "bad-rules.json");
  await writeFile(rulesFile, "{");
  await expect(local("lint", file, "--input-file", rulesFile)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await writeFile(rulesFile, JSON.stringify({ terms: "bad" }));
  await expect(local("lint", file, "--input-file", rulesFile)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  expect(await readFile(file)).toEqual(before);

  const help = await runSigma(["help", "local"]);
  expect(help).toMatchObject({ output: {
    ok: true,
    command: "local",
    usage: expect.stringContaining("local lint <file.sigma|directory> [--recursive] [--input-file rules.json]"),
  } });
  expect((help?.output as { summary: string }).summary).toContain("local lint");
  expect((help?.output as { examples: string[] }).examples).toEqual(expect.arrayContaining([expect.stringContaining("local lint")]));
});

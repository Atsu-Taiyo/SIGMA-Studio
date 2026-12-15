import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type TestInfo } from "@playwright/test";
import type { InlineNode, SigmaDocument } from "@/features/document";
import { inspectPdf, type PdfPageInspection } from "../electron/pdf-parity-metrics";

/**
 * What a user of the distributed CLI gets, beyond the command succeeding (#735). Each command runs
 * the built `dist-cli/sigma.cjs` in a process of its own, on a material this test writes, and the
 * result is read back from the file, from a fresh `local read`, and from the PDF's selectable text
 * and page images:
 *
 * - a reference on 「鉄則1」 survives an `edit_text` update that keeps those characters, in the
 *   dry-run, in the saved file and on reading it again; a stale revision and an update that would
 *   drop the reference without saying so leave the file and its revision alone, for different reasons;
 * - the student copy prints the problem only, the teacher copy the problem and its solution, the
 *   answer book the solution only, and two materials that differ only in their solutions print the
 *   same student pages and different teacher and answer-book pages.
 *
 * The judges are plain functions, held to known wrong results too: the file 0.552.0 saved (same
 * text, reference gone) and a teacher copy handed in as the student's must fail them. Nothing here
 * needs a production token, the app, a shared server or the web, and passing it says nothing about
 * them. Needs the same build as `sigma-pdf.spec.ts`.
 */

const APP_ROOT = path.resolve(__dirname, "../..");
const CLI = path.join(APP_ROOT, "dist-cli/sigma.cjs");

type CliOutput = { ok: boolean; data?: Record<string, unknown>; error?: { code?: string; message?: string }; [key: string]: unknown };
type Run = { args: string[]; exitCode: number; output: CliOutput; stdout: string };

let directory: string;
let env: NodeJS.ProcessEnv;
let runs: Run[];

test.beforeAll(() => {
  test.skip(!existsSync(CLI), "Build the CLI first: pnpm run sigma:build -- --require-pdf");
});

test.beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), "sigma-cli-distribution-"));
  runs = [];
  // No server and no token: everything here is a material on this computer.
  env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("SIGMA_AGENT") && !key.startsWith("SIGMA_COLLABORATION"))),
    XDG_CONFIG_HOME: path.join(directory, "config"),
    XDG_STATE_HOME: path.join(directory, "state"),
  };
});

test.afterEach(async ({}, testInfo) => {
  await record(testInfo);
  rmSync(directory, { recursive: true, force: true });
});

/** Runs the built CLI in a new process, as a bot runs `node sigma.cjs …`. */
function sigma(...args: string[]): Promise<Run> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [CLI, ...args], { env, timeout: 300_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      try {
        const run = { args, exitCode: typeof error?.code === "number" ? error.code : 0, output: JSON.parse(stdout) as CliOutput, stdout };
        runs.push(run);
        resolve(run);
      } catch {
        reject(new Error(`sigma ${args.join(" ")} printed no JSON (${error?.message ?? "exit 0"})\n${stdout}\n${stderr}`));
      }
    });
  });
}

/** The versions, commands, exit codes and standard output of the test, kept with its result. */
async function record(testInfo: TestInfo) {
  if (!existsSync(CLI)) return;
  const commands = [...runs];
  const version = await sigma("--version").then(run => run.output, () => null);
  const doctor = await sigma("doctor").then(run => (run.output as { chromium?: unknown }).chromium ?? null, () => null);
  await testInfo.attach("run.json", {
    contentType: "application/json",
    body: JSON.stringify({
      cli: version, chromium: doctor, node: process.version, os: `${os.platform()} ${os.release()} ${os.arch()}`,
      commands: commands.map(run => ({ args: run.args.map(arg => arg.startsWith(directory) ? path.relative(directory, arg) : arg), exitCode: run.exitCode, stdout: run.output })),
    }, null, 2),
  });
}

const t = (text: string, extra: Partial<Extract<InlineNode, { type: "text" }>> = {}): InlineNode => ({ type: "text", text, ...extra });
const paragraph = (id: string, children: InlineNode[]) => ({ id, type: "paragraph" as const, children });

/** A material written by `local create --input-file`, starting from the CLI's own blank one. */
async function material(name: string, content: SigmaDocument["content"], outputProfiles?: SigmaDocument["outputProfiles"]) {
  const blank = path.join(directory, `${name}-blank.sigma`);
  expect((await sigma("local", "create", blank, "--title", name)).exitCode).toBe(0);
  const document = JSON.parse(readFileSync(blank, "utf8")) as SigmaDocument;
  const input = path.join(directory, `${name}.json`);
  writeFileSync(input, JSON.stringify({ ...document, content, ...(outputProfiles ? { outputProfiles } : {}) }));
  const file = path.join(directory, `${name}.sigma`);
  const created = await sigma("local", "create", file, "--input-file", input);
  expect(created.exitCode, created.stdout).toBe(0);
  return file;
}

const revisionOf = (run: Run) => (run.output.data as { file: { revision: number } }).file.revision;

// ---------------------------------------------------------------------------------------------
// The reference on 「鉄則1」

const RULE = { kind: "document", id: "file_rules" } as const;
const ruleBlock = (lead: string, reference: object | undefined = RULE) =>
  paragraph("rule", [t(lead), t("鉄則1", reference ? { reference: reference as never } : {})]);

type Block = { id: string; children?: InlineNode[] };

/**
 * Every reference `before` holds in the block is still on the same characters, to the same
 * material, in `after`. Text that matches is not enough: 0.552.0 kept 「次に鉄則1」 and dropped the link.
 */
function lostReferences(before: Block, after: Block | undefined): string[] {
  const spans = (block: Block | undefined) => {
    let offset = 0;
    return (block?.children ?? []).flatMap((node) => {
      const text = node.type === "text" ? node.text : "￼";
      const start = offset;
      offset += text.length;
      return node.type === "text" && node.reference ? [{ text, start, reference: JSON.stringify(node.reference) }] : [];
    });
  };
  const kept = spans(after);
  const textOf = (block: Block | undefined) => (block?.children ?? []).map(node => node.type === "text" ? node.text : "￼").join("");
  const shift = textOf(after).length - textOf(before).length;
  return spans(before)
    .filter(span => !kept.some(other => other.text === span.text && other.reference === span.reference && other.start === span.start + shift))
    .map(span => `「${span.text}」→ ${span.reference}`);
}

test("the judge of references fails the file 0.552.0 saved, with the same text and no link", () => {
  const before = ruleBlock("先に");
  expect(lostReferences(before, ruleBlock("次に"))).toEqual([]);
  // Known broken results, kept here so no run needs the old release.
  expect(lostReferences(before, ruleBlock("次に", undefined))).toEqual(['「鉄則1」→ {"kind":"document","id":"file_rules"}']);
  expect(lostReferences(before, ruleBlock("次に", { kind: "document", id: "file_other" }))).toHaveLength(1);
  expect(lostReferences(before, paragraph("rule", [t("次"), t("に鉄則1", { reference: RULE as never })]))).toHaveLength(1);
  expect(lostReferences(before, undefined)).toHaveLength(1);
});

test("an update that keeps 「鉄則1」 keeps its reference in the dry-run, the file and a fresh read", async () => {
  const file = await material("rules", [ruleBlock("先に")]);
  const before = readFileSync(file);
  const read = await sigma("local", "read", file, "--full");
  const revision = revisionOf(read);
  const original = ruleBlock("先に");
  const input = JSON.stringify({ expectedRevision: revision, edit: { action: "update", blockId: "rule", text: "次に鉄則1" } });

  const dry = await sigma("local", "call", file, "edit_text", "--input", input, "--dry-run");
  expect(dry.exitCode, dry.stdout).toBe(0);
  const drafted = (dry.output.data as { draft: { operations: Array<{ replacementBlock: Block }> } }).draft.operations[0].replacementBlock;
  expect(lostReferences(original, drafted)).toEqual([]);
  expect(readFileSync(file).equals(before), "a dry-run writes nothing").toBe(true);

  const saved = await sigma("local", "call", file, "edit_text", "--input", input);
  expect(saved.exitCode, saved.stdout).toBe(0);
  const written = (JSON.parse(readFileSync(file, "utf8")) as SigmaDocument).content.find(block => block.id === "rule") as Block;
  expect(written.children?.map(node => node.type === "text" ? node.text : "").join("")).toBe("次に鉄則1");
  expect(lostReferences(original, written)).toEqual([]);
  expect(written).toEqual(drafted);

  const reread = await sigma("local", "read", file, "--full");
  const shown = (reread.output.data as { document: SigmaDocument }).document.content.find(block => block.id === "rule") as Block;
  expect(lostReferences(original, shown)).toEqual([]);
  expect(revisionOf(reread)).not.toBe(revision);
});

test("a stale revision and an update that would drop the reference unasked change neither the file nor its revision, for different reasons", async () => {
  const update = (revision: number, text: string) =>
    JSON.stringify({ expectedRevision: revision, edit: { action: "update", blockId: "rule", text } });

  // Each from a state of its own: a material edited since it was read, and one read just now.
  const stale = await material("stale", [ruleBlock("先に")]);
  const old = revisionOf(await sigma("local", "read", stale, "--full"));
  expect((await sigma("local", "call", stale, "edit_text", "--input", update(old, "その次に鉄則1"))).exitCode).toBe(0);
  const edited = readFileSync(stale);
  const current = revisionOf(await sigma("local", "read", stale, "--full"));
  const refused = await sigma("local", "call", stale, "edit_text", "--input", update(old, "次に鉄則1"));
  expect(refused).toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "REVISION_MISMATCH" } } });
  expect(readFileSync(stale).equals(edited)).toBe(true);
  expect(revisionOf(await sigma("local", "read", stale, "--full"))).toBe(current);

  const unasked = await material("unasked", [ruleBlock("先に")]);
  const before = readFileSync(unasked);
  const revision = revisionOf(await sigma("local", "read", unasked, "--full"));
  for (const flags of [["--dry-run"], []]) {
    const dropped = await sigma("local", "call", unasked, "edit_text", "--input", update(revision, "次に補足2"), ...flags);
    expect(dropped.exitCode, dropped.stdout).toBe(1);
    expect(dropped.output.error?.code).not.toBe("REVISION_MISMATCH");
    expect(dropped.output.error?.message).toContain("参照");
    expect(readFileSync(unasked).equals(before)).toBe(true);
    expect(revisionOf(await sigma("local", "read", unasked, "--full"))).toBe(revision);
  }
});

// ---------------------------------------------------------------------------------------------
// Student, teacher and answer-book PDFs

const PROMPT_MARK = "問題文識別ア";
const SOLUTION_MARK = { A: "解説識別甲", B: "解説識別乙" } as const;
/** Fixed in the material, so the test does not depend on the CLI's defaults for a new one. */
const OUTPUT_PROFILES: SigmaDocument["outputProfiles"] = {
  student: { showSolutions: false, showHints: false },
  teacher: { showSolutions: true, showHints: true },
  answerBook: { showSolutions: true, onlySolutions: true, includeAnswers: true },
};
const PROFILES = ["student", "teacher", "answerBook"] as const;
type Profile = typeof PROFILES[number];
/** Which marks each copy's selectable text holds: the problem, the solution. */
const EXPECTED: Record<Profile, { prompt: boolean; solution: boolean }> = {
  student: { prompt: true, solution: false },
  teacher: { prompt: true, solution: true },
  answerBook: { prompt: false, solution: true },
};

const problemMaterial = (variant: keyof typeof SOLUTION_MARK) => material(`problem-${variant}`, [{
  type: "problem", id: "problem", tags: [], lead: [], hints: [],
  prompt: [paragraph("prompt", [t(`${PROMPT_MARK}：次の値を求めよ。`)])],
  solution: [paragraph("solution", [t(`${SOLUTION_MARK[variant]}：答は 3 である。`)])],
} as unknown as SigmaDocument["content"][number]], OUTPUT_PROFILES);

type Printed = { text: string; pages: PdfPageInspection[] };

const textOf = (pages: PdfPageInspection[]) => pages.flatMap(page => page.textItems).map(item => item.str).join("").replace(/\s/gu, "");

/** The selectable text of a copy holds what its profile prints and nothing else. */
function wrongText(profile: Profile, variant: keyof typeof SOLUTION_MARK, printed: Printed): string[] {
  const failures: string[] = [];
  const has = { prompt: printed.text.includes(PROMPT_MARK), solution: printed.text.includes(SOLUTION_MARK[variant]) };
  for (const part of ["prompt", "solution"] as const) {
    if (has[part] !== EXPECTED[profile][part]) failures.push(`${profile} ${has[part] ? "prints" : "lacks"} the ${part}`);
  }
  return failures;
}

/** Pixels that differ between the two copies' pages, and pages one has that the other lacks. */
function pageDifference(a: PdfPageInspection[], b: PdfPageInspection[]) {
  if (a.length !== b.length) return Infinity;
  let pixels = 0;
  for (const [index, page] of a.entries()) {
    const other = b[index]?.image;
    if (!page.image || !other) continue;
    if (page.image.width !== other.width || page.image.height !== other.height) { pixels += page.image.width * page.image.height; continue; }
    for (let offset = 0; offset < page.image.rgba.length; offset += 4) {
      if (page.image.rgba[offset] !== other.rgba[offset] || page.image.rgba[offset + 1] !== other.rgba[offset + 1] || page.image.rgba[offset + 2] !== other.rgba[offset + 2]) pixels += 1;
    }
  }
  return pixels;
}

/** Materials A and B differ only in their solutions: only the copies that print them may differ. */
function wrongImages(profile: Profile, a: Printed, b: Printed): string[] {
  const changed = pageDifference(a.pages, b.pages) > 0;
  const shouldChange = EXPECTED[profile].solution;
  return changed === shouldChange ? [] : [`${profile} pages ${changed ? "change" : "do not change"} with the solution`];
}

test("the student copy prints the problem only, the teacher copy both, the answer book the solution only, in text and in pages", async ({}, testInfo) => {
  const files = { A: await problemMaterial("A"), B: await problemMaterial("B") };
  const printed = {} as Record<keyof typeof files, Record<Profile, Printed>>;
  for (const variant of ["A", "B"] as const) {
    printed[variant] = {} as Record<Profile, Printed>;
    for (const profile of PROFILES) {
      const output = path.join(directory, `${variant}-${profile}.pdf`);
      const result = await sigma("local", "pdf", files[variant], output, "--output-profile", profile);
      expect(result.exitCode, result.stdout).toBe(0);
      const bytes = readFileSync(output);
      await testInfo.attach(`${variant}-${profile}.pdf`, { body: bytes, contentType: "application/pdf" });
      const { pages } = await inspectPdf(bytes);
      for (const page of pages) {
        if (page.image) await testInfo.attach(`${variant}-${profile}-page-${page.pageIndex + 1}.png`, { body: page.image.png, contentType: "image/png" });
      }
      printed[variant][profile] = { text: textOf(pages), pages };
    }
  }

  for (const profile of PROFILES) {
    for (const variant of ["A", "B"] as const) expect.soft(wrongText(profile, variant, printed[variant][profile])).toEqual([]);
    expect.soft(wrongImages(profile, printed.A[profile], printed.B[profile])).toEqual([]);
  }

  // A teacher copy handed in as the student's fails both judges.
  expect(wrongText("student", "A", printed.A.teacher)).not.toEqual([]);
  expect(wrongImages("student", printed.A.teacher, printed.B.teacher)).not.toEqual([]);
});

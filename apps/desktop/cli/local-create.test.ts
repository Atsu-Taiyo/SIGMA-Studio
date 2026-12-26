import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { ProblemNode, SigmaDocument } from "@/features/document";
import { runSigma } from "./sigma";

let directory: string;
let file: string;
const create = (...args: string[]) => runSigma(["local", "create", file, ...args]);
const read = async () => {
  const result = await runSigma(["local", "read", file, "--full"]);
  expect(result).toMatchObject({ output: { ok: true } });
  return (result!.output as { data: { file: { revision: number }; document: SigmaDocument } }).data;
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-paper-"));
  file = path.join(directory, "授業.sigma");
});
afterEach(async () => rm(directory, { recursive: true, force: true }));

it.each([
  ["A3", "A3", 297, 420], ["A4", "A4", 210, 297], ["A5", "custom", 148, 210],
  ["B4", "B4", 257, 364], ["b5", "B5", 182, 257],
  ["170.5x241.7", "custom", 170.5, 241.7], ["364×257", "custom", 364, 257],
] as const)("saves and rereads %s at its exact size without adding template content", async (size, preset, widthMm, heightMm) => {
  expect(await create("--paper-size", size, "--title", "板書")).toMatchObject({ output: { ok: true } });
  expect((await read()).document).toMatchObject({
    metadata: { title: "板書" }, content: [{ type: "paragraph" }],
    pageLayout: { preset, orientation: widthMm > heightMm ? "landscape" : "portrait", pageSize: { widthMm, heightMm } },
  });
});

it("keeps plain create blank and rejects removed CLI-only templates, foreign flags, ambiguous sizes and imports before writing", async () => {
  for (const args of [
    ["--paper-size", "A6"], ["--paper-size", "0x210"], ["--paper-size", "182x257mm"], ["--paper-size", "1e2x210"],
    ["--paper-size", "1001x210"], ["--paper-size", "A4", "--paper-size", "B5"],
    ["--template", "other"],
    ["--template", "classroom-thirds"], ["--template", "classroom-columns"],
    ["--template", "todai", "--template", "guided_examples"],
    ["--template", "todai", "--paper-size", "A4"],
    ["--input-file", "missing.json", "--paper-size", "A5"], ["--input-file", "missing.json", "--template", "todai"],
  ]) await expect(create(...args)).rejects.toMatchObject({ code: "INVALID_INPUT", nextAction: expect.any(String) });
  for (const args of [["create", "授業", "--template", "todai"], ["local", "read", file, "--paper-size", "A5"]]) {
    expect(await runSigma(args)).toMatchObject({ exitCode: 1, output: { error: { code: "INVALID_INPUT" } } });
  }
  expect(await readdir(directory)).toEqual([]);
  await create();
  expect((await read()).document).toMatchObject({ pageLayout: { preset: "A4" }, content: [{ type: "paragraph" }] });
  const original = await readFile(file);
  await expect(create("--template", "todai")).rejects.toMatchObject({ code: "ALREADY_EXISTS" });
  expect(await readFile(file)).toEqual(original);
});

it("creates an editable document from an official template and preserves its page layout across problem and graph edits", async () => {
  await create("--template", "guided_examples", "--title", "二次関数");
  const before = await read();
  expect(before.document.metadata.title).toBe("二次関数");
  expect(before.document.pageLayout).toMatchObject({
    preset: "custom",
    orientation: "portrait",
    pageSize: { widthMm: 148, heightMm: 210 },
  });
  const problem = before.document.content.find((block): block is ProblemNode => block.type === "problem");
  expect(problem).toBeDefined();

  const revised = await runSigma(["local", "call", file, "edit_problem", "--input", JSON.stringify({
    expectedRevision: before.file.revision,
    edit: { action: "update", targetId: problem!.id, prompt: ["平方完成せよ。"], discardFormatting: true },
  })]);
  expect(revised, JSON.stringify(revised?.output)).toMatchObject({ output: { ok: true } });
  const afterEdit = await read();
  const editedProblem = afterEdit.document.content.find((block): block is ProblemNode => block.id === problem!.id)!;
  expect(editedProblem.prompt[0]).toMatchObject({ children: [{ text: "平方完成せよ。" }] });

  const targetId = editedProblem.prompt[0].id;
  const graph = await runSigma(["local", "call", file, "insert_graph", "--input", JSON.stringify({
    expectedRevision: afterEdit.file.revision, targetId, kind: "cartesian", w: 190, h: 120,
    viewBox: { xMin: "-2", xMax: "2", yMin: "-1", yMax: "4" }, curves: [{ id: "parabola", expr: "x^2", mode: "yOfX" }],
  })]);
  expect(graph).toMatchObject({ output: { ok: true } });
  const saved = (await read()).document;
  expect(saved.pageLayout).toMatchObject({ preset: "custom", pageSize: { widthMm: 148, heightMm: 210 } });
  expect(saved.pageLayout?.overlay?.overlaySnapshot?.shapes).toContainEqual(
    expect.objectContaining({ type: "graph2dShape", anchor: expect.objectContaining({ blockId: targetId }) }),
  );
});

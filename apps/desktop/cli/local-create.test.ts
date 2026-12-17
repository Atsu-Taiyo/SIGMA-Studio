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
] as const)("saves and rereads %s at its exact size without adding classroom content", async (size, preset, widthMm, heightMm) => {
  expect(await create("--paper-size", size, "--title", "板書")).toMatchObject({ output: { ok: true } });
  expect((await read()).document).toMatchObject({
    metadata: { title: "板書" }, content: [{ type: "paragraph" }],
    pageLayout: { preset, orientation: widthMm > heightMm ? "landscape" : "portrait", pageSize: { widthMm, heightMm } },
  });
});

it("keeps plain create blank and rejects foreign flags, ambiguous sizes and imports before writing", async () => {
  for (const args of [
    ["--paper-size", "A6"], ["--paper-size", "0x210"], ["--paper-size", "182x257mm"], ["--paper-size", "1e2x210"],
    ["--paper-size", "1001x210"], ["--paper-size", "A4", "--paper-size", "B5"],
    ["--template", "other"], ["--template", "classroom-thirds", "--template", "classroom-columns"],
    ["--template", "classroom-thirds", "--paper-size", "210x148"],
    ["--template", "classroom-columns", "--paper-size", "148x210"],
    ["--template", "classroom-thirds", "--paper-size", "70x75"],
    ["--input-file", "missing.json", "--paper-size", "A5"], ["--input-file", "missing.json", "--template", "classroom-thirds"],
  ]) await expect(create(...args)).rejects.toMatchObject({ code: "INVALID_INPUT", nextAction: expect.any(String) });
  for (const args of [["create", "授業", "--template", "classroom-thirds"], ["local", "read", file, "--paper-size", "A5"]]) {
    expect(await runSigma(args)).toMatchObject({ exitCode: 1, output: { error: { code: "INVALID_INPUT" } } });
  }
  expect(await readdir(directory)).toEqual([]);
  await create();
  expect((await read()).document).toMatchObject({ pageLayout: { preset: "A4" }, content: [{ type: "paragraph" }] });
  const original = await readFile(file);
  await expect(create("--template", "classroom-thirds")).rejects.toMatchObject({ code: "ALREADY_EXISTS" });
  expect(await readFile(file)).toEqual(original);
});

it("keeps three equal full-width writing areas when revising only the middle prompt, then its label", async () => {
  await create("--template", "classroom-thirds");
  const before = await read();
  expect(before.document.pageLayout).toMatchObject({ preset: "A4", orientation: "portrait", flow: { columnCount: 1 } });
  const problems = before.document.content as ProblemNode[];
  expect(problems).toHaveLength(3);
  expect(new Set(problems.flatMap(p => [p.id, p.lead[0].id, p.prompt[0].id])).size).toBe(9);
  const heights = problems.map(p => p.areaLayout!.prompt!.minHeightMm!);
  expect(new Set(heights).size).toBe(1);
  expect(heights[0]).toBeGreaterThan(70);
  for (const p of problems) expect(p).toMatchObject({ type: "problem", frame: { enabled: true }, solution: [], hints: [] });
  const update = async (revision: number, fields: object) => {
    const result = await runSigma(["local", "call", file, "edit_problem", "--input", JSON.stringify({
      expectedRevision: revision, edit: { action: "update", targetId: problems[1].id, ...fields },
    })]);
    expect(result, JSON.stringify(result?.output)).toMatchObject({ output: { ok: true } });
    return read();
  };
  const revised = await update(before.file.revision, { prompt: ["平方完成せよ。"] });
  expect(revised.document.content[1]).toMatchObject({ lead: problems[1].lead, prompt: [{ children: [{ text: "平方完成せよ。" }] }] });
  const renamed = await update(revised.file.revision, { lead: "例題", discardFormatting: true });
  const after = renamed.document.content as ProblemNode[];
  expect(after[1]).toMatchObject({
    id: problems[1].id, lead: [{ children: [{ text: "例題" }] }], prompt: (revised.document.content[1] as ProblemNode).prompt,
    frame: problems[1].frame, areaLayout: problems[1].areaLayout,
  });
  expect([after[0], after[2]]).toEqual([problems[0], problems[2]]);
  const targetId = after[1].prompt[0].id;
  const graph = await runSigma(["local", "call", file, "insert_graph", "--input", JSON.stringify({
    expectedRevision: renamed.file.revision, targetId, kind: "cartesian", w: 190, h: 120,
    viewBox: { xMin: "-2", xMax: "2", yMin: "-1", yMax: "4" }, curves: [{ id: "parabola", expr: "x^2", mode: "yOfX" }],
  })]);
  expect(graph).toMatchObject({ output: { ok: true } });
  const saved = (await read()).document;
  expect(saved.pageLayout?.overlay?.overlaySnapshot?.shapes).toContainEqual(
    expect.objectContaining({ type: "graph2dShape", anchor: expect.objectContaining({ blockId: targetId }) }),
  );
  expect(saved.content[1]).toMatchObject({ areaLayout: problems[1].areaLayout });
});

it("keeps B4 landscape columns distinct from stacked problems, including explicit column breaks", async () => {
  await create("--template", "classroom-columns");
  const { document } = await read();
  expect(document.pageLayout).toMatchObject({
    preset: "B4", orientation: "landscape", pageSize: { widthMm: 364, heightMm: 257 },
    flow: { columnCount: 3, columnRule: { style: "solid", widthPx: 0.75 } },
  });
  expect(document.content.map(p => p.pagination?.break)).toEqual([undefined, true, true]);
  expect(document.content.every(p => p.type === "problem" && !p.areaLayout?.prompt)).toBe(true);
});

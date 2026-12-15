import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runSigma } from "./sigma";
import { diagram } from "@/features/chemistry/structures";
import { setValidationLocale } from "@/lib/ai/validation-locale";
import { searchChemicalTemplates } from "@/features/chemistry/catalog";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";

let directory: string;
let file: string;
let expectedRevision: number;
const local = (...args: string[]) => runSigma(["local", ...args]);
const call = async (name: string, args: object, ...options: string[]) =>
  (await local("call", file, name, "--input", JSON.stringify(args), ...options))!.output;
const saved = async () => parseSigmaDocument(JSON.parse(await readFile(file, "utf8"))).pageLayout!.overlay!.overlaySnapshot!.shapes;
const targetId = "END_OF_DOCUMENT";

beforeEach(async () => {
  vi.stubEnv("NEXT_PUBLIC_SIGMA_CHEMISTRY_PREVIEW", "1");
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  vi.stubEnv("SIGMA_COLLABORATION_URL", "invalid");
  directory = await mkdtemp(path.join(os.tmpdir(), "chemistry-cli-"));
  file = path.join(directory, "教材.sigma");
  const result = await local("create", file);
  expectedRevision = (result!.output as { data: { file: { revision: number } } }).data.file.revision;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  setValidationLocale(null);
  await rm(directory, { recursive: true, force: true });
});

it("hides all four tools by default and cannot call one by name", async () => {
  vi.stubEnv("NEXT_PUBLIC_SIGMA_CHEMISTRY_PREVIEW", undefined);
  expect(JSON.stringify((await local("tools"))!.output)).not.toContain("chemical_structure");
  expect(await call("insert_chemical_structure", { expectedRevision, targetId, query: "水" })).toMatchObject({ ok: false });
});

it("finds an alias, inserts, reads and updates a saved figure without moving or renaming it", async () => {
  const phenol = searchChemicalTemplates("フェノール")[0];
  expect(await call("search_chemical_structures", { query: "石炭酸" })).toMatchObject({ data: { candidates: [expect.objectContaining({ templateId: "phenol" })] } });
  const input = { targetId, expectedRevision, query: "石炭酸", x: 145, y: 200, w: 124, h: 166 };
  const before = await readFile(file);
  expect(await call("insert_chemical_structure", input, "--dry-run")).toMatchObject({ ok: true });
  expect(await readFile(file)).toEqual(before);
  const inserted = await call("insert_chemical_structure", input) as { data: { revision: number } };
  expect(inserted).toMatchObject({ ok: true });
  const [shape] = await saved();
  expect(shape).toMatchObject({ type: "chemicalStructureShape", props: { spec: phenol.spec, w: 124, h: 166 } });
  expect(await call("get_chemical_structure", { shapeId: shape.id })).toMatchObject({ data: { spec: phenol.spec } });
  const spec = diagram(130, 60, [["Br", 25, 30], ["Br", 105, 30]], [[0, 1]]);
  const update = { shapeId: shape.id, spec, formula: "Br2" };
  expect(await call("update_chemical_structure", { ...update, expectedRevision })).toMatchObject({ ok: false });
  expect(await call("update_chemical_structure", { ...update, expectedRevision: inserted.data.revision })).toMatchObject({ ok: true });
  expect(await saved()).toMatchObject([{ id: shape.id, x: shape.x, y: shape.y, anchor: shape.anchor, props: { spec, w: 124, h: 166 } }]);
});

it("returns isomers or atom-specific diagnostics without writing", async () => {
  const input = { expectedRevision, targetId };
  const before = await readFile(file);
  expect(await call("insert_chemical_structure", { ...input, query: "C₂H₆O" })).toMatchObject({
    ok: false, error: { details: { candidates: expect.arrayContaining([
      expect.objectContaining({ templateId: "ethanol" }), expect.objectContaining({ templateId: "dimethylEther" }),
    ]) } },
  });
  const spec = diagram(130, 60, [["C", 25, 30], ["H", 105, 30]], [[0, 1]]);
  expect(await call("insert_chemical_structure", { ...input, spec, formula: "CH" })).toMatchObject({
    ok: false, error: { message: expect.stringContaining("a0（C）の原子価") },
  });
  setValidationLocale("en");
  expect(await call("insert_chemical_structure", { ...input, spec, formula: "CH" })).toMatchObject({
    ok: false, error: {
      message: expect.stringContaining("Incorrect valence at a0 (C)"),
      details: { issues: [{ code: "valence", values: { key: "a0", expected: 4, order: 1 } }] },
    },
  });
  expect(await call("insert_chemical_structure", { ...input, templateId: "ammonium", charge: -1 })).toMatchObject({
    ok: false, error: { details: { candidates: [{ templateId: "ammonium", charge: 1 }] } },
  });
  expect(await readFile(file)).toEqual(before);
  expect(await call("insert_chemical_structure", { ...input, templateId: "dimethylEther" })).toMatchObject({ ok: true });
});

import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runSigma } from "./sigma";
import { setups } from "@/features/apparatus/catalog";
import { setValidationLocale } from "@/lib/ai/validation-locale";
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
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  vi.stubEnv("SIGMA_COLLABORATION_URL", "invalid");
  vi.stubEnv("NEXT_PUBLIC_SIGMA_APPARATUS_PREVIEW", "1");
  directory = await mkdtemp(path.join(os.tmpdir(), "apparatus-cli-"));
  file = path.join(directory, "教材.sigma");
  const result = await local("create", file);
  expectedRevision = (result!.output as { data: { file: { revision: number } } }).data.file.revision;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  setValidationLocale(null);
  await rm(directory, { recursive: true, force: true });
});

it("hides all four tools by default and exposes them only in preview", async () => {
  const listed = async () => JSON.stringify((await local("tools"))!.output);
  const tools = await listed();
  for (const name of ["search_apparatus", "get_apparatus", "insert_apparatus", "update_apparatus"]) {
    expect(tools).toContain(name);
  }
  vi.stubEnv("NEXT_PUBLIC_SIGMA_APPARATUS_PREVIEW", undefined);
  expect(await listed()).not.toContain("_apparatus");
  const before = await readFile(file);
  expect(await call("insert_apparatus", { targetId, expectedRevision, templateId: "titration" })).toMatchObject({ ok: false });
  expect(await readFile(file)).toEqual(before);
});

it("inserts a setup and updates the same saved diagram using the complete spec", async () => {
  expect(await call("search_apparatus", { query: "ビュレット" })).toMatchObject({
    data: { candidates: [{ templateId: "titration" }], parts: [{ kind: "burette" }] },
  });
  const input = { targetId, expectedRevision, templateId: "distillation", x: 145, y: 200, w: 325, h: 218 };
  const before = await readFile(file);
  expect(await call("insert_apparatus", input, "--dry-run")).toMatchObject({ ok: true });
  expect(await readFile(file)).toEqual(before);
  const inserted = await call("insert_apparatus", input) as { data: { revision: number } };
  expect(inserted).toMatchObject({ ok: true });
  const [shape] = await saved();
  expect(shape).toMatchObject({ type: "apparatusShape", props: { spec: setups.distillation, w: 325, h: 218 } });
  expect(await call("get_apparatus", { shapeId: shape.id })).toMatchObject({ data: { spec: setups.distillation } });
  const update = { shapeId: shape.id, spec: setups.waterDisplacement };
  expect(await call("update_apparatus", { ...update, expectedRevision })).toMatchObject({ ok: false });
  expect(await call("update_apparatus", { ...update, expectedRevision: inserted.data.revision })).toMatchObject({ ok: true });
  expect(await saved()).toMatchObject([{ id: shape.id, x: shape.x, y: shape.y, anchor: shape.anchor,
    props: { spec: setups.waterDisplacement, w: 325, h: 218 } }]);
});

it("does not write ambiguous or invalid apparatus data", async () => {
  const before = await readFile(file);
  const spec = setups.daniell;
  for (const input of [
    {}, { spec, templateId: "daniell" }, { templateId: "bad" }, { spec: { ...spec, parts: [spec.parts[0]] } },
    { spec: { ...spec, parts: [...spec.parts, spec.parts[0]] } },
  ]) {
    expect(await call("insert_apparatus", { targetId, expectedRevision, ...input })).toMatchObject({ ok: false });
    expect(await readFile(file)).toEqual(before);
  }
});

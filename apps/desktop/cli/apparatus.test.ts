import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runSigma } from "./sigma";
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

it("searches, dry-runs and persists a full apparatus group by name", async () => {
  expect(await call("search_apparatus", { query: "ビュレット" })).toMatchObject({
    data: { candidates: [{ name: "ビュレット" }] },
  });
  const input = { targetId, expectedRevision, name: "中和滴定", x: 145, y: 200 };
  const before = await readFile(file);
  expect(await call("insert_apparatus", { ...input, name: "unknown" })).toMatchObject({ ok: false });
  expect(await call("insert_apparatus", input, "--dry-run")).toMatchObject({ ok: true });
  expect(await readFile(file)).toEqual(before);
  const inserted = await call("insert_apparatus", input) as { data: { revision: number } };
  expect(inserted, JSON.stringify(inserted).slice(0, 800)).toMatchObject({ ok: true });
  const shapes = await saved();
  const [root] = shapes;
  expect(root).toMatchObject({ type: "group", x: 145, y: 200, props: { name: "中和滴定" } });
  expect(shapes.filter(s => !s.parentId)).toHaveLength(1);
  expect(shapes.filter(s => s.type === "line" && s.props.fillPattern)).toHaveLength(2);
  expect(shapes.every(s => s.anchor?.type === "block")).toBe(true);
  const part = { ...input, name: "Beaker", x: 460, scale: .75 };
  expect(await call("insert_apparatus", part)).toMatchObject({ ok: false });
  expect(await call("insert_apparatus", { ...part, expectedRevision: inserted.data.revision })).toMatchObject({ ok: true });
  const both = await saved();
  expect(both.filter(s => !s.parentId)).toMatchObject([root, { type: "group", props: { name: "ビーカー" } }]);
  expect(new Set(both.map(s => s.id)).size).toBe(both.length);
});

it("finds by use and saves an editable particle diagram by Japanese name", async () => {
  expect(await call("search_apparatus", { query: "質量保存" })).toMatchObject({
    data: { candidates: [{ name: "水の生成（粒子モデル）" }] },
  });
  expect(await call("insert_apparatus", { targetId, expectedRevision, name: "水の生成（粒子モデル）", x: 100, y: 100 }))
    .toMatchObject({ ok: true });
  expect(await saved()).toContainEqual(expect.objectContaining({
    type: "text", props: expect.objectContaining({
      blocks: [expect.objectContaining({ children: [expect.objectContaining({
        type: "mathInline", tex: "\\ce{2H2 + O2 -> 2H2O}",
      })] })],
    }),
  }));
});

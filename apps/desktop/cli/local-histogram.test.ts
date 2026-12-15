import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runSigma } from "./sigma";

let folder: string;
let file: string;
let targetId: string;
const bins = [{ lower: 0, upper: 10, frequency: 4 }, { lower: 10, upper: 30, frequency: 8 }];
const local = (verb: string, ...args: string[]) => runSigma(["local", verb, file, ...args]);
const read = async () => {
  const { data } = (await local("read", "--full"))!.output as { data: { file: { revision: number } } };
  const doc = JSON.parse(await readFile(file, "utf8"));
  return { revision: data.file.revision, doc, snapshot: doc.pageLayout.overlay?.overlaySnapshot };
};
const histogram = async (input: object, ...flags: string[]) => local("histogram", "--input", JSON.stringify(input),
  "--revision", String((await read()).revision), ...flags);

beforeEach(async () => {
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("network"); }));
  folder = await mkdtemp(path.join(os.tmpdir(), "sigma-histogram-test-"));
  file = path.join(folder, "データ.sigma");
  await local("create");
  targetId = (await read()).doc.content[0].id;
});
afterEach(async () => {
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(folder, { recursive: true, force: true });
  expect(requests).toBe(0);
});

it.each([
  { name: "empty data", bins: [] },
  { name: "reversed endpoints", bins: [{ lower: 12, upper: 8, frequency: 2 }] },
  { name: "mistyped numeric string", bins: [{ ...bins[0], frequency: "4" }] },
  { name: "indistinguishable labels", bins: [bins[0], { ...bins[1], upper: 10000 }] },
  { name: "overlap", bins: [bins[0], { ...bins[1], lower: 9 }] },
  { name: "zero width", bins: [{ ...bins[0], upper: 0 }] },
  { name: "negative count", bins: [{ ...bins[0], frequency: -1 }] },
  { name: "fractional count", bins: [{ ...bins[0], frequency: 1.5 }] },
  { name: "unmarked gap", bins: [bins[0], { ...bins[1], lower: 11 }] },
  { name: "frequency on unequal widths", bins, mode: "frequency" },
])("rejects $name before writing", async test => {
  const original = await readFile(file);
  await expect(histogram({ targetId, bins: test.bins, mode: "mode" in test ? test.mode : "density" }))
    .rejects.toMatchObject({ code: "INVALID_INPUT" });
  expect(await readFile(file)).toEqual(original);
});

it("round trips frequency densities and edits the original graph without duplicating labels", async () => {
  const original = await readFile(file);
  const args = { targetId, mode: "density", bins };
  const summary = { mode: "density", bars: [{ width: 10, height: .4, area: 4 }, { width: 20, height: .4, area: 8 }] };
  const dry = await histogram(args, "--dry-run");
  expect(dry, JSON.stringify(dry?.output)).toMatchObject({ output: { ok: true, data: { dryRun: true, histogram: summary } } });
  expect(dry?.output).not.toHaveProperty("data.histogram.shapeId");
  expect(await readFile(file)).toEqual(original);
  const config = path.join(folder, "bins.json");
  await writeFile(config, JSON.stringify(args));
  expect(await local("histogram", "--input-file", config, "--revision", String((await read()).revision)))
    .toMatchObject({ output: { ok: true, data: { changed: true, histogram: summary } } });
  const { snapshot, revision } = await read();
  const [source] = snapshot.extensions["sigma.histograms"];
  const graph = snapshot.shapes.find((s: { id: string }) => s.id === source.shapeId);
  expect(source).toMatchObject({ bins, mode: "density" });
  expect(graph).toMatchObject({ type: "graph2dShape", anchor: { blockId: targetId }, props: { spec: { title: "度数密度" } } });
  expect(graph.props.spec.fills).toHaveLength(2);
  expect(graph.props.spec.curves).toEqual(expect.arrayContaining([
    expect.objectContaining({ mode: "yOfX", expr: "0.4", domain: { min: "0", max: "10" } }),
    expect.objectContaining({ mode: "yOfX", expr: "0.4", domain: { min: "10", max: "30" } }),
  ]));
  const shapeId = graph.id;
  const saved = await readFile(file);
  expect(await histogram({ shapeId, mode: "density", bins })).toMatchObject({ output: { ok: true, data: { changed: false } } });
  expect(await readFile(file)).toEqual(saved);
  const updated = [bins[0], { ...bins[1], frequency: 12 }];
  expect(await histogram({ shapeId, mode: "density", bins: updated })).toMatchObject({ output: { ok: true, data: {
    histogram: { shapeId, bars: [{ height: .4 }, { height: .6 }] },
  } } });
  const after = await read();
  expect(after.revision).not.toBe(revision);
  expect(after.snapshot.extensions["sigma.histograms"]).toMatchObject([{ shapeId, bins: updated }]);
  expect(after.snapshot.shapes).toHaveLength(snapshot.shapes.length);
  expect(after.snapshot.shapes.find((s: { id: string }) => s.id === shapeId)).toMatchObject({
    id: shapeId, anchor: graph.anchor, props: { annotationTextShapeIdsByAnnotationId: graph.props.annotationTextShapeIdsByAnnotationId },
  });
  await expect(local("histogram", "--revision", String(revision), "--input", JSON.stringify(args)))
    .rejects.toMatchObject({ code: "REVISION_MISMATCH" });
  const equal = [bins[0], { lower: 10, upper: 20, frequency: 0 }];
  expect(await histogram({ shapeId, mode: "frequency", bins: equal })).toMatchObject({ output: { ok: true, data: {
    histogram: { shapeId, mode: "frequency", bars: [{ height: 4 }, { height: 0 }] },
  } } });
  expect((await read()).snapshot.extensions["sigma.histograms"][0].mode).toBe("frequency");
}, 30000);

it("respects the native curve limit and handles changing the number of bins and existing zero counts", async () => {
  const many = Array.from({ length: 7 }, (_, i) => ({ lower: i - 3, upper: i - 2, frequency: i + 1 }));
  expect(await histogram({ targetId, mode: "frequency", bins: many })).toMatchObject({ output: { ok: true } });
  const { snapshot } = await read();
  const shapeId = snapshot.extensions["sigma.histograms"][0].shapeId;
  const graph = snapshot.shapes.find((s: { id: string }) => s.id === shapeId);
  expect(graph.props.spec.curves).toHaveLength(16);
  expect(graph.props.spec.fills).toHaveLength(7);
  const only = [{ lower: -1, upper: 1, frequency: 0 }];
  expect(await histogram({ shapeId, mode: "density", bins: only })).toMatchObject({ output: { ok: true } });
  const latest = (await read()).snapshot;
  expect(latest.shapes).toHaveLength(5); // graph, axis title, two endpoints, height
  expect(latest.extensions["sigma.histograms"]).toMatchObject([{ shapeId, bins: only }]);
  await expect(histogram({ shapeId, mode: "frequency", bins: [...many, { lower: 4, upper: 5, frequency: 8 }] }))
    .rejects.toMatchObject({ code: "INVALID_INPUT" });
});

it("does not silently leave obsolete source data on a generic graph edit or deletion", async () => {
  await histogram({ targetId, mode: "density", bins });
  const { revision, snapshot, doc } = await read();
  const shapeId = snapshot.extensions["sigma.histograms"][0].shapeId;
  const before = await readFile(file);
  for (const flags of [["--dry-run"], []]) {
    const generic = await local("call", "update_graph", "--input", JSON.stringify({ expectedRevision: revision, shapeId,
      title: "plain graph" }), ...flags);
    expect(generic, JSON.stringify(generic?.output)).toMatchObject({ exitCode: 1, output: { error: { code: "HISTOGRAM_OUT_OF_SYNC" } } });
    expect(await readFile(file)).toEqual(before);
  }
  await local("call", "delete_shapes", "--input", JSON.stringify({ expectedRevision: revision, shapeIds: [shapeId] }), "--yes");
  expect((await read()).snapshot?.extensions?.["sigma.histograms"]).toBeUndefined();
  snapshot.shapes.find((s: { id: string }) => s.id === shapeId).props.spec.curves[0].expr = "x";
  await writeFile(file, JSON.stringify(doc));
  await expect(local("check")).rejects.toMatchObject({ code: "HISTOGRAM_OUT_OF_SYNC" });
}, 30000);

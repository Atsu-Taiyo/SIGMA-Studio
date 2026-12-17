import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import {
  getOverlayTextBlocksLabelText, hydrateGraphSpecWithOwnedLabelTexts,
  type InlineNode, type OverlayGraph3DShape, type OverlayGraphShape, type OverlayShape, type OverlayTextShape, type SigmaDocument,
} from "@/features/document";
import { createGraph3DSpecPreset, getGraph3DPreviewSourceHash } from "@/features/drawing";
import { createBlankDocument } from "@/lib/blank-document";
import { createGraph2DSpecPreset } from "@/lib/graph2d";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";
import { futureFigureDocument } from "../tests/helpers/future-figure";
import { planMathLabels } from "./local-math-labels";
import * as preview from "./pdf-export";
import { runSigma } from "./sigma";

const shapesOf = (doc: SigmaDocument) => doc.pageLayout!.overlay!.overlaySnapshot!.shapes;
function label(id: string, content: string | InlineNode): OverlayTextShape {
  return {
    type: "text", id, x: 28, y: 70, rotation: 0, props: { w: 38, h: 18, size: "s", color: "black",
      blocks: [{ type: "paragraph", id: "p_" + id, children: [typeof content === "string"
        ? { type: "mathInline", id: "m_" + id, display: "inline", tex: content, color: "#111111", altText: "点" } : content] }],
    },
  };
}

function fixture() {
  const doc = createBlankDocument("点と変数");
  doc.content = [{ type: "paragraph", id: "q", children: [{ type: "text", text: "図の点を答えよ。" }] }];
  const point = { id: "pt", x: "sqrt(2)", y: "2", labelPlacement: "ne" as const };
  const graph: OverlayGraphShape = {
    id: "g", type: "graph2dShape", x: 75, y: 50, props: {
      w: 200, h: 150, boundsMode: "plot", spec: {
        ...createGraph2DSpecPreset("blank"), points: [point], annotations: [{ id: "angle", x: "0", y: "1", text: "" }],
        curves: [{ id: "c", expr: "x^2", exprTex: "x^{2}", color: "#111111" }],
      },
      pointLabelTextShapeIdsByPointId: { pt: "ptName" }, axisLabelTextShapeIds: { x: "axis", origin: "origin" },
      annotationTextShapeIdsByAnnotationId: { angle: "angle" }, labelTextShapeIdsByCurveId: { c: "equation" }, labelTextShapeIds: ["equation"],
    },
  };
  const spec = createGraph3DSpecPreset("blank", buildGraph3DPresetNames(createTranslator("ja", "shape")));
  const position = { x: "0", y: "sqrt(3)", z: "2" };
  spec.annotations = [
    { kind: "label", position, id: "p", labelTex: "P_{n+1}" },
    { kind: "dimension", id: "h", from: position, to: { ...position, z: "3" }, labelTex: "\\mathrm{h}" },
    { kind: "label", position, id: "symbol", labelTex: "\\infty" },
  ];
  const solid: OverlayGraph3DShape = {
    type: "graph3dShape", x: 125, y: 210, id: "solid", props: { w: 260, h: 180, spec },
  };
  doc.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [
    graph, { ...label("ptName", "A_1"), anchor: { type: "shape", shapeId: graph.id, dx: 0, dy: 0, rx: 0.1, ry: 0.9 } },
    label("axis", "\\mathrm{x}"), label("origin", "O"), label("angle", "\\theta"), label("equation", "y=x^2"),
    { type: "group", x: 3, y: 5, id: "triangle", props: { w: 190, h: 120 } },
    { ...label("flat", { type: "text", text: "B", fontFamily: "serif", color: "#141414", fontSize: 12 }), parentId: "triangle" },
    solid,
  ] } };
  return { doc, graph, solid };
}

const styles = { vertex: "roman", axis: "italic", variable: "italic" };
const selective = JSON.stringify({ styles, targets: [
  { shapeId: "flat", role: "vertex" }, { shapeId: "solid", annotationId: "p", role: "vertex" },
  { shapeId: "solid", annotationId: "h" }, { shapeId: "ptName" }, { shapeId: "axis" },
] });

it("keeps evaluation, label ownership, identities and anchors while changing just one letter's face", () => {
  const { doc, graph, solid } = fixture();
  const before = structuredClone(doc);
  const { document, mathLabels } = planMathLabels(doc, JSON.stringify({ styles }));
  expect(doc).toEqual(before);
  const shapes = shapesOf(document);
  expect(shapes[0]).toEqual(graph);
  expect(shapes[1]).toMatchObject({ ...shapesOf(doc)[1], props: { blocks: [{ children: [
    { id: "m_ptName", tex: "\\mathrm{A}_1", color: "#111111", altText: "点" },
  ] }] } });
  expect(hydrateGraphSpecWithOwnedLabelTexts(graph, shapes)).toMatchObject({
    axes: { xLabel: "x", originLabel: "\\mathrm{O}" },
    points: [{ ...graph.props.spec.points![0], label: "\\mathrm{A}_1" }],
    annotations: [{ text: "\\theta" }], curves: [{ expr: "x^2", exprTex: "x^{2}", label: "y=x^2" }],
  });
  const expected = structuredClone(solid);
  expected.props.spec.annotations[1].labelTex = "h";
  expect(shapes.at(-1)).toEqual(expected);
  expect(mathLabels.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ shapeId: "flat", reason: "ambiguous" }),
    expect.objectContaining({ shapeId: "solid", annotationId: "p", reason: "ambiguous" }),
    expect.objectContaining({ shapeId: "angle", reason: "unsupported-symbol" }),
    expect.objectContaining({ shapeId: "solid", annotationId: "symbol", reason: "unsupported-symbol" }),
    expect.objectContaining({ shapeId: "equation", kind: "curve", status: "review" }),
  ]));
  expect(planMathLabels(document, JSON.stringify({ styles })).document).toEqual(document);
});

it("limits changes to explicit roles, and never guesses on dual ownership", () => {
  const { doc, graph } = fixture();
  const { document, mathLabels } = planMathLabels(doc, '{"styles":{"axis":"italic"}}');
  expect(mathLabels.changed).toBe(1);
  expect(shapesOf(document)[1]).toEqual(shapesOf(doc)[1]);
  expect(mathLabels.generatedAxes).toEqual(["solid"]);
  graph.props.annotationTextShapeIdsByAnnotationId = { angle: "ptName" };
  const duplicate = planMathLabels(doc);
  expect(duplicate.mathLabels.entries.find(e => e.shapeId === "ptName")?.reason).toBe("multiple-owners");
  expect(shapesOf(duplicate.document)[1]).toEqual(shapesOf(doc)[1]);
});

it("makes an explicitly confirmed plain vertex editable math and updates only a verified 3D scene key", () => {
  const { doc, solid } = fixture();
  solid.props.previewAssetId = "image";
  solid.props.previewSourceHash = getGraph3DPreviewSourceHash(solid.props.spec);
  const { document, mathLabels } = planMathLabels(doc, selective);
  expect(mathLabels.changed).toBe(5);
  const shapes = shapesOf(document);
  expect(shapes[3]).toEqual(shapesOf(doc)[3]);
  expect(shapes[7]).toMatchObject({ parentId: "triangle", props: { blocks: [{ children: [
    { type: "mathInline", id: expect.any(String), tex: "\\mathrm{B}", display: "inline", color: "#141414", fontSize: 12, fontFamily: "serif" },
  ] }] } });
  const expected = structuredClone(solid);
  expected.props.spec.annotations[0].labelTex = "\\mathrm{P}_{n+1}";
  expected.props.spec.annotations[1].labelTex = "h";
  expected.props.previewSourceHash = getGraph3DPreviewSourceHash(expected.props.spec);
  expect(shapes.at(-1)).toEqual(expected);
  expect(planMathLabels(document, selective).document).toEqual(document);
  for (const hash of ["older", undefined]) {
    solid.props.previewSourceHash = hash;
    const result = shapesOf(planMathLabels(doc, selective).document).at(-1);
    expect(result).toMatchObject({ props: { previewAssetId: "image", previewSourceHash: hash } });
  }
});

it("does not guess from prose, alter coordinates, drop links, unprotect children or wrap a letter twice", () => {
  const { doc, graph, solid } = fixture();
  const shapes = shapesOf(doc);
  graph.locked = true;
  solid.hidden = true;
  shapes[6].locked = true;
  const other: OverlayShape[] = [
    label("japanese", { type: "text", text: "頂点 A" }), label("coord", "P(1,2)"),
    label("link", { type: "text", text: "D", reference: { kind: "document", id: "other" } }),
    label("already", "\\mathrm{A}_n"), label("custom", "\\mathbf{B}"),
    label("italic", "\\mathit{t}"), label("alpha", "α"), label("mark", { type: "text", text: "C", marks: ["bold"] }),
    { ...label("attached", "R"), anchor: { type: "shape", shapeId: "flat", dx: 1, dy: 3 } },
    { type: "geo", id: "inline", x: 2, y: 3, props: { geo: "triangle", label: "D", w: 80, h: 50,
      labelColor: "black", fill: "none", color: "black", dash: "solid", size: "s" } },
  ];
  shapes.push(...other);
  const targets = [...other.map(({ id }) => ({ shapeId: id, role: id === "italic" ? "variable" : "vertex" })),
    { shapeId: "axis" }, { shapeId: "ptName" }, { shapeId: "flat", role: "vertex" }, { shapeId: "solid", annotationId: "h" }];
  const plan = planMathLabels(doc, JSON.stringify({ styles, targets }));
  expect(plan.document).toEqual(doc);
  expect(plan.mathLabels.changed).toBe(0);
  expect(plan.mathLabels.entries.find(e => e.shapeId === "already")?.status).toBe("matching");
  expect(plan.mathLabels.entries.find(e => e.shapeId === "inline")?.reason).toBe("plain-only");
});

it("refuses unknown, duplicate or mistyped selections instead of styling other labels", () => {
  const { doc } = fixture();
  for (const input of ["{", '{"styles":{"var":"italic"}}', '{"targets":[]}', '{"targets":[{"shapeId":"absent"}]}',
    '{"targets":[{"shapeId":"solid"}]}', '{"targets":[{"shapeId":"axis"},{"shapeId":"axis"}]}']) {
    expect(() => planMathLabels(doc, input)).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
  }
});

it("preflights the proposed paper, validates the revision and round-trips through the portable CLI", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "sigma-labels-"));
  const f = path.join(dir, "図.sigma");
  const opts = path.join(dir, "labels.json");
  const run = (...args: string[]) => runSigma(["local", "math-labels", f, "--input-file", opts, ...args]);
  try {
    const { doc } = fixture();
    await writeFile(f, JSON.stringify(doc));
    await writeFile(opts, selective);
    const source = await readFile(f);
    const render = vi.spyOn(preview, "renderDocumentPreview").mockImplementation(async args => {
      const paper = (await args.load()).document;
      expect(getOverlayTextBlocksLabelText((shapesOf(paper)[1] as OverlayTextShape).props.blocks)).toBe("\\mathrm{A}_1");
      return { pageCount: 1, pageWidthMm: 210, pageHeightMm: 297, inspection: { issues: [], blocks: [],
        shapes: ["g", "solid"].map(id => ({ id, page: 1, x: 0, y: 0, left: 0, top: 0, right: 120 })),
      } };
    });
    const dry = await run("--dry-run", "--paper");
    expect(dry?.output, JSON.stringify(dry?.output)).toMatchObject({ ok: true, data: { dryRun: true, changed: false, wouldChange: true, mathLabels: { changed: 5 } } });
    expect(render).toHaveBeenCalledTimes(1);
    expect(await readFile(f)).toEqual(source);
    const rev = (r: typeof dry) => String((r!.output as { data: { file: { revision: number } } }).data.file.revision);
    await expect(run()).rejects.toMatchObject({ code: "REVISION_MISMATCH" });
    await expect(run("--revision", "0")).rejects.toMatchObject({ code: "REVISION_MISMATCH" });
    expect(await readFile(f)).toEqual(source);
    await expect(run("--dry-run", "--revision", "0")).rejects.toMatchObject({ code: "REVISION_MISMATCH" });
    await expect(run("--input", "{}", "--dry-run")).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(run("--revision", rev(dry), "--paper")).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const saved = await run("--revision", rev(dry));
    expect(saved?.output).toMatchObject({ ok: true, data: { changed: true, mathLabels: { changed: 5 } } });
    const changed = await readFile(f);
    expect(changed).not.toEqual(source);
    expect((await runSigma(["local", "read", f, "--full"]))?.output).toMatchObject({ ok: true, data: { file: { revision: Number(rev(saved)) } } });
    expect((await run("--revision", rev(saved)))?.output).toMatchObject({ ok: true, data: { changed: false } });
    expect(await readFile(f)).toEqual(changed);
    await expect(run("--revision", rev(dry))).rejects.toMatchObject({ code: "REVISION_MISMATCH" });
    const unknown = JSON.stringify({ ...doc, futureField: "keep" });
    await writeFile(f, unknown);
    await expect(run("--dry-run")).rejects.toMatchObject({ code: "DOCUMENT_UNSUPPORTED" });
    expect(await readFile(f, "utf8")).toBe(unknown);
    await writeFile(f, JSON.stringify(futureFigureDocument()));
    expect((await run("--dry-run"))?.output).toMatchObject({ ok: false, error: { code: "UNSUPPORTED_FIGURES" } });
  } finally {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  }
});

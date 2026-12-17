import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MAX_BLOCK_SPACE_AFTER_PX, normalizeOverlaySnapshot, overlayTextBlocksToInlineNodes, type OverlayShape } from "@/features/document";
import { resolveShapeAnchorPositions } from "@/features/drawing/anchor-position";
import { getShapeBounds } from "@/features/drawing/shape-bounds";
import { createSigmaDocAgentSession, executeSigmaDocAgentDraftTool } from "@/lib/ai/sigma-doc-agent-tools";
import { createBlankDocument } from "@/lib/blank-document";
import { findBlock } from "@/lib/document-tree";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { SigmaDocument } from "@/types/sigma-doc";
import { planBatch } from "./batch-plan";
import { applyCliDraftToDocument, CliDraftFileSchema, type CliDraftFile } from "./draft";
import type { SharedLibrary } from "./shared-library";

type TableShape = Extract<OverlayShape, { type: "tableShape" }>;
type GraphShape = Extract<OverlayShape, { type: "graph2dShape" }>;

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-batch-placement-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function fakeLibrary(document: SigmaDocument): SharedLibrary {
  return {
    run: async <T>(callback: () => Promise<T>): Promise<T> => callback(),
    node: async (fileId: string) => ({
      id: `node_${fileId}`,
      kind: "document",
      sharedDocumentId: fileId,
      state: "active",
      capabilities: { editDocument: true },
    }),
    snapshot: async () => ({ document, revision: 1, epoch: 1, role: "editor" }),
  } as unknown as SharedLibrary;
}

function createBaseDocument(): SigmaDocument {
  return parseSigmaDocument({
    ...createBlankDocument("図表配置"),
    content: [
      { id: "p_old", type: "paragraph", spaceAfterPx: 120, children: [{ type: "text", text: "元の位置" }] },
      { id: "p_table", type: "paragraph", children: [{ type: "text", text: "増減表の前" }] },
      { id: "p_graph", type: "paragraph", children: [{ type: "text", text: "グラフの前" }] },
      { id: "p_overlay", type: "paragraph", children: [{ type: "text", text: "重ねる段落" }] },
      { id: "h_target", type: "heading", level: 2, children: [{ type: "text", text: "見出し" }] },
    ],
  });
}

function insertFigures(base: SigmaDocument, graphHeight = 155): {
  document: SigmaDocument;
  tableShape: TableShape;
  graphShape: GraphShape;
} {
  const session = createSigmaDocAgentSession({ document: base, selectedId: null });
  const tableResult = executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
    targetId: "p_old",
    kind: "variation",
    criticalPoints: ["0"],
    intervalSigns: ["-", "+"],
    trends: ["down", "up"],
    criticalValues: ["0"],
    w: 260,
    h: 100,
  });
  expect(tableResult.ok, tableResult.message).toBe(true);
  const graphResult = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
    targetId: "p_old",
    kind: "cartesian",
    w: 225,
    h: graphHeight,
    viewBox: { xMin: "-2", xMax: "2", yMin: "-1", yMax: "4" },
    axes: { xLabel: "x", yLabel: "y" },
    curves: [{ id: "curve_1", expr: "x^2", mode: "yOfX", label: "f(x)", color: "#123456", dash: "dashed" }],
    showFormulaLabels: true,
  });
  expect(graphResult.ok, graphResult.message).toBe(true);

  const document = parseSigmaDocument(session.draftDocument);
  const shapes = normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot).shapes;
  const tableShape = shapes.find((shape): shape is TableShape => shape.type === "tableShape");
  const graphShape = shapes.find((shape): shape is GraphShape => shape.type === "graph2dShape");
  if (!tableShape || !graphShape) {
    throw new Error("テスト用の図表を作成できませんでした。");
  }
  return { document, tableShape, graphShape };
}

function collectFigureGroupIds(shapes: readonly OverlayShape[], rootId: string): Set<string> {
  const ids = new Set([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const shape of shapes) {
      if (ids.has(shape.id)) continue;
      const parentId = shape.parentId;
      const anchorParentId = shape.anchor?.type === "shape" ? shape.anchor.shapeId : undefined;
      if ((parentId !== undefined && ids.has(parentId)) || (anchorParentId !== undefined && ids.has(anchorParentId))) {
        ids.add(shape.id);
        changed = true;
      }
    }
  }
  return ids;
}

function getTextShapeMathTex(shape: OverlayShape | undefined): string | undefined {
  if (!shape || shape.type !== "text") return undefined;
  const node = overlayTextBlocksToInlineNodes(shape.props.blocks).find((item) => item.type === "mathInline");
  return node?.type === "mathInline" ? node.tex : undefined;
}

function figureHeight(document: SigmaDocument, shapeId: string): number {
  const shapes = normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot).shapes;
  const groupIds = collectFigureGroupIds(shapes, shapeId);
  const relative = resolveShapeAnchorPositions(shapes.map((shape) => (
    shape.id === shapeId ? { ...shape, x: 0, y: 0, anchor: undefined } : shape
  )));
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const shape of relative) {
    if (!groupIds.has(shape.id)) continue;
    const bounds = getShapeBounds(shape);
    top = Math.min(top, bounds.y);
    bottom = Math.max(bottom, bounds.y + bounds.h);
  }
  return Math.ceil(bottom - top);
}

async function readReplayedDraft(manifestFile: string, fileId: string, document: SigmaDocument): Promise<{
  draft: CliDraftFile["draft"];
  replayed: SigmaDocument;
}> {
  const manifest = JSON.parse(await readFile(manifestFile, "utf8")) as {
    documents: Array<{ fileId: string; draftFile: string }>;
  };
  const entry = manifest.documents.find((item) => item.fileId === fileId);
  if (!entry) throw new Error(`manifest に ${fileId} がありません。`);
  const draftRecord = CliDraftFileSchema.parse(JSON.parse(await readFile(entry.draftFile, "utf8")));
  const replayed = parseSigmaDocument(JSON.parse(JSON.stringify(applyCliDraftToDocument(document, draftRecord.draft))));
  return { draft: draftRecord.draft, replayed };
}

it("plans and replays place_figure_after while preserving shape ids, graph labels, styles and anchors", async () => {
  const { document, tableShape, graphShape } = insertFigures(createBaseDocument());
  const beforeShapes = normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot).shapes;
  const graphLabels = beforeShapes.filter((shape) => shape.anchor?.type === "shape" && shape.anchor.shapeId === graphShape.id);
  expect(graphLabels.length).toBeGreaterThan(0);
  const curveBefore = graphShape.props.spec.curves.find((curve) => curve.id === "curve_1");
  expect(curveBefore).toMatchObject({
    id: "curve_1",
    expr: "x^2",
    mode: "yOfX",
    color: "#123456",
    dash: "dashed",
  });
  expect(curveBefore).not.toHaveProperty("label");
  const curveLabelId = graphShape.props.labelTextShapeIdsByCurveId?.curve_1;
  expect(curveLabelId).toBeDefined();
  const curveLabelBefore = beforeShapes.find((shape) => shape.id === curveLabelId);
  expect(curveLabelBefore).toEqual(expect.objectContaining({
    type: "text",
    anchor: expect.objectContaining({ type: "shape", shapeId: graphShape.id }),
  }));
  expect(getTextShapeMathTex(curveLabelBefore)).toBe("f(x)");
  const tablePropsBefore = structuredClone(tableShape.props);
  const graphPropsBefore = structuredClone(graphShape.props);
  const tableHeight = figureHeight(document, tableShape.id);
  const graphHeight = figureHeight(document, graphShape.id);

  const fileId = "file_placement";
  const plan = await planBatch(fakeLibrary(document), {
    documents: [{
      fileId,
      operations: [
        { tool: "place_figure_after", input: { shapeId: tableShape.id, targetId: "p_table" } },
        { tool: "place_figure_after", input: { shapeId: graphShape.id, targetId: "p_graph" } },
      ],
    }],
  }, path.join(directory, "plan"));

  expect(plan.status).toEqual({ [fileId]: "planned" });
  expect(plan.excluded).toEqual([]);
  const { draft, replayed } = await readReplayedDraft(plan.manifestFile, fileId, document);
  expect(draft.mutationOperations?.map((operation) => operation.operation)).toEqual([
    "updateOverlayShape",
    "updateOverlayShape",
  ]);

  const afterShapes = normalizeOverlaySnapshot(replayed.pageLayout?.overlay?.overlaySnapshot).shapes;
  const afterTable = afterShapes.find((shape): shape is TableShape => shape.id === tableShape.id && shape.type === "tableShape");
  const afterGraph = afterShapes.find((shape): shape is GraphShape => shape.id === graphShape.id && shape.type === "graph2dShape");
  expect(afterTable?.id).toBe(tableShape.id);
  expect(afterGraph?.id).toBe(graphShape.id);
  expect(afterTable?.anchor).toMatchObject({ type: "block", blockId: "p_table", dx: 0, dy: 24 });
  expect(afterGraph?.anchor).toMatchObject({ type: "block", blockId: "p_graph", dx: 0, dy: 24 });
  expect(afterTable?.props).toEqual(tablePropsBefore);
  expect(afterGraph?.props).toEqual(graphPropsBefore);
  const afterCurve = afterGraph?.props.spec.curves.find((curve) => curve.id === "curve_1");
  expect(afterCurve).toEqual(curveBefore);
  expect(afterCurve).toMatchObject({
    expr: "x^2",
    color: "#123456",
    dash: "dashed",
  });
  expect(afterCurve).not.toHaveProperty("label");
  expect(afterGraph?.props.labelTextShapeIdsByCurveId?.curve_1).toBe(curveLabelId);
  const afterCurveLabel = afterShapes.find((shape) => shape.id === curveLabelId);
  expect(afterCurveLabel).toEqual(curveLabelBefore);
  expect(afterCurveLabel?.anchor).toEqual(curveLabelBefore?.anchor);
  expect(getTextShapeMathTex(afterCurveLabel)).toBe("f(x)");

  for (const label of graphLabels) {
    const afterLabel = afterShapes.find((shape) => shape.id === label.id);
    expect(afterLabel).toEqual(label);
    expect(afterLabel?.anchor).toEqual(label.anchor);
  }

  const tableTarget = findBlock(replayed, "p_table");
  const graphTarget = findBlock(replayed, "p_graph");
  expect(tableTarget?.type).toBe("paragraph");
  expect(graphTarget?.type).toBe("paragraph");
  if (tableTarget?.type === "paragraph") {
    expect(tableTarget.spaceAfterPx).toBeGreaterThanOrEqual(tableHeight);
    expect(tableTarget.spaceAfterPx).toBeLessThanOrEqual(MAX_BLOCK_SPACE_AFTER_PX);
  }
  if (graphTarget?.type === "paragraph") {
    expect(graphTarget.spaceAfterPx).toBeGreaterThanOrEqual(graphHeight);
    expect(graphTarget.spaceAfterPx).toBeLessThanOrEqual(MAX_BLOCK_SPACE_AFTER_PX);
  }
});

it("fails closed on insufficient room and allows no reservation only when overlay is explicitly true", async () => {
  const { document, graphShape } = insertFigures(createBaseDocument(), 450);
  const required = figureHeight(document, graphShape.id);
  expect(required).toBeGreaterThan(MAX_BLOCK_SPACE_AFTER_PX);
  const fileId = "file_tall";

  const blocked = await planBatch(fakeLibrary(document), {
    documents: [{
      fileId,
      operations: [{ tool: "place_figure_after", input: { shapeId: graphShape.id, targetId: "p_overlay" } }],
    }],
  }, path.join(directory, "blocked"));
  expect(blocked.status[fileId]).toBe("excluded");
  expect(blocked.excluded).toEqual([expect.objectContaining({ fileId, reason: "INSUFFICIENT_SPACE" })]);

  const explicitFalse = await planBatch(fakeLibrary(document), {
    documents: [{
      fileId,
      operations: [{ tool: "place_figure_after", input: { shapeId: graphShape.id, targetId: "p_overlay", overlay: false } }],
    }],
  }, path.join(directory, "explicit-false"));
  expect(explicitFalse.status[fileId]).toBe("excluded");
  expect(explicitFalse.excluded).toEqual([expect.objectContaining({ fileId, reason: "INSUFFICIENT_SPACE" })]);

  const overlay = await planBatch(fakeLibrary(document), {
    documents: [{
      fileId,
      operations: [{ tool: "place_figure_after", input: { shapeId: graphShape.id, targetId: "p_overlay", overlay: true } }],
    }],
  }, path.join(directory, "overlay"));
  expect(overlay.status[fileId]).toBe("planned");
  expect(overlay.excluded).toEqual([]);
  const { replayed } = await readReplayedDraft(overlay.manifestFile, fileId, document);
  const target = findBlock(replayed, "p_overlay");
  expect(target?.type).toBe("paragraph");
  if (target?.type === "paragraph") {
    expect(target.spaceAfterPx).toBeUndefined();
  }
  const afterGraph = normalizeOverlaySnapshot(replayed.pageLayout?.overlay?.overlaySnapshot).shapes
    .find((shape) => shape.id === graphShape.id);
  expect(afterGraph?.anchor).toMatchObject({ type: "block", blockId: "p_overlay" });
});

it("rejects invalid targets, unsupported figures and explicitly insufficient reservations", async () => {
  const { document, graphShape } = insertFigures(createBaseDocument());
  const graphLabel = normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot).shapes.find((shape) => shape.type === "text");
  expect(graphLabel).toBeDefined();
  const fileId = "file_invalid";
  const cases = [
    { name: "heading", input: { shapeId: graphShape.id, targetId: "h_target" }, reason: "INVALID_OPERATION" },
    { name: "missing", input: { shapeId: graphShape.id, targetId: "missing" }, reason: "INVALID_OPERATION" },
    { name: "small-space", input: { shapeId: graphShape.id, targetId: "p_graph", spaceAfterPx: 10 }, reason: "INSUFFICIENT_SPACE" },
    { name: "unsupported-shape", input: { shapeId: graphLabel!.id, targetId: "p_graph" }, reason: "UNSUPPORTED_OPERATION" },
  ] as const;

  for (const testCase of cases) {
    const plan = await planBatch(fakeLibrary(document), {
      documents: [{
        fileId,
        operations: [{ tool: "place_figure_after", input: testCase.input }],
      }],
    }, path.join(directory, testCase.name));
    expect(plan.status[fileId], testCase.name).toBe("excluded");
    expect(plan.excluded[0], testCase.name).toMatchObject({ fileId, reason: testCase.reason });
  }
});

import { describe, expect, it } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { createSigmaDocAgentSession, executeSigmaDocAgentDraftTool, type SigmaDocAgentDraftToolName } from "@/lib/ai/sigma-doc-agent-tools";
import { cloneOverlayShapesForPaste, createOverlayClipboardPayload } from "@/lib/editor-clipboard";
import { deriveChartData, normalizeOverlaySnapshot, type Graph3DSpec, type OverlayShape, type SigmaDocument } from "@/features/document";
import { buildInsertShape } from "@/components/editor/overlay-canvas/shapes/create-shape";
import { getGraph3DPreviewSourceHash, type InsertTool } from "@/features/drawing";
import { createId } from "@/lib/id";
import { repairIdsForSharing } from "./shareable-ids";
import { collectIds, SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as ObjectValue;
const share = (document: unknown) => {
  const shared = new SharedDocument();
  shared.initialize(json(document), { sharedDocumentId: "shared", epoch: 1 });
  return shared;
};
const shapes = (document: SigmaDocument) => normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot).shapes;

/** What approving the AI's insertion writes: the tool's own result on the current document. */
function insertWithAi(document: SigmaDocument, tool: SigmaDocAgentDraftToolName, args: object): SigmaDocument {
  const targetId = document.content[0].id;
  const session = createSigmaDocAgentSession({ document, selectedId: targetId });
  const result = executeSigmaDocAgentDraftTool(session, tool, { targetId, ...args });
  if (!result.ok) throw new Error(result.message);
  return session.draftDocument;
}
function write(shared: SharedDocument, change: (document: SigmaDocument) => SigmaDocument): SigmaDocument {
  const current = parseSigmaDocument(shared.project());
  shared.change(json(current), json(change(current)));
  return parseSigmaDocument(shared.project());
}

const FIGURES: [string, SigmaDocAgentDraftToolName, object][] = [
  ["table", "draft_insert_table", { cells: [["a", "b"], ["1", "2"]] }],
  ["variation table", "draft_insert_table", { kind: "variation", criticalPoints: ["1"], derivativeSigns: ["+", "-"], criticalValues: ["2"] }],
  ["graph", "draft_insert_graph", { curves: [{ id: "f", expr: "x^2", label: "f" }], points: [{ id: "P", x: "1", y: "1", label: "P" }] }],
  ["3D figure", "draft_insert_graph3d", { preset: "revolution" }],
];

describe("inserting into a shared document", () => {
  it.each(FIGURES)("a second %s is added beside the first", (_, tool, args) => {
    const shared = share(createBlankDocument("共有"));
    const first = write(shared, (document) => insertWithAi(document, tool, args));
    const second = write(shared, (document) => insertWithAi(document, tool, args));
    expect(shapes(second)).toHaveLength(shapes(first).length * 2);
    expect(shapes(second).slice(0, shapes(first).length)).toEqual(shapes(first));
  });

  it.each([
    ["of the figure as it is", (spec: Graph3DSpec) => getGraph3DPreviewSourceHash(spec), (spec: Graph3DSpec) => getGraph3DPreviewSourceHash(spec)],
    ["from before a change", () => "v2:fnv1a32:00000000", () => "v2:fnv1a32:00000000"],
    ["with no date", () => undefined, () => undefined],
  ])("a 3D figure's picture %s is still that once its parts are renamed", (_, written, expected) => {
    const shared = share(createBlankDocument("共有"));
    const result = write(shared, (document) => {
      const next = insertWithAi(document, "draft_insert_graph3d", { preset: "revolution" });
      const overlay = next.pageLayout!.overlay!;
      const snapshot = normalizeOverlaySnapshot(overlay.overlaySnapshot);
      return { ...next, pageLayout: { ...next.pageLayout!, overlay: { ...overlay, overlaySnapshot: {
        ...snapshot, shapes: snapshot.shapes.map((shape) => shape.type === "graph3dShape"
          ? { ...shape, props: { ...shape.props, previewSourceHash: written(shape.props.spec) } }
          : shape),
      } } } };
    });
    const [figure] = shapes(result);
    if (figure?.type !== "graph3dShape") throw new Error("no 3D figure");
    expect(figure.props.spec.objects[0].id).toBe(`${figure.id}_solid_revolution`);
    expect(figure.props.previewSourceHash).toBe(expected(figure.props.spec));
  });

  it.each([
    ...FIGURES,
    ["named paragraph", "draft_insert_body_content", { blocks: [{ type: "paragraph", id: "s1", children: [{ type: "text", text: "本文" }] }] }],
    ["named problem", "draft_create_problem_content", { id: "problem_1", prompt: ["問題"], solution: ["解答"] }],
    ["named shape", "draft_insert_shape", { id: "ai_note", kind: "rectangle", text: "A", x: 10, y: 10 }],
  ] as typeof FIGURES)("a %s can be inserted again after it was deleted", (_, tool, args) => {
    const blank = createBlankDocument("共有");
    const shared = share(blank);
    const first = write(shared, (document) => insertWithAi(document, tool, args));
    write(shared, (document) => ({ ...document, content: blank.content, pageLayout: blank.pageLayout }));
    const again = write(shared, (document) => insertWithAi(document, tool, args));
    expect(again.content).toHaveLength(first.content.length);
    expect(shapes(again).map((shape) => shape.type)).toEqual(shapes(first).map((shape) => shape.type));
    expect(JSON.stringify(again).length).toBeGreaterThanOrEqual(JSON.stringify(first).length);
  });

  it("a pasted 3D figure keeps its own parts connected", () => {
    const shared = share(insertWithAi(createBlankDocument("共有"), "draft_insert_graph3d", { preset: "revolution" }));
    const pasted = write(shared, (document) => {
      const snapshot = normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot);
      const copy = cloneOverlayShapesForPaste(createOverlayClipboardPayload(snapshot.shapes, snapshot.assets));
      return { ...document, pageLayout: { ...document.pageLayout!, overlay: { ...document.pageLayout!.overlay, overlaySnapshot: {
        ...snapshot, shapes: [...snapshot.shapes, ...copy.shapes], assets: { ...snapshot.assets, ...copy.assets },
      } } } };
    });
    const [source, copy] = shapes(pasted).flatMap((shape) => shape.type === "graph3dShape" ? [shape.props.spec] : []);
    expect(copy.objects.map((object) => object.id)).not.toEqual(source.objects.map((object) => object.id));
    const objectIds = copy.objects.map((object) => object.id);
    for (const region of copy.regions) if (region.kind === "objectIntersection") {
      expect(region.objectIds.length).toBeGreaterThan(0);
      for (const id of region.objectIds) expect(objectIds).toContain(id);
    }
  });

  it("a chart can be drawn from a table and keeps its series colours", () => {
    const shared = share(insertWithAi(createBlankDocument("共有"), "draft_insert_table", { cells: [["", "b"], ["1", "2"]] }));
    const result = write(shared, (document) => {
      const snapshot = normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot);
      const table = snapshot.shapes[0];
      if (table.type !== "tableShape") throw new Error("no table");
      const column = table.props.table.columns[1].id;
      const spec = { version: 1, kind: "bar", orientation: "columns", headerRow: true, labelColumn: true, legend: true, seriesColors: { [column]: "#ff0000" } } as never;
      const chart = { id: "chart_1", type: "chartShape", x: 0, y: 0, rotation: 0, props: { w: 200, h: 120, spec, sourceTableShapeId: table.id, dataSnapshot: deriveChartData(table.props.table, spec) } } as never;
      return { ...document, pageLayout: { ...document.pageLayout!, overlay: { ...document.pageLayout!.overlay, overlaySnapshot: { ...snapshot, shapes: [...snapshot.shapes, chart] } } } };
    });
    const chart = shapes(result).find((shape) => shape.type === "chartShape")!;
    if (chart.type !== "chartShape") throw new Error("no chart");
    expect(chart.props.spec.seriesColors[chart.props.dataSnapshot.series[0].id]).toBe("#ff0000");
  });

  it("sharing starts for a document that already has two AI graphs", () => {
    const [, , tool, args] = ["", ...FIGURES[2]] as [string, string, SigmaDocAgentDraftToolName, object];
    const local = insertWithAi(insertWithAi(createBlankDocument("端末"), tool, args), tool, args);
    expect(() => share(local)).toThrow("DUPLICATE_ID");
    expect(shapes(parseSigmaDocument(share(repairIdsForSharing(json(local)).document).project()))).toHaveLength(shapes(local).length);
  });
});

/** What drawing a figure with an insert tool writes: a new shape beside the others. */
function drawWith(tool: Omit<InsertTool, "kind">) {
  return (document: SigmaDocument): SigmaDocument => {
    const shape = buildInsertShape({ kind: "insert", ...tool } as InsertTool, { x: 40, y: 400 }, { x: 340, y: 640 }, createId("overlay_shape"));
    if (!shape) throw new Error(`nothing drawn for ${tool.command}`);
    const snapshot = normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot);
    return { ...document, pageLayout: { ...document.pageLayout!, overlay: { ...document.pageLayout?.overlay, overlaySnapshot: { ...snapshot, shapes: [...snapshot.shapes, shape] } } } };
  };
}
const added = (document: SigmaDocument, base: SigmaDocument) => {
  const existing = new Set(shapes(base).map((shape) => shape.id));
  return shapes(document).filter((shape) => !existing.has(shape.id));
};
const partIds = (shape: OverlayShape) => [...collectIds(json(shape.props)).keys()];

/**
 * Two devices that last synced the same material each add something while they cannot see the other
 * (one is offline, or both write at once). The server takes both updates, in either order.
 */
function insertOnTwoDevices(base: SigmaDocument, insert: (document: SigmaDocument) => SigmaDocument) {
  const snapshot = share(base).snapshot();
  const vector = new SharedDocument(snapshot).vector();
  const devices = [0, 1].map(() => {
    const device = new SharedDocument(snapshot);
    const written = write(device, insert);
    return { written, update: device.difference(vector) };
  });
  const servers = [devices, [...devices].reverse()].map((order) => {
    const server = new SharedDocument(snapshot);
    for (const { update } of order) {
      server.prepareUpdate(update, parseSigmaDocument).destroy();
      server.applyUpdate(update);
    }
    return parseSigmaDocument(server.project());
  });
  return { devices: devices.map(({ written }) => written), servers };
}

const TEMPLATES: [string, (document: SigmaDocument) => SigmaDocument][] = [
  ...FIGURES.map(([name, tool, args]) => [`the AI's ${name}`, (document: SigmaDocument) => insertWithAi(document, tool, args)] as [string, (document: SigmaDocument) => SigmaDocument]),
  ...(["surface", "tricylinder", "sphereTetrahedron"] as const).map((preset) => [`the AI's 3D figure (${preset})`, (document: SigmaDocument) => insertWithAi(document, "draft_insert_graph3d", { preset })] as [string, (document: SigmaDocument) => SigmaDocument]),
  ...(["revolution", "surface", "tricylinder", "sphereTetrahedron"] as const).map((graph3dPreset) => [`a drawn 3D figure (${graph3dPreset})`, drawWith({ command: "graph3d", graph3dPreset })] as [string, (document: SigmaDocument) => SigmaDocument]),
  ...(["sine", "cosine", "quadratic", "line", "parametric", "numberLine"] as const).map((graphPreset) => [`a drawn graph (${graphPreset})`, drawWith({ command: "graph", graphPreset })] as [string, (document: SigmaDocument) => SigmaDocument]),
];

describe("two devices inserting into one shared document", () => {
  // A figure already on the page: the overlay exists on both devices before they write.
  const base = insertWithAi(createBlankDocument("共有"), "draft_insert_shape", { kind: "rectangle", text: "A", x: 10, y: 10 });

  it.each(TEMPLATES)("both keep every part of %s", (_, insert) => {
    const { devices, servers } = insertOnTwoDevices(base, insert);
    const written = devices.flatMap((document) => added(document, base));
    expect(written.length).toBeGreaterThanOrEqual(2);
    for (const server of servers) {
      expect(added(server, base)).toHaveLength(written.length);
      for (const shape of written) expect(shapes(server).find(({ id }) => id === shape.id)).toEqual(shape);
    }
  });

  it.each(TEMPLATES)("%s is written with parts named under its own id", (_, insert) => {
    const shared = share(base);
    for (const shape of added(write(shared, insert), base)) {
      for (const id of partIds(shape)) expect(id.startsWith(`${shape.id}_`) || /[0-9a-f]{8}-[0-9a-f]{4}-/.test(id)).toBe(true);
    }
  });

  it("a figure written again under the template's ids keeps the parts it was given", () => {
    const shared = share(base);
    const current = parseSigmaDocument(shared.project());
    const inserted = drawWith({ command: "graph3d", graph3dPreset: "revolution" })(current);
    shared.change(json(current), json(inserted));
    const first = parseSigmaDocument(shared.project());
    // An editor that has not taken the new names yet writes its own copy once more.
    shared.change(json(first), json(inserted));
    expect(shapes(parseSigmaDocument(shared.project()))).toEqual(shapes(first));
    expect(shared.doc.getMap("deleted").size).toBe(0);
  });

  it("what the document already had keeps its ids, and minted ids are written as they are", () => {
    const local = drawWith({ command: "graph3d", graph3dPreset: "revolution" })(base);
    const shared = share(local);
    const [figure] = added(parseSigmaDocument(shared.project()), base);
    expect(partIds(figure)).toContain("solid_revolution");
    const edited = write(shared, (document) => {
      const snapshot = normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot);
      return { ...document, pageLayout: { ...document.pageLayout!, overlay: { ...document.pageLayout!.overlay, overlaySnapshot: {
        ...snapshot, shapes: snapshot.shapes.map((shape) => shape.type === "graph3dShape"
          ? { ...shape, props: { ...shape.props, spec: { ...shape.props.spec, parameters: shape.props.spec.parameters.map((parameter) => ({ ...parameter, value: 0.2 })) } } }
          : shape),
      } } } };
    });
    expect(partIds(added(edited, base)[0])).toEqual(partIds(figure));
    const table = drawWith({ command: "table" });
    const before = parseSigmaDocument(shared.project());
    const drawn = table(before);
    shared.change(json(before), json(drawn));
    expect(added(parseSigmaDocument(shared.project()), edited)).toEqual(added(drawn, edited));
  });
});

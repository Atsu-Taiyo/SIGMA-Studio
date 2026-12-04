import { describe, expect, it } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { createSigmaDocAgentSession, executeSigmaDocAgentDraftTool, type SigmaDocAgentDraftToolName } from "@/lib/ai/sigma-doc-agent-tools";
import { cloneOverlayShapesForPaste, createOverlayClipboardPayload } from "@/lib/editor-clipboard";
import { deriveChartData, normalizeOverlaySnapshot, type SigmaDocument } from "@/features/document";
import { repairIdsForSharing } from "./shareable-ids";
import { SharedDocument } from "./shared-document";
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

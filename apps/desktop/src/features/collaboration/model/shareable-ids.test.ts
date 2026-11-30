import { expect, it } from "vitest";
import { SharedDocument } from "./shared-document";
import { repairIdsForSharing } from "./shareable-ids";
import type { ObjectValue, Value } from "./value";

const math = (id: string): ObjectValue => ({ type: "mathInline", id, tex: "x" });
const paragraph = (id: string, ...children: Value[]): ObjectValue => ({ type: "paragraph", id, children: [{ type: "text", text: id }, ...children] });
function table(shapeId: string, first: Value, second: Value): ObjectValue {
  return { id: shapeId, type: "tableShape", x: 0, y: 0, rotation: 0, props: { w: 200, h: 60, table: {
    version: 1, kind: "plain",
    columns: [{ id: "column_0", width: { mode: "auto" } }, { id: "column_1", width: { mode: "auto" } }],
    rows: [{ id: "row_0", height: { mode: "auto" } }, { id: "row_1", height: { mode: "auto" } }],
    cells: [
      { id: "cell_0_0", rowId: "row_0", columnId: "column_0", content: [first] },
      { id: "cell_1_1", rowId: "row_1", columnId: "column_1", content: [second] },
    ],
    grid: { borderColor: "#111827", borderWidth: 1, lineOverrides: [
      { axis: "horizontal", beforeRowId: "row_1", style: { visible: false } },
      { axis: "vertical", beforeColumnId: "column_1", style: { visible: false } },
    ] },
    defaultCellStyle: {},
  } } };
}
/**
 * The shape a problem-library import leaves behind: extension rows named after the problem or formula
 * they point at, tables that all use the same track IDs, and element numbers shared between shapes
 * and the text inside tables.
 */
function importedDocument(): ObjectValue {
  return {
    docId: "doc", version: "2.0",
    content: [
      { type: "problem", id: "problem_a", blocks: [paragraph("p_a", math("native_math_1"))] },
      { type: "problem", id: "problem_b", blocks: [paragraph("p_b")] },
    ],
    pageLayout: { overlay: { overlaySnapshot: { version: 1, assets: {},
      shapes: [
        table("shape_1", paragraph("t1_a"), paragraph("element_7")),
        table("shape_2", paragraph("element_8", math("element_9")), paragraph("t2_b")),
        { id: "chart_2", type: "chartShape", x: 0, y: 0, rotation: 0, props: { sourceTableShapeId: "shape_2",
          spec: { seriesColors: { column_1: "#f00", "row_1:甲": "#0f0", other: "#00f" } },
          dataSnapshot: { labels: [], series: [{ name: "系列", values: [1] }] } } },
        { id: "element_7", type: "line", x: 0, y: 0, rotation: 0, props: { w: 10, h: 0 } },
        { id: "element_8", type: "graph2dShape", x: 0, y: 0, rotation: 0, props: { spec: { curves: [{ id: "element_9", expr: "x" }] } } },
      ],
      extensions: {
        "sigma.library-source": { version: 1,
          nativeProblemMapping: [{ id: "problem_a", ordinal: 1, areas: [] }, { id: "problem_gone", ordinal: 2, areas: [] }],
          outputRefs: [{ id: "native_math_1", blockId: "p_a", kind: "math" }],
          sections: [{ id: "section_1", title: "節" }],
        },
        "sigma.font-references": [{ family: "Noto" }],
      },
    } } },
  };
}
function ids(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((child) => ids(child, found));
  else if (value && typeof value === "object") {
    const id = (value as { id?: unknown }).id;
    if (typeof id === "string") found.push(id);
    Object.values(value).forEach((child) => ids(child, found));
  }
  return found;
}
type Snapshot = { shapes: { id: string; props: Record<string, never> }[]; extensions: Record<string, Record<string, Record<string, unknown>[]>> };
const snapshot = (document: ObjectValue) => (document as never as { pageLayout: { overlay: { overlaySnapshot: Snapshot } } }).pageLayout.overlay.overlaySnapshot;
type TableSpec = { columns: { id: string }[]; rows: { id: string }[]; cells: { id: string; rowId: string; columnId: string; content: { id: string; children: { id?: string }[] }[] }[]; grid: { lineOverrides: Record<string, string>[] } };
const spec = (document: ObjectValue, index: number) => snapshot(document).shapes[index].props.table as never as TableSpec;

it("an imported document cannot be shared as it is, and can once its repeated IDs are repaired", () => {
  const source = importedDocument();
  expect(() => new SharedDocument().initialize(structuredClone(source), { sharedDocumentId: "shared", epoch: 1 })).toThrow("DUPLICATE_ID");

  const repaired = repairIdsForSharing(source);
  // 2 mapping rows + 1 output reference; 6 track and cell IDs of the second table + 3 paragraphs and formulas.
  expect(repaired).toMatchObject({ references: 3, renamedIds: 9 });
  const all = ids(repaired.document);
  expect(new Set(all).size).toBe(all.length);
  const shared = new SharedDocument();
  shared.initialize(repaired.document, { sharedDocumentId: "shared", epoch: 1 });
  expect(shared.project()).toEqual(repaired.document);
  shared.destroy();
  // The caller's document is left as it was.
  expect(source).toEqual(importedDocument());
});

it("an extension row names what it points at without claiming that ID, and its whole list is renamed alike", () => {
  const { document } = repairIdsForSharing(importedDocument());
  const source = snapshot(document).extensions["sigma.library-source"];
  expect(source.nativeProblemMapping).toEqual([{ refId: "problem_a", ordinal: 1, areas: [] }, { refId: "problem_gone", ordinal: 2, areas: [] }]);
  expect(Object.keys(source.nativeProblemMapping[0])[0]).toBe("refId");
  expect(source.outputRefs).toEqual([{ refId: "native_math_1", blockId: "p_a", kind: "math" }]);
  // A list whose IDs name nothing else is not touched.
  expect(source.sections).toEqual([{ id: "section_1", title: "節" }]);
  expect((document.content as { id: string }[]).map((block) => block.id)).toEqual(["problem_a", "problem_b"]);
});

it("the first table keeps its IDs and a later table's cells, borders and chart follow its new ones", () => {
  const { document } = repairIdsForSharing(importedDocument());
  expect(spec(document, 0)).toMatchObject({ columns: [{ id: "column_0" }, { id: "column_1" }], rows: [{ id: "row_0" }, { id: "row_1" }], cells: [{ id: "cell_0_0" }, { id: "cell_1_1" }] });
  const second = spec(document, 1);
  expect(second.columns.map((column) => column.id)).toEqual(["shape_2_column_0", "shape_2_column_1"]);
  expect(second.rows.map((row) => row.id)).toEqual(["shape_2_row_0", "shape_2_row_1"]);
  expect(second.cells.map((cell) => [cell.id, cell.rowId, cell.columnId])).toEqual([
    ["shape_2_cell_0_0", "shape_2_row_0", "shape_2_column_0"], ["shape_2_cell_1_1", "shape_2_row_1", "shape_2_column_1"],
  ]);
  expect(second.grid.lineOverrides.map((override) => override.beforeRowId ?? override.beforeColumnId)).toEqual(["shape_2_row_1", "shape_2_column_1"]);
  const chart = snapshot(document).shapes[2];
  expect((chart.props.spec as never as { seriesColors: Record<string, string> }).seriesColors).toEqual({ shape_2_column_1: "#f00", "shape_2_row_1:甲": "#0f0", other: "#00f" });
});

it("a shape and a graph's curve keep their IDs; the text inside a table that repeats them gets a new one", () => {
  const { document } = repairIdsForSharing(importedDocument());
  expect(snapshot(document).shapes.map((shape) => shape.id)).toEqual(["shape_1", "shape_2", "chart_2", "element_7", "element_8"]);
  expect((snapshot(document).shapes[4].props.spec as never as { curves: { id: string }[] }).curves[0].id).toBe("element_9");
  expect(spec(document, 0).cells.map((cell) => cell.content[0].id)).toEqual(["t1_a", "shape_1_element_7"]);
  expect(spec(document, 1).cells.map((cell) => cell.content[0].id)).toEqual(["shape_2_element_8", "t2_b"]);
  expect(spec(document, 1).cells[0].content[0].children[1].id).toBe("shape_2_element_9");
});

it("the same document always gets the same IDs, and a document without repeats is returned untouched", () => {
  expect(repairIdsForSharing(importedDocument())).toEqual(repairIdsForSharing(importedDocument()));
  const { document } = repairIdsForSharing(importedDocument());
  expect(repairIdsForSharing(document)).toEqual({ document, references: 0, renamedIds: 0 });
  expect(repairIdsForSharing(document).document).toBe(document);
});

it("a new ID that is already taken gets a suffix", () => {
  const source = importedDocument();
  (source.content as ObjectValue[]).push(paragraph("shape_2_column_0"));
  const all = ids(repairIdsForSharing(source).document);
  expect(new Set(all).size).toBe(all.length);
  expect(all).toContain("shape_2_column_0_2");
});

it("IDs it cannot follow are left alone, so the document stays unshareable instead of losing a reference", () => {
  const source = importedDocument();
  // Two top-level blocks with one ID: nothing here knows which one the rest of the document means.
  (source.content as ObjectValue[]).push(paragraph("p_b"));
  const { document } = repairIdsForSharing(source);
  expect((document.content as { id: string }[]).map((block) => block.id)).toEqual(["problem_a", "problem_b", "p_b"]);
  expect(() => new SharedDocument().initialize(document, { sharedDocumentId: "shared", epoch: 1 })).toThrow("DUPLICATE_ID");
});

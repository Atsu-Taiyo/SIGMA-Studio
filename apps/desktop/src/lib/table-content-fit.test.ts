import { describe, expect, it } from "vitest";
import type { OverlayTableShape, SigmaTableSpec } from "@/features/document";
import { createVariationTableSpec } from "@/components/editor/overlay-canvas/shapes/table";
import { createSigmaDocAgentSession, createTableSpecFromAiToolArgs, executeSigmaDocAgentDraftTool } from "@/lib/ai/sigma-doc-agent-tools";
import { createBlankDocument } from "@/lib/blank-document";
import { ptToPx } from "@/lib/font-size-units";
import { DEFAULT_MATH_RENDER_ENVIRONMENT } from "@/lib/math-environment";
import { measureTexBoxEm } from "@/features/rendering/adapters";
import { fitTableColumnsToContent, measureTableColumnContentWidths, tableMinimumWidth } from "./table-content-fit";

import type { SigmaTableTrackSize as Track } from "@/features/document";
/** The least width a column track asks for. */
const least = (track: Track) => track.mode === "fixed" ? track.value : track.min ?? 0;

/** `f'(x)` as a cell draws it (15pt), with the cell's padding on both sides. */
const LABEL = Math.ceil(measureTexBoxEm("f'(x)", DEFAULT_MATH_RENDER_ENVIRONMENT).widthEm * ptToPx(15) + 16);

function table(min: number): SigmaTableSpec {
  return createTableSpecFromAiToolArgs({
    kind: "variation", columns: [{ width: { mode: "auto", min, max: 110 } }],
    cells: [["x", "-\\infty", "", "1", "", "\\infty"], ["f'(x)", "", "-", "0", "+", ""], ["f(x)", "", "", "-1", "", ""]],
  });
}

describe("columns as wide as what is in them, for tables as they are made", () => {
  it("raises the label column of a variation table to f'(x), and narrows nothing", () => {
    const before = table(48);
    expect(least(before.columns[0].width)).toBe(48);
    const after = fitTableColumnsToContent(before);
    expect(least(after.columns[0].width)).toBeGreaterThanOrEqual(LABEL);
    after.columns.forEach((column, index) => expect(least(column.width)).toBeGreaterThanOrEqual(least(before.columns[index].width)));
    expect(fitTableColumnsToContent(after)).toBe(after);
  });

  it("makes the editor's variation table with room for f'(x)", () => {
    const made = createVariationTableSpec();
    expect(least(made.columns[0].width)).toBeGreaterThanOrEqual(LABEL);
    expect(measureTableColumnContentWidths(made)[0]).toBeLessThanOrEqual(least(made.columns[0].width));
  });

  it("makes the AI's variation table with room for f'(x), and a shape wide enough for all of its columns", () => {
    const session = createSigmaDocAgentSession({ document: createBlankDocument("note"), selectedId: null });
    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
      kind: "variation", criticalPoints: ["-\\frac{3}{2}", "1"], intervalSigns: ["+", "-", "+"], trends: ["up", "down", "up"], criticalValues: ["\\frac{27}{4}", "-2"],
    });
    expect(result.ok).toBe(true);
    const shape = session.draftDocument.pageLayout!.overlay!.overlaySnapshot!.shapes.find(s => s.type === "tableShape") as OverlayTableShape;
    const widths = measureTableColumnContentWidths(shape.props.table);
    shape.props.table.columns.forEach((column, index) => expect(least(column.width)).toBeGreaterThanOrEqual(widths[index]));
    expect(least(shape.props.table.columns[0].width)).toBeGreaterThanOrEqual(LABEL);
    expect(shape.props.w).toBeGreaterThanOrEqual(tableMinimumWidth(shape.props.table));
  });

  it("keeps the widths a caller gives", () => {
    const session = createSigmaDocAgentSession({ document: createBlankDocument("note"), selectedId: null });
    executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
      cells: [["f'(x)", "1"], ["f(x)", "2"]], columns: [{ width: { mode: "fixed", value: 40 } }, { width: { mode: "auto", min: 30 } }],
    });
    const shape = session.draftDocument.pageLayout!.overlay!.overlaySnapshot!.shapes.find(s => s.type === "tableShape") as OverlayTableShape;
    expect(shape.props.table.columns.map(column => column.width)).toEqual([{ mode: "fixed", value: 40 }, { mode: "auto", min: 30 }]);
  });

  it("leaves a table already in a material as it was saved, also when its cells are rewritten", () => {
    const saved = table(48);
    const rebuilt = createTableSpecFromAiToolArgs({ cells: [["x", "-\\infty", "", "2", "", "\\infty"], ["f'(x)", "", "+", "0", "-", ""], ["f(x)", "", "", "4", "", ""]] }, saved);
    expect(rebuilt.columns[0].width).toEqual(saved.columns[0].width);
    expect(least(rebuilt.columns[0].width)).toBe(48);
  });
});

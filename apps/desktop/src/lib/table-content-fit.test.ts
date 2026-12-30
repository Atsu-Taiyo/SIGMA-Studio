import { describe, expect, it } from "vitest";
import type { OverlayTableShape, SigmaTableSpec } from "@/features/document";
import { AI_TEX_DEFAULT_SIZES } from "@/lib/ai/ai-insertion-typography";
import { createSigmaDocAgentSession, createTableSpecFromAiToolArgs, executeSigmaDocAgentDraftTool } from "@/lib/ai/sigma-doc-agent-tools";
import { createBlankDocument } from "@/lib/blank-document";
import { ptToPx } from "@/lib/font-size-units";
import { DEFAULT_MATH_RENDER_ENVIRONMENT } from "@/lib/math-environment";
import { measureTexBoxEm } from "@/features/rendering/adapters";
import { fitTableColumnsToContent, fitTableRowsToContent, measureTableColumnContentWidths, tableMinimumHeight, tableMinimumWidth } from "./table-content-fit";

import type { SigmaTableTrackSize as Track } from "@/features/document";
/** The least width a column track asks for. */
const least = (track: Track) => track.mode === "fixed" ? track.value : track.min ?? 0;

/** `f'(x)` as a cell draws it at `pt`, with the cell's padding on both sides. */
const labelWidth = (pt: number) => Math.ceil(measureTexBoxEm("f'(x)", DEFAULT_MATH_RENDER_ENVIRONMENT).widthEm * ptToPx(pt) + 16);
const LABEL = labelWidth(15);
const TEX_LABEL = labelWidth(AI_TEX_DEFAULT_SIZES.table);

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

  it("makes the AI's variation table with room for f'(x), and a shape wide enough for all of its columns", () => {
    const session = createSigmaDocAgentSession({ document: createBlankDocument("note"), selectedId: null });
    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
      kind: "variation", criticalPoints: ["-\\frac{3}{2}", "1"], intervalSigns: ["+", "-", "+"], trends: ["up", "down", "up"], criticalValues: ["\\frac{27}{4}", "-2"],
    });
    expect(result.ok).toBe(true);
    const shape = session.draftDocument.pageLayout!.overlay!.overlaySnapshot!.shapes.find(s => s.type === "tableShape") as OverlayTableShape;
    const widths = measureTableColumnContentWidths(shape.props.table);
    shape.props.table.columns.forEach((column, index) => expect(least(column.width)).toBeGreaterThanOrEqual(widths[index]));
    expect(least(shape.props.table.columns[0].width)).toBeGreaterThanOrEqual(TEX_LABEL);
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

/** The least height a row track asks for. */
const rowMins = (spec: SigmaTableSpec) => spec.rows.map((row) => least(row.height));

/** The height `tex` draws at `pt` (defaulting to the TeX AI table size), with cell padding above and below. */
const tall = (tex: string, pt: number = AI_TEX_DEFAULT_SIZES.table) => {
  const box = measureTexBoxEm(tex, DEFAULT_MATH_RENDER_ENVIRONMENT);
  return Math.ceil((box.ascentEm + box.descentEm) * ptToPx(pt) + 10);
};

function insertVariation(args: Record<string, unknown>) {
  const session = createSigmaDocAgentSession({ document: createBlankDocument("note"), selectedId: null });
  const result = executeSigmaDocAgentDraftTool(session, "draft_insert_table", { kind: "variation", ...args });
  expect(result.ok).toBe(true);
  return session.draftDocument.pageLayout!.overlay!.overlaySnapshot!.shapes.find(s => s.type === "tableShape") as OverlayTableShape;
}

const FRACTIONS = { criticalPoints: ["-\\frac{3}{2}", "1"], intervalSigns: ["+", "-", "+"], trends: ["up", "down", "up"], criticalValues: ["\\frac{27}{4}", "-2"] };
const PLAIN = { criticalPoints: ["-1", "1"], intervalSigns: ["+", "-", "+"], trends: ["up", "down", "up"], criticalValues: ["2", "-2"] };

describe("rows as tall as what is in them, for variation tables as they are made", () => {
  it("raises the rows that hold a fraction, and a shape tall enough for all of its rows", () => {
    const shape = insertVariation(FRACTIONS);
    const [variable, derivative, variation] = rowMins(shape.props.table);
    expect(variable).toBeGreaterThanOrEqual(tall("-\\frac{3}{2}"));
    expect(variation).toBeGreaterThanOrEqual(tall("\\frac{27}{4}"));
    expect(derivative).toBe(rowMins(insertVariation(PLAIN).props.table)[1]);
    expect(shape.props.h).toBeGreaterThanOrEqual(tableMinimumHeight(shape.props.table));
  });

  it("raises a row that holds a root", () => {
    const shape = insertVariation({ ...PLAIN, criticalPoints: ["-\\sqrt{2}", "\\sqrt{2}"] });
    expect(rowMins(shape.props.table)[0]).toBeGreaterThanOrEqual(tall("\\sqrt{2}"));
  });

  it("leaves a variation table without fractions as it was made before", () => {
    const shape = insertVariation(PLAIN);
    expect(fitTableRowsToContent(shape.props.table)).toBe(shape.props.table);
    expect(rowMins(shape.props.table)).toEqual([34, 32, 38]);
    expect(shape.props.h).toBe(116);
  });

  it("keeps the row heights a caller gives, and leaves other tables and saved tables alone", () => {
    const given = insertVariation({ cells: [["x", "\\frac{1}{2}"], ["f(x)", "\\frac{3}{4}"]], rows: [{ height: { mode: "auto", min: 30 } }, { height: { mode: "auto", min: 30 } }] });
    expect(rowMins(given.props.table)).toEqual([30, 30]);
    const session = createSigmaDocAgentSession({ document: createBlankDocument("note"), selectedId: null });
    executeSigmaDocAgentDraftTool(session, "draft_insert_table", { cells: [["a", "\\frac{1}{2}"], ["b", "2"]] });
    const plain = session.draftDocument.pageLayout!.overlay!.overlaySnapshot!.shapes.find(s => s.type === "tableShape") as OverlayTableShape;
    expect(rowMins(plain.props.table).every((min) => min < tall("\\frac{1}{2}"))).toBe(true);
    const saved = table(48);
    const rebuilt = createTableSpecFromAiToolArgs({ cells: [["x", "\\frac{1}{2}", "", "2", "", "\\infty"], ["f'(x)", "", "+", "0", "-", ""], ["f(x)", "", "", "4", "", ""]] }, saved);
    expect(rowMins(rebuilt)).toEqual(rowMins(saved));
  });
});

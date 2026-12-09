import { describe, expect, it } from "vitest";

import { sampleDocument } from "@/lib/sample-document";
import { collectDocumentFormulas, getWrittenFormulaIssues } from "@/lib/sigma-doc-formulas";
import { getDocumentIssues, parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { SigmaDocument } from "@/types/sigma-doc";

import { PREAMBLE, PREAMBLE_TEX } from "../../tests/helpers/math-tex-drawability";

const TAG = String.raw`x=1\tag{1}`;
const math = (id: string, tex: string) => ({ type: "mathInline", id, tex, display: "inline" });
const paragraph = (id: string, ...formulas: Array<[string, string]>) => ({
  id, type: "paragraph", children: [{ type: "text", text: "式 " }, ...formulas.map(([mathId, tex]) => math(mathId, tex))],
});

function documentWith(content: unknown[], texPreamble?: string): SigmaDocument {
  return parseSigmaDocument({
    ...structuredClone(sampleDocument),
    metadata: { ...sampleDocument.metadata, ...(texPreamble ? { texPreamble } : {}) },
    content,
  });
}

describe("where a document holds formulas", () => {
  it("finds a formula node wherever it sits and the TeX fields the screen draws, not the ones it does not", () => {
    // 式の置き場所を並べずに文書全体をたどるので、表のセル・図形・コメントの奥の式も拾う。
    const document = {
      ...documentWith([]),
      content: [
        paragraph("p_body", ["m_body", "a"]),
        // 問題の答えの式は、答えを載せる出力 (解答) に描く。文章の答えは式ではない。
        { id: "problem_1", type: "problem", answer: { type: "math", expected: "g" } },
        { id: "problem_2", type: "problem", answer: { type: "text", expected: "答え" } },
      ],
      pageLayout: { overlay: { overlaySnapshot: { shapes: [
        { id: "table_1", type: "table", props: { table: { cells: [{ id: "cell_1", content: [{ type: "paragraph", children: [math("m_cell", "b")] }] }] } } },
        { id: "text_1", type: "text", props: { blocks: [paragraph("p_shape", ["m_shape", "c"])] } },
        { id: "graph_1", type: "graph", props: { spec: { curves: [{ id: "curve_1", expr: "x", exprTex: "d" }] } } },
        { id: "graph3d_1", type: "graph3d", props: { spec: { annotations: [{ id: "note_1", kind: "label", labelTex: "e" }] } } },
      ] } } },
      comments: [{ id: "thread_1", anchor: { type: "inlineMath", blockId: "p_body", mathInlineId: "m_body", tex: "a" }, messages: [{ id: "msg_1", body: [math("m_comment", "f")] }] }],
    } as unknown as SigmaDocument;

    expect(collectDocumentFormulas(document)).toEqual([
      { id: "m_body", tex: "a" },
      { id: "problem_1", tex: "g" },
      { id: "m_cell", tex: "b" },
      { id: "m_shape", tex: "c" },
      { id: "note_1", tex: "e" },
      { id: "m_comment", tex: "f" },
    ]);
  });
});

describe("checking the formulas a write leaves behind", () => {
  const before = documentWith([paragraph("p_old", ["m_old", TAG]), paragraph("p_other")]);

  it("passes a write that keeps an existing undrawable formula and edits the text around it, and lists the formula", () => {
    const after = documentWith([{ ...paragraph("p_old", ["m_old", TAG]), children: [{ type: "text", text: "直した文 " }, math("m_old", TAG)] }, paragraph("p_other")]);
    const report = getWrittenFormulaIssues(after, [before]);
    expect(report.issues).toEqual([]);
    expect(report.existingTexIssues.join()).toContain("m_old");
  });

  it("passes a write that gives the same formula a new ID", () => {
    const after = documentWith([paragraph("p_old", ["m_renamed", TAG]), paragraph("p_other")]);
    expect(getWrittenFormulaIssues(after, [before]).issues).toEqual([]);
  });

  it("refuses a write that copies an existing undrawable formula, naming the copy", () => {
    const after = documentWith([paragraph("p_old", ["m_old", TAG]), paragraph("p_other", ["m_copy", TAG])]);
    const report = getWrittenFormulaIssues(after, [before]);
    expect(report.issues).toHaveLength(1);
    expect(report.issues[0]).toContain("m_copy");
    expect(report.existingTexIssues.join()).toContain("m_old");
  });

  it("refuses a new undrawable formula and passes a fix that draws", () => {
    const added = documentWith([paragraph("p_old", ["m_old", TAG]), paragraph("p_other", ["m_new", String.raw`\label{a}`])]);
    expect(getWrittenFormulaIssues(added, [before]).issues.join()).toContain("m_new");
    const fixed = documentWith([paragraph("p_old", ["m_old", String.raw`x=1 \quad \cdots\cdots ①`]), paragraph("p_other")]);
    expect(getWrittenFormulaIssues(fixed, [before])).toEqual({ issues: [], existingTexIssues: [] });
  });

  it("refuses an undrawable formula written into a table cell", () => {
    const clean = documentWith([paragraph("p_other")]);
    const withCell = {
      ...clean,
      pageLayout: { ...clean.pageLayout, overlay: { overlaySnapshot: { shapes: [{ id: "table_1", type: "table", props: { table: { cells: [
        { id: "cell_1", content: [{ type: "paragraph", children: [math("m_cell", TAG)] }] },
      ] } } }] } } },
    } as unknown as SigmaDocument;
    expect(getWrittenFormulaIssues(withCell, [clean]).issues.join()).toContain("m_cell");
  });

  it("checks each document with its own preamble, so dropping a macro the formulas use is refused", () => {
    const withPreamble = documentWith([paragraph("p_box", ["m_box", PREAMBLE_TEX])], PREAMBLE);
    expect(getWrittenFormulaIssues(withPreamble, [withPreamble]).issues).toEqual([]);
    const dropped = documentWith([paragraph("p_box", ["m_box", PREAMBLE_TEX])]);
    expect(getWrittenFormulaIssues(dropped, [withPreamble]).issues.join()).toContain("m_box");
  });

  it("takes the larger count when the write has two documents before it", () => {
    const twice = documentWith([paragraph("p_old", ["m_old", TAG]), paragraph("p_other", ["m_copy", TAG])]);
    expect(getWrittenFormulaIssues(twice, [before, twice]).issues).toEqual([]);
  });

  it("lists every undrawable formula when a saved material is checked", () => {
    const twice = documentWith([paragraph("p_old", ["m_old", TAG]), paragraph("p_other", ["m_copy", TAG])]);
    const issues = getDocumentIssues(twice);
    expect(issues).toHaveLength(2);
    expect(issues.join()).toContain("m_copy");
  });
});

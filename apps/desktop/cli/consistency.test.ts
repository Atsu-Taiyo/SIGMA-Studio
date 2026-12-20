import { describe, expect, it } from "vitest";
import type { SigmaDocument } from "@/features/document";
import type { CustomFrame, ParagraphNode, ProblemNode } from "@/features/document/model/blocks";
import type { OverlayTableShape, SigmaTableSpec } from "@/features/document/overlay-model";
import { consistencyRules, inspectConsistency } from "./consistency";

function paragraph(id: string, text = ""): ParagraphNode {
  return {
    type: "paragraph",
    id,
    children: text.length > 0 ? [{ type: "text", text }] : [],
  };
}

function makeProblem(id: string, solution: ProblemNode["solution"]): ProblemNode {
  return {
    type: "problem",
    id,
    tags: [],
    lead: [],
    prompt: [],
    solution,
    hints: [],
  };
}

function tableShape(id: string, anchorBlockId: string, cellTexts: string[] = [""]): OverlayTableShape {
  const table: SigmaTableSpec = {
    version: 1,
    kind: "plain",
    columns: cellTexts.map((_, index) => ({ id: `col_${index}`, width: { mode: "auto" } })),
    rows: [{ id: "row_0", height: { mode: "auto" } }],
    cells: cellTexts.map((text, index) => ({
      id: `cell_${index}`,
      rowId: "row_0",
      columnId: `col_${index}`,
      content: [{
        type: "paragraph",
        id: `${id}_cell_${index}`,
        children: text.length > 0 ? [{ type: "text", text }] : [],
      }],
    })),
    grid: { borderColor: "#000000", borderWidth: 1 },
    defaultCellStyle: {},
  };
  return {
    id,
    type: "tableShape",
    x: 0,
    y: 0,
    anchor: { type: "block", blockId: anchorBlockId, dy: 0 },
    props: { w: 200, h: 80, table },
  };
}

function makeDocument(problem: ProblemNode, shapes: OverlayTableShape[] = []): SigmaDocument {
  return {
    version: "2.0",
    docId: "doc_consistency",
    metadata: { title: "検査" },
    content: [problem],
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
    pageLayout: {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 0, right: 0, bottom: 0, left: 0 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 0 },
      overlay: { overlaySnapshot: { version: 1, shapes, assets: {} } },
    },
  };
}

function customFrame(paddingPx: number): CustomFrame {
  return {
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"></svg>',
    width: 100,
    height: 100,
    slice: 10,
    borderPx: 2,
    paddingPx,
  };
}

describe("problemFramePadding", () => {
  const rules = consistencyRules.parse({ endMarker: { enabled: false } });

  function documentWithPadding(customPaddingPx: number, areaLeftPaddingPx: number): SigmaDocument {
    const problem = makeProblem("problem_padding", []);
    problem.frame = { enabled: true, styleId: "custom", custom: customFrame(customPaddingPx) };
    problem.areaLayout = {
      prompt: { paddingPx: { top: 8, right: 8, bottom: 8, left: areaLeftPaddingPx } },
    };
    return makeDocument(problem);
  }

  it("checks custom frame padding once and area padding on each side", () => {
    const original = documentWithPadding(20, 1);
    const corrected = documentWithPadding(8, 8);

    expect(inspectConsistency(original, rules)).toEqual([
      {
        rule: "problemFramePadding",
        problemId: "problem_padding",
        blockId: "problem_padding",
        expected: "2〜16px",
        actual: "custom.paddingPx=20px",
      },
      {
        rule: "problemFramePadding",
        problemId: "problem_padding",
        blockId: "problem_padding",
        expected: "2〜16px",
        actual: "prompt.left=1px",
      },
    ]);
    expect(inspectConsistency(corrected, rules)).toEqual([]);
  });

  it("honors padding exceptions", () => {
    const original = documentWithPadding(20, 1);
    const excepted = consistencyRules.parse({
      endMarker: { enabled: false },
      exceptions: [{ rule: "problemFramePadding", problemId: "problem_padding" }],
    });

    expect(inspectConsistency(original, excepted)).toEqual([]);
  });
});

describe("solutionEndMarker with anchored overlay tables", () => {
  const rules = consistencyRules.parse({});
  const expectedMarker = "解答の末尾に「■」を1つ";

  it("checks multi-block solutions ending with a table and accepts corrected documents", () => {
    const original = makeDocument(
      makeProblem("problem_solution", [
        paragraph("s1", "式を変形する。"),
        paragraph("s2", "答えは 1 ■"),
      ]),
      [tableShape("table_1", "s2", [""])],
    );
    const correctedWithMarkerInTable = makeDocument(
      makeProblem("problem_solution", [
        paragraph("s1", "式を変形する。"),
        paragraph("s2", "答えは 1。"),
      ]),
      [tableShape("table_1", "s2", ["■"])],
    );
    const correctedWithTrailingBlock = makeDocument(
      makeProblem("problem_solution", [
        paragraph("s1", "式を変形する。"),
        paragraph("s2", "答えは 1。"),
        paragraph("s3", "■"),
      ]),
      [tableShape("table_1", "s2", [""])],
    );
    const tableBeforeLastBlock = makeDocument(
      makeProblem("problem_solution", [
        paragraph("s1", "式を変形する。"),
        paragraph("s2", "答えは 1 ■"),
      ]),
      [tableShape("table_1", "s1", [""])],
    );

    expect(inspectConsistency(original, rules)).toEqual([
      {
        rule: "solutionEndMarker",
        problemId: "problem_solution",
        blockId: "s2",
        expected: expectedMarker,
        actual: "末尾以外",
      },
    ]);
    expect(inspectConsistency(correctedWithMarkerInTable, rules)).toEqual([]);
    expect(inspectConsistency(correctedWithTrailingBlock, rules)).toEqual([]);
    expect(inspectConsistency(tableBeforeLastBlock, rules)).toEqual([]);
  });

  it("checks an empty answer area with a table instead of skipping it", () => {
    const original = makeDocument(
      makeProblem("problem_empty", [paragraph("empty_answer", "")]),
      [tableShape("table_empty", "empty_answer", [""])],
    );
    const corrected = makeDocument(
      makeProblem("problem_empty", [paragraph("empty_answer", "")]),
      [tableShape("table_empty", "empty_answer", ["■"])],
    );

    expect(inspectConsistency(original, rules)).toEqual([
      {
        rule: "solutionEndMarker",
        problemId: "problem_empty",
        blockId: "table_empty",
        expected: expectedMarker,
        actual: "0個",
      },
    ]);
    expect(inspectConsistency(corrected, rules)).toEqual([]);
  });

  it("checks an empty solution area anchored to the problem or derived editor block", () => {
    const anchoredToProblem = makeDocument(
      makeProblem("problem_derived", []),
      [tableShape("table_derived", "problem_derived", [""])],
    );
    const corrected = makeDocument(
      makeProblem("problem_derived", []),
      [tableShape("table_derived", "problem_derived", ["■"])],
    );
    const anchoredToDerivedBlock = makeDocument(
      makeProblem("problem_derived", []),
      [tableShape("table_derived", "problem_derived_solution_empty", [""])],
    );
    const expected = [
      {
        rule: "solutionEndMarker",
        problemId: "problem_derived",
        blockId: "table_derived",
        expected: expectedMarker,
        actual: "0個",
      },
    ];

    expect(inspectConsistency(anchoredToProblem, rules)).toEqual(expected);
    expect(inspectConsistency(corrected, rules)).toEqual([]);
    expect(inspectConsistency(anchoredToDerivedBlock, rules)).toEqual(expected);
  });

  it("honors end-marker exceptions by problem or block", () => {
    const original = makeDocument(
      makeProblem("problem_solution", [
        paragraph("s1", "式を変形する。"),
        paragraph("s2", "答えは 1 ■"),
      ]),
      [tableShape("table_1", "s2", [""])],
    );
    const byProblem = consistencyRules.parse({
      exceptions: [{ rule: "solutionEndMarker", problemId: "problem_solution" }],
    });
    const byBlock = consistencyRules.parse({
      exceptions: [{ rule: "solutionEndMarker", blockId: "s2" }],
    });

    expect(inspectConsistency(original, byProblem)).toEqual([]);
    expect(inspectConsistency(original, byBlock)).toEqual([]);
  });
});

describe("default terms", () => {
  it("leaves the terms of a correct answer alone", () => {
    const problem = makeProblem("problem_terms", [
      "多項式（整式） P を x－1 で割った余りは，剰余の定理より P(1) である。",
      "2つのベクトルは直交するから垂直で，実数の組は一意に定まる。",
      "熱力学第1法則と運動量保存則より，はねかえり係数と電界が求まる。",
      "線形計画法の考え方を使う。この写像は1対1である。",
      "循環小数を既約分数で表すと，分母と分子は互いに素である。",
    ].map((text, index) => paragraph(`p_${index}`, text)));
    const rules = consistencyRules.parse({ endMarker: { enabled: false } });

    expect(inspectConsistency(makeDocument(problem), rules)).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";

import { type LayoutSectionNode, type ProblemNode } from "@/features/document";
import { getPrintableDocument } from "@/lib/print-renderer";
import { createDocumentFromTemplate, parseTemplateItem } from "@/lib/templates";

import { createCorrectionTemplate } from "./correction";
import { listOfficialTemplates } from "./index";
import { createIntegerWorkshopTemplate } from "./integer-workshop";
import { createProofComparisonTemplate } from "./proof-comparison";

const worksheets = [
  {
    make: createIntegerWorkshopTemplate,
    width: 364, height: 257, entries: 3,
    prompts: ["を満たす。すべての組", "ある整数の平方", "最大の正の整数", "記入"],
    teacherOnly: ["積の形に戻す", "平方数の間隔を見る", "全体の条件と一例", "(4,21)", "n=1", "5^2-1=24"],
  },
  {
    make: createCorrectionTemplate,
    width: 148, height: 210, entries: 2,
    prompts: ["ある答案", "再練習", "条件", "除く理由"],
    teacherOnly: ["着眼", "検算", "符号の情報を失う", "x=4", "x=0"],
  },
  {
    make: createProofComparisonTemplate,
    width: 182, height: 257, entries: 2,
    prompts: ["実数", "x+2y=12", "等号条件"],
    teacherOnly: ["和を三つに分ける", "上限との差", "(x,y)=(4,2)", "128"],
  },
];

describe("official mathematics worksheets", () => {
  for (const { make, width, height, prompts, teacherOnly, entries } of worksheets) {
    const { document } = make();
    it("clones and reopens the paper, running regions and exercises of " + document.metadata.title, () => {
      const entry = listOfficialTemplates().find(({ id }) => id === document.docId)!;
      const restored = parseTemplateItem(JSON.parse(JSON.stringify(entry)))!;
      const clone = createDocumentFromTemplate(restored);
      expect(clone.docId).not.toBe(document.docId);
      expect(clone.metadata.title).toBe(document.metadata.title);
      expect(clone.pageLayout).toMatchObject({
        pageSize: { widthMm: width, heightMm: height },
        header: { enabled: true }, footer: { enabled: true },
      });
      expect(JSON.stringify(clone.pageLayout?.footer)).toContain("{page}");
      expect(clone.content).toEqual(document.content);
      expect(clone.pageLayout).toEqual(document.pageLayout);
      clone.content.length = 0;
      expect(entry.document.content.length).toBeGreaterThan(0);
    });

    it("keeps only native writing marks on the question paper of " + document.metadata.title, () => {
      const shapes = (profile: "teacher" | "student" | "answerBook") =>
        getPrintableDocument(document, profile).pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
      const student = shapes("student");
      expect(student).toHaveLength(entries);
      for (const mark of student) {
        expect(mark).toMatchObject({ type: "line", anchor: { type: "block" }, props: { kind: "polyline" } });
        expect(mark.id).toContain("_pencil_");
      }
      const solutionOnly = shapes("teacher").filter((shape) => !student.some((mark) => mark.id === shape.id));
      expect(solutionOnly).toEqual(shapes("answerBook"));
      const graph = solutionOnly.find((shape) => shape.type === "graph2dShape");
      if (!graph || graph.type !== "graph2dShape") throw new Error("Missing solution graph");
      expect(graph.anchor).toMatchObject({ type: "block" });
      const ownedLabels = [
        ...Object.values(graph.props.axisLabelTextShapeIds ?? {}),
        ...Object.values(graph.props.pointLabelTextShapeIdsByPointId ?? {}),
        ...Object.values(graph.props.annotationTextShapeIdsByAnnotationId ?? {}),
      ];
      expect(ownedLabels).toHaveLength(graph.props.spec.kind === "numberLine" ? 3 : 7);
      for (const id of ownedLabels) {
        expect(solutionOnly.find((shape) => shape.id === id)?.anchor).toMatchObject({ type: "shape", shapeId: graph.id });
      }
    });

    it("retains the exercises but removes notes and working from the student copy of " + document.metadata.title, () => {
      const teacher = JSON.stringify(getPrintableDocument(document, "teacher").content);
      const student = JSON.stringify(getPrintableDocument(document, "student").content);
      for (const fragment of prompts) {
        expect(teacher).toContain(fragment);
        expect(student).toContain(fragment);
      }
      for (const fragment of teacherOnly) {
        expect(teacher).toContain(fragment);
        expect(student).not.toContain(fragment);
      }
    });
  }

  it("aligns question, writing space, reasoning and answer in the same three columns", () => {
    const paper = createIntegerWorkshopTemplate().document.content[0] as ProblemNode;
    const rows = [...paper.prompt, ...paper.solution].filter((block): block is LayoutSectionNode =>
      block.type === "layoutSection" && block.layout.columnCount === 3);
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row.layout.columnGapMm).toBe(9);
      expect(row.layout.columnWidths).toEqual([1 / 3, 1 / 3, 1 / 3]);
      expect(row.layout.columnRule?.style).toBe("solid");
      expect(row.layout.columnStartIds).toHaveLength(3);
      expect(row.layout.columnStartIds?.every((id) => row.children.some((child) => child.id === id))).toBe(true);
    }
  });

  it("draws the data used by each calculation, rather than a generic sketch", () => {
    const graphOf = (make: typeof createIntegerWorkshopTemplate) => {
      const shape = make().document.pageLayout?.overlay?.overlaySnapshot?.shapes.find((shape) => shape.type === "graph2dShape");
      if (!shape || shape.type !== "graph2dShape") throw new Error("Missing graph");
      return shape.props.spec;
    };
    const squares = graphOf(createIntegerWorkshopTemplate);
    expect(squares.kind).toBe("numberLine");
    expect(squares.points?.map((p) => Number(p.x))).toEqual([15 ** 2, 15 ** 2 + 20, 16 ** 2]);
    const roots = graphOf(createCorrectionTemplate);
    expect(roots.kind).toBe("numberLine");
    expect(roots.curves[0].domain?.min).toBe("0");
    expect(roots.points).toMatchObject([{ x: "-1", fill: "none" }, { x: "0" }, { x: "4", fill: "solid" }]);
    const comparison = graphOf(createProofComparisonTemplate);
    expect(comparison.curves).toMatchObject([
      { expr: "x^2*(6-x)" }, { expr: "32" }, { mode: "xOfY", expr: "2", domain: { min: "16", max: "32" } },
    ]);
    expect(comparison.annotations?.[0].text).toBe("16");
  });
});

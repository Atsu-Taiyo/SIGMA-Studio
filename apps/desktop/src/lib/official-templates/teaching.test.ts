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
    width: 364, height: 257,
    prompts: ["を満たす。すべての組", "ある整数の平方", "最大の正の整数", "記入"],
    teacherOnly: ["積の形に戻す", "平方数の間隔を見る", "全体の条件と一例", "(4,21)", "n=1", "5^2-1=24"],
  },
  {
    make: createCorrectionTemplate,
    width: 148, height: 210,
    prompts: ["ある答案", "再練習", "条件", "除く理由"],
    teacherOnly: ["着眼", "検算", "符号の情報を失う", "x=4", "x=0"],
  },
  {
    make: createProofComparisonTemplate,
    width: 182, height: 257,
    prompts: ["実数", "x+2y=12", "等号条件"],
    teacherOnly: ["和を三つに分ける", "上限との差", "(x,y)=(4,2)", "128"],
  },
];

describe("official mathematics worksheets", () => {
  for (const { make, width, height, prompts, teacherOnly } of worksheets) {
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

  it("retains the editable graph and all labels only with their answer", () => {
    const { document } = createProofComparisonTemplate();
    const getShapes = (profile: "teacher" | "student" | "answerBook") =>
      getPrintableDocument(document, profile).pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
    const teacher = getShapes("teacher");
    const graph = teacher.find((shape) => shape.type === "graph2dShape");
    if (!graph || graph.type !== "graph2dShape") throw new Error("Missing comparison graph");
    expect(graph.props.spec.curves.map((curve) => curve.expr)).toEqual(["x^2*(6-x)", "32"]);
    const ownedLabels = [
      ...Object.values(graph.props.axisLabelTextShapeIds ?? {}),
      ...Object.values(graph.props.pointLabelTextShapeIdsByPointId ?? {}),
    ];
    expect(ownedLabels).toHaveLength(5);
    for (const id of ownedLabels) {
      expect(teacher.find((shape) => shape.id === id)?.anchor).toMatchObject({ type: "shape", shapeId: graph.id });
    }
    expect(getShapes("student")).toEqual([]);
    expect(getShapes("answerBook")).toEqual(teacher);
  });
});

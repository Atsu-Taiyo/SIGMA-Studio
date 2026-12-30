import { describe, expect, it } from "vitest";
import {
  DEFAULT_BODY_FONT_FAMILY,
  TEX_BODY_FONT_FAMILY,
  type BoxBlockNode,
  type HeadingNode,
  type OverlayGraphShape,
  type OverlayTableShape,
  type ParagraphNode,
  type ProblemNode,
} from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { parseMarkdownToTextFlowBlocks } from "@/lib/markdown-to-text-flow";
import {
  AI_TEX_DEFAULT_SIZES,
  AI_TEX_TABLE_DEFAULT_BORDER_COLOR,
  AI_TEX_TABLE_DEFAULT_BORDER_WIDTH,
  shouldApplyAiTexDefaults,
} from "@/lib/ai/ai-insertion-typography";
import {
  createSigmaDocAgentSession,
  executeSigmaDocAgentDraftTool,
} from "@/lib/ai/sigma-doc-agent-tools";
import { inspectDirectWriteDiagnostics } from "../../../mcp/visual-inspection";

describe("AI TeX default insertion typography", () => {
  it("gives new blank documents 9pt TeX Mincho running header/footer runs ready to enable", () => {
    const blank = createBlankDocument("微分の定義");
    expect(shouldApplyAiTexDefaults(blank)).toBe(true);
    expect(blank.pageLayout?.header?.enabled).toBe(false);
    expect(blank.pageLayout?.footer?.enabled).toBe(false);
    expect(blank.pageLayout?.header?.blocks[0]).toMatchObject({
      type: "paragraph",
      children: [{ type: "text", text: "{title}", fontFamily: TEX_BODY_FONT_FAMILY, fontSize: AI_TEX_DEFAULT_SIZES.running }],
    });
    expect(blank.pageLayout?.footer?.blocks[0]).toMatchObject({
      type: "paragraph",
      children: [{ type: "text", text: "{page}", fontFamily: TEX_BODY_FONT_FAMILY, fontSize: AI_TEX_DEFAULT_SIZES.running }],
    });
  });

  it("auto-applies TeX Mincho typography to markdown and structured blocks inserted into a blank document", () => {
    const blank = createBlankDocument("微分プリント");
    const targetId = blank.content[0]!.id;
    const session = createSigmaDocAgentSession({ document: blank, selectedId: targetId });

    const markdownBlocks = parseMarkdownToTextFlowBlocks(
      "# 微分の定義\n\n## 1. 平均変化率\n\n関数 $f(x)$ の変化を考える。\n\n(1) 傾きを求めよ。",
      { requireMarkdownSyntax: false },
    )!;
    const res = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId,
      blocks: markdownBlocks,
    });
    expect(res.ok).toBe(true);

    const inserted = session.draftDocument.content.slice(1);
    expect(inserted[0]).toMatchObject({
      type: "heading",
      level: 1,
      children: [{ type: "text", fontFamily: TEX_BODY_FONT_FAMILY, fontSize: AI_TEX_DEFAULT_SIZES.title }],
    });
    expect(inserted[1]).toMatchObject({
      type: "heading",
      level: 2,
      children: [{ type: "text", fontFamily: TEX_BODY_FONT_FAMILY, fontSize: AI_TEX_DEFAULT_SIZES.section }],
    });
    expect(inserted[2]).toMatchObject({
      type: "paragraph",
      children: [
        { type: "text", fontFamily: TEX_BODY_FONT_FAMILY, fontSize: AI_TEX_DEFAULT_SIZES.body },
        { type: "mathInline", fontSize: AI_TEX_DEFAULT_SIZES.body },
        { type: "text", fontFamily: TEX_BODY_FONT_FAMILY, fontSize: AI_TEX_DEFAULT_SIZES.body },
      ],
    });
    expect(inserted[3]).toMatchObject({
      type: "list",
      items: [{ children: [{ type: "text", fontFamily: TEX_BODY_FONT_FAMILY, fontSize: AI_TEX_DEFAULT_SIZES.body }] }],
    });
  });

  it("auto-applies TeX Mincho 10.5pt to problems, boxes, and tables on blank/TeX docs while respecting explicit overrides", () => {
    const blank = createBlankDocument("例題プリント");
    const targetId = blank.content[0]!.id;
    const session = createSigmaDocAgentSession({ document: blank, selectedId: targetId });

    const boxRes = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId,
      blocks: [
        {
          type: "boxBlock",
          styleId: "itembox",
          title: "定義",
          blocks: [{ type: "paragraph", text: "導関数を定義する。" }],
        },
        {
          type: "paragraph",
          text: "明示オーバーライド",
          fontFamily: DEFAULT_BODY_FONT_FAMILY,
          fontSize: 13,
        },
      ],
    });
    expect(boxRes.ok).toBe(true);
    const box = session.draftDocument.content[1] as BoxBlockNode;
    expect(box.title?.[0]).toMatchObject({ fontFamily: TEX_BODY_FONT_FAMILY, fontSize: 10.5 });
    expect((box.blocks[0] as ParagraphNode).children[0]).toMatchObject({ fontFamily: TEX_BODY_FONT_FAMILY, fontSize: 10.5 });
    const overrideP = session.draftDocument.content[2] as ParagraphNode;
    expect(overrideP.children[0]).toMatchObject({ fontFamily: DEFAULT_BODY_FONT_FAMILY, fontSize: 13 });

    const probRes = executeSigmaDocAgentDraftTool(session, "draft_create_problem_content", {
      targetId: overrideP.id,
      lead: [{ type: "paragraph", runs: [{ type: "text", text: "接線の方程式", marks: ["bold"] }] }],
      prompt: [{ type: "paragraph", text: "接線を求めよ。" }],
      solution: [{ type: "paragraph", runs: [{ type: "text", text: "【解】", marks: ["bold"] }, " 微分して求める。"] }],
    });
    expect(probRes.ok).toBe(true);
    const problem = session.draftDocument.content[3] as ProblemNode;
    expect(problem.numbering).toMatchObject({ fontFamily: TEX_BODY_FONT_FAMILY, fontSize: 10.5 });
    expect((problem.prompt[0] as ParagraphNode).children[0]).toMatchObject({ fontFamily: TEX_BODY_FONT_FAMILY, fontSize: 10.5 });
    expect((problem.solution[0] as ParagraphNode).children[0]).toMatchObject({ fontFamily: TEX_BODY_FONT_FAMILY, fontSize: 10.5 });

    const tableRes = executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
      targetId: problem.id,
      kind: "plain",
      cells: [["項目", "値"], ["a", "1"]],
    });
    expect(tableRes.ok).toBe(true);
    const tableShape = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes.find(
      (shape): shape is OverlayTableShape => shape.type === "tableShape",
    );
    expect(tableShape?.props.table.defaultCellStyle).toMatchObject({
      fontFamily: TEX_BODY_FONT_FAMILY,
      fontSize: AI_TEX_DEFAULT_SIZES.table,
    });
    expect(tableShape?.props.table.grid).toMatchObject({
      borderColor: AI_TEX_TABLE_DEFAULT_BORDER_COLOR,
      borderWidth: AI_TEX_TABLE_DEFAULT_BORDER_WIDTH,
    });
  });

  it("does not inject TeX defaults into existing non-TeX documents", () => {
    const existing = createBlankDocument("既存ゴシック教材");
    existing.content = [{
      type: "paragraph",
      id: "p_existing",
      children: [{ type: "text", text: "これは既存のゴシック本文です。" }],
    }];
    expect(shouldApplyAiTexDefaults(existing)).toBe(false);

    const session = createSigmaDocAgentSession({ document: existing, selectedId: "p_existing" });
    const res = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "p_existing",
      blocks: [{ type: "paragraph", text: "追記の段落" }],
    });
    expect(res.ok).toBe(true);
    const inserted = session.draftDocument.content[1] as ParagraphNode;
    expect(inserted.children[0]?.fontFamily).toBeUndefined();
    expect(inserted.children[0]?.fontSize).toBeUndefined();
  });
});

describe("TeX layout and overlap diagnostics in inspectDirectWriteDiagnostics", () => {
  it("flags solution label headings, excessive headings, colored boxes, and suspicious manual page breaks", () => {
    const doc = createBlankDocument("診断テスト");
    const headings: HeadingNode[] = [
      { type: "heading", id: "h1", level: 1, children: [{ type: "text", text: "タイトル" }] },
      { type: "heading", id: "h2", level: 2, children: [{ type: "text", text: "1. 定義" }] },
      { type: "heading", id: "h3", level: 2, children: [{ type: "text", text: "2. 公式" }] },
      { type: "heading", id: "h4", level: 2, children: [{ type: "text", text: "3. 応用" }] },
      { type: "heading", id: "h5", level: 3, children: [{ type: "text", text: "例題1" }] },
    ];
    const problem: ProblemNode = {
      type: "problem",
      id: "prob_1",
      tags: [],
      lead: [],
      prompt: [{ type: "paragraph", id: "p_q", children: [{ type: "text", text: "解け。" }] }],
      solution: [
        { type: "heading", id: "h_sol", level: 3, children: [{ type: "text", text: "解答" }] },
        { type: "paragraph", id: "p_sol", children: [{ type: "text", text: "x=1" }] },
      ],
      hints: [],
      areaLayout: { prompt: { minHeightMm: 65 } },
    };
    const coloredBox: BoxBlockNode = {
      type: "boxBlock",
      id: "box_color",
      styleId: "theorembox",
      title: [{ type: "text", text: "定理" }],
      blocks: [{ type: "paragraph", id: "p_b", children: [{ type: "text", text: "内容" }] }],
    };
    const brokenNext: ParagraphNode = {
      type: "paragraph",
      id: "p_break",
      pagination: { break: true },
      children: [{ type: "text", text: "次の節" }],
    };
    doc.content = [...headings, coloredBox, problem, brokenNext];

    const diagnostics = inspectDirectWriteDiagnostics(doc, ["h5", "prob_1", "box_color", "p_break"]);
    const codes = diagnostics.map((d) => d.code);
    expect(codes).toContain("solution_label_heading");
    expect(codes).toContain("excessive_headings");
    expect(codes).toContain("non_monochrome_box");
    expect(codes).toContain("suspicious_manual_page_break");
  });

  it("flags graph2dShape overlapping body text and footer margin", () => {
    const doc = createBlankDocument("図重なり診断");
    doc.content = [{
      type: "paragraph",
      id: "p_anchor",
      children: [{ type: "text", text: "放物線と接線の関係を下図に示す。これは2行に渡る説明文である。" }],
    }];
    const session = createSigmaDocAgentSession({ document: doc, selectedId: "p_anchor" });
    const res = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "p_anchor",
      id: "g_overlap",
      x: 80,
      y: 950,
      w: 280,
      h: 220,
      kind: "cartesian",
      viewBox: { xMin: "-2", xMax: "4", yMin: "-2", yMax: "4" },
      axes: { grid: false, showX: true, showY: true, showTicks: false, xLabel: "x", yLabel: "y" },
      curves: [{ id: "c1", expr: "x^2", mode: "yOfX" }],
    });
    expect(res.ok).toBe(true);
    const graph = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes.find(
      (shape): shape is OverlayGraphShape => shape.type === "graph2dShape",
    );
    expect(graph).toBeDefined();

    const diagnostics = inspectDirectWriteDiagnostics(session.draftDocument, [graph!.id]);
    expect(diagnostics.map((d) => d.code)).toContain("shape_overlaps_footer_margin");
  });

  it("repairs double-escaped TeX commands outside multi-line environments while preserving aligned line breaks", () => {
    const doc = createBlankDocument("数式エスケープ修正");
    const targetId = doc.content[0]!.id;
    const session = createSigmaDocAgentSession({ document: doc, selectedId: targetId });
    const res = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId,
      blocks: [
        {
          type: "paragraph",
          runs: [
            { type: "math", tex: "n\\\\geqq 2" },
            " で ",
            { type: "math", tex: "a_n=a_1+\\\\sum_{k=1}^{n-1}f(k)" },
            "、数列 ",
            { type: "math", tex: "\\\\{a_n-c\\\\}" },
            "（",
            { type: "math", tex: "p\\\\ne 1" },
            "）。",
          ],
        },
        {
          type: "paragraph",
          runs: [{ type: "math", tex: "\\begin{aligned} a_n &= 2^n \\\\ &= 4 \\end{aligned}" }],
        },
      ],
    });
    expect(res.ok).toBe(true);
    const p1 = session.draftDocument.content[1] as ParagraphNode;
    const mathTexes = p1.children.filter((c) => c.type === "mathInline").map((c) => c.tex);
    expect(mathTexes).toEqual([
      "n\\geqq 2",
      "a_n=a_1+\\sum_{k=1}^{n-1}f(k)",
      "\\{a_n-c\\}",
      "p\\ne 1",
    ]);
    const p2 = session.draftDocument.content[2] as ParagraphNode;
    expect(p2.children[0]).toMatchObject({
      type: "mathInline",
      tex: "\\begin{aligned} a_n &= 2^n \\\\ &= 4 \\end{aligned}",
    });
  });

  it("places graphs and SVG images below multi-line anchor text inside reserved spaceAfterPx instead of overlapping line 2", () => {
    const doc = createBlankDocument("複数行アンカー配置");
    doc.content = [{
      type: "paragraph",
      id: "p_multiline",
      spaceAfterPx: 240,
      children: [{
        type: "text",
        text: "下の図は、放物線 y=x^2 上の点 A(1,1) と点 B(1+h, (1+h)^2) を結ぶ割線 AB が、h を 0 に近づけるにつれて点 A における接線 l に近づく様子を表している。",
      }],
    }];
    const session = createSigmaDocAgentSession({ document: doc, selectedId: "p_multiline" });
    const res = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "p_multiline",
      x: 220,
      w: 240,
      h: 200,
      kind: "cartesian",
      viewBox: { xMin: "-1", xMax: "3", yMin: "-1", yMax: "5" },
      axes: { grid: false, showX: true, showY: true, showTicks: false, xLabel: "x", yLabel: "y" },
      curves: [{ id: "c1", expr: "x^2", mode: "yOfX" }],
    });
    expect(res.ok).toBe(true);
    const graph = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes.find(
      (shape): shape is OverlayGraphShape => shape.type === "graph2dShape",
    );
    expect(graph?.anchor?.type).toBe("block");
    if (graph?.anchor?.type === "block") {
      // Multi-line text height (~50-80px) + 12px gap > 24px (old dy=24 collided with line 2),
      // while still staying well inside the 240px spaceAfterPx gap (not pushed past 240px!).
      expect(graph.anchor.dy).toBeGreaterThan(40);
      expect(graph.anchor.dy).toBeLessThan(150);
    }
  });

  it("flags unaligned multi-line math equations and trailing 1-2 line spill pages", () => {
    const doc = createBlankDocument("未揃え数式テスト");
    doc.content = [{
      type: "paragraph",
      id: "p_unaligned",
      children: [{ type: "mathInline", id: "m1", display: "inline", tex: "2R = 4 \\\\ R = 2" }],
    }];
    const diagnostics = inspectDirectWriteDiagnostics(doc, ["p_unaligned"]);
    expect(diagnostics.map((d) => d.code)).toContain("unaligned_multiline_math");

    const spillDoc = createBlankDocument("最終頁溢れテスト");
    spillDoc.content = [
      ...Array.from({ length: 28 }, (_, i): ParagraphNode => ({
        type: "paragraph",
        id: `p_fill_${i}`,
        spaceAfterPx: 12,
        children: [{ type: "text", text: `これは本文の段落 ${i + 1} です。十分な行数を占めて1ページ目を埋めます。` }],
      })),
      {
        type: "paragraph",
        id: "p_spill_last",
        pagination: { break: true },
        children: [{ type: "text", text: "答 x = 1" }],
      },
    ];
    const spillDiags = inspectDirectWriteDiagnostics(spillDoc, ["p_spill_last"]);
    expect(spillDiags.map((d) => d.code)).toContain("trailing_spill_page");
  });

  it("keeps below-anchor dy tight on 1-line paragraphs with inline math and flags insufficient spaceAfterPx", () => {
    const doc = createBlankDocument("1行アンカーと下余白診断");
    doc.content = [{
      type: "paragraph",
      id: "p_oneline_math",
      spaceAfterPx: 140,
      children: [
        { type: "text", text: "(1) 最小値　軸 ", fontSize: 10.5 },
        { type: "mathInline", id: "m_a", display: "inline", tex: "x=a", fontSize: 10.5 },
        { type: "text", text: " と定義域 ", fontSize: 10.5 },
        { type: "mathInline", id: "m_dom", display: "inline", tex: "0\\leqq x\\leqq 2", fontSize: 10.5 },
        { type: "text", text: " の位置関係で場合を分ける。", fontSize: 10.5 },
      ],
    }];
    const session = createSigmaDocAgentSession({ document: doc, selectedId: "p_oneline_math" });
    const res = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "p_oneline_math",
      x: 80,
      w: 240,
      h: 132,
      kind: "cartesian",
      viewBox: { xMin: "-1", xMax: "3", yMin: "-1", yMax: "5" },
      axes: { grid: false, showX: true, showY: true, showTicks: false, xLabel: "x", yLabel: "y" },
      curves: [{ id: "c1", expr: "x^2", mode: "yOfX" }],
    });
    expect(res.ok).toBe(true);
    const graph = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes.find(
      (shape): shape is OverlayGraphShape => shape.type === "graph2dShape",
    );
    expect(graph?.anchor?.type).toBe("block");
    if (graph?.anchor?.type === "block") {
      // 1-line 10.5pt paragraph (~23px) + 10px gap = 33px (never 86px!).
      expect(graph.anchor.dy).toBeGreaterThanOrEqual(24);
      expect(graph.anchor.dy).toBeLessThanOrEqual(45);
    }
    // 132px height with only 140px spaceAfterPx leaves < 24px buffer -> warn!
    const diags = inspectDirectWriteDiagnostics(session.draftDocument, [graph!.id]);
    expect(diags.map((d) => d.code)).toContain("insufficient_anchor_space_after");
  });
});

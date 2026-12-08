import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { isOverlayShape, overlayTextBlocksToInlineNodes } from "@/features/document";
import { followIdReferences } from "@/features/document/model/id-references";
import { createGraph3DSpecPreset, DEFAULT_TEXT_SHAPE_WIDTH, getGraph3DPreviewSourceHash } from "@/features/drawing";
import { describe, expect, it } from "vitest";

import {
  applyAiTableCellPatches,
  buildGraph3DSpecFromToolArgs,
  commitSigmaDocMutation,
  createShapeToolMarkdownBlocks,
  createSigmaDocAgentSession,
  createTableSpecFromAiToolArgs,
  executeSigmaDocAgentDraftTool,
  executeSigmaDocAgentReadTool,
  getShapeToolTextBox,
  getSigmaDocAgentSessionDraft,
  normalizeAiShapeGeometryPatch,
  summarizeSessionDraftForToolResult,
  summarizeSigmaDocMutationOps,
} from "@/lib/ai/sigma-doc-agent-tools";
import { estimateBlockRects, getDefaultPageLayout, OVERLAY_ARROWHEADS } from "@/features/document";
import { findBlock } from "@/lib/document-tree";
import { resolveShapePosition } from "@/features/drawing";
import { buildGraph3DPresetNames } from "@/lib/graph3d-preset-names";
import { createTranslator } from "@/lib/i18n";
import type { Graph3DCut, OverlayArrowShape, OverlayCalloutShape, OverlayGeoShape, OverlayGraph3DShape, OverlayGraphShape, OverlayLineShape, OverlayShape, OverlayTableShape, OverlayTextShape, SigmaTableSpec } from "@/features/document";
import type { BoxBlockChildBlock, BoxBlockNode, LayoutSectionNode, ProblemNode, SigmaCommentAnchor, SigmaDocument, Graph2DSpec } from "@/types/sigma-doc";
import { blockToReferenceText } from "@/lib/ai/ai-edit-reference";
import { getLayoutSectionColumns } from "@/features/text-editing";
import type { MaterialItem } from "@/types/material";
import { separateInsertedIds } from "@/features/collaboration/model/inserted-ids";
import { collectIds } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";

/** A real 1x1 PNG: the AI overlay asset gate decodes the bytes and reads IHDR. */
const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
/** A second real PNG (2x2), so a replaced preview can be told apart from the one it replaced. */
const PNG_2X2_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==";

describe("SigmaDoc draft mutation tools", () => {
  it.each(["runs", "children"])("inherits block typography into AI %s while preserving explicit run overrides", (key) => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "p_1",
      blocks: [{ type: "paragraph", id: "styled_ai", fontFamily: "serif", fontSize: 18,
        [key]: ["文章 $x$", { type: "math", tex: "y" }, { text: "注記", fontSize: 9, fontFamily: "sans-serif" }],
      }],
    });
    expect(result.ok).toBe(true);
    expect(session.draftDocument.content.at(-1)).toMatchObject({ children: [
      { type: "text", fontFamily: "serif", fontSize: 18 },
      { type: "mathInline", fontFamily: "serif", fontSize: 18 },
      { type: "mathInline", fontFamily: "serif", fontSize: 18 },
      { type: "text", fontFamily: "sans-serif", fontSize: 9 },
    ] });
  });

  it("copy-with replaces text while preserving the source run formatting", () => {
    const document = createDocument([{
      type: "paragraph",
      id: "p_copy_with",
      children: [
        { type: "text", text: "前半" },
        {
          type: "text",
          text: "変更前",
          marks: ["bold"],
          fontFamily: 'ui-serif, "Yu Mincho", serif',
          fontSize: 14,
        },
        { type: "text", text: "後半" },
      ],
    }]);
    document.metadata.styleUnits = { fontSize: "pt" };
    const session = createSigmaDocAgentSession({ document, selectedId: "p_copy_with" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_replace_inline_text", {
      targetId: "p_copy_with",
      from: 2,
      to: 5,
      quote: "変更前",
      replacement: "変更後",
    });

    expect(result.ok).toBe(true);
    expect(session.draftDocument.content[0]).toEqual({
      type: "paragraph",
      id: "p_copy_with",
      children: [
        { type: "text", text: "前半" },
        {
          type: "text",
          text: "変更後",
          marks: ["bold"],
          fontFamily: 'ui-serif, "Yu Mincho", serif',
          fontSize: 14,
        },
        { type: "text", text: "後半" },
      ],
    });
  });

  it("rejects a stale copy-with text patch without changing the draft", () => {
    const document = createDocument([paragraph("p_copy_with_stale", "現在の本文")]);
    const session = createSigmaDocAgentSession({ document, selectedId: "p_copy_with_stale" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_replace_inline_text", {
      targetId: "p_copy_with_stale",
      from: 0,
      to: 3,
      quote: "古い本文",
      replacement: "更新後",
    });

    expect(result.ok).toBe(false);
    expect(session.operations).toHaveLength(0);
    expect(session.draftDocument.content[0]).toEqual(paragraph("p_copy_with_stale", "現在の本文"));
  });

  it("reduces legacy full-text updates to a copy-with patch that preserves formatting", () => {
    const document = createDocument([{
      type: "paragraph",
      id: "p_legacy_update",
      children: [
        { type: "text", text: "前置き" },
        { type: "text", text: "変更前", fontFamily: "serif", fontSize: 14 },
        { type: "text", text: "末尾", marks: ["underline"] },
      ],
    }]);
    document.metadata.styleUnits = { fontSize: "pt" };
    const session = createSigmaDocAgentSession({ document, selectedId: "p_legacy_update" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_update_rich_content", {
      targetId: "p_legacy_update",
      text: "前置き変更後末尾",
    });

    expect(result.ok).toBe(true);
    expect(session.draftDocument.content[0]).toEqual({
      type: "paragraph",
      id: "p_legacy_update",
      children: [
        { type: "text", text: "前置き" },
        { type: "text", text: "変更後", fontFamily: "serif", fontSize: 14 },
        { type: "text", text: "末尾", marks: ["underline"] },
      ],
    });
  });

  it("formats an inline range without changing its text or unrelated marks", () => {
    const document = createDocument();
    document.content[0] = {
      type: "paragraph",
      id: "p_1",
      children: [
        { type: "text", text: "重要", marks: ["bold"] },
        { type: "text", text: "な結論" },
      ],
    };
    const session = createSigmaDocAgentSession({ document, selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_format_inline", {
      targetId: "p_1",
      from: 2,
      to: 5,
      quote: "な結論",
      style: {
        fontFamily: 'ui-serif, "Yu Mincho", serif',
        fontSize: 14,
        boxed: { enabled: true, variant: "double", tone: "blue" },
      },
    });

    expect(result.ok).toBe(true);
    expect(session.draftDocument.content[0]).toEqual({
      type: "paragraph",
      id: "p_1",
      children: [
        { type: "text", text: "重要", marks: ["bold"] },
        {
          type: "text",
          text: "な結論",
          marks: ["boxed"],
          fontFamily: 'ui-serif, "Yu Mincho", serif',
          fontSize: 14,
          boxedVariant: "double",
          boxedTone: "blue",
        },
      ],
    });
  });

  it("rejects an inline format operation when its quote is stale", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([paragraph("p_format", "現在の本文")]),
      selectedId: "p_format",
    });

    const result = executeSigmaDocAgentDraftTool(session, "draft_format_inline", {
      targetId: "p_format",
      from: 0,
      to: 3,
      quote: "古い本文",
      style: { fontSize: 16 },
    });

    expect(result.ok).toBe(false);
    expect(session.operations).toHaveLength(0);
    expect(session.draftDocument.content[0]).toEqual(paragraph("p_format", "現在の本文"));
  });

  it("keeps every explicitly typed math run as mathInline when updating rich content", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([paragraph("p_math_update", "[1] n=1 のとき")]),
      selectedId: "p_math_update",
    });

    const result = executeSigmaDocAgentDraftTool(session, "draft_update_rich_content", {
      targetId: "p_math_update",
      runs: [
        "[1] ",
        { type: "math", id: "math_n_eq_1", tex: "n=1" },
        " のとき、",
        { type: "math", id: "math_base_case", tex: "1^7-1=0" },
        " は 7 の倍数である。",
      ],
    });

    expect(result.ok).toBe(true);
    expect(session.draftDocument.content[0]).toMatchObject({
      type: "paragraph",
      id: "p_math_update",
      children: [
        { type: "text", text: "[1] " },
        { type: "mathInline", tex: "n=1", display: "inline" },
        { type: "text", text: " のとき、" },
        { type: "mathInline", tex: "1^7-1=0", display: "inline" },
        { type: "text", text: " は 7 の倍数である。" },
      ],
    });
    // New formulas get the app's ids, not the ones the AI wrote.
    const formulaIds = (session.draftDocument.content[0] as { children: Array<{ id?: string }> }).children.flatMap(({ id }) => (id ? [id] : []));
    expect(formulaIds).toHaveLength(2);
    expect(formulaIds).not.toEqual(expect.arrayContaining(["math_n_eq_1"]));
    expect(formulaIds).not.toEqual(expect.arrayContaining(["math_base_case"]));
  });

  it("returns SigmaDoc documents mentioned from the desktop composer", () => {
    const mentionedDocument = createDocument([paragraph("mentioned_p", "参照教材の本文")]);
    const session = createSigmaDocAgentSession({
      document: createDocument(),
      selectedId: "p_1",
      mentionedDocuments: [{
        id: "sigma-doc-file_other",
        fileId: "file_other",
        title: "参照教材",
        documentPath: "documents/file_other.sigmadoc.json",
        revision: 3,
        excerpt: "参照教材の本文",
        document: mentionedDocument,
      }],
    });

    const result = executeSigmaDocAgentReadTool(session, "get_mentioned_sigma_docs", {});

    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({
      documents: [{
        fileId: "file_other",
        title: "参照教材",
        revision: 3,
        document: {
          content: [expect.objectContaining({ id: "mentioned_p" })],
        },
      }],
    });
  });

  it("returns semantic material catalog entries and full material content", () => {
    const spring = materialItem("material_spring", "バネ素材");
    const session = createSigmaDocAgentSession({
      document: createDocument(),
      selectedId: "p_1",
      materials: [spring],
    });

    const catalogResult = executeSigmaDocAgentReadTool(session, "get_material_catalog", {
      concepts: ["バネ"],
    });
    const contentResult = executeSigmaDocAgentReadTool(session, "get_material_content", {
      materialId: "material_spring",
    });

    expect(catalogResult.ok).toBe(true);
    expect(catalogResult.data).toMatchObject({
      matchedCount: 1,
      materials: [{
        id: "material_spring",
        description: "力学の台車や小球に接続するコイルばね",
        usage: {
          aliases: ["spring", "coil"],
        },
        visualConcepts: ["バネ", "コイル", "spring"],
      }],
    });
    expect(contentResult.ok).toBe(true);
    expect(contentResult.data).toMatchObject({
      material: {
        id: "material_spring",
        content: {
          blocks: [expect.objectContaining({ id: "material_spring_text" })],
        },
      },
    });
  });

  it("inserts saved material content as cloned blocks and overlay shapes", () => {
    const spring = materialItem("material_spring", "バネ素材");
    const session = createSigmaDocAgentSession({
      document: createDocument(),
      selectedId: "p_1",
      materials: [spring],
    });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_material", {
      materialId: "material_spring",
      targetId: "p_1",
      x: 40,
      y: 72,
      scaleX: 1.5,
    });
    const draft = getSigmaDocAgentSessionDraft(session, {
      summary: "素材を挿入しました。",
      plan: ["素材挿入"],
      warnings: [],
    });
    const insertedBlock = draft.nextDocument.content[1];
    const overlayShape = draft.nextDocument.pageLayout?.overlay?.overlaySnapshot?.shapes[0];

    expect(result.ok).toBe(true);
    expect(insertedBlock).toMatchObject({
      type: "paragraph",
      children: [{ type: "text", text: "バネ定数 k" }],
    });
    expect(insertedBlock?.id).not.toBe("material_spring_text");
    // 素材本文の新規ブロックはこの時点でまだ計測できないため、アンカーは配置基準に
    // 使った既存ブロック側に付く (x/y は要求どおりの絶対座標のまま)。
    expect(overlayShape).toMatchObject({
      type: "geo",
      x: 40,
      y: 72,
      anchor: { type: "block", blockId: "p_1" },
      props: { w: 120, h: 36 },
    });
    expect(overlayShape?.id).not.toBe("material_spring_shape");
  });

  it("creates a problem and updates its answer in draft only", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const createResult = executeSigmaDocAgentDraftTool(session, "draft_create_problem", {
      targetId: "p_1",
      problem: {
        type: "problem",
        id: "problem_ai",
        tags: [],
        lead: [],
        prompt: [paragraph("prompt_ai", "二次方程式 x^2-1=0 を解け。")],
        answer: { type: "math", expected: "x=\\pm1" },
        solution: [paragraph("solution_ai", "因数分解して解く。")],
        hints: [],
      },
    });
    expect(createResult.ok).toBe(true);
    const [problemId] = createResult.changedIds;
    expect(problemId).not.toBe("problem_ai");

    const answerResult = executeSigmaDocAgentDraftTool(session, "draft_update_problem_answer", {
      targetId: problemId,
      answer: { type: "math", expected: "x=\\pm1" },
      solution: [paragraph("solution_ai_2", "x^2-1=(x-1)(x+1) より、x=\\pm1。")],
    });
    expect(answerResult.ok).toBe(true);

    const draft = getSigmaDocAgentSessionDraft(session, {
      summary: "問題と解答を作成しました。",
      plan: ["問題作成", "解答更新"],
      warnings: [],
      changedIds: [problemId],
    });

    expect(createDocument().content).toHaveLength(1);
    expect(draft.nextDocument.content).toHaveLength(3);
    expect(draft.nextDocument.content[1]).toMatchObject({
      type: "problem",
      id: problemId,
      answer: { expected: "x=\\pm1" },
    });
    expect(draft.nextDocument.content[2]).toMatchObject({
      type: "paragraph",
      children: [{ type: "text", text: "" }],
    });
    expect(draft.draft.operations).toHaveLength(2);
  });

  it("inserts body content and problem content from AI-friendly arguments", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const body = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "p_1",
      blocks: [
        {
          type: "heading",
          id: "ai_heading",
          level: 2,
          text: "平方完成",
          pagination: { break: true, keepWithNext: true },
        },
        {
          type: "paragraph",
          id: "ai_body_math",
          runs: [
            "次の式を平方完成すると ",
            { type: "math", id: "ai_math_square", tex: "x^2+4x+1=(x+2)^2-3" },
            " となる。",
          ],
        },
      ],
    });
    expect(body.ok).toBe(true);
    const [headingId, mathParagraphId] = body.changedIds;

    const createProblem = executeSigmaDocAgentDraftTool(session, "draft_create_problem_content", {
      targetId: mathParagraphId,
      id: "problem_ai_content",
      lead: { type: "heading", id: "lead_ai_content", level: 3, text: "確認問題" },
      prompt: [{
        id: "prompt_ai_content",
        runs: ["方程式 ", { type: "math", id: "prompt_math", tex: "x^2-4=0" }, " を解け。"],
      }],
      answerTex: "x=\\pm2",
      solution: { id: "solution_ai_content", text: "因数分解を使う。" },
      pagination: { keepTogether: true },
    });
    expect(createProblem.ok).toBe(true);
    const [problemId] = createProblem.changedIds;

    expect(executeSigmaDocAgentDraftTool(session, "draft_update_problem_content", {
      targetId: problemId,
      answerTex: "x=\\pm2",
      solution: [{
        id: "solution_ai_updated",
        runs: [
          { type: "math", id: "solution_math", tex: "x^2-4=(x-2)(x+2)" },
          " より、",
          { type: "math", id: "solution_answer_math", tex: "x=\\pm2" },
          "。",
        ],
      }],
      pagination: { break: true, keepTogether: true },
    }).ok).toBe(true);

    expect(session.draftDocument.content).toHaveLength(5);
    // 廃止したページ指定 (keepWithNext / keepTogether) は受け付けるが黙って落とす。
    expect(session.draftDocument.content[1]).toMatchObject({ type: "heading", id: headingId });
    expect((session.draftDocument.content[1] as { pagination?: unknown }).pagination).toEqual({ break: true });
    expect(session.draftDocument.content[2]).toMatchObject({
      type: "paragraph",
      id: mathParagraphId,
    });
    expect(session.draftDocument.content[2]).toHaveProperty(
      "children",
      expect.arrayContaining([expect.objectContaining({ type: "mathInline", tex: "x^2+4x+1=(x+2)^2-3" })]),
    );
    expect(session.draftDocument.content[3]).toMatchObject({
      type: "problem",
      id: problemId,
      lead: [{ type: "heading", children: [{ text: "確認問題" }] }],
      answer: { type: "math", expected: "x=\\pm2" },
    });
    expect((session.draftDocument.content[3] as { pagination?: unknown }).pagination).toEqual({ break: true });
    expect(session.draftDocument.content[3]).toHaveProperty(
      "solution",
      [expect.objectContaining({
        type: "paragraph",
        children: expect.arrayContaining([expect.objectContaining({ type: "mathInline", tex: "x=\\pm2" })]),
      })],
    );
    expect(executeSigmaDocAgentDraftTool(session, "draft_update_problem_content", {
      targetId: problemId,
      pagination: null,
    }).ok).toBe(true);
    expect(session.draftDocument.content[3]).not.toHaveProperty("pagination");
    expect(session.draftDocument.content[4]).toMatchObject({
      type: "paragraph",
      children: [{ type: "text", text: "" }],
    });
  });

  it("drops abolished keep hints and clears pagination without rewriting paragraph content", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([paragraph("p_1", "本文")]),
      selectedId: "p_1",
    });

    expect(executeSigmaDocAgentDraftTool(session, "draft_update_rich_content", {
      targetId: "p_1",
      pagination: { break: true, keepTogether: true, keepWithNext: true },
    }).ok).toBe(true);
    expect(session.draftDocument.content[0]).toMatchObject({
      id: "p_1",
      children: [{ type: "text", text: "本文" }],
      pagination: { break: true },
    });
    expect((session.draftDocument.content[0] as { pagination?: unknown }).pagination).toEqual({ break: true });

    expect(executeSigmaDocAgentDraftTool(session, "draft_update_rich_content", {
      targetId: "p_1",
      pagination: null,
    }).ok).toBe(true);
    expect(session.draftDocument.content[0]).not.toHaveProperty("pagination");
  });

  it("draft_replace_block replaces an existing block in place via the replace op", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([paragraph("p_1", "元の本文"), paragraph("p_2", "残す本文")]),
      selectedId: "p_1",
    });

    const result = executeSigmaDocAgentDraftTool(session, "draft_replace_block", {
      targetId: "p_1",
      block: { type: "paragraph", id: "p_1", children: [{ type: "text", text: "更新後の本文" }] },
    });

    expect(result.ok).toBe(true);
    expect(session.draftDocument.content[0]).toMatchObject({
      type: "paragraph",
      id: "p_1",
      children: [{ type: "text", text: "更新後の本文" }],
    });
    expect(session.draftDocument.content[1]).toEqual(session.baseDocument.content[1]);
    expect(session.operations).toHaveLength(1);
    expect(session.operations[0]).toMatchObject({ targetId: "p_1" });
  });

  it("draft_replace_block rejects a block-type change and an unknown target", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([paragraph("p_1", "本文")]),
      selectedId: "p_1",
    });

    const typeChangeResult = executeSigmaDocAgentDraftTool(session, "draft_replace_block", {
      targetId: "p_1",
      block: { type: "heading", id: "p_1", level: 2, children: [{ type: "text", text: "見出し化" }] },
    });
    expect(typeChangeResult.ok).toBe(false);

    const missingTargetResult = executeSigmaDocAgentDraftTool(session, "draft_replace_block", {
      targetId: "p_missing",
      block: { type: "paragraph", id: "p_missing", children: [{ type: "text", text: "本文" }] },
    });
    expect(missingTargetResult.ok).toBe(false);
  });

  it("accepts problem solution arrays longer than eight blocks", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const longSolution = Array.from({ length: 12 }, (_, index) => ({
      id: `solution_long_${index + 1}`,
      text: `解説 ${index + 1}`,
    }));

    const createResult = executeSigmaDocAgentDraftTool(session, "draft_create_problem_content", {
      targetId: "p_1",
      id: "problem_long_solution",
      prompt: { id: "prompt_long_solution", text: "長い解説を持つ問題" },
    });
    expect(createResult.ok).toBe(true);

    const updateResult = executeSigmaDocAgentDraftTool(session, "draft_update_problem_content", {
      targetId: createResult.changedIds[0],
      solution: longSolution,
    });
    expect(updateResult.ok).toBe(true);

    const problem = session.draftDocument.content[1];
    const solution = problem.type === "problem" ? problem.solution : [];
    expect(solution).toHaveLength(longSolution.length);
    expect(solution[11]).toMatchObject({ children: [{ text: "解説 12" }] });
    expect(solution[11]?.id).not.toBe("solution_long_12");
  });

  it("stores a hand-drawn problem frame in the canonical form the document schema accepts", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const result = executeSigmaDocAgentDraftTool(session, "draft_create_problem_content", {
      targetId: "p_1",
      id: "problem_ai_frame",
      prompt: { id: "prompt_ai_frame", text: "AIが枠を描いた問題" },
      frame: {
        custom: { svg: '<svg viewBox="0 0 100 60"><rect x="2" y="2" width="96" height="56" fill="none" stroke="#c2410c" onclick="x()"/></svg>' },
      },
    });
    expect(result.ok).toBe(true);

    const problem = session.draftDocument.content[1];
    expect(problem.type === "problem" ? problem.frame : undefined).toMatchObject({
      enabled: true,
      styleId: "custom",
      custom: { width: 100, height: 60 },
    });
    const frame = problem.type === "problem" ? problem.frame : undefined;
    expect(frame?.custom?.svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(frame?.custom?.svg).not.toContain("onclick");
    expect(() => parseSigmaDocument(session.draftDocument)).not.toThrow();
  });

  it("rejects a problem frame drawing that cannot be used", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const result = executeSigmaDocAgentDraftTool(session, "draft_create_problem_content", {
      targetId: "p_1",
      id: "problem_ai_bad_frame",
      prompt: { id: "prompt_ai_bad_frame", text: "壊れた枠" },
      frame: { custom: { svg: "<div>not svg</div>" } },
    });
    expect(result.ok).toBe(false);
  });

  it("draft_update_problem_content can clear optional problem areas and the answer", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const created = executeSigmaDocAgentDraftTool(session, "draft_create_problem_content", {
      targetId: "p_1",
      id: "problem_clearable",
      lead: { id: "lead_clearable", text: "導入" },
      prompt: { id: "prompt_clearable", text: "問題文" },
      answerText: "答え",
      solution: { id: "solution_clearable", text: "解説" },
      hints: { id: "hint_clearable", text: "ヒント" },
    });
    expect(created.ok).toBe(true);
    const [problemId] = created.changedIds;

    const result = executeSigmaDocAgentDraftTool(session, "draft_update_problem_content", {
      targetId: problemId,
      lead: [],
      answer: null,
      solution: [],
      hints: [],
    });
    expect(result.ok).toBe(true);
    const problem = session.draftDocument.content.find((block) => block.id === problemId);
    expect(problem).toMatchObject({ type: "problem", lead: [], solution: [], hints: [] });
    expect(problem).not.toHaveProperty("answer");
  });

  it("accepts body content arrays longer than five blocks", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const blocks = Array.from({ length: 7 }, (_, index) => ({
      id: `body_long_${index + 1}`,
      text: `本文 ${index + 1}`,
    }));

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "p_1",
      blocks,
    });

    expect(result.ok).toBe(true);
    expect(session.draftDocument.content).toHaveLength(1 + blocks.length);
    expect(session.draftDocument.content.at(-1)).toMatchObject({
      id: result.changedIds.at(-1),
      children: [{ text: "本文 7" }],
    });
    expect(result.changedIds).not.toContain("body_long_7");
  });

  it("re-assigns colliding IDs in AI-friendly body and problem content", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const bodyResult = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "p_1",
      blocks: [{
        id: "p_1",
        runs: [{ type: "math", id: "p_1", tex: "x^2" }],
      }],
    });
    expect(bodyResult.ok).toBe(true);

    const body = session.draftDocument.content[1];
    expect(body).toMatchObject({ type: "paragraph" });
    expect(body?.id).not.toBe("p_1");
    if (body?.type === "paragraph") {
      const math = body.children.find((child) => child.type === "mathInline");
      expect(math?.id).not.toBe("p_1");
      expect(math?.id).not.toBe(body.id);
    }

    const problemResult = executeSigmaDocAgentDraftTool(session, "draft_create_problem_content", {
      targetId: body?.id,
      id: "p_1",
      prompt: { id: "p_1", text: "同じIDをAIが再利用しても挿入する。" },
    });
    expect(problemResult.ok).toBe(true);

    const problem = session.draftDocument.content[2];
    expect(problem).toMatchObject({ type: "problem" });
    expect(problem?.id).not.toBe("p_1");
    expect(problem?.type === "problem" ? problem.prompt[0]?.id : null).not.toBe("p_1");
  });

  it("supports replacing and creating problem lead with multiple canonical blocks", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const createResult = executeSigmaDocAgentDraftTool(session, "draft_create_problem_content", {
      targetId: "p_1",
      id: "problem_single_lead",
      title: "古いtitle入力",
      lead: { id: "lead_single", text: "確認問題" },
      prompt: [
        { id: "prompt_single", text: "方程式を解け。" },
        { id: "prompt_existing_tail", text: "末尾の補足。" },
      ],
    });
    expect(createResult.ok).toBe(true);
    const [problemId] = createResult.changedIds;

    const problem = session.draftDocument.content[1];
    expect(problem).toMatchObject({
      type: "problem",
      id: problemId,
      lead: [{ type: "paragraph", children: [{ text: "確認問題" }] }],
    });
    expect(problem.type === "problem" ? problem.lead : []).toHaveLength(1);
    const leadId = problem.type === "problem" ? problem.lead[0]!.id : "";
    const [promptId, promptTailId] = problem.type === "problem" ? problem.prompt.map((block) => block.id) : [];
    expect([leadId, promptId, promptTailId]).not.toEqual(expect.arrayContaining(["lead_single", "prompt_single", "prompt_existing_tail"]));

    const replaceLeadResult = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: problemId,
      area: "lead",
      blocks: [{ id: "lead_replaced", text: "更新した導入文" }],
    });
    expect(replaceLeadResult.ok).toBe(true);
    const replacedProblem = session.draftDocument.content[1];
    expect(replacedProblem).toMatchObject({
      type: "problem",
      lead: [
        { id: leadId, children: [{ text: "確認問題" }] },
        { id: replaceLeadResult.changedIds[1], children: [{ text: "更新した導入文" }] },
      ],
    });
    expect(replacedProblem.type === "problem" ? replacedProblem.lead : []).toHaveLength(2);

    const insertPromptResult = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: promptId,
      area: "prompt",
      blocks: [{ id: "prompt_inserted_near_target", text: "指定した問題文の直後" }],
    });
    expect(insertPromptResult.ok).toBe(true);
    const promptUpdatedProblem = session.draftDocument.content[1];
    const [insertedPromptId] = insertPromptResult.changedIds;
    expect(promptUpdatedProblem.type === "problem" ? promptUpdatedProblem.prompt.map((block) => block.id) : []).toEqual([
      promptId,
      insertedPromptId,
      promptTailId,
    ]);
    expect(session.operations.at(-1)).toMatchObject({
      operation: "insertAfter",
      targetId: promptId,
      insertedBlock: { id: insertedPromptId },
    });

    const multiLeadInsertResult = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: problemId,
      area: "lead",
      blocks: [
        { id: "lead_insert_many_1", text: "導入1" },
        { id: "lead_insert_many_2", text: "導入2" },
      ],
    });
    expect(multiLeadInsertResult.ok).toBe(true);
    const multiLeadProblem = session.draftDocument.content[1];
    expect(multiLeadProblem.type === "problem" ? multiLeadProblem.lead.map((block) => block.id) : [])
      .toEqual([leadId, replaceLeadResult.changedIds[1], ...multiLeadInsertResult.changedIds.slice(1)]);
    expect(multiLeadProblem.type === "problem" ? multiLeadProblem.lead : []).toHaveLength(4);

    const multiLeadCreateResult = executeSigmaDocAgentDraftTool(session, "draft_create_problem_content", {
      targetId: problemId,
      id: "problem_too_many_leads",
      lead: [
        { id: "lead_many_1", text: "導入1" },
        { id: "lead_many_2", text: "導入2" },
      ],
      prompt: { id: "prompt_many", text: "問題文" },
    });
    expect(multiLeadCreateResult.ok).toBe(true);
    const createdProblem = session.draftDocument.content.find((block) => block.id === multiLeadCreateResult.changedIds[0]);
    expect(createdProblem?.type === "problem" ? createdProblem.lead.map((block) => block.type === "paragraph" ? block.children : []) : [])
      .toEqual([[expect.objectContaining({ text: "導入1" })], [expect.objectContaining({ text: "導入2" })]]);
  });

  it("keeps additions to an existing problem area as additive insertAfter operations", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([{
        type: "problem",
        id: "problem_solution_insert",
        tags: [],
        lead: [],
        prompt: [paragraph("prompt_solution_insert", "問題文")],
        solution: [
          paragraph("solution_first", "最初の解答"),
          paragraph("solution_tail", "後続の解答"),
        ],
        hints: [],
      }]),
      selectedId: "solution_first",
    });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "solution_first",
      area: "solution",
      blocks: [
        { id: "solution_reason_1", text: "理由1" },
        { id: "solution_reason_2", text: "理由2" },
      ],
    });

    expect(result.ok).toBe(true);
    const [reason1, reason2] = result.changedIds;
    expect([reason1, reason2]).not.toEqual(expect.arrayContaining(["solution_reason_1", "solution_reason_2"]));
    const problem = session.draftDocument.content[0];
    expect(problem.type === "problem" ? problem.solution.map((block) => block.id) : []).toEqual([
      "solution_first",
      reason1,
      reason2,
      "solution_tail",
    ]);
    expect(session.operations).toMatchObject([
      { operation: "insertAfter", targetId: "solution_first", insertedBlock: { id: reason1 } },
      { operation: "insertAfter", targetId: reason1, insertedBlock: { id: reason2 } },
    ]);
  });

  it("converts LaTeX delimiters in AI-friendly text into inline math nodes", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "p_1",
      blocks: [
        {
          id: "ai_math_formula",
          text: "\\(x^2+1\\) を展開せずに扱う。必要なら \\(a+b\\) と \\(a-b\\) を別々に確認する。",
        },
      ],
    });

    expect(result.ok).toBe(true);
    expect(session.draftDocument.content[1]).toMatchObject({
      type: "paragraph",
      id: result.changedIds[0],
      children: [
        { type: "mathInline", tex: "x^2+1" },
        { type: "text", text: " を展開せずに扱う。必要なら " },
        { type: "mathInline", tex: "a+b" },
        { type: "text", text: " と " },
        { type: "mathInline", tex: "a-b" },
        { type: "text", text: " を別々に確認する。" },
      ],
    });
  });

  it("uses the document end as the insertion target when nothing is selected", () => {
    const document = createDocument([
      {
        type: "paragraph",
        id: "p_1",
        children: [{ type: "text", text: "最初の本文" }],
      },
      {
        type: "paragraph",
        id: "p_2",
        children: [{ type: "text", text: "末尾の本文" }],
      },
    ]);
    const session = createSigmaDocAgentSession({ document, selectedId: null });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      blocks: [{ id: "ai_unselected_note", text: "選択なしで末尾に追加する本文" }],
    });

    expect(result.ok).toBe(true);
    expect(session.draftDocument.content.map((block) => block.id)).toEqual([
      "p_1",
      "p_2",
      result.changedIds[0],
    ]);
    expect(session.operations[0]).toMatchObject({
      operation: "insertAfter",
      targetId: "p_2",
    });
  });

  it("treats strict-schema null placeholders as omitted top-level tool args", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const bodyResult = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: null,
      area: null,
      blocks: [{ id: "ai_null_placeholder_note", text: "nullは未指定として扱う。" }],
    });

    expect(bodyResult.ok).toBe(true);
    expect(session.operations[0]).toMatchObject({
      operation: "insertAfter",
      targetId: "p_1",
      insertedBlock: { id: bodyResult.changedIds[0], children: [{ text: "nullは未指定として扱う。" }] },
    });

    const shapeResult = executeSigmaDocAgentDraftTool(session, "draft_insert_overlay_shape", {
      targetId: null,
      shape: {
        id: "image_null_asset_shape",
        type: "image",
        x: 0,
        y: 44,
        rotation: 0,
        props: { assetId: "asset_null_mime", w: 120, h: 80 },
      },
      assets: {
        asset_null_mime: {
          id: "asset_null_mime",
          type: "image",
          props: {
            w: 120,
            h: 80,
            name: "asset.png",
            isAnimated: false,
            mimeType: null,
            src: "data:image/png;base64,AAAA",
            fileSize: 4,
          },
        },
      },
    });

    expect(shapeResult.ok).toBe(true);
    const asset = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.assets.asset_null_mime;
    expect(asset?.props.mimeType).toBeNull();
  });

  it("anchors overlay drafts to the document end when nothing is selected", () => {
    const document = createDocument([
      {
        type: "paragraph",
        id: "p_1",
        children: [{ type: "text", text: "最初の本文" }],
      },
      {
        type: "paragraph",
        id: "p_2",
        children: [{ type: "text", text: "末尾の本文" }],
      },
    ]);
    const session = createSigmaDocAgentSession({ document, selectedId: null });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
      id: "table_ai_unselected",
      kind: "variation",
    });

    expect(result.ok).toBe(true);
    const shape = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes[0];
    expect(shape).toMatchObject({
      id: createdShape(session, result)?.id,
      anchor: { type: "block", blockId: "p_2" },
    });
    expect(shape?.id).not.toBe("table_ai_unselected");
    expect(session.operations[0]).toMatchObject({
      operation: "insertTableShape",
      targetId: "p_2",
    });
  });

  it("rejects variation tables inserted as body array formulas", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const before = session.draftDocument;

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "p_1",
      blocks: [{
        id: "ai_bad_variation_table",
        tex: String.raw`\begin{array}{c|ccc}x&-\infty&0&\infty\\f'(x)&+&0&-\\f(x)&\nearrow&&\searrow\end{array}`,
      }],
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("draft_insert_table");
    expect(session.draftDocument).toBe(before);
    expect(session.operations).toHaveLength(0);
  });

  it("inserts shape, table, graph, and attached image overlay drafts", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument(),
      selectedId: "p_1",
      attachments: [{
        id: "media_1",
        name: "figure.png",
        mimeType: "image/png",
        dataUrl: "data:image/png;base64,AAAA",
        width: 800,
        height: 400,
        fileSize: 123,
      }],
    });

    const results = [executeSigmaDocAgentDraftTool(session, "draft_insert_overlay_shape", {
      targetId: "p_1",
      shape: rectangleShape("shape_ai"),
    }), executeSigmaDocAgentDraftTool(session, "draft_insert_table_shape", {
      targetId: "p_1",
      shape: tableShape("table_ai"),
    }), executeSigmaDocAgentDraftTool(session, "draft_insert_graph_shape", {
      targetId: "p_1",
      spec: {
        kind: "cartesian",
        title: "二次関数",
        width: 560,
        height: 320,
        viewBox: { xMin: "-1", xMax: "5", yMin: "-2", yMax: "8" },
        axes: { grid: true, showX: true, showY: true, showTicks: true },
        curves: [{ id: "curve_ai", expr: "x^2 - 5*x + 6", color: "#2563eb" }],
      },
      id: "graph_ai",
    }), executeSigmaDocAgentDraftTool(session, "draft_attach_image_asset", {
      targetId: "p_1",
      id: "image_ai",
      attachmentId: "media_1",
    })];
    expect(results.map((result) => result.ok)).toEqual([true, true, true, true]);

    const snapshot = session.draftDocument.pageLayout?.overlay?.overlaySnapshot;
    expect(snapshot?.shapes.map((shape) => shape.id)).toEqual(results.map((result) => createdShape(session, result)?.id));
    expect(snapshot?.shapes.map((shape) => shape.type)).toEqual(["geo", "tableShape", "graph2dShape", "image"]);
    expect(snapshot?.shapes.map((shape) => shape.id)).not.toEqual(expect.arrayContaining(["shape_ai", "table_ai", "graph_ai", "image_ai"]));
    expect(Object.keys(snapshot?.assets ?? {})).toHaveLength(1);
    expect(session.operations).toHaveLength(4);
  });

  it("inserts absolute shapes, tables, and graphs on a whiteboard CANVAS without anchors", () => {
    const session = createSigmaDocAgentSession({
      document: createWhiteboardDocument(),
      selectedId: null,
    });

    const shapeResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "CANVAS",
      id: "whiteboard_shape",
      kind: "rectangle",
      start: { x: 120, y: 80 },
      end: { x: 280, y: 180 },
    });
    const tableResult = executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
      targetId: "CANVAS",
      id: "whiteboard_table",
      x: 360,
      y: 220,
      cells: Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => "")),
    });
    const graphResult = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "CANVAS",
      id: "whiteboard_graph",
      x: 720,
      y: 440,
      axes: { showX: true, showY: true },
      curves: [{ id: "whiteboard_curve", expr: "x^2" }],
    });

    expect(shapeResult.ok).toBe(true);
    expect(tableResult.ok).toBe(true);
    expect(graphResult.ok).toBe(true);

    expect(createdShape(session, shapeResult)).toMatchObject({
      x: 120,
      y: 80,
    });
    expect(createdShape(session, shapeResult)).not.toHaveProperty("anchor");
    expect(createdShape(session, tableResult)).toMatchObject({
      x: 360,
      y: 220,
    });
    const whiteboardTable = createdShape<OverlayTableShape>(session, tableResult, "tableShape");
    expect(whiteboardTable?.props.table.rows).toHaveLength(4);
    expect(whiteboardTable?.props.table.columns).toHaveLength(5);
    expect(createdShape(session, tableResult)).not.toHaveProperty("anchor");
    expect(createdShape(session, graphResult, "graph2dShape")).toMatchObject({
      x: 720,
      y: 440,
    });
    expect(createdShape(session, graphResult, "graph2dShape")).not.toHaveProperty("anchor");
    expect(session.operations.map((operation) => operation.targetId)).toEqual([
      "CANVAS",
      "CANVAS",
      "CANVAS",
      "CANVAS",
      "CANVAS",
    ]);
  });

  it("rejects body and problem insertion in whiteboard mode", () => {
    const session = createSigmaDocAgentSession({
      document: createWhiteboardDocument(),
      selectedId: null,
    });
    const expectedMessage =
      "この教材は無限キャンバス(ホワイトボード)モードのため本文は挿入できません。\n" +
      "insert_shape/insert_table/insert_graphで図形として表現してください。";

    const bodyResult = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "CANVAS",
      blocks: ["本文"],
    });
    const problemResult = executeSigmaDocAgentDraftTool(session, "draft_create_problem_content", {
      targetId: "CANVAS",
      prompt: "問題文",
    });

    expect(bodyResult).toMatchObject({ ok: false, message: expectedMessage });
    expect(problemResult).toMatchObject({ ok: false, message: expectedMessage });
    expect(session.draftDocument.content).toEqual([]);
    expect(session.operations).toEqual([]);
  });

  it("requires the explicit CANVAS target for whiteboard overlay insertion", () => {
    const session = createSigmaDocAgentSession({
      document: createWhiteboardDocument(),
      selectedId: null,
    });

    expect(executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      id: "missing_canvas_target",
      kind: "rectangle",
      start: { x: 10, y: 20 },
      end: { x: 110, y: 80 },
    })).toMatchObject({
      ok: false,
      message: expect.stringContaining('targetId: "CANVAS"'),
    });
    expect(session.operations).toEqual([]);
  });

  it("re-assigns a unique id when an overlay shape id collides with an existing shape", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    expect(executeSigmaDocAgentDraftTool(session, "draft_insert_overlay_shape", {
      targetId: "p_1",
      shape: rectangleShape("dup_shape"),
    }).ok).toBe(true);

    // 同じIDで再挿入しても「AI図形IDが既存のオーバーレイ図形と重複しています。」で失敗せず、
    // 新しい一意IDが採番されること。
    const second = executeSigmaDocAgentDraftTool(session, "draft_insert_overlay_shape", {
      targetId: "p_1",
      shape: rectangleShape("dup_shape"),
    });
    expect(second.ok).toBe(true);

    const shapes = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
    expect(shapes).toHaveLength(2);
    const ids = shapes.map((shape) => shape.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids[0]).toBe("dup_shape");
    expect(ids[1]).not.toBe("dup_shape");
  });

  it("re-assigns a unique id when a table shape id collides with an existing block", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    // 既存本文ブロックID "p_1" と重複する図形IDでも失敗しない。
    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_table_shape", {
      targetId: "p_1",
      shape: tableShape("p_1"),
    });
    expect(result.ok).toBe(true);

    const shapes = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
    expect(shapes).toHaveLength(1);
    expect(shapes[0]?.id).not.toBe("p_1");
  });

  it("re-assigns colliding high-level overlay IDs while preserving internal references", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument(),
      selectedId: "p_1",
      attachments: [{
        id: "media_1",
        name: "figure.png",
        mimeType: "image/png",
        dataUrl: "data:image/png;base64,AAAA",
        width: 800,
        height: 400,
        fileSize: 123,
      }],
    });

    expect(executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
      targetId: "p_1",
      id: "p_1",
      cells: [["表"]],
    }).ok).toBe(true);
    expect(executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "p_1",
      id: "p_1",
      axes: { xLabel: "x" },
      curves: [{ id: "curve_collision", expr: "x" }],
    }).ok).toBe(true);
    expect(executeSigmaDocAgentDraftTool(session, "draft_attach_image_asset", {
      targetId: "p_1",
      id: "p_1",
      assetId: "p_1",
      attachmentId: "media_1",
    }).ok).toBe(true);

    const snapshot = session.draftDocument.pageLayout?.overlay?.overlaySnapshot;
    const ids = [
      ...(snapshot?.shapes.map((shape) => shape.id) ?? []),
      ...Object.keys(snapshot?.assets ?? {}),
    ];
    expect(ids).not.toContain("p_1");
    expect(new Set(ids).size).toBe(ids.length);

    const graph = snapshot?.shapes.find((shape): shape is OverlayGraphShape => shape.type === "graph2dShape");
    const xLabelId = graph?.props.axisLabelTextShapeIds?.x;
    const xLabel = snapshot?.shapes.find((shape): shape is OverlayTextShape => shape.type === "text" && shape.id === xLabelId);
    expect(xLabel?.anchor).toEqual(expect.objectContaining({ type: "shape", shapeId: graph?.id }));
  });

  it("anchors overlay drafts to requested problem areas", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([{
        type: "problem",
        id: "problem_area",
        tags: [],
        lead: [],
        prompt: [paragraph("prompt_area", "図を見て答えよ。")],
        solution: [],
        hints: [],
      }]),
      selectedId: "problem_area",
    });

    const tableResult = executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
      targetId: "problem_area",
      area: "solution",
      cells: [["解答用の表"]],
    });

    expect(tableResult.ok).toBe(true);
    const problemAfterTable = session.draftDocument.content[0];
    expect(problemAfterTable.type === "problem" ? problemAfterTable.solution : null).toEqual([]);
    expect(createdShape(session, tableResult)).toMatchObject({
      type: "tableShape",
      anchor: { type: "block", blockId: "problem_area" },
    });
    expect(session.operations[0]).toMatchObject({
      operation: "insertTableShape",
      targetId: "problem_area",
    });
    expect(session.operations).toHaveLength(1);

    const graphResult = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "problem_area",
      area: "prompt",
      title: "一次関数",
      width: 320,
      height: 180,
      viewBox: { xMin: "-1", xMax: "4", yMin: "-1", yMax: "4" },
      axes: { grid: false, showX: true, showY: true },
      curves: [{ id: "curve_prompt_area", expr: "x", color: "#2563eb" }],
    });

    expect(graphResult.ok).toBe(true);
    const graph = createdShape<OverlayGraphShape>(session, graphResult, "graph2dShape");
    expect(graph?.anchor).toMatchObject({ type: "block", blockId: "prompt_area" });
  });

  it("inserts ordinary shapes from high-level AI tool arguments", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const triangleResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "triangle",
      start: { x: 10, y: 20 },
      end: { x: 130, y: 110 },
      label: "ABC",
    });
    const arrowResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "arrow",
      start: { x: 30, y: 140 },
      end: { x: 180, y: 140 },
      label: "移動",
    });
    const arcResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "arc",
      points: [
        { x: 40, y: 210 },
        { x: 90, y: 170 },
        { x: 150, y: 210 },
      ],
      arrowheadStart: "dot",
      arrowheadEnd: "arrow",
    });
    const labelResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "text",
      x: 200,
      y: 20,
      tex: "x^2+1",
    });

    expect([triangleResult, arrowResult, arcResult, labelResult].every((result) => result.ok)).toBe(true);
    const snapshot = session.draftDocument.pageLayout?.overlay?.overlaySnapshot;
    const triangle = createdShape<OverlayGeoShape>(session, triangleResult, "geo");
    const arrow = createdShape<OverlayArrowShape>(session, arrowResult, "arrow");
    const arc = createdShape(session, arcResult, "arc");
    const label = createdShape<OverlayTextShape>(session, labelResult, "text");

    expect(snapshot?.shapes.some((shape) => shape.type === "graph2dShape")).toBe(false);
    expect(triangle).toMatchObject({
      anchor: { type: "block", blockId: "p_1" },
      props: {
        geo: "triangle",
        w: 120,
        h: 90,
        label: "ABC",
        apexX: 60,
      },
    });
    expect(arrow).toMatchObject({
      anchor: { type: "block", blockId: "p_1" },
      props: {
        end: { x: 150, y: 0 },
        arrowheadStart: "none",
        arrowheadEnd: "arrow",
        label: "移動",
      },
    });
    expect(arc).toMatchObject({
      anchor: { type: "block", blockId: "p_1" },
      props: {
        arrowheadStart: "dot",
        arrowheadEnd: "arrow",
      },
    });
    expect(getTextShapeMathTex(label)).toBe("x^2+1");
    expect(session.operations).toHaveLength(4);
  });

  it.each(OVERLAY_ARROWHEADS)("accepts %s as an endpoint decoration", (head) => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    expect(executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      id: `shape_ai_head_${head}`,
      kind: "arrow",
      start: { x: 0, y: 0 },
      end: { x: 120, y: 0 },
      arrowheadStart: head,
      arrowheadEnd: head,
    }).ok).toBe(true);
    expect(session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes[0]).toMatchObject({
      props: { arrowheadStart: head, arrowheadEnd: head },
    });
  });

  it("rejects an endpoint decoration the schema does not define", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    expect(executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      id: "shape_ai_head_unknown",
      kind: "arrow",
      start: { x: 0, y: 0 },
      end: { x: 120, y: 0 },
      arrowheadEnd: "spiral",
    }).ok).toBe(false);
  });

  /**
   * The shapes these tools build are persisted as-is, so they have to satisfy the same validator
   * the file format does. A tool that produced a shape the schema rejects would fail at save time,
   * long after the AI turn that made it.
   */
  /**
   * The height a tool stores is a floor, not a layout: the lines the content already carries, so
   * the box is never shorter than its own line breaks while it waits to be measured. A list is the
   * case that used to be counted wrong — a list item's line, the blocks continuing it and the
   * sub-lists under it are all lines, and treating the whole list as one leaves the box a third of
   * the height it needs.
   */
  it("counts every line of a list when it derives a text box height", () => {
    const line = (id: string, text: string) => ({
      type: "listItem" as const,
      id,
      children: [{ type: "text" as const, text }],
    });
    const blocks = [{
      type: "list" as const,
      id: "list_1",
      listType: "bullet" as const,
      items: [
        { ...line("li_1", "一つ目"), continuations: [{ type: "paragraph" as const, id: "li_1_c", children: [{ type: "text" as const, text: "続き" }] }] },
        { ...line("li_2", "二つ目"), nested: [{ type: "list" as const, id: "list_2", listType: "bullet" as const, items: [line("li_3", "入れ子")] }] },
      ],
    }];

    // Four lines: two items, one continuation, one nested item — at the 16px line box of size "m".
    expect(getShapeToolTextBox(blocks, "m")).toEqual({ w: DEFAULT_TEXT_SHAPE_WIDTH, h: 64 });
  });

  it("converts text-shape Markdown into heading, paragraph math, and list blocks", () => {
    const blocks = createShapeToolMarkdownBlocks("## 見出し\n\n式 $x^2$ を考える。\n\n- 一つ\n- 二つ");

    expect(blocks.map((block) => block.type)).toEqual(["heading", "paragraph", "list"]);
    expect(blocks[0]).toMatchObject({ type: "heading", level: 2 });
    const paragraph = blocks[1];
    expect(paragraph?.type === "paragraph" ? paragraph.children : []).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "mathInline", tex: "x^2" }),
    ]));
    expect(blocks[2]).toMatchObject({
      type: "list",
      items: [{ children: [{ type: "text", text: "一つ" }] }, { children: [{ type: "text", text: "二つ" }] }],
    });
    expect(() => createShapeToolMarkdownBlocks("")).toThrow();
  });

  it("builds text and callout shapes the overlay validator accepts", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const textResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "text",
      text: "本文",
      tex: undefined,
    });
    const calloutResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "callout",
      text: "注意",
    });

    expect(textResult.ok && calloutResult.ok).toBe(true);
    const built = [createdShape(session, textResult, "text"), createdShape(session, calloutResult, "callout")];

    expect(built).toHaveLength(2);
    for (const shape of built) {
      expect(isOverlayShape(shape)).toBe(true);
    }
  });

  it("gives an inserted text shape the default width when the AI names none", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const shapeAutoTextResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "text",
      x: 20,
      y: 30,
      text: "あいうえおかきくけこ",
    });
    expect(shapeAutoTextResult.ok).toBe(true);
    const autoText = createdShape<OverlayTextShape>(session, shapeAutoTextResult, "text");

    // The same default every other creation path takes — a text box's width is chosen, and a tool
    // that chose nothing gets the choice everyone else gets.
    expect(autoText?.props.w).toBe(DEFAULT_TEXT_SHAPE_WIDTH);
    // One line of content, so one line of height. The editor writes the measured height back the
    // first time it draws the shape; this is only the floor it cannot be shorter than.
    expect(autoText?.props.h).toBe(16);
  });

  it("uses radius arguments as the rendered size for circles and ellipses", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const shapeRadiusCircleResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "circle",
      x: 24,
      y: 36,
      r: 42,
    });
    expect(shapeRadiusCircleResult.ok).toBe(true);
    const shapeRadiusEllipseResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "ellipse",
      x: 147.4,
      y: 600.1,
      rx: 111,
      ry: 48,
    });
    expect(shapeRadiusEllipseResult.ok).toBe(true);
    const shapeRadiusEllipseRxOnlyResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "ellipse",
      rx: 40,
      label: "あいうえおかきくけこさしすせそたちつてと",
    });
    expect(shapeRadiusEllipseRxOnlyResult.ok).toBe(true);
    const shapeRadiusEllipseRyOnlyResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "ellipse",
      ry: 30,
      label: "あいうえおかきくけこさしすせそたちつてと",
    });
    expect(shapeRadiusEllipseRyOnlyResult.ok).toBe(true);

    const circle = createdShape<OverlayGeoShape>(session, shapeRadiusCircleResult, "geo");
    const ellipse = createdShape<OverlayGeoShape>(session, shapeRadiusEllipseResult, "geo");
    const ellipseRxOnly = createdShape<OverlayGeoShape>(session, shapeRadiusEllipseRxOnlyResult, "geo");
    const ellipseRyOnly = createdShape<OverlayGeoShape>(session, shapeRadiusEllipseRyOnlyResult, "geo");

    expect(circle).toMatchObject({
      x: 24,
      y: 36,
      props: { geo: "ellipse", w: 84, h: 84 },
    });
    expect(ellipse).toMatchObject({
      x: 147.4,
      y: 600.1,
      props: { geo: "ellipse", w: 222, h: 96 },
    });
    expect(ellipseRxOnly?.props).toMatchObject({ w: 80, h: 96 });
    expect(ellipseRyOnly?.props).toMatchObject({ w: 352, h: 60 });
  });

  it("takes the width the AI asked for and derives the height from the content", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const shapeFixedTextResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "text",
      text: "一行目\n二行目",
      w: 120,
    });
    expect(shapeFixedTextResult.ok).toBe(true);
    const fixedText = createdShape<OverlayTextShape>(session, shapeFixedTextResult, "text");

    expect(fixedText?.props).toMatchObject({ w: 120, h: 32 });
  });

  /**
   * A text shape's height is its content's, and the editor overwrites the stored value with the
   * measured one the first time it draws the shape. A tool that asked for a height would be asking
   * for something that cannot be honoured, so it is refused rather than accepted and dropped.
   */
  it("refuses a height on an inserted text shape", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      id: "shape_height_text",
      kind: "text",
      text: "固定サイズ",
      w: 120,
      h: 48,
    });

    expect(result.ok).toBe(false);
    expect(session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [])
      .not.toContainEqual(expect.objectContaining({ id: "shape_height_text" }));
  });

  it("refuses the removed auto-wrapping argument outright", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    expect(executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      id: "shape_wrapped_text",
      kind: "text",
      text: "あいうえおかきくけこ",
      maxWidth: 64,
    }).ok).toBe(false);
  });

  it("expands labeled ordinary shapes when AI omits width and height", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const shapeAutoLabelResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "rectangle",
      x: 20,
      y: 30,
      label: "あいうえおかきくけこさしすせそたちつてと",
    });
    expect(shapeAutoLabelResult.ok).toBe(true);

    const shape = createdShape<OverlayGeoShape>(session, shapeAutoLabelResult, "geo");

    expect(shape?.props.w).toBe(352);
    expect(shape?.props.h).toBe(96);
    expect(shape?.props.label).toBe("あいうえおかきくけこさしすせそたちつてと");
  });

  it("rejects text-only sizing arguments for non-text shape insertion", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      id: "shape_old_size_args",
      kind: "rectangle",
      w: 120,
      h: 80,
      label: "旧サイズ指定",
    });

    expect(result.ok).toBe(false);
    expect(session.operations).toHaveLength(0);
  });

  it("inserts an empty callout as one rich-text-capable shape", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const calloutSimpleResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "callout",
    });
    expect(calloutSimpleResult.ok).toBe(true);

    const snapshot = session.draftDocument.pageLayout?.overlay?.overlaySnapshot;
    const callout = createdShape<OverlayCalloutShape>(session, calloutSimpleResult, "callout");

    expect(callout).toMatchObject({
      type: "callout",
      anchor: { type: "block", blockId: "p_1" },
      props: {
        w: 180,
        h: 68,
        radius: 18,
        color: "black",
        size: "m",
      },
    });
    expect(callout?.props.tail.baseStart.x).toBeCloseTo(39.6);
    expect(callout?.props.tail.baseStart.y).toBe(68);
    expect(callout?.props.tail.baseEnd.x).toBeCloseTo(75.6);
    expect(callout?.props.tail.baseEnd.y).toBe(68);
    expect(callout?.props.tail.tip.x).toBeCloseTo(25.2);
    expect(callout?.props.tail.tip.y).toBe(96);
    expect(callout?.props.blocks[0]?.type).toBe("paragraph");
    expect(snapshot?.shapes).toHaveLength(1);
    expect(session.operations).toHaveLength(1);
  });

  it("inserts callout with text and auto-sizes based on text", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const calloutWithTextResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "callout",
      text: "短い文字",
    });
    expect(calloutWithTextResult.ok).toBe(true);

    const snapshot = session.draftDocument.pageLayout?.overlay?.overlaySnapshot;
    const callout = createdShape<OverlayCalloutShape>(session, calloutWithTextResult, "callout");

    expect(callout).toBeDefined();
    expect(callout?.props.w).toBeGreaterThan(40); // Minimum plus padding
    expect(callout?.props.h).toBeGreaterThan(30);
    expect(JSON.stringify(callout?.props.blocks)).toContain("短い文字");
    expect(callout?.parentId).toBeUndefined();
    expect(snapshot?.shapes).toHaveLength(1);
    expect(session.operations).toHaveLength(1);
  });

  it("inserts callout with long text and groups them properly", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const calloutLongTextResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "callout",
      text: "これは非常に長いテキストです。複数行に渡って、吹き出しの枠内に収まる必要があります。このテキストは充分に長いので、検証するのに適しています。",
    });
    expect(calloutLongTextResult.ok).toBe(true);

    const snapshot = session.draftDocument.pageLayout?.overlay?.overlaySnapshot;
    const callout = createdShape<OverlayCalloutShape>(session, calloutLongTextResult, "callout");

    expect(callout).toBeDefined();
    expect(callout?.props.w).toBeGreaterThan(120);
    expect(JSON.stringify(callout?.props.blocks)).toContain("これは非常に長いテキストです");
    expect((snapshot?.shapes ?? []).filter((shape) => shape.type === "text")).toHaveLength(0);
    expect(session.operations).toHaveLength(1);
  });

  it("respects explicit w/h for callout with text", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const calloutFixedSizeResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "callout",
      text: "固定サイズ",
      w: 200,
      h: 100,
      cornerRadius: 26,
    });
    expect(calloutFixedSizeResult.ok).toBe(true);

    const callout = createdShape<OverlayCalloutShape>(session, calloutFixedSizeResult, "callout");

    expect(callout?.props.w).toBe(200);
    expect(callout?.props.h).toBe(100);
    expect(callout?.props.radius).toBe(26);
    expect(JSON.stringify(callout?.props.blocks)).toContain("固定サイズ");
    expect(session.operations).toHaveLength(1);
  });

  it("allows w/h for callout (not just text)", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    // Callout without text should allow w/h
    const result1 = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "callout",
      w: 150,
      h: 80,
    });

    expect(result1.ok).toBe(true);
    const callout = createdShape<OverlayCalloutShape>(session, result1, "callout");
    expect(callout?.props.w).toBe(150);
    expect(callout?.props.h).toBe(80);
  });

  it("rejects the removed wrap-width argument on a callout too", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      id: "callout_bad_maxwidth",
      kind: "callout",
      text: "テキスト",
      maxWidth: 100,
    });

    expect(result.ok).toBe(false);
    expect(session.operations).toHaveLength(0);
  });

  it("keeps the block anchor on the single callout object", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const calloutAnchorTestResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "callout",
      text: "テスト",
    });
    expect(calloutAnchorTestResult.ok).toBe(true);

    const snapshot = session.draftDocument.pageLayout?.overlay?.overlaySnapshot;
    const callout = createdShape<OverlayCalloutShape>(session, calloutAnchorTestResult, "callout");

    expect(callout).toBeDefined();
    expect(callout?.anchor).toMatchObject({ type: "block", blockId: "p_1" });
    expect(JSON.stringify(callout?.props.blocks)).toContain("テスト");
    expect(snapshot?.shapes).toHaveLength(1);
  });


  it("inserts table and graph from high-level AI tool arguments", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    expect(executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
      targetId: "p_1",
      id: "table_ai_high",
      kind: "variation",
      cells: [
        ["x", "", "0", ""],
        ["f'(x)", "+", "0", "-"],
        ["f(x)", { type: "trend", direction: "up" }, "", { type: "trend", direction: "down" }],
      ],
    }).ok).toBe(true);

    expect(executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "p_1",
      id: "graph_ai_high",
      title: "放物線",
      width: 560,
      height: 320,
      viewBox: { xMin: "-3", xMax: "3", yMin: "-1", yMax: "5" },
      axes: { grid: true, showX: true, showY: true, showTicks: true, xLabel: "s", yLabel: "t" },
      curves: [{ id: "curve_ai_high", expr: "x^2", label: "y=x^2" }],
      points: [{ id: "point_origin", x: "0", y: "0", label: "O" }],
      showFormulaLabels: true,
    }).ok).toBe(true);

    const snapshot = session.draftDocument.pageLayout?.overlay?.overlaySnapshot;
    const table = snapshot?.shapes.find((shape): shape is OverlayTableShape => shape.type === "tableShape");
    const graph = snapshot?.shapes.find((shape): shape is OverlayGraphShape => shape.type === "graph2dShape");
    const textShapesById = new Map((snapshot?.shapes ?? [])
      .filter((shape): shape is OverlayTextShape => shape.type === "text")
      .map((shape) => [shape.id, shape]));

    expect(table?.props.table.kind).toBe("variation");
    expect(table?.props.table.cells.some((cell) => cell.content.some((content) => content.type === "trend"))).toBe(false);
    expect(table ? tableCellTexValues(table.props.table) : []).toEqual(expect.arrayContaining(["\\nearrow", "\\searrow"]));
    expect(graph?.props.boundsMode).toBe("plot");
    expect(graph?.props.w).toBe(496);
    expect(graph?.props.spec.width).toBe(560);
    expect(graph?.props.spec.axes.xLabel).toBe("");
    expect(graph?.props.spec.axes.yLabel).toBe("");
    expect(graph?.props.axisLabelTextShapeIds?.x).toBeDefined();
    expect(graph?.props.axisLabelTextShapeIds?.y).toBeDefined();
    expect(getTextShapeMathTex(textShapesById.get(graph?.props.axisLabelTextShapeIds?.x ?? ""))).toBe("s");
    expect(getTextShapeMathTex(textShapesById.get(graph?.props.axisLabelTextShapeIds?.y ?? ""))).toBe("t");
    expect(getTextShapeMathTex(textShapesById.get(graph?.props.pointLabelTextShapeIdsByPointId?.point_origin ?? ""))).toBe("O");
    expect(getTextShapeMathTex(textShapesById.get(graph?.props.labelTextShapeIdsByCurveId?.curve_ai_high ?? ""))).toBe("y=x^2");
    expect(textShapesById.get(graph?.props.axisLabelTextShapeIds?.x ?? "")?.anchor).toEqual(
      expect.objectContaining({ type: "shape", shapeId: graph?.id }),
    );
    expect(graph?.props.spec.curves[0]).toMatchObject({
      id: "curve_ai_high",
      mode: "yOfX",
      dash: "solid",
      strokeWidth: 2.4,
    });
    expect(graph?.props.spec.showFormulaLabels).toBe(true);
  });

  it("keeps graph grid and ticks off by default for AI graph insertions", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "p_1",
      id: "graph_ai_default_axes",
      curves: [{ id: "curve_ai_default_axes", expr: "x^2" }],
    });

    expect(result.ok).toBe(true);
    const graph = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes
      .find((shape): shape is OverlayGraphShape => shape.type === "graph2dShape");
    expect(graph?.props.spec.axes.grid).toBe(false);
    expect(graph?.props.spec.axes.showTicks).toBe(false);
  });

  it("keeps implicit graph curve mode for AI graph insertions", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "p_1",
      id: "graph_ai_implicit",
      viewBox: { xMin: "-5", xMax: "5", yMin: "-5", yMax: "5" },
      curves: [
        {
          id: "curve_ai_implicit",
          expr: "x^2 - 4*x + y^2 - 22",
          label: "x^2 - 4x + y^2 = 22",
          mode: "implicit",
        },
      ],
    });

    expect(result.ok).toBe(true);
    const graph = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes
      .find((shape): shape is OverlayGraphShape => shape.type === "graph2dShape");
    expect(graph?.props.spec.curves[0]).toMatchObject({
      id: "curve_ai_implicit",
      expr: "x^2 - 4*x + y^2 - 22",
      label: "x^2 - 4x + y^2 = 22",
      mode: "implicit",
    });
  });

  it("defaults AI-inserted graphs to a monochrome palette and dash-differentiated curves", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "p_1",
      id: "graph_ai_monochrome",
      curves: [
        { id: "curve_ai_mono_main", expr: "x^2" },
        { id: "curve_ai_mono_second", expr: "x" },
      ],
      points: [
        { id: "point_ai_mono_default", x: "1", y: "1", label: "P" },
      ],
      // y=x^2 と y=x で 0<x<1 に囲まれる領域 (0.5, 0.4) が内部点。
      fills: [
        { id: "fill_ai_mono_default", x: "0.5", y: "0.4" },
      ],
    });

    expect(result.ok).toBe(true);
    const graph = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes
      .find((shape): shape is OverlayGraphShape => shape.type === "graph2dShape");

    // 主曲線は黒の実線のまま。
    expect(graph?.props.spec.curves[0]).toMatchObject({ color: "#0d0d0d", dash: "solid" });
    // 色を指定しなかった第2曲線は、白黒でも区別できるよう破線になり、色も赤/青/緑等に飛ばない。
    expect(graph?.props.spec.curves[1].dash).toBe("dashed");
    expect(graph?.props.spec.curves[1].color).not.toBe("#dc2626");
    expect(graph?.props.spec.curves[1].color).not.toBe("#2563eb");
    expect(graph?.props.spec.curves[1].color).not.toBe("#16a34a");
    expect(graph?.props.spec.curves[1].color).not.toBe("#9333ea");

    // 色未指定の点は黒、塗り領域は薄いグレーになる。
    expect(graph?.props.spec.points?.[0].color).toBe("#0d0d0d");
    expect(graph?.props.spec.fills?.[0].color).toBe("#d1d5db");
  });

  it("keeps an explicitly requested curve color and does not force it to dash", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "p_1",
      id: "graph_ai_explicit_color",
      curves: [
        { id: "curve_ai_explicit_main", expr: "x^2" },
        { id: "curve_ai_explicit_second", expr: "x", color: "#2563eb" },
      ],
      points: [
        { id: "point_ai_explicit_color", x: "1", y: "1", label: "Q", color: "#dc2626" },
      ],
    });

    expect(result.ok).toBe(true);
    const graph = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes
      .find((shape): shape is OverlayGraphShape => shape.type === "graph2dShape");

    expect(graph?.props.spec.curves[1]).toMatchObject({ color: "#2563eb", dash: "solid" });
    expect(graph?.props.spec.points?.[0].color).toBe("#dc2626");
  });

  it("normalizes points[].labelPlacement to one of the 8 compass directions", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "p_1",
      id: "graph_ai_label_placement",
      curves: [{ id: "curve_ai_label_placement", expr: "x^2" }],
      points: [
        { id: "point_ai_placement_explicit", x: "1", y: "1", label: "A", labelPlacement: "sw" },
        { id: "point_ai_placement_invalid", x: "2", y: "2", label: "B", labelPlacement: "north" },
        { id: "point_ai_placement_absent", x: "3", y: "3", label: "C" },
      ],
    });

    expect(result.ok).toBe(true);
    const graph = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes
      .find((shape): shape is OverlayGraphShape => shape.type === "graph2dShape");
    const points = graph?.props.spec.points ?? [];

    expect(points.find((point) => point.id === "point_ai_placement_explicit")?.labelPlacement).toBe("sw");
    expect(points.find((point) => point.id === "point_ai_placement_invalid")?.labelPlacement).toBeUndefined();
    expect(points.find((point) => point.id === "point_ai_placement_absent")?.labelPlacement).toBeUndefined();
  });

  it("creates a multi-critical-point variation table from the prompt example", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
      targetId: "p_1",
      kind: "variation",
      cells: [
        ["x", "-\\infty", "", "-1", "", "2", "", "\\infty"],
        ["f'(x)", "", "+", "0", "-", "0", "+", ""],
        ["f(x)", "", { type: "trend", direction: "up" }, "3", { type: "trend", direction: "down" }, "-1", { type: "trend", direction: "up" }, ""],
      ],
    });

    expect(result.ok).toBe(true);
    const table = createdShape<OverlayTableShape>(session, result, "tableShape")
      ?.props.table;
    expect(table?.kind).toBe("variation");
    expect(table?.columns).toHaveLength(8);
    expect(table?.cells.filter((cell) => cell.content.some((content) => content.type === "trend"))).toHaveLength(0);
    expect(table ? tableCellTexValues(table) : []).toEqual(expect.arrayContaining([
      "\\infty",
      "-1",
      "2",
      "+",
      "-",
      "0",
      "\\nearrow",
      "\\searrow",
    ]));
  });

  it("creates a variation table from semantic AI arguments", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
      targetId: "p_1",
      kind: "variation",
      criticalPoints: ["-1", "2"],
      derivativeSigns: ["f'(x)", "", "+", "0", "-", "0", "+", ""],
      trends: ["up", "down", "up"],
      criticalValues: ["3", "-1"],
    });

    expect(result.ok).toBe(true);
    expect(result.message).toContain("増減表");
    const shape = createdShape<OverlayTableShape>(session, result, "tableShape");
    const table = shape?.props.table;
    expect(table?.kind).toBe("variation");
    expect(shape?.props.w).toBeLessThanOrEqual(500);
    expect(table?.columns).toHaveLength(8);
    expect(table?.cells.filter((cell) => cell.content.some((content) => content.type === "trend"))).toHaveLength(0);
    expect(table ? tableCellTexValues(table) : []).toEqual(expect.arrayContaining([
      "-\\infty",
      "\\infty",
      "-1",
      "2",
      "+",
      "-",
      "0",
      "3",
      "\\nearrow",
      "\\searrow",
    ]));
  });

  it("creates a variation table template when only kind is specified", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
      targetId: "p_1",
      kind: "variation",
    });

    expect(result.ok).toBe(true);
    expect(result.message).toContain("増減表");
    const table = createdShape<OverlayTableShape>(session, result, "tableShape")
      ?.props.table;

    expect(table?.kind).toBe("variation");
    expect(table?.rows).toHaveLength(3);
    expect(table?.columns.length).toBeGreaterThan(1);
    expect(table ? tableCellTexValues(table) : []).toEqual(expect.arrayContaining([
      "-\\infty",
      "\\infty",
      "\\rightarrow",
    ]));
  });

  it("normalizes variation table convexity cells into mathInline symbols", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
      targetId: "p_1",
      kind: "variation",
      cells: [
        ["x", "-\\infty", "", "0", "", "\\infty"],
        ["f''(x)", "", "-", "0", "+", ""],
        ["凹凸", "", { type: "convexity", convexity: "上に凸" }, "", "下に凸", ""],
      ],
    });

    expect(result.ok).toBe(true);
    const table = createdShape<OverlayTableShape>(session, result, "tableShape")
      ?.props.table;

    expect(table?.cells.filter((cell) => cell.content.some((content) => content.type === "trend"))).toHaveLength(0);
    expect(table ? tableCellTexValues(table) : []).toEqual(expect.arrayContaining(["\\cap", "\\cup"]));
  });

  it("creates a sample-document-level range graph from Graph2DSpec", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "p_1",
      id: "ai_complex_range_graph",
      w: COMPLEX_RANGE_GRAPH_SPEC.width,
      h: COMPLEX_RANGE_GRAPH_SPEC.height,
      spec: COMPLEX_RANGE_GRAPH_SPEC,
    });

    expect(result.ok).toBe(true);
    const graph = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes
      .find((shape): shape is OverlayGraphShape => shape.type === "graph2dShape");
    expect(graph?.props.spec.curves).toHaveLength(8);
    expect(graph?.props.spec.fills).toHaveLength(4);
    expect(graph?.props.spec.annotations).toEqual([]);
    expect(graph?.props.spec.points?.every((point) => point.label === undefined)).toBe(true);
    expect(graph?.props.spec.curves.some((curve) => curve.mode === "xOfY")).toBe(true);
  });

  it("does not mutate draft when a tool fails validation", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const before = session.draftDocument;

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph_shape", {
      targetId: "missing",
      spec: {
        kind: "cartesian",
        title: "",
        width: 560,
        height: 320,
        viewBox: { xMin: "-5", xMax: "5", yMin: "-5", yMax: "5" },
        axes: { grid: false },
        curves: [],
      },
    });

    expect(result.ok).toBe(false);
    expect(session.draftDocument).toBe(before);
    expect(session.operations).toHaveLength(0);
  });

  it("rejects non-SigmaDoc shorthand tool arguments", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const before = session.draftDocument;

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_text_block", {
      targetId: "p_1",
      text: "これはSigmaDoc RichBlockではない本文",
      kind: "paragraph",
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("SigmaDoc形式に沿っていません");
    expect(session.draftDocument).toBe(before);
    expect(session.operations).toHaveLength(0);
  });

  it("includes body-content blocks in get_document_outline for AI addressing", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([
        paragraph("p_1", "本文パラグラフ"),
        {
          type: "problem",
          id: "problem_1",
          tags: [],
          lead: [],
          prompt: [paragraph("prompt_1", "問題文")],
          solution: [],
          hints: [],
        },
      ]),
      selectedId: "p_1",
    });

    const result = executeSigmaDocAgentReadTool(session, "get_document_outline", {});

    expect(result.ok).toBe(true);
    const outline = (result.data as { outline: Array<{ id: string; type: string; parentId?: string }> }).outline;
    expect(outline.find((entry) => entry.id === "p_1")).toMatchObject({ type: "paragraph" });
    expect(outline.find((entry) => entry.id === "prompt_1")).toMatchObject({ type: "paragraph", parentId: "problem_1" });
  });
});

describe("commitSigmaDocMutation", () => {
  it("applies deleteBlocks to the session draft document and tracks it separately from AiEditDraft operations", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([paragraph("p_1", "keep"), paragraph("p_2", "drop")]),
      selectedId: "p_1",
    });

    const result = commitSigmaDocMutation(session, {
      operation: "deleteBlocks",
      summary: "不要な段落を削除しました。",
      blockIds: ["p_2"],
    });

    expect(result.ok).toBe(true);
    expect(session.draftDocument.content.map((block) => block.id)).toEqual(["p_1"]);
    expect(session.mutationOperations).toHaveLength(1);
    expect(session.operations).toHaveLength(0);
    expect(session.changedIds).toEqual(["p_2"]);
  });

  it("applies updateOverlayShape/alignOverlayShapes/deleteOverlayShapes on shapes inserted earlier in the same session", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const insertA = executeSigmaDocAgentDraftTool(session, "draft_insert_overlay_shape", {
      targetId: "p_1",
      shape: rectangleShape("shape_a"),
    });
    const insertB = executeSigmaDocAgentDraftTool(session, "draft_insert_overlay_shape", {
      targetId: "p_1",
      shape: { ...rectangleShape("shape_b"), x: 40 },
    });
    expect(insertA.ok && insertB.ok).toBe(true);
    // Later tools in the same session point at what was inserted by the ids the results reported.
    const shapeA = createdShape(session, insertA)!.id;
    const shapeB = createdShape(session, insertB)!.id;

    const updateResult = commitSigmaDocMutation(session, {
      operation: "updateOverlayShape",
      summary: "図形の色を更新しました。",
      shapeId: shapeA,
      patch: { props: { color: "#ff0000" } },
    });
    expect(updateResult.ok).toBe(true);

    const alignResult = commitSigmaDocMutation(session, {
      operation: "alignOverlayShapes",
      summary: "左端で揃えました。",
      shapeIds: [shapeA, shapeB],
      mode: "left",
    });
    expect(alignResult.ok).toBe(true);

    let shapes = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
    expect(shapes.find((shape) => shape.id === shapeA)).toMatchObject({ props: { color: "#ff0000" } });
    expect(shapes.find((shape) => shape.id === shapeB)?.x).toBe(
      shapes.find((shape) => shape.id === shapeA)?.x,
    );

    const deleteResult = commitSigmaDocMutation(session, {
      operation: "deleteOverlayShapes",
      summary: "図形bを削除しました。",
      shapeIds: [shapeB],
    });
    expect(deleteResult.ok).toBe(true);

    shapes = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
    expect(shapes.map((shape) => shape.id)).toEqual([shapeA]);
    expect(session.mutationOperations.map((op) => op.operation)).toEqual([
      "updateOverlayShape",
      "alignOverlayShapes",
      "deleteOverlayShapes",
    ]);
  });

  it("reports a failed tool result and leaves the session untouched when a mutation op is invalid", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const before = session.draftDocument;

    const result = commitSigmaDocMutation(session, {
      operation: "deleteBlocks",
      summary: "存在しないブロックです。",
      blockIds: ["missing"],
    });

    expect(result.ok).toBe(false);
    expect(session.draftDocument).toBe(before);
    expect(session.mutationOperations).toHaveLength(0);
  });
});

describe("getSigmaDocAgentSessionDraft mutationOperations", () => {
  it("includes committed mutation ops in the returned draft so a proposal built from it can carry them", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([paragraph("p_1", "keep"), paragraph("p_2", "drop")]),
      selectedId: "p_1",
    });

    const result = commitSigmaDocMutation(session, {
      operation: "deleteBlocks",
      summary: "不要な段落を削除しました。",
      blockIds: ["p_2"],
    });
    expect(result.ok).toBe(true);

    const draft = getSigmaDocAgentSessionDraft(session, { summary: result.message, changedIds: result.changedIds });

    expect(draft.draft.operations).toHaveLength(0);
    expect(draft.draft.mutationOperations).toHaveLength(1);
    expect(draft.draft.mutationOperations?.[0]).toMatchObject({ operation: "deleteBlocks", blockIds: ["p_2"] });
    expect(draft.nextDocument.content.map((block) => block.id)).toEqual(["p_1"]);
  });
});

describe("summarizeSessionDraftForToolResult / summarizeSigmaDocMutationOps", () => {
  it("summarizes an AiEditDraft session without embedding full blocks or nextDocument", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    expect(executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "p_1",
      blocks: [{ type: "paragraph", id: "ai_body_added", runs: ["追加した本文"] }],
    }).ok).toBe(true);

    const draft = getSigmaDocAgentSessionDraft(session, {});
    const summary = summarizeSessionDraftForToolResult(draft);

    expect(summary).not.toHaveProperty("nextDocument");
    expect(summary.blockCount).toBe(session.draftDocument.content.length);
    expect(summary.operationSummaries).toHaveLength(1);
    expect(summary.operationSummaries[0]).toMatchObject({ type: "insertAfter", targetId: "p_1" });
    expect(summary.operationSummaries[0].insertedBlockIds).toHaveLength(1);
    expect(summary.revisionInfo.changedIds).toEqual(draft.changedIds);
  });

  it("summarizes deleteBlocks/moveBlocks/overlay-shape mutation ops with blockIds/shapeIds", () => {
    const summaries = summarizeSigmaDocMutationOps([
      { operation: "deleteBlocks", summary: "削除しました。", blockIds: ["a", "b"] },
      { operation: "moveBlocks", summary: "移動しました。", blockIds: ["a"], targetId: "c", position: "after" },
      { operation: "updateOverlayShape", summary: "更新しました。", shapeId: "shape_1", patch: {} },
      { operation: "alignOverlayShapes", summary: "整列しました。", shapeIds: ["shape_1", "shape_2"], mode: "left" },
      { operation: "deleteOverlayShapes", summary: "図形を削除しました。", shapeIds: ["shape_1"] },
    ]);

    expect(summaries).toEqual([
      { type: "deleteBlocks", blockIds: ["a", "b"], summaryText: "削除しました。" },
      { type: "moveBlocks", targetId: "c", blockIds: ["a"], summaryText: "移動しました。" },
      { type: "updateOverlayShape", shapeIds: ["shape_1"], summaryText: "更新しました。" },
      { type: "alignOverlayShapes", shapeIds: ["shape_1", "shape_2"], summaryText: "整列しました。" },
      { type: "deleteOverlayShapes", shapeIds: ["shape_1"], summaryText: "図形を削除しました。" },
    ]);
  });
});

const COMPLEX_RANGE_GRAPH_SPEC: Graph2DSpec = {
  kind: "cartesian",
  title: "正方形積の範囲",
  width: 560,
  height: 320,
  viewBox: { xMin: "-1.2", xMax: "1.2", yMin: "-1.2", yMax: "1.2" },
  axes: { grid: false, showX: true, showY: true, showTicks: false },
  curves: [
    { id: "range_edge_top_left", expr: "x + 1", mode: "yOfX", domain: { min: "-1", max: "0" }, color: "#0d0d0d" },
    { id: "range_edge_top_right", expr: "1 - x", mode: "yOfX", domain: { min: "0", max: "1" }, color: "#0d0d0d" },
    { id: "range_edge_bottom_left", expr: "-x - 1", mode: "yOfX", domain: { min: "-1", max: "0" }, color: "#0d0d0d" },
    { id: "range_edge_bottom_right", expr: "x - 1", mode: "yOfX", domain: { min: "0", max: "1" }, color: "#0d0d0d" },
    { id: "range_parabola_top", expr: "(1 - x^2)/2", mode: "yOfX", domain: { min: "-1", max: "1" }, color: "#2563eb" },
    { id: "range_parabola_bottom", expr: "(x^2 - 1)/2", mode: "yOfX", domain: { min: "-1", max: "1" }, color: "#2563eb" },
    { id: "range_parabola_left", expr: "(y^2 - 1)/2", mode: "xOfY", domain: { min: "-1", max: "1" }, color: "#2563eb" },
    { id: "range_parabola_right", expr: "(1 - y^2)/2", mode: "xOfY", domain: { min: "-1", max: "1" }, color: "#2563eb" },
  ],
  points: [
    { id: "range_point_right", x: "1", y: "0", color: "#0d0d0d" },
    { id: "range_point_top", x: "0", y: "1", color: "#0d0d0d" },
    { id: "range_point_left", x: "-1", y: "0", color: "#0d0d0d" },
    { id: "range_point_bottom", x: "0", y: "-1", color: "#0d0d0d" },
  ],
  annotations: [],
  fills: [
    { id: "range_fill_top", x: "0", y: "0.56", color: "#d1d5db", opacity: 0.5 },
    { id: "range_fill_right", x: "0.56", y: "0", color: "#d1d5db", opacity: 0.5 },
    { id: "range_fill_bottom", x: "0", y: "-0.56", color: "#d1d5db", opacity: 0.5 },
    { id: "range_fill_left", x: "-0.56", y: "0", color: "#d1d5db", opacity: 0.5 },
  ],
};

function createDocument(content?: SigmaDocument["content"]): SigmaDocument {
  return {
    version: "2.0",
    docId: "doc_agent_tools",
    metadata: { title: "Agent Tools" },
    content: content ?? [
      {
        type: "paragraph",
        id: "p_1",
        children: [{ type: "text", text: "基準本文" }],
      },
    ],
    outputProfiles: {
      student: { showSolutions: false, showHints: false },
      teacher: { showSolutions: true, showHints: true },
      answerBook: { onlySolutions: true, includeAnswers: true },
    },
  };
}

function createWhiteboardDocument(): SigmaDocument {
  return {
    ...createDocument([]),
    pageLayout: getDefaultPageLayout("whiteboard"),
  };
}

function paragraph(id: string, text: string) {
  return {
    type: "paragraph" as const,
    id,
    children: [{ type: "text" as const, text }],
  };
}

function materialItem(id: string, name: string): MaterialItem {
  const shape: OverlayGeoShape = {
    id: "material_spring_shape",
    type: "geo",
    x: 0,
    y: 0,
    anchor: { type: "page" },
    props: {
      w: 80,
      h: 24,
      geo: "rectangle",
      fill: "none",
      color: "black",
      labelColor: "black",
      dash: "solid",
      size: "m",
    },
  };
  return {
    version: 1,
    id,
    name,
    source: "user",
    description: "力学の台車や小球に接続するコイルばね",
    tags: ["力学"],
    usage: {
      useCases: ["小球や台車につながるバネを描くとき"],
      aliases: ["spring", "coil"],
    },
    visualConcepts: ["バネ", "コイル", "spring"],
    transformPolicy: { scale: true, rotate: false },
    ports: [
      { id: "leftEnd", label: "左端", x: 0, y: 12, kind: "leftEnd" },
      { id: "rightEnd", label: "右端", x: 80, y: 12, kind: "rightEnd" },
    ],
    content: {
      blocks: [paragraph("material_spring_text", "バネ定数 k")],
      overlaySnapshot: {
        version: 1,
        shapes: [shape],
        assets: {},
      },
    },
    createdAt: "2026-06-24T00:00:00.000Z",
    updatedAt: "2026-06-24T00:00:00.000Z",
  };
}

function tableCellTexValues(table: OverlayTableShape["props"]["table"]): string[] {
  const values: string[] = [];

  for (const cell of table.cells) {
    for (const content of cell.content) {
      if (content.type === "trend") {
        for (const node of content.label ?? []) {
          if (node.type === "mathInline") {
            values.push(node.tex);
          }
        }
        continue;
      }

      for (const node of content.children) {
        if (node.type === "mathInline") {
          values.push(node.tex);
        }
      }
    }
  }

  return values;
}

function rectangleShape(id: string) {
  return {
    id,
    type: "geo" as const,
    x: 0,
    y: 44,
    rotation: 0,
    props: {
      w: 180,
      h: 96,
      geo: "rectangle" as const,
      fill: "none" as const,
      color: "black",
      fillColor: "#ffffff",
      labelColor: "black",
      dash: "solid" as const,
      size: "m" as const,
      label: "補助線",
    },
  };
}

function tableShape(id: string) {
  const columns = [
    { id: "col_1", width: { mode: "auto" as const, min: 48 }, role: "label" as const },
    { id: "col_2", width: { mode: "fr" as const, value: 1, min: 56 }, role: "value" as const },
  ];
  const rows = [
    { id: "row_1", height: { mode: "auto" as const, min: 32 }, role: "header" as const },
    { id: "row_2", height: { mode: "auto" as const, min: 32 }, role: "body" as const },
  ];

  return {
    id,
    type: "tableShape" as const,
    x: 0,
    y: 44,
    rotation: 0,
    props: {
      w: 320,
      h: 96,
      table: {
        version: 1 as const,
        kind: "plain" as const,
        columns,
        rows,
        cells: rows.flatMap((row, rowIndex) =>
          columns.map((column, columnIndex) => ({
            id: `cell_${rowIndex}_${columnIndex}`,
            rowId: row.id,
            columnId: column.id,
            content: [{
              type: "paragraph" as const,
              id: `cell_p_${rowIndex}_${columnIndex}`,
              children: [{ type: "text" as const, text: rowIndex === 0 ? ["項目", "値"][columnIndex] : "" }],
              align: "center" as const,
            }],
          })),
        ),
        grid: {
          borderColor: "#111827",
          borderWidth: 1,
          borderStyle: "solid" as const,
          showOuterBorder: true,
          showInnerBorders: true,
        },
        defaultCellStyle: {
          align: "center" as const,
          verticalAlign: "middle" as const,
          paddingX: 8,
          paddingY: 5,
          color: "#111827",
          fontSize: 15,
          fontWeight: "normal" as const,
        },
      },
    },
  };
}

function getTextShapeMathTex(shape: OverlayTextShape | undefined): string | undefined {
  const node = overlayTextBlocksToInlineNodes(shape?.props.blocks ?? [])[0];
  return node?.type === "mathInline" ? node.tex : undefined;
}

describe("createTableSpecFromAiToolArgs: baseTable inheritance (update_table content-mode rebuild)", () => {
  it("inherits column width/row height/grid/defaultCellStyle from baseTable when the caller doesn't specify them", () => {
    const baseTable: SigmaTableSpec = tableShape("base").props.table;
    baseTable.columns[0]!.width = { mode: "fixed", value: 111 };
    baseTable.rows[1]!.height = { mode: "fixed", value: 77 };
    baseTable.grid.borderColor = "#ff00ff";
    baseTable.grid.borderWidth = 4;
    baseTable.defaultCellStyle.backgroundColor = "#eeeeee";
    baseTable.defaultCellStyle.color = "#654321";

    const rebuilt = createTableSpecFromAiToolArgs({ cells: [["A", "B"], ["C", "D"]] }, baseTable);

    expect(rebuilt.columns[0]!.width).toEqual({ mode: "fixed", value: 111 });
    expect(rebuilt.rows[1]!.height).toEqual({ mode: "fixed", value: 77 });
    expect(rebuilt.grid.borderColor).toBe("#ff00ff");
    expect(rebuilt.grid.borderWidth).toBe(4);
    expect(rebuilt.defaultCellStyle.backgroundColor).toBe("#eeeeee");
    expect(rebuilt.defaultCellStyle.color).toBe("#654321");
    // Content itself was rebuilt from the new `cells`.
    const firstCellText = rebuilt.cells[0]?.content[0];
    expect(firstCellText?.type).toBe("paragraph");
  });

  it("still applies explicit width/height/grid/defaultCellStyle overrides even when a baseTable is supplied", () => {
    const baseTable: SigmaTableSpec = tableShape("base").props.table;
    baseTable.columns[0]!.width = { mode: "fixed", value: 111 };

    const rebuilt = createTableSpecFromAiToolArgs({
      cells: [["A", "B"], ["C", "D"]],
      columns: [{ width: { mode: "fixed", value: 999 } }],
    }, baseTable);

    expect(rebuilt.columns[0]!.width).toEqual({ mode: "fixed", value: 999 });
  });

  it("insert_table's own path (no baseTable) is unaffected and still uses hard-coded defaults", () => {
    const inserted = createTableSpecFromAiToolArgs({ cells: [["A", "B"], ["C", "D"]] });
    expect(inserted.columns[0]!.width).toMatchObject({ mode: "auto" });
    expect(inserted.grid.borderColor).toBe("#111827");
    expect(inserted.defaultCellStyle.color).toBe("#111827");
  });
});

describe("applyAiTableCellPatches", () => {
  it("replaces exactly the targeted cell's content and leaves everything else identical", () => {
    const baseTable: SigmaTableSpec = tableShape("base").props.table;

    const patched = applyAiTableCellPatches(baseTable, [{ row: 1, col: 0, content: "変更後" }]);

    expect(patched.columns).toEqual(baseTable.columns);
    expect(patched.rows).toEqual(baseTable.rows);
    expect(patched.grid).toEqual(baseTable.grid);
    expect(patched.defaultCellStyle).toEqual(baseTable.defaultCellStyle);

    const targetRowId = baseTable.rows[1]!.id;
    const targetColumnId = baseTable.columns[0]!.id;
    for (const cell of patched.cells) {
      const original = baseTable.cells.find((item) => item.id === cell.id)!;
      if (cell.rowId === targetRowId && cell.columnId === targetColumnId) {
        expect(cell.content).not.toEqual(original.content);
        const paragraph = cell.content[0] as { type: string; children: Array<{ text?: string }> };
        expect(paragraph.type).toBe("paragraph");
        expect(paragraph.children.some((child) => child.text === "変更後")).toBe(true);
      } else {
        expect(cell.content).toEqual(original.content);
      }
    }
  });

  it("throws a Japanese error for an out-of-range row/col", () => {
    const baseTable: SigmaTableSpec = tableShape("base").props.table;
    expect(() => applyAiTableCellPatches(baseTable, [{ row: 99, col: 0, content: "x" }])).toThrow(/範囲外/);
    expect(() => applyAiTableCellPatches(baseTable, [{ row: 0, col: 99, content: "x" }])).toThrow(/範囲外/);
  });

  it("throws a Japanese error when a patch omits content (avoids silent cell wipe)", () => {
    const baseTable: SigmaTableSpec = tableShape("base").props.table;
    expect(() => applyAiTableCellPatches(baseTable, [{ row: 0, col: 0 }])).toThrow(/contentが指定されていません/);
  });

  it("throws a clear merged-cell error when the target position is covered by another cell's span", () => {
    const baseTable: SigmaTableSpec = tableShape("base").props.table;
    // Remove the (0,1) cell and make (0,0) span 2 columns → (0,1) is now covered by the merge.
    const col1Id = baseTable.columns[1]!.id;
    const row0Id = baseTable.rows[0]!.id;
    const merged: SigmaTableSpec = {
      ...baseTable,
      cells: baseTable.cells
        .filter((cell) => !(cell.rowId === row0Id && cell.columnId === col1Id))
        .map((cell) => (cell.rowId === row0Id && cell.columnId === baseTable.columns[0]!.id ? { ...cell, colSpan: 2 } : cell)),
    };
    expect(() => applyAiTableCellPatches(merged, [{ row: 0, col: 1, content: "x" }])).toThrow(/結合セル/);
  });
});

describe("AI挿入の座標系: shape.x/y は絶対、anchor.dx/dy はブロック相対デルタ", () => {
  // 提案プレビューと承認適用はどちらも resolveShapePosition しか通らないので、
  // 「resolveShapePosition が入力の絶対座標を再現する」が『提案位置=適用後位置』の
  // 実行可能な定義になる。
  function expectAnchorInvariant(document: SigmaDocument, shape: { x: number; y: number; anchor?: unknown }): void {
    const rects = estimateBlockRects(document);
    const resolved = resolveShapePosition(
      shape as Pick<OverlayShape, "x" | "y" | "anchor">,
      rects,
    );
    expect(resolved.x).toBeCloseTo(shape.x, 6);
    expect(resolved.y).toBeCloseTo(shape.y, 6);
  }

  function expectAnchorDelta(anchor: unknown, expected: { dx: number; dy: number }): void {
    const blockAnchor = anchor as { type: string; dx: number; dy: number };
    expect(blockAnchor.type).toBe("block");
    expect(blockAnchor.dx).toBeCloseTo(expected.dx, 6);
    expect(blockAnchor.dy).toBeCloseTo(expected.dy, 6);
  }

  function anchorRect(document: SigmaDocument, blockId: string) {
    const rect = estimateBlockRects(document).get(blockId);
    expect(rect).toBeDefined();
    return rect!;
  }

  it("converts insert_table absolute coordinates into a block-relative anchor", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const rect = anchorRect(session.draftDocument, "p_1");

    const tableAbsCoordsResult = executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
      targetId: "p_1",
      kind: "variation",
      x: rect.left + 40,
      y: rect.top + 260,
    });
    expect(tableAbsCoordsResult.ok).toBe(true);

    const table = createdShape<OverlayTableShape>(session, tableAbsCoordsResult, "tableShape");
    expect(table?.x).toBeCloseTo(rect.left + 40, 6);
    expect(table?.y).toBeCloseTo(rect.top + 260, 6);
    expectAnchorDelta(table?.anchor, { dx: 40, dy: 260 });
    expectAnchorInvariant(session.draftDocument, table!);
  });

  it("keeps a negative anchor dy when insert_shape places a figure above its anchor block", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const rect = anchorRect(session.draftDocument, "p_1");

    const shapeAboveBlockResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "circle",
      x: rect.left + 10,
      y: rect.top - 60,
      r: 40,
    });
    expect(shapeAboveBlockResult.ok).toBe(true);

    const circle = createdShape<OverlayGeoShape>(session, shapeAboveBlockResult, "geo");
    expect(circle?.anchor).toMatchObject({ type: "block", blockId: "p_1" });
    expectAnchorDelta(circle?.anchor, { dx: 10, dy: -60 });
    expectAnchorInvariant(session.draftDocument, circle!);
  });

  it("derives the placement anchor without clamping the requested offset", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const shapePlacedAboveResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "rectangle",
      placement: { anchorBlockId: "p_1", position: "above", offsetY: 40 },
    });
    expect(shapePlacedAboveResult.ok).toBe(true);

    const rectangle = createdShape<OverlayGeoShape>(session, shapePlacedAboveResult, "geo");
    expect(rectangle?.anchor).toMatchObject({ type: "block", blockId: "p_1", dx: 0, dy: -40 });
    expectAnchorInvariant(session.draftDocument, rectangle!);
  });

  it("defaults an omitted position to 24px below the anchor block origin", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const rect = anchorRect(session.draftDocument, "p_1");

    const shapeDefaultPosResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "p_1",
      kind: "rectangle",
    });
    expect(shapeDefaultPosResult.ok).toBe(true);

    const rectangle = createdShape<OverlayGeoShape>(session, shapeDefaultPosResult, "geo");
    expect(rectangle?.x).toBeCloseTo(rect.left, 6);
    expect(rectangle?.y).toBeCloseTo(rect.top + 24, 6);
    expectAnchorDelta(rectangle?.anchor, { dx: 0, dy: 24 });
  });

  it("anchors an inserted graph and keeps its owned labels on shape anchors", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const rect = anchorRect(session.draftDocument, "p_1");

    const graphAbsCoordsResult = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "p_1",
      x: rect.left + 24,
      y: rect.top + 120,
      axes: { xLabel: "x", yLabel: "y" },
      curves: [{ id: "curve_abs_coords", expr: "x^2" }],
    });
    expect(graphAbsCoordsResult.ok).toBe(true);

    const shapes = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
    const graph = createdShape<OverlayGraphShape>(session, graphAbsCoordsResult, "graph2dShape");
    expect(graph?.x).toBeCloseTo(rect.left + 24, 6);
    expect(graph?.y).toBeCloseTo(rect.top + 120, 6);
    expectAnchorDelta(graph?.anchor, { dx: 24, dy: 120 });
    expectAnchorInvariant(session.draftDocument, graph!);
    expect(shapes.filter((shape) => shape.type === "text").every((shape) => shape.anchor?.type === "shape")).toBe(true);
  });

  // targetId が problem の場合 resolveOverlayInsertionTarget が prompt[0] へ
  // アンカーを付け替える。ネストしたブロックも推定矩形に載っていないと
  // dx/dy に絶対座標がそのまま残り、描画時に blockTop 分だけ二重加算される。
  it("converts absolute coordinates for a problem target that re-anchors to its prompt block", () => {
    const document = createDocument([
      paragraph("p_1", "基準本文"),
      {
        type: "problem",
        id: "prob_1",
        tags: [],
        lead: [paragraph("prob_1_lead", "リード文")],
        prompt: [paragraph("prob_1_prompt", "問題文")],
        answer: { type: "math", expected: "x=1" },
        solution: [],
        hints: [],
      },
    ] as unknown as SigmaDocument["content"]);
    const session = createSigmaDocAgentSession({ document, selectedId: "p_1" });
    const promptRect = anchorRect(session.draftDocument, "prob_1_prompt");

    const shapeOnProblemResult = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", {
      targetId: "prob_1",
      kind: "circle",
      x: promptRect.left + 30,
      y: promptRect.top + 90,
      r: 40,
    });
    expect(shapeOnProblemResult.ok).toBe(true);

    const circle = createdShape<OverlayGeoShape>(session, shapeOnProblemResult, "geo");
    expect(circle?.anchor).toMatchObject({ type: "block", blockId: "prob_1_prompt" });
    expectAnchorDelta(circle?.anchor, { dx: 30, dy: 90 });
    expectAnchorInvariant(session.draftDocument, circle!);
  });

  it("anchors a raw insert_overlay_shape by its absolute coordinates", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const rect = anchorRect(session.draftDocument, "p_1");

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_overlay_shape", {
      targetId: "p_1",
      shape: {
        id: "raw_overlay_shape",
        type: "geo",
        x: rect.left + 15,
        y: rect.top + 300,
        rotation: 0,
        props: {
          w: 100,
          h: 60,
          geo: "rectangle",
          fill: "none",
          color: "black",
          fillColor: "#ffffff",
          labelColor: "black",
          dash: "solid",
          size: "m",
        },
      },
      assets: {},
    });
    expect(result.ok).toBe(true);

    const shape = createdShape(session, result);
    expectAnchorDelta(shape?.anchor, { dx: 15, dy: 300 });
    expectAnchorInvariant(session.draftDocument, shape!);
  });

  it("anchors every cloned material shape against the requested absolute origin", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument(),
      selectedId: "p_1",
      materials: [materialItem("material_placement", "ばね")],
    });
    const rect = anchorRect(session.draftDocument, "p_1");

    expect(executeSigmaDocAgentDraftTool(session, "draft_insert_material", {
      targetId: "p_1",
      materialId: "material_placement",
      x: rect.left + 50,
      y: rect.top + 200,
    }).ok).toBe(true);

    const shapes = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
    expect(shapes.length).toBeGreaterThan(0);
    expect(shapes[0]?.x).toBeCloseTo(rect.left + 50, 6);
    expect(shapes[0]?.y).toBeCloseTo(rect.top + 200, 6);
    for (const shape of shapes) {
      expect(shape.anchor?.type).toBe("block");
      expectAnchorInvariant(session.draftDocument, shape);
    }
  });
});

describe("normalizeAiShapeGeometryPatch: absolute→local-origin normalization + delta-based anchor recompute", () => {
  // blockTop≠0 fixtures: anchor.dy ≠ shape.y (dy = shape.y - blockTop) and anchor.dx ≠ shape.x
  // (dx = shape.x - blockLeft), so a delta bug (overwriting dy with absolute y) would be caught.
  // Here blockTop=380 (dy 120 vs y 500), blockLeft=30 (dx 10 vs x 40).
  function lineFixture(): OverlayLineShape {
    return {
      id: "line_1",
      type: "line",
      x: 40,
      y: 500,
      rotation: 0,
      anchor: { type: "block", blockId: "p_1", dx: 10, dy: 120 },
      props: {
        kind: "polyline",
        points: [{ x: 0, y: 0 }, { x: 60, y: 20 }],
        closed: false,
        color: "black",
        dash: "solid",
        size: "m",
      },
    };
  }

  function arrowFixture(): OverlayArrowShape {
    // blockTop=360 (dy 200 vs y 560), blockLeft=30 (dx 10 vs x 40).
    return {
      id: "arrow_1",
      type: "arrow",
      x: 40,
      y: 560,
      rotation: 0,
      anchor: { type: "block", blockId: "p_1", dx: 10, dy: 200 },
      props: {
        start: { x: 0, y: 0 },
        end: { x: 120, y: 0 },
        arrowheadEnd: "arrow",
        fill: "none",
        color: "black",
        labelColor: "black",
        dash: "solid",
        size: "m",
      },
    };
  }

  it("normalizes a line's absolute points to the first-point origin and shifts the anchor by the delta", () => {
    const patch = normalizeAiShapeGeometryPatch(lineFixture(), {
      points: [{ x: 60, y: 600 }, { x: 120, y: 640 }, { x: 180, y: 600 }],
      closed: true,
    });
    expect(patch.x).toBe(60);
    expect(patch.y).toBe(600);
    expect(patch.props.points).toEqual([{ x: 0, y: 0 }, { x: 60, y: 40 }, { x: 120, y: 0 }]);
    expect(patch.props.closed).toBe(true);
    // dy shifts by (600-500)=100 → 220; dx shifts by (60-40)=20 → 30. NOT overwritten with abs y/x.
    expect(patch.anchor).toEqual({ type: "block", blockId: "p_1", dx: 30, dy: 220 });
  });

  it("PRESERVES position (anchor & shape.y unchanged) when the existing absolute points are echoed back", () => {
    // Fixture line's current absolute points: origin = shape {40,500}, second = {100,520}.
    const patch = normalizeAiShapeGeometryPatch(lineFixture(), { points: [{ x: 40, y: 500 }, { x: 100, y: 520 }] });
    expect(patch.x).toBe(40);
    expect(patch.y).toBe(500);
    // Delta is zero → anchor identical to the existing one (no teleport by blockTop).
    expect(patch.anchor).toEqual({ type: "block", blockId: "p_1", dx: 10, dy: 120 });
  });

  it("leaves dx absent (does not reintroduce a blockLeft offset) when the existing anchor has no dx", () => {
    const line = lineFixture();
    line.anchor = { type: "block", blockId: "p_1", dy: 120 };
    const patch = normalizeAiShapeGeometryPatch(line, { points: [{ x: 60, y: 600 }, { x: 120, y: 640 }] });
    expect(patch.x).toBe(60);
    expect(patch.anchor).toEqual({ type: "block", blockId: "p_1", dy: 220 });
    expect(patch.anchor && "dx" in patch.anchor).toBe(false);
  });

  it("only sets closed (no coord/anchor change) when points are omitted", () => {
    const patch = normalizeAiShapeGeometryPatch(lineFixture(), { closed: true });
    expect(patch.x).toBeUndefined();
    expect(patch.y).toBeUndefined();
    expect(patch.anchor).toBeUndefined();
    expect(patch.props).toEqual({ closed: true });
  });

  it("normalizes an arrow's absolute start/end to a start origin and shifts the anchor by the delta", () => {
    const patch = normalizeAiShapeGeometryPatch(arrowFixture(), {
      start: { x: 70, y: 700 },
      end: { x: 220, y: 730 },
    });
    expect(patch.x).toBe(70);
    expect(patch.y).toBe(700);
    expect(patch.props.start).toEqual({ x: 0, y: 0 });
    expect(patch.props.end).toEqual({ x: 150, y: 30 });
    // dy shifts by (700-560)=140 → 340; dx shifts by (70-40)=30 → 40.
    expect(patch.anchor).toEqual({ type: "block", blockId: "p_1", dx: 40, dy: 340 });
  });

  it("reconstructs the existing absolute start (and preserves the anchor) when only end is supplied", () => {
    // Fixture arrow: abs start {40,560}, abs end {160,560}.
    const patch = normalizeAiShapeGeometryPatch(arrowFixture(), { end: { x: 300, y: 600 } });
    expect(patch.x).toBe(40);
    expect(patch.y).toBe(560);
    expect(patch.props.start).toEqual({ x: 0, y: 0 });
    expect(patch.props.end).toEqual({ x: 260, y: 40 });
    // start unchanged → delta zero → anchor preserved.
    expect(patch.anchor).toEqual({ type: "block", blockId: "p_1", dx: 10, dy: 200 });
  });


  it("inserts boxBlock with valid styleId and normalizes inner blocks with math", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([paragraph("p1", "本文1")]),
      selectedId: "p1",
    });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "p1",
      blocks: [{
        type: "boxBlock",
        styleId: "itembox",
        title: "ポイント",
        blocks: [{ type: "paragraph", text: "計算は $x=1$ です。" }]
      }]
    });

    expect(result.ok).toBe(true);
    const boxBlock = session.draftDocument.content[1];
    expect(boxBlock).toMatchObject({
      type: "boxBlock",
      styleId: "itembox"
    });
    if (boxBlock.type === "boxBlock") {
      expect(boxBlock.title?.[0]).toMatchObject({ type: "text", text: "ポイント" });
      expect(boxBlock.blocks[0]).toMatchObject({
        type: "paragraph",
        children: [
          { type: "text", text: "計算は " },
          { type: "mathInline", tex: "x=1", display: "inline" },
          { type: "text", text: " です。" }
        ]
      });
    }
  });

  it("preserves list items and nested lists inside a boxBlock", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([paragraph("p1", "本文")]),
      selectedId: "p1",
    });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "p1",
      blocks: [{
        type: "boxBlock",
        styleId: "itembox",
        blocks: [{
          type: "list",
          listType: "ordered",
          start: 3,
          items: [{
            runs: ["式 ", { type: "math", tex: "x=1" }],
            nested: [{
              type: "list",
              listType: "bullet",
              items: [{ text: "途中式を残す。" }],
            }],
          }],
        }],
      }],
    });

    expect(result.ok).toBe(true);
    expect(session.draftDocument.content[1]).toMatchObject({
      type: "boxBlock",
      blocks: [{
        type: "list",
        listType: "ordered",
        start: 3,
        items: [{
          type: "listItem",
          children: [
            { type: "text", text: "式 " },
            { type: "mathInline", tex: "x=1" },
          ],
          nested: [{
            type: "list",
            listType: "bullet",
            items: [{
              type: "listItem",
              children: [{ type: "text", text: "途中式を残す。" }],
            }],
          }],
        }],
      }],
    });
  });

  it("keeps a requested (1) marker style and ignores it on bullets and unknown values", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([paragraph("p1", "本文")]),
      selectedId: "p1",
    });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "p1",
      blocks: [
        {
          type: "list",
          id: "paren",
          listType: "ordered",
          markerStyle: "paren",
          items: [{ id: "paren_1", text: "括弧付き" }],
        },
        {
          type: "list",
          id: "unknown_marker",
          listType: "ordered",
          markerStyle: "roman",
          items: [{ id: "unknown_1", text: "未知のマーカー" }],
        },
        {
          type: "list",
          id: "bullet",
          listType: "bullet",
          markerStyle: "paren",
          items: [{ id: "bullet_1", text: "箇条書き" }],
        },
      ],
    });

    expect(result.ok).toBe(true);
    expect(session.draftDocument.content[1]).toMatchObject({ type: "list", markerStyle: "paren" });
    expect(session.draftDocument.content[2]).not.toHaveProperty("markerStyle");
    expect(session.draftDocument.content[3]).not.toHaveProperty("markerStyle");
  });

  it("rejects invalid TeX in every rich child type of a top-level boxBlock", () => {
    const invalidMath = (id: string) => ({
      type: "mathInline" as const,
      id,
      tex: "\\unknown{x}",
      display: "inline" as const,
    });
    const blocks: BoxBlockChildBlock[] = [
      { type: "heading", id: "heading", level: 2, children: [invalidMath("bad_heading")] },
      { type: "paragraph", id: "paragraph", children: [invalidMath("bad_paragraph")] },
      {
        type: "list",
        id: "list",
        listType: "bullet",
        items: [{
          type: "listItem",
          id: "list_item",
          children: [invalidMath("bad_list")],
          nested: [{
            type: "list",
            id: "nested_list",
            listType: "ordered",
            items: [{ type: "listItem", id: "nested_item", children: [invalidMath("bad_nested_list")] }],
          }],
        }],
      },
      {
        type: "layoutSection",
        id: "layout",
        layout: { columnCount: 2 },
        children: [{ type: "paragraph", id: "layout_paragraph", children: [invalidMath("bad_layout")] }],
      },
      {
        type: "boxBlock",
        id: "nested_box",
        styleId: "fancybox",
        blocks: [{ type: "paragraph", id: "nested_box_paragraph", children: [invalidMath("bad_nested_box")] }],
      },
    ];
    const session = createSigmaDocAgentSession({
      document: createDocument([{
        type: "boxBlock",
        id: "box",
        styleId: "itembox",
        title: [invalidMath("bad_title")],
        blocks,
      }]),
      selectedId: "box",
    });

    const result = executeSigmaDocAgentDraftTool(session, "draft_validate", {});

    expect(result.ok).toBe(false);
    for (const id of [
      "bad_title",
      "bad_heading",
      "bad_paragraph",
      "bad_list",
      "bad_nested_list",
      "bad_layout",
      "bad_nested_box",
    ]) {
      expect(result.message).toContain(id);
    }
  });

  it("rejects invalid boxBlock styleId with list of available styles", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([paragraph("p1", "本文")]),
      selectedId: "p1",
    });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "p1",
      blocks: [{
        type: "boxBlock",
        styleId: "invalid-style",
        blocks: [{ type: "paragraph", text: "本文" }]
      }]
    });

    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/指定されたboxのスタイルが見つかりません/);
    expect(result.message).toContain("fancybox");
    expect(result.message).toContain("itembox");
  });

  it("prevents boxBlock insertion in problem areas", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([{
        type: "problem",
        id: "problem1",
        tags: [],
        lead: [],
        prompt: [paragraph("p_prompt", "問題文")],
        solution: [],
        hints: []
      }]),
      selectedId: "p_prompt",
    });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "p_prompt",
      area: "prompt",
      blocks: [{
        type: "boxBlock",
        styleId: "fancybox",
        blocks: [{ type: "paragraph", text: "本文" }]
      }]
    });

    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/boxBlockは問題エリア内に挿入できません/);
  });

  it("leaves a non-block anchor untouched (page/shape anchors carry no origin offset)", () => {
    const line = lineFixture();
    line.anchor = { type: "page" };
    const patch = normalizeAiShapeGeometryPatch(line, { points: [{ x: 60, y: 600 }, { x: 120, y: 640 }] });
    expect(patch.x).toBe(60);
    expect(patch.anchor).toBeUndefined();
  });
});

describe("draft_insert_graph3d / draft_update_graph3d", () => {
  const presetNames = buildGraph3DPresetNames(createTranslator("ja", "shape"));

  function findGraph3DShapes(session: ReturnType<typeof createSigmaDocAgentSession>): OverlayGraph3DShape[] {
    return (session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [])
      .filter((shape): shape is OverlayGraph3DShape => shape.type === "graph3dShape");
  }

  /** ツールの語彙に無い永続fieldを図形へ置く。cutsを書ける経路はツール側に存在しないので、
   * 「無関係な更新が既存のcutsを消さない」ことはここで作った状態からしか確かめられない。 */
  function putCutOnGraph3DShape(
    session: ReturnType<typeof createSigmaDocAgentSession>,
    shapeId: string,
    cut: Graph3DCut,
  ): void {
    const layout = session.draftDocument.pageLayout!;
    const snapshot = layout.overlay!.overlaySnapshot!;
    session.draftDocument = {
      ...session.draftDocument,
      pageLayout: {
        ...layout,
        overlay: {
          ...layout.overlay!,
          overlaySnapshot: {
            ...snapshot,
            shapes: snapshot.shapes.map((shape) => (
              shape.id === shapeId && shape.type === "graph3dShape"
                ? { ...shape, props: { ...shape.props, spec: { ...shape.props.spec, cuts: [cut] } } }
                : shape
            )),
          },
        },
      },
    };
  }

  function insertRevolution(session: ReturnType<typeof createSigmaDocAgentSession>, args: Record<string, unknown> = {}) {
    return executeSigmaDocAgentDraftTool(session, "draft_insert_graph3d", {
      targetId: "p_1",
      id: "graph3d_ai",
      preset: "revolution",
      ...args,
    });
  }

  it("inserts a graph3dShape from a preset alone and never persists cuts", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = insertRevolution(session);

    expect(result.ok).toBe(true);
    const shapes = findGraph3DShapes(session);
    expect(shapes).toHaveLength(1);
    expect(shapes[0].props.spec.objects.some((object) => object.kind === "solidOfRevolution")).toBe(true);
    expect(shapes[0].props.spec.cuts).toEqual([]);
    expect(shapes[0].props.spec.version).toBe(1);
  });

  it("uses the drag default 360x280 box and honours explicit w/h", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    expect(insertRevolution(session).ok).toBe(true);
    expect(findGraph3DShapes(session)[0].props).toMatchObject({ w: 360, h: 280 });

    const sized = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    expect(insertRevolution(sized, { id: "graph3d_sized", w: 480, h: 320 }).ok).toBe(true);
    expect(findGraph3DShapes(sized)[0].props).toMatchObject({ w: 480, h: 320 });
  });

  it("merges camera shallowly onto the preset camera", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = insertRevolution(session, { camera: { position: { x: 1, y: 1, z: 1 } } });

    expect(result.ok).toBe(true);
    expect(findGraph3DShapes(session)[0].props.spec.camera).toEqual({
      projection: "perspective",
      position: { x: 1, y: 1, z: 1 },
      target: { x: 0, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
      fov: 42,
    });
  });

  it("merges view shallowly onto the preset view", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = insertRevolution(session, { view: { showGrid: false } });

    expect(result.ok).toBe(true);
    const view = findGraph3DShapes(session)[0].props.spec.view;
    expect(view.showGrid).toBe(false);
    expect(view.showAxes).toBe(true);
    expect(view.coordinateSystem).toBe("zUp");
    expect(view.backgroundColor).toBe("#ffffff");
  });

  it("replaces arrays wholesale instead of appending to the preset", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = insertRevolution(session, {
      objects: [{
        id: "sphere_only",
        kind: "primitive",
        primitive: "sphere",
        center: { x: "0", y: "0", z: "0" },
        size: { x: "2", y: "2", z: "2" },
      }],
      regions: [],
      annotations: [],
      parameters: [],
    });

    expect(result.ok).toBe(true);
    const spec = findGraph3DShapes(session)[0].props.spec;
    expect(spec.objects.map((object) => object.id)).toEqual(["sphere_only"]);
    expect(spec.regions).toEqual([]);
    expect(spec.annotations).toEqual([]);
    expect(spec.parameters).toEqual([]);
  });

  it("accepts a full spec without a preset", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph3d", {
      targetId: "p_1",
      id: "graph3d_spec_only",
      spec: {
        parameters: [],
        objects: [{
          id: "segment_only",
          kind: "segment",
          from: { x: "0", y: "0", z: "0" },
          to: { x: "1", y: "1", z: "1" },
        }],
        regions: [],
        annotations: [],
        camera: {
          projection: "orthographic",
          position: { x: 4, y: -4, z: 3 },
          target: { x: 0, y: 0, z: 0 },
          up: { x: 0, y: 0, z: 1 },
          zoom: 1.5,
        },
        view: {
          coordinateSystem: "zUp",
          showAxes: false,
          showGrid: false,
          backgroundColor: "#eef2ff",
        },
      },
    });

    expect(result.ok).toBe(true);
    const spec = findGraph3DShapes(session)[0].props.spec;
    expect(spec.objects.map((object) => object.kind)).toEqual(["segment"]);
    expect(spec.camera.projection).toBe("orthographic");
    expect(spec.view.backgroundColor).toBe("#eef2ff");
    expect(spec.cuts).toEqual([]);
  });

  it("rejects an invalid object and names the failing field path", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = insertRevolution(session, {
      objects: [{ id: "broken", kind: "notAKind" }],
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("objects[0]");
    expect(findGraph3DShapes(session)).toHaveLength(0);
  });

  it("names both camera and view when both are broken", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph3d", {
      targetId: "p_1",
      preset: "blank",
      camera: { projection: "isometric" },
      view: { coordinateSystem: "yUp" },
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("camera");
    expect(result.message).toContain("view");
  });

  it("names only the broken half when just the camera is invalid", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph3d", {
      targetId: "p_1",
      preset: "blank",
      camera: { projection: "isometric" },
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("camera");
    expect(result.message).not.toContain("view");
  });

  it("refuses a preview png that is not a PNG data url even when the shared gate accepts it", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = insertRevolution(session, {
      previewPng: { dataUrl: "sigma-doc-storage://graph3d-preview", w: 1, h: 1 },
    });

    expect(result.ok).toBe(false);
    expect(findGraph3DShapes(session)).toHaveLength(0);
  });

  it("inserts on a whiteboard CANVAS without an anchor and refuses CANVAS elsewhere", () => {
    const whiteboard = createSigmaDocAgentSession({ document: createWhiteboardDocument(), selectedId: null });

    const canvasResult = executeSigmaDocAgentDraftTool(whiteboard, "draft_insert_graph3d", {
      targetId: "CANVAS",
      id: "whiteboard_graph3d",
      preset: "blank",
      x: 640,
      y: 400,
    });

    expect(canvasResult.ok).toBe(true);
    const canvasShape = findGraph3DShapes(whiteboard)[0];
    expect(canvasShape).toMatchObject({ x: 640, y: 400 });
    expect(canvasShape).not.toHaveProperty("anchor");

    const paged = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    expect(executeSigmaDocAgentDraftTool(paged, "draft_insert_graph3d", {
      targetId: "CANVAS",
      preset: "blank",
    }).ok).toBe(false);
  });

  it("anchors an area insertion inside the requested problem area", () => {
    const session = createSigmaDocAgentSession({
      document: createDocument([{
        type: "problem",
        id: "problem_graph3d",
        tags: [],
        lead: [],
        prompt: [paragraph("problem_graph3d_prompt", "問題文")],
        solution: [paragraph("problem_graph3d_solution", "解説")],
        hints: [],
      }]),
      selectedId: "problem_graph3d",
    });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph3d", {
      targetId: "problem_graph3d",
      area: "solution",
      id: "graph3d_area",
      preset: "blank",
    });

    expect(result.ok).toBe(true);
    expect(findGraph3DShapes(session)[0].anchor).toMatchObject({
      type: "block",
      blockId: "problem_graph3d_solution",
    });
  });

  it("returns scene issues without failing the insertion", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph3d", {
      targetId: "p_1",
      id: "graph3d_bad_expression",
      preset: "blank",
      objects: [{
        id: "broken_surface",
        kind: "implicitSurface",
        expression: "x^^2",
        bounds: {
          x: { min: "-1", max: "1" },
          y: { min: "-1", max: "1" },
          z: { min: "-1", max: "1" },
        },
        resolution: 8,
      }],
    });

    expect(result.ok).toBe(true);
    const data = result.data as { sceneIssues: { scope: string; id: string }[]; objectCount: number };
    expect(data.objectCount).toBe(1);
    expect(data.sceneIssues).toHaveLength(1);
    expect(data.sceneIssues[0]).toMatchObject({ scope: "object", id: "broken_surface" });
    expect(findGraph3DShapes(session)).toHaveLength(1);
  });

  it.each(["revolution", "surface", "tricylinder", "sphereTetrahedron", "blank"] as const)(
    "reports no scene issues for the %s preset",
    (preset) => {
      const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

      const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph3d", {
        targetId: "p_1",
        id: `graph3d_${preset}`,
        preset,
      });

      expect(result.ok).toBe(true);
      expect((result.data as { sceneIssues: unknown[] }).sceneIssues).toEqual([]);
    },
  );

  it("bounds the issue probe so a dense figure cannot stall the tool call", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    // 解像度256のmarching cubesは1個で約1.8秒、この個数を素の密度で回すとヒープが尽きる。
    const objects = Array.from({ length: 16 }, (_, index) => ({
      id: `dense_solid_${index}`,
      kind: "boundedSolid",
      inequalities: ["x^2 + y^2 + z^2 <= 1"],
      bounds: {
        x: { min: "-1", max: "1" },
        y: { min: "-1", max: "1" },
        z: { min: "-1", max: "1" },
      },
      resolution: 256,
    }));

    const startedAt = Date.now();
    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph3d", {
      targetId: "p_1",
      id: "graph3d_dense",
      preset: "blank",
      objects,
    });

    expect(result.ok).toBe(true);
    expect((result.data as { sceneIssues: unknown[] }).sceneIssues).toEqual([]);
    expect(Date.now() - startedAt).toBeLessThan(10_000);
    // authoredな解像度は文書側にそのまま残る (粗くするのは検査用のサンプルだけ)。
    const stored = findGraph3DShapes(session)[0].props.spec.objects[0];
    expect(stored).toMatchObject({ kind: "boundedSolid", resolution: 256 });
  }, 30_000);

  it("bounds the issue probe for primitives too, which the shared sampler leaves alone", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    // `createGraph3DSampledSpec` は factor<1 では primitive の分割数を触らないので、
    // スキーマ上限どうし (64個 × 分割数256) を掛けるとピークメモリがGB級になる。
    const objects = Array.from({ length: 64 }, (_, index) => ({
      id: `dense_sphere_${index}`,
      kind: "primitive",
      primitive: "sphere",
      center: { x: "0", y: "0", z: "0" },
      size: { x: "2", y: "2", z: "2" },
      resolution: 256,
    }));

    const startedAt = Date.now();
    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph3d", {
      targetId: "p_1",
      id: "graph3d_dense_primitives",
      preset: "blank",
      objects,
    });

    expect(result.ok).toBe(true);
    expect((result.data as { sceneIssues: unknown[] }).sceneIssues).toEqual([]);
    expect(Date.now() - startedAt).toBeLessThan(10_000);
    expect(findGraph3DShapes(session)[0].props.spec.objects[0]).toMatchObject({ resolution: 256 });
  }, 30_000);

  it("reports regions whose members no longer exist after an objects replacement", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = insertRevolution(session, {
      objects: [{
        id: "lone_point",
        kind: "point",
        position: { x: "0", y: "0", z: "0" },
      }],
    });

    expect(result.ok).toBe(true);
    const data = result.data as { regionCount: number; unresolvedRegionIds: string[] };
    // revolution プリセットの region はメンバーを失っても spec には残る (黙って消さない)。
    expect(data.regionCount).toBe(1);
    expect(data.unresolvedRegionIds).toEqual(["region_section"]);
  });

  it("refuses a preview png that the AI overlay asset gate rejects", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = insertRevolution(session, {
      previewPng: { dataUrl: "data:image/png;base64,AAAA", w: 720, h: 560 },
    });

    expect(result.ok).toBe(false);
    expect(findGraph3DShapes(session)).toHaveLength(0);
  });

  it("attaches the supplied preview png as an overlay asset and stamps the source hash", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = insertRevolution(session, {
      // w/h は「実際に描かれたビットマップの寸法」なので、fixture の 1x1 PNG と一致させる。
      previewPng: { dataUrl: `data:image/png;base64,${PNG_1X1_BASE64}`, w: 1, h: 1 },
    });

    expect(result.ok).toBe(true);
    const shape = findGraph3DShapes(session)[0];
    expect(shape.props.previewAssetId).toBe(`asset_graph3d_preview_${shape.id}`);
    expect(shape.props.previewSourceHash).toBe(getGraph3DPreviewSourceHash(shape.props.spec));
    const assets = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.assets ?? {};
    expect(assets[shape.props.previewAssetId!].props).toMatchObject({
      w: 1,
      h: 1,
      mimeType: "image/png",
      isAnimated: false,
    });
    expect((result.data as { preview: { source: string } }).preview.source).toBe("provided");
  });

  it("keeps id, position, anchor, size and unspecified spec fields on update", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    expect(insertRevolution(session, { x: 120, y: 240, w: 400, h: 300 }).ok).toBe(true);
    const before = findGraph3DShapes(session)[0];

    const result = executeSigmaDocAgentDraftTool(session, "draft_update_graph3d", {
      shapeId: before.id,
      objects: [{
        id: "updated_point",
        kind: "point",
        position: { x: "1", y: "2", z: "3" },
      }],
    });

    expect(result.ok).toBe(true);
    const after = findGraph3DShapes(session)[0];
    expect(after.id).toBe(before.id);
    expect(after.x).toBe(before.x);
    expect(after.y).toBe(before.y);
    expect(after.anchor).toEqual(before.anchor);
    expect(after.props.w).toBe(before.props.w);
    expect(after.props.h).toBe(before.props.h);
    expect(after.props.spec.camera).toEqual(before.props.spec.camera);
    expect(after.props.spec.view).toEqual(before.props.spec.view);
    expect(after.props.spec.objects.map((object) => object.id)).toEqual(["updated_point"]);
    expect(after.props.spec.parameters).toEqual(before.props.spec.parameters);
  });

  it("leaves the preview hash alone when an update only resizes", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    expect(insertRevolution(session, {
      previewPng: { dataUrl: `data:image/png;base64,${PNG_1X1_BASE64}`, w: 1, h: 1 },
    }).ok).toBe(true);
    const before = findGraph3DShapes(session)[0];

    const result = executeSigmaDocAgentDraftTool(session, "draft_update_graph3d", {
      shapeId: before.id,
      w: 500,
    });

    expect(result.ok).toBe(true);
    const after = findGraph3DShapes(session)[0];
    expect(after.props.spec).toBe(before.props.spec);
    // 内容が変わっていないのだから、プレビューが「更新待ち」に化けてはいけない。
    expect(after.props.previewSourceHash).toBe(getGraph3DPreviewSourceHash(after.props.spec));
    expect((result.data as { preview: { source: string } }).preview.source).toBe("unchanged");
  });

  it("never echoes the preview png bytes back in the tool result", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const previewPng = { dataUrl: `data:image/png;base64,${PNG_1X1_BASE64}`, w: 1, h: 1 };

    const inserted = insertRevolution(session, { previewPng });
    const shapeId = findGraph3DShapes(session)[0].id;
    const updated = executeSigmaDocAgentDraftTool(session, "draft_update_graph3d", {
      shapeId,
      camera: { position: { x: 4, y: 4, z: 4 } },
      previewPng: { dataUrl: `data:image/png;base64,${PNG_2X2_BASE64}`, w: 2, h: 2 },
    });

    // 画像は文書に入る。それを結果でもう一度返すと、1回のツール応答でモデルのcontextが埋まる。
    expect(JSON.stringify(inserted.data)).not.toContain(PNG_1X1_BASE64);
    expect(JSON.stringify(updated.data)).not.toContain(PNG_2X2_BASE64);
    // 画像が付いたことは分かる必要がある。
    expect(JSON.stringify(inserted.data)).toContain(`asset_graph3d_preview_${shapeId}`);
  });

  it("keeps cuts that are already on the shape when an update only moves the camera", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    expect(insertRevolution(session).ok).toBe(true);
    const shapeId = findGraph3DShapes(session)[0].id;
    // 断面は永続化されるがツールの語彙には無い。無関係な更新で黙って消してはいけない。
    putCutOnGraph3DShape(session, shapeId, {
      id: "cut_1",
      targetObjectIds: [],
      plane: { kind: "equation", expression: "z = 0" },
    });

    const result = executeSigmaDocAgentDraftTool(session, "draft_update_graph3d", {
      shapeId,
      camera: { position: { x: 4, y: 4, z: 4 } },
    });

    expect(result.ok).toBe(true);
    const after = findGraph3DShapes(session)[0];
    expect(after.props.spec.cuts.map((cut) => cut.id)).toEqual(["cut_1"]);
    expect(after.props.spec.camera.position).toEqual({ x: 4, y: 4, z: 4 });
  });

  it("replaces the derived preview asset and refreshes the hash when an update changes the spec", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    expect(insertRevolution(session, {
      previewPng: { dataUrl: `data:image/png;base64,${PNG_1X1_BASE64}`, w: 1, h: 1 },
    }).ok).toBe(true);
    const before = findGraph3DShapes(session)[0];

    const result = executeSigmaDocAgentDraftTool(session, "draft_update_graph3d", {
      shapeId: before.id,
      objects: [{ id: "moved_point", kind: "point", position: { x: "1", y: "1", z: "1" } }],
      previewPng: { dataUrl: `data:image/png;base64,${PNG_2X2_BASE64}`, w: 2, h: 2 },
    });

    expect(result.ok).toBe(true);
    const after = findGraph3DShapes(session)[0];
    expect(after.props.previewAssetId).toBe(`asset_graph3d_preview_${after.id}`);
    expect(after.props.previewSourceHash).toBe(getGraph3DPreviewSourceHash(after.props.spec));
    expect(after.props.previewSourceHash).not.toBe(before.props.previewSourceHash);
    const assets = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.assets ?? {};
    expect(assets[after.props.previewAssetId!].props.src).toBe(`data:image/png;base64,${PNG_2X2_BASE64}`);
    // 同じidへ上書きするので、更新のたびに孤児assetが増えない。
    expect(Object.keys(assets)).toEqual([`asset_graph3d_preview_${after.id}`]);
    expect((result.data as { preview: { source: string } }).preview.source).toBe("provided");
  });

  it("refuses an update whose preview png the AI overlay asset gate rejects", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    expect(insertRevolution(session).ok).toBe(true);
    const shapeId = findGraph3DShapes(session)[0].id;

    const result = executeSigmaDocAgentDraftTool(session, "draft_update_graph3d", {
      shapeId,
      camera: { position: { x: 4, y: 4, z: 4 } },
      previewPng: { dataUrl: "data:image/png;base64,AAAA", w: 2, h: 2 },
    });

    expect(result.ok).toBe(false);
  });

  it("refuses an update that asks for nothing", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    expect(insertRevolution(session).ok).toBe(true);
    const shapeId = findGraph3DShapes(session)[0].id;

    const result = executeSigmaDocAgentDraftTool(session, "draft_update_graph3d", { shapeId });

    expect(result.ok).toBe(false);
  });

  it("resizes on update when w/h are supplied", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    expect(insertRevolution(session).ok).toBe(true);
    const shapeId = findGraph3DShapes(session)[0].id;

    const result = executeSigmaDocAgentDraftTool(session, "draft_update_graph3d", {
      shapeId,
      w: 500,
      h: 400,
    });

    expect(result.ok).toBe(true);
    expect(findGraph3DShapes(session)[0].props).toMatchObject({ w: 500, h: 400 });
  });

  it("names the actual shape type when the update target is not a graph3dShape", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });
    const inserted = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "p_1",
      curves: [{ id: "curve_target", expr: "x^2" }],
    });
    expect(inserted.ok).toBe(true);

    const result = executeSigmaDocAgentDraftTool(session, "draft_update_graph3d", {
      shapeId: createdShape(session, inserted, "graph2dShape")!.id,
      preset: "blank",
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("graph3dShape");
    expect(result.message).toContain("graph2dShape");
  });

  it("reports a missing update target by id", () => {
    const session = createSigmaDocAgentSession({ document: createDocument(), selectedId: "p_1" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_update_graph3d", {
      shapeId: "graph3d_missing",
      preset: "blank",
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("graph3d_missing");
  });

  it("buildGraph3DSpecFromToolArgs replaces arrays, merges camera, and always clears cuts", () => {
    const base = createGraph3DSpecPreset("revolution", presetNames);

    const next = buildGraph3DSpecFromToolArgs(base, {
      objects: [{
        id: "only_point",
        kind: "point",
        position: { x: "0", y: "0", z: "0" },
      }],
      camera: { zoom: 2 },
    });

    expect(next.objects.map((object) => object.id)).toEqual(["only_point"]);
    expect(next.camera).toEqual({ ...base.camera, zoom: 2 });
    expect(next.cuts).toEqual([]);
    expect(next.regions).toEqual(base.regions);
    expect(next.annotations).toEqual(base.annotations);
    expect(next.parameters).toEqual(base.parameters);
  });

  it("buildGraph3DSpecFromToolArgs layers explicit fields on top of a supplied spec", () => {
    const base = createGraph3DSpecPreset("blank", presetNames);

    const next = buildGraph3DSpecFromToolArgs(base, {
      spec: {
        parameters: [],
        objects: [{ id: "spec_point", kind: "point", position: { x: "0", y: "0", z: "0" } }],
        regions: [],
        annotations: [],
        camera: {
          projection: "orthographic",
          position: { x: 1, y: 1, z: 1 },
          target: { x: 0, y: 0, z: 0 },
          up: { x: 0, y: 0, z: 1 },
        },
        view: { coordinateSystem: "zUp", showAxes: true, showGrid: true, backgroundColor: "#ffffff" },
      },
      view: { showGrid: false },
    });

    expect(next.objects.map((object) => object.id)).toEqual(["spec_point"]);
    expect(next.camera.projection).toBe("orthographic");
    expect(next.view.showGrid).toBe(false);
    expect(next.view.showAxes).toBe(true);
  });
});

describe("ids of what the AI writes", () => {
  const math = (id: string, tex: string) => ({ type: "mathInline" as const, id, tex, display: "inline" as const });
  /** A formula in the body, in the header, in a later page's footer and in a text shape, and a paragraph to rewrite. */
  const documentWithFormulas = (extra: Partial<SigmaDocument> = {}) => parseSigmaDocument({
    ...createDocument([
      { type: "paragraph", id: "p_source", children: [{ type: "text", text: "元の式 " }, math("m_body", "a^2")] },
      { type: "paragraph", id: "p_target", children: [{ type: "text", text: "前の文 " }, math("m_own", "b"), { type: "text", text: " 後の文" }] },
    ]),
    pageLayout: {
      header: { enabled: true, blocks: [{ type: "paragraph", id: "header_p", children: [math("m_header", "h")] }] },
      footer: { enabled: true, pageContents: [{ page: 2, blocks: [{ type: "paragraph", id: "footer_p", children: [math("m_footer", "f")] }] }] },
      overlay: {
        overlaySnapshot: {
          version: 1,
          assets: {},
          shapes: [{
            id: "text_shape", type: "text", x: 0, y: 0, rotation: 0,
            props: { w: 80, h: 20, color: "#111111", size: "m", blocks: [{ type: "paragraph", id: "shape_p", children: [math("m_shape", "s")] }] },
          }],
        },
      },
    },
    ...extra,
  });
  /** What the shared document refuses (`DUPLICATE_ID`): an id held by two values anywhere in the document. */
  const repeatedIds = (value: unknown) => {
    const seen = new Set<string>();
    const repeated: string[] = [];
    const visit = (child: unknown): void => {
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child === "object") {
        const id = (child as { id?: unknown }).id;
        if (typeof id === "string") {
          if (seen.has(id)) repeated.push(id);
          seen.add(id);
        }
        Object.values(child).forEach(visit);
      }
    };
    visit(value);
    return repeated;
  };
  const formulasOf = (document: SigmaDocument, id: string) => {
    const block = findBlock(document, id) as { children?: Array<{ type: string; id?: string; tex?: string }> } | null;
    return (block?.children ?? []).filter((child) => child.type === "mathInline");
  };

  it.each(["m_body", "m_header", "m_footer", "m_shape"])("gives a formula copied with its id (%s) a new id and keeps the paragraph's own", (copied) => {
    const session = createSigmaDocAgentSession({ document: documentWithFormulas(), selectedId: "p_target" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_update_rich_content", {
      targetId: "p_target",
      runs: ["前の文 ", { type: "math", id: "m_own", tex: "b" }, " と ", { type: "math", id: copied, tex: "a^2" }],
    });

    expect(result.ok).toBe(true);
    const [own, copy] = formulasOf(session.draftDocument, "p_target");
    expect(own).toMatchObject({ id: "m_own", tex: "b" });
    expect(copy).toMatchObject({ tex: "a^2" });
    expect(copy.id).not.toBe(copied);
    expect(repeatedIds(session.draftDocument)).toEqual([]);
    // The proposal carries the new id: the sync server applies the operation, not this document.
    expect(JSON.stringify(session.operations.at(-1))).toContain(copy.id);
  });

  it("keeps the block's own ids in a whole-block rewrite and gives formulas copied from elsewhere new ones", () => {
    const session = createSigmaDocAgentSession({ document: documentWithFormulas(), selectedId: "p_target" });

    const replaced = executeSigmaDocAgentDraftTool(session, "draft_replace_inline_text", {
      targetId: "p_target",
      from: 0,
      to: 2,
      quote: "前の",
      replacement: [{ type: "math", id: "m_body", tex: "a^2" }],
    });
    expect(replaced.ok).toBe(true);
    const block = executeSigmaDocAgentDraftTool(session, "draft_replace_block", {
      targetId: "p_source",
      block: { type: "paragraph", id: "p_source", children: [math("m_body", "a^3"), math("m_shape", "s"), math("m_fresh", "c")] },
    });
    expect(block.ok).toBe(true);

    const source = formulasOf(session.draftDocument, "p_source");
    expect(source[0]).toMatchObject({ id: "m_body", tex: "a^3" });
    expect(source.slice(1).map(({ id }) => id)).not.toEqual(expect.arrayContaining(["m_body", "m_shape", "m_fresh"]));
    expect(formulasOf(session.draftDocument, "p_target").map(({ id }) => id)).not.toContain("m_body");
    expect(formulasOf(session.draftDocument, "p_target").map(({ id }) => id)).toContain("m_own");
    expect(repeatedIds(session.draftDocument)).toEqual([]);
  });

  it("keeps an unchanged formula's id, and the comment on it, when the text around it is rewritten", () => {
    const comment = {
      id: "thread_on_b",
      anchor: { type: "inlineMath" as const, blockId: "p_target", mathInlineId: "m_own", tex: "b" },
      messages: [{ id: "message_on_b", body: [{ type: "text" as const, text: "この式を確認" }], createdAt: "2026-12-01T00:00:00.000Z" }],
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    const session = createSigmaDocAgentSession({ document: documentWithFormulas({ comments: [comment] }), selectedId: "p_target" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_update_rich_content", {
      targetId: "p_target",
      runs: ["書き直した前の文 ", { type: "math", tex: "b" }, " 書き直した後の文"],
    });

    expect(result.ok).toBe(true);
    expect(formulasOf(session.draftDocument, "p_target")).toEqual([expect.objectContaining({ id: "m_own", tex: "b" })]);
    expect(session.draftDocument.comments).toEqual([expect.objectContaining({ id: "thread_on_b", anchor: comment.anchor })]);
  });

  it("gives everything the AI inserts the app's ids, colliding or not", () => {
    const session = createSigmaDocAgentSession({ document: documentWithFormulas(), selectedId: "p_target" });

    const result = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
      targetId: "p_target",
      blocks: [{ id: "fresh_p", runs: [{ type: "math", id: "fresh_m", tex: "c" }, { type: "math", id: "m_shape", tex: "s" }, { type: "math", id: "m_header", tex: "h" }] }],
    });

    expect(result.ok).toBe(true);
    const inserted = session.draftDocument.content.at(-1)!;
    expect(inserted.id).not.toBe("fresh_p");
    expect(result.changedIds).toEqual([inserted.id]);
    const ids = formulasOf(session.draftDocument, inserted.id).map(({ id }) => id);
    expect(ids).toHaveLength(3);
    expect(ids).not.toEqual(expect.arrayContaining(["fresh_m"]));
    expect(ids).not.toEqual(expect.arrayContaining(["m_shape"]));
    expect(ids).not.toEqual(expect.arrayContaining(["m_header"]));
    expect(repeatedIds(session.draftDocument)).toEqual([]);
  });

  it("keeps a table and a graph made in one proposal linked, and reaches them by the ids the results reported", () => {
    const session = createSigmaDocAgentSession({ document: documentWithFormulas(), selectedId: "p_target" });

    const table = executeSigmaDocAgentDraftTool(session, "draft_insert_table", {
      targetId: "p_target",
      id: "my_table",
      columns: [{ label: "x" }, { label: "y" }],
      rows: [{ label: "1" }],
    });
    const graph = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", {
      targetId: "p_target",
      id: "my_graph",
      axes: { xLabel: "x", yLabel: "y" },
      curves: [{ id: "curve_linked", expr: "x", label: "y=x" }],
      showFormulaLabels: true,
    });
    expect(table.ok && graph.ok).toBe(true);
    const tableShape = createdShape<OverlayTableShape>(session, table, "tableShape")!;
    const graphShape = createdShape<OverlayGraphShape>(session, graph, "graph2dShape")!;
    expect(tableShape.id).not.toBe("my_table");
    expect(graphShape.id).not.toBe("my_graph");

    // The graph's labels point at the graph by the id the app gave it.
    const labelIds = [
      ...Object.values(graphShape.props.axisLabelTextShapeIds ?? {}),
      ...(graphShape.props.labelTextShapeIds ?? []),
    ];
    expect(labelIds.length).toBeGreaterThan(0);
    for (const labelId of labelIds) {
      expect(findOverlayShape(session.draftDocument, labelId)?.anchor).toMatchObject({ type: "shape", shapeId: graphShape.id });
    }

    // A later call of the same proposal reaches both by the ids the results reported.
    const aligned = commitSigmaDocMutation(session, {
      operation: "alignOverlayShapes",
      summary: "左端で揃えました。",
      shapeIds: [tableShape.id, graphShape.id],
      mode: "left",
    });
    expect(aligned.ok).toBe(true);
    expect(findOverlayShape(session.draftDocument, graphShape.id)?.x).toBe(findOverlayShape(session.draftDocument, tableShape.id)?.x);
    expect(repeatedIds(session.draftDocument)).toEqual([]);
  });

  /**
   * The app names what a call keeps before what it writes (`IdAssignment`): an id never leaves the
   * item that had it before the change, whichever item of the call's input repeats it.
   */
  describe("an id stays with the item that had it before the change", () => {
    const at = "2026-12-01T00:00:00.000Z";
    const thread = (id: string, anchor: SigmaCommentAnchor) => ({
      id,
      anchor,
      createdAt: at,
      messages: [{ id: `${id}_message`, body: [{ type: "text" as const, text: "確認" }], createdAt: at }],
    });
    const onOwnFormula: SigmaCommentAnchor = { type: "inlineMath", blockId: "p_target", mathInlineId: "m_own", tex: "b" };
    const onPrompt: SigmaCommentAnchor = { type: "block", blockId: "q_prompt" };
    /** The formulas fixture, plus a problem and a box, with a comment on a formula and on the problem's prompt. */
    const documentWithItems = () => {
      const base = documentWithFormulas();
      return parseSigmaDocument({
        ...base,
        content: [
          ...base.content,
          {
            type: "problem",
            id: "q",
            tags: [],
            lead: [],
            prompt: [{ type: "paragraph", id: "q_prompt", children: [{ type: "text", text: "問題文 " }, math("q_prompt_m", "x")] }],
            solution: [{ type: "paragraph", id: "q_solution", children: [{ type: "text", text: "解答 " }, math("q_solution_m", "y")] }],
            hints: [],
          },
          {
            type: "boxBlock",
            id: "box",
            styleId: "fancybox",
            title: [{ type: "text", text: "枠" }],
            blocks: [{ type: "paragraph", id: "box_p", children: [{ type: "text", text: "枠の文 " }, math("box_m", "u")] }],
          },
        ],
        comments: [thread("on_m_own", onOwnFormula), thread("on_q_prompt", onPrompt)],
      });
    };
    const sessionOn = (selectedId: string) => createSigmaDocAgentSession({ document: documentWithItems(), selectedId });
    const textOf = (document: SigmaDocument, id: string) => {
      const block = findBlock(document, id) as { children?: Array<{ type: string; text?: string; tex?: string }> } | null;
      return (block?.children ?? []).map((child) => child.type === "text" ? child.text : `$${child.tex}$`).join("");
    };
    const problemOf = (document: SigmaDocument) => findBlock(document, "q") as ProblemNode;

    it("replace_text: a formula copied with its id ahead of the original leaves the id, and the comment, on the original", () => {
      const session = sessionOn("p_target");

      const result = executeSigmaDocAgentDraftTool(session, "draft_replace_inline_text", {
        targetId: "p_target",
        from: 0,
        to: 2,
        quote: "前の",
        replacement: [{ type: "math", id: "m_own", tex: "b" }],
      });

      expect(result.ok).toBe(true);
      expect(textOf(session.draftDocument, "p_target")).toBe("$b$文 $b$ 後の文");
      const [copy, original] = formulasOf(session.draftDocument, "p_target");
      expect(original).toMatchObject({ id: "m_own", tex: "b" });
      expect(copy.id).not.toBe("m_own");
      expect(session.draftDocument.comments).toEqual([
        expect.objectContaining({ id: "on_m_own", anchor: onOwnFormula }),
        expect.objectContaining({ id: "on_q_prompt", anchor: onPrompt }),
      ]);
      expect(repeatedIds(session.draftDocument)).toEqual([]);
    });

    it("update_rich_content: the text the new runs leave unchanged keeps its formulas' ids", () => {
      const session = sessionOn("p_target");

      const result = executeSigmaDocAgentDraftTool(session, "draft_update_rich_content", {
        targetId: "p_target",
        runs: [{ type: "math", id: "m_own", tex: "b" }, " と同じ。前の文 ", { type: "math", id: "m_own", tex: "b" }, " 後の文"],
      });

      expect(result.ok).toBe(true);
      const [copy, original] = formulasOf(session.draftDocument, "p_target");
      expect(original).toMatchObject({ id: "m_own", tex: "b" });
      expect(copy.id).not.toBe("m_own");
      expect(repeatedIds(session.draftDocument)).toEqual([]);
    });

    it("update_problem_content: a named area does not take an id from an area the call leaves as it was", () => {
      const session = sessionOn("q_prompt");

      const result = executeSigmaDocAgentDraftTool(session, "draft_update_problem_content", {
        targetId: "q",
        lead: [{ type: "paragraph", id: "q_prompt", runs: ["導入 ", { type: "math", id: "q_prompt_m", tex: "x" }] }],
        hints: [{ type: "paragraph", id: "q_solution", text: "ヒント" }],
      });

      expect(result.ok).toBe(true);
      const problem = problemOf(session.draftDocument);
      expect(problem.prompt).toEqual([expect.objectContaining({ id: "q_prompt" })]);
      expect(textOf(session.draftDocument, "q_prompt")).toBe("問題文 $x$");
      expect(formulasOf(session.draftDocument, "q_prompt")).toEqual([expect.objectContaining({ id: "q_prompt_m" })]);
      expect(problem.solution).toEqual([expect.objectContaining({ id: "q_solution" })]);
      expect(problem.lead[0]!.id).not.toBe("q_prompt");
      expect(formulasOf(session.draftDocument, problem.lead[0]!.id)[0]!.id).not.toBe("q_prompt_m");
      expect(problem.hints[0]!.id).not.toBe("q_solution");
      expect(session.draftDocument.comments).toEqual(expect.arrayContaining([expect.objectContaining({ anchor: onPrompt })]));
      expect(repeatedIds(session.draftDocument)).toEqual([]);
    });

    it("update_problem_content: a named area keeps the ids of its own items", () => {
      const session = sessionOn("q_solution");

      const result = executeSigmaDocAgentDraftTool(session, "draft_update_problem_content", {
        targetId: "q",
        solution: [{ type: "paragraph", id: "q_solution", runs: ["書き直した解答 ", { type: "math", tex: "y" }] }],
      });

      expect(result.ok).toBe(true);
      expect(problemOf(session.draftDocument).solution).toEqual([expect.objectContaining({ id: "q_solution" })]);
      expect(textOf(session.draftDocument, "q_solution")).toBe("書き直した解答 $y$");
      expect(formulasOf(session.draftDocument, "q_solution")).toEqual([expect.objectContaining({ id: "q_solution_m" })]);
      expect(repeatedIds(session.draftDocument)).toEqual([]);
    });

    it("update_problem_answer: the hints written do not take the id of the solution left as it was", () => {
      const session = sessionOn("q");

      const result = executeSigmaDocAgentDraftTool(session, "draft_update_problem_answer", {
        targetId: "q",
        hints: [{ type: "paragraph", id: "q_solution", children: [math("q_solution_m", "y")] }],
      });

      expect(result.ok).toBe(true);
      const problem = problemOf(session.draftDocument);
      expect(problem.solution).toEqual([expect.objectContaining({ id: "q_solution" })]);
      expect(formulasOf(session.draftDocument, "q_solution")).toEqual([expect.objectContaining({ id: "q_solution_m" })]);
      expect(problem.hints[0]!.id).not.toBe("q_solution");
      expect(repeatedIds(session.draftDocument)).toEqual([]);
    });

    it("boxes: a rewrite keeps the box's items, and an insertion copying them takes new ids", () => {
      const session = sessionOn("box");

      const rewritten = executeSigmaDocAgentDraftTool(session, "draft_replace_block", {
        targetId: "box",
        block: {
          type: "boxBlock",
          id: "box",
          styleId: "fancybox",
          title: [{ type: "text", text: "枠" }],
          blocks: [
            { type: "paragraph", id: "box_p", children: [{ type: "text", text: "書き直した枠の文 " }, math("box_m", "u")] },
            { type: "paragraph", id: "q_prompt", children: [math("m_header", "h")] },
          ],
        },
      });
      const inserted = executeSigmaDocAgentDraftTool(session, "draft_insert_body_content", {
        targetId: "box",
        blocks: [{ type: "boxBlock", id: "box", styleId: "fancybox", title: "写した枠", blocks: [{ type: "paragraph", id: "box_p", runs: [{ type: "math", id: "box_m", tex: "u" }] }] }],
      });

      expect(rewritten.ok && inserted.ok).toBe(true);
      const box = findBlock(session.draftDocument, "box") as BoxBlockNode;
      expect(box.blocks.map(({ id }) => id)).toEqual(["box_p", expect.not.stringMatching(/^q_prompt$/)]);
      expect(formulasOf(session.draftDocument, "box_p")).toEqual([expect.objectContaining({ id: "box_m" })]);
      expect(formulasOf(session.draftDocument, box.blocks[1]!.id)[0]!.id).not.toBe("m_header");
      expect(problemOf(session.draftDocument).prompt).toEqual([expect.objectContaining({ id: "q_prompt" })]);
      const copy = session.draftDocument.content.find((block) => block.type === "boxBlock" && block.id !== "box") as BoxBlockNode;
      expect(copy.blocks[0]!.id).not.toBe("box_p");
      expect(repeatedIds(session.draftDocument)).toEqual([]);
    });

    it("insertions: a problem written with ids the document holds takes new ones", () => {
      const session = sessionOn("q");

      const result = executeSigmaDocAgentDraftTool(session, "draft_create_problem_content", {
        targetId: "q",
        id: "q",
        prompt: [{ type: "paragraph", id: "q_prompt", runs: [{ type: "math", id: "q_prompt_m", tex: "x" }] }],
        solution: [{ type: "paragraph", id: "box_p", text: "解答" }],
      });

      expect(result.ok).toBe(true);
      const created = findBlock(session.draftDocument, result.changedIds[0]!) as ProblemNode;
      expect(created.id).not.toBe("q");
      expect(created.prompt[0]!.id).not.toBe("q_prompt");
      expect(created.solution[0]!.id).not.toBe("box_p");
      expect(problemOf(session.draftDocument).prompt).toEqual([expect.objectContaining({ id: "q_prompt" })]);
      expect(repeatedIds(session.draftDocument)).toEqual([]);
    });

    /**
     * The rule for an existing id that more than one written item names (`IdAssignment` step 2): only
     * an item of the original's type, then the one with unchanged content, then the one nearest the
     * original's place, then the first. Nothing is refused, and the others get new ids.
     */
    describe("an existing id more than one written item names", () => {
      const text = (value: string) => ({ type: "text" as const, text: value });
      const paragraphOf = (id: string, children: unknown[]) => ({ type: "paragraph", id, children });
      const listItem = (id: string, value: string) => ({ type: "listItem", id, children: [text(value)] });
      const box = (id: string, title: string, blocks: unknown[]) => ({ type: "boxBlock", id, styleId: "fancybox", title: [text(title)], blocks });
      /** Each kind of item between two neighbours in a container, with a comment on it. */
      const documentForTable = () => {
        const base = documentWithFormulas();
        return parseSigmaDocument({
          ...base,
          content: [
            ...base.content,
            box("box", "枠", [
              { type: "heading", id: "box_before", level: 3, children: [text("前の見出し")] },
              paragraphOf("box_p", [text("枠の文 "), math("box_m", "u")]),
              { type: "heading", id: "box_after", level: 3, children: [text("後の見出し")] },
            ]),
            box("outer", "外", [
              paragraphOf("outer_before", [text("前の段落")]),
              box("inner", "内", [paragraphOf("inner_p", [text("内の文")])]),
              paragraphOf("outer_after", [text("後の段落")]),
            ]),
            { type: "list", id: "list", listType: "bullet", items: [listItem("li_before", "前の項目"), listItem("li", "項目"), listItem("li_after", "後の項目")] },
          ],
          comments: [
            thread("on_m_own", onOwnFormula),
            thread("on_box_p", { type: "block", blockId: "box_p" }),
            thread("on_inner", { type: "block", blockId: "inner" }),
            thread("on_li", { type: "block", blockId: "li" }),
          ],
        });
      };
      type Item = Record<string, unknown> & { id: string; type: string };
      interface Kind {
        targetId: string;
        type: string;
        original: Item;
        changed: Item;
        neighbours: [unknown, unknown];
        write: (items: unknown[]) => Record<string, unknown>;
        itemsOf: (document: SigmaDocument) => Item[];
      }
      const kinds: Record<string, Kind> = {
        formula: {
          targetId: "p_target",
          type: "mathInline",
          original: math("m_own", "b"),
          changed: math("m_own", "c"),
          neighbours: [text("前の文 "), text(" 後の文")],
          write: (children) => paragraphOf("p_target", children),
          itemsOf: (document) => (findBlock(document, "p_target") as unknown as { children: Item[] }).children,
        },
        paragraph: {
          targetId: "box",
          type: "paragraph",
          original: paragraphOf("box_p", [text("枠の文 "), math("box_m", "u")]) as Item,
          changed: paragraphOf("box_p", [text("別の文")]) as Item,
          neighbours: [
            { type: "heading", id: "box_before", level: 3, children: [text("前の見出し")] },
            { type: "heading", id: "box_after", level: 3, children: [text("後の見出し")] },
          ],
          write: (blocks) => box("box", "枠", blocks),
          itemsOf: (document) => (findBlock(document, "box") as unknown as { blocks: Item[] }).blocks,
        },
        box: {
          targetId: "outer",
          type: "boxBlock",
          original: box("inner", "内", [paragraphOf("inner_p", [text("内の文")])]) as Item,
          changed: box("inner", "内", [paragraphOf("inner_p", [text("別の文")])]) as Item,
          neighbours: [paragraphOf("outer_before", [text("前の段落")]), paragraphOf("outer_after", [text("後の段落")])],
          write: (blocks) => box("outer", "外", blocks),
          itemsOf: (document) => (findBlock(document, "outer") as unknown as { blocks: Item[] }).blocks,
        },
        listItem: {
          targetId: "list",
          type: "listItem",
          original: listItem("li", "項目") as Item,
          changed: listItem("li", "別の項目") as Item,
          neighbours: [listItem("li_before", "前の項目"), listItem("li_after", "後の項目")],
          write: (items) => ({ type: "list", id: "list", listType: "bullet", items }),
          itemsOf: (document) => (findBlock(document, "list") as unknown as { items: Item[] }).items,
        },
      };
      const idsIn = (value: unknown): string[] => {
        const ids: string[] = [];
        const visit = (child: unknown): void => {
          if (Array.isArray(child)) child.forEach(visit);
          else if (child && typeof child === "object") {
            const id = (child as { id?: unknown }).id;
            if (typeof id === "string") ids.push(id);
            Object.values(child).forEach(visit);
          }
        };
        visit(value);
        return ids;
      };

      /**
       * Rewrites `kind`'s container with `written` in place of the original between its neighbours and
       * checks that the original keeps its id, the ids inside it and its comment, and every other item
       * gets an id the document did not hold.
       */
      const expectOriginalKeepsItsIds = (kind: Kind, written: { before: Item[]; original: Item; after: Item[] }) => {
        const session = createSigmaDocAgentSession({ document: documentForTable(), selectedId: kind.targetId });
        const idsBefore = new Set(idsIn(session.draftDocument));
        const comments = structuredClone(session.draftDocument.comments);
        const [leadWritten, tailWritten] = kind.neighbours;

        const result = executeSigmaDocAgentDraftTool(session, "draft_replace_block", {
          targetId: kind.targetId,
          block: kind.write([...written.before, leadWritten, written.original, tailWritten, ...written.after]),
        });

        expect(result.ok, result.message).toBe(true);
        const items = kind.itemsOf(session.draftDocument);
        expect(items).toHaveLength(written.before.length + 3 + written.after.length);
        const [lead, original, tail] = items.slice(written.before.length, written.before.length + 3);
        expect(original!.type).toBe(kind.type);
        expect(idsIn(original)).toEqual(idsIn(written.original));
        expect(idsIn([lead, tail])).toEqual(idsIn(kind.neighbours));
        for (const copy of items.filter((item) => ![lead, original, tail].includes(item))) {
          for (const id of idsIn(copy)) expect(idsBefore.has(id), id).toBe(false);
        }
        expect(session.draftDocument.comments).toEqual(comments);
        expect(repeatedIds(session.draftDocument)).toEqual([]);
      };

      const copyCases = Object.keys(kinds).flatMap((kind) => (
        (["before", "after"] as const).flatMap((position) => (
          (["same", "changed"] as const).flatMap((content) => (
            [1, 2].map((copies) => ({ kind, position, content, copies }))
          ))
        ))
      ));
      it.each(copyCases)("$kind: $copies copy/copies $position the original, content $content — the original keeps its id", ({ kind, position, content, copies }) => {
        const shape = kinds[kind]!;
        const copy = () => structuredClone(content === "same" ? shape.original : shape.changed);
        const written = Array.from({ length: copies }, copy);
        expectOriginalKeepsItsIds(shape, {
          before: position === "before" ? written : [],
          original: structuredClone(shape.original),
          after: position === "after" ? written : [],
        });
      });

      it.each(Object.keys(kinds).flatMap((kind) => (["same", "changed"] as const).map((content) => ({ kind, content }))))(
        "$kind: the only item that names the id keeps it, content $content",
        ({ kind, content }) => {
          const shape = kinds[kind]!;
          expectOriginalKeepsItsIds(shape, {
            before: [],
            original: structuredClone(content === "same" ? shape.original : shape.changed),
            after: [],
          });
        },
      );

      it.each([
        { name: "a formula naming a paragraph's id", kind: "paragraph", extra: paragraphOf("p_new", [text("新しい文 "), math("box_p", "c")]) },
        { name: "a paragraph naming a formula's id", kind: "paragraph", extra: paragraphOf("box_m", [text("新しい文")]) },
        { name: "a box naming a paragraph's id", kind: "paragraph", extra: box("box_p", "新しい枠", [paragraphOf("p_new", [text("新しい文")])]) },
        { name: "a formula naming a list item's id", kind: "listItem", extra: { type: "listItem", id: "li_new", children: [math("li", "c")] } },
      ])("type: $name takes a new id, and the original keeps its own", ({ kind, extra }) => {
        const shape = kinds[kind]!;
        expectOriginalKeepsItsIds(shape, { before: [], original: structuredClone(shape.original), after: [extra as Item] });
      });

      it("reviewer: formulas b and c both named with b's id — b keeps the id and the comment, c takes a new one", () => {
        for (const children of [
          [text("前の文 "), math("m_own", "b"), text(" と "), math("m_own", "c"), text(" 後の文")],
          [math("m_own", "c"), text(" と、前の文 "), math("m_own", "b"), text(" 後の文")],
        ]) {
          const session = createSigmaDocAgentSession({ document: documentForTable(), selectedId: "p_target" });

          const result = executeSigmaDocAgentDraftTool(session, "draft_replace_block", { targetId: "p_target", block: paragraphOf("p_target", children) });

          expect(result.ok, result.message).toBe(true);
          const formulas = formulasOf(session.draftDocument, "p_target");
          expect(formulas.find(({ tex }) => tex === "b")?.id).toBe("m_own");
          expect(formulas.find(({ tex }) => tex === "c")?.id).not.toBe("m_own");
          expect(session.draftDocument.comments).toEqual(expect.arrayContaining([expect.objectContaining({ id: "on_m_own", anchor: onOwnFormula })]));
          expect(repeatedIds(session.draftDocument)).toEqual([]);
        }
      });

      it("reviewer: a new formula named with the paragraph box_p's id never takes it, whether or not the paragraph is written", () => {
        const formula = math("box_p", "c");
        for (const blocks of [
          [paragraphOf("box_p_rewritten", [text("書き直した枠の文 "), formula])],
          [paragraphOf("box_p", [text("書き直した枠の文 "), formula])],
        ]) {
          const session = createSigmaDocAgentSession({ document: documentForTable(), selectedId: "box" });

          const result = executeSigmaDocAgentDraftTool(session, "draft_replace_block", { targetId: "box", block: box("box", "枠", blocks) });

          expect(result.ok, result.message).toBe(true);
          const [paragraph] = (findBlock(session.draftDocument, "box") as BoxBlockNode).blocks;
          expect(formulasOf(session.draftDocument, paragraph!.id).map(({ id }) => id)).not.toContain("box_p");
          if (blocks[0]!.id === "box_p") expect(paragraph!.id).toBe("box_p");
          else expect(paragraph!.id).toMatch(/^ai_paragraph_/);
          expect(repeatedIds(session.draftDocument)).toEqual([]);
        }
      });

      it.each((["arrow", "table", "graph"] as const).flatMap((figure) => [1, 2].map((count) => ({ figure, count }))))(
        "figures: $count $figure(s) written with an existing shape's id take new ids, and the shape keeps its id and comment",
        ({ figure, count }) => {
          const onShape = thread("on_shape", { type: "overlayShape", shapeIds: ["text_shape"] });
          const session = createSigmaDocAgentSession({
            document: parseSigmaDocument({ ...documentForTable(), comments: [onShape] }),
            selectedId: "p_target",
          });
          const idsBefore = new Set(idsIn(session.draftDocument));
          const insert = () => figure === "arrow"
            ? executeSigmaDocAgentDraftTool(session, "draft_insert_shape", { targetId: "p_target", id: "text_shape", kind: "arrow", start: { x: 30, y: 140 }, end: { x: 180, y: 140 } })
            : figure === "table"
              ? executeSigmaDocAgentDraftTool(session, "draft_insert_table", { targetId: "p_target", id: "text_shape", cells: [["1"]] })
              : executeSigmaDocAgentDraftTool(session, "draft_insert_graph", { targetId: "p_target", id: "text_shape", curves: [{ expr: "x" }] });

          const results = Array.from({ length: count }, insert);

          expect(results.map(({ ok }) => ok)).toEqual(Array(count).fill(true));
          for (const result of results) expect(idsBefore.has(createdShape(session, result)!.id)).toBe(false);
          expect(findOverlayShape(session.draftDocument, "text_shape")).toMatchObject({ type: "text" });
          expect(session.draftDocument.comments).toEqual([expect.objectContaining({ id: "on_shape", anchor: onShape.anchor })]);
          // Ids inside a figure (a table's columns, a graph's curves) start alike in every figure the AI
          // draws; the shared document separates those when it writes the change (`separateInsertedIds`).
          const before = documentForTable() as unknown as ObjectValue;
          const written = separateInsertedIds(before, session.draftDocument as unknown as ObjectValue, () => false, collectIds(before));
          expect(repeatedIds(written)).toEqual([]);
        },
      );
    });

    /**
     * Round 4 of the review: the ids a rewrite takes out are decided in one matching, and what points
     * at an id (`ID_REFERENCE_FIELDS`) follows it. Two items with the same content of which the write
     * keeps one, and copies of items that a column start, a comment or a figure points at.
     */
    describe("one matching decides every id, and what points at it follows", () => {
      const text = (value: string) => ({ type: "text" as const, text: value });
      const paragraphOf = (id: string, children: unknown[]) => ({ type: "paragraph", id, children });
      const headingOf = (id: string, value: string) => ({ type: "heading", id, level: 3, children: [text(value)] });
      const listItem = (id: string, value: string) => ({ type: "listItem", id, children: [text(value)] });
      const box = (id: string, title: string, blocks: unknown[]) => ({ type: "boxBlock", id, styleId: "fancybox", title: [text(title)], blocks });
      const columns = (id: string, children: unknown[], columnStartIds: string[]) => ({ type: "layoutSection", id, layout: { columnCount: 2, columnStartIds }, children });
      type Item = Record<string, unknown> & { id: string; type: string };
      const idsIn = (value: unknown): string[] => {
        const ids: string[] = [];
        const visit = (child: unknown): void => {
          if (Array.isArray(child)) child.forEach(visit);
          else if (child && typeof child === "object") {
            const id = (child as { id?: unknown }).id;
            if (typeof id === "string") ids.push(id);
            Object.values(child).forEach(visit);
          }
        };
        visit(value);
        return ids;
      };
      /** Every id something in the document points at, read through the same list the tool follows. */
      const referencesIn = (document: SigmaDocument): string[] => {
        const references: string[] = [];
        followIdReferences(document, (id) => {
          references.push(id);
          return id;
        });
        return references.sort();
      };
      const documentOf = (content: unknown[], comments: unknown[], shapes: unknown[] = []) => {
        const base = documentWithFormulas();
        return parseSigmaDocument({
          ...base,
          content: [...base.content, ...content],
          comments,
          pageLayout: {
            ...base.pageLayout,
            overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [...(base.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []), ...shapes] } },
          },
        });
      };
      const anchoredShape = (id: string, blockId: string) => ({
        id, type: "text", x: 0, y: 0, rotation: 0, anchor: { type: "block", blockId, dy: 0 },
        props: { w: 80, h: 20, color: "#111111", size: "m", blocks: [paragraphOf(`${id}_p`, [text("注")])] },
      });

      it("reviewer: of two formulas with the same TeX, the one the replacement keeps keeps its id and comment", () => {
        const first: SigmaCommentAnchor = { type: "inlineMath", blockId: "p_two", mathInlineId: "m_delete", tex: "x" };
        const second: SigmaCommentAnchor = { type: "inlineMath", blockId: "p_two", mathInlineId: "m_keep", tex: "x" };
        for (const { replacement, keeps } of [
          { replacement: "残す式 $x$ は正です。", keeps: "m_keep" },
          { replacement: "削除する式 $x$。", keeps: "m_delete" },
        ]) {
          const document = documentOf(
            [paragraphOf("p_two", [text("前置き。削除する式 "), math("m_delete", "x"), text("。残す式 "), math("m_keep", "x"), text(" は正です。")])],
            [thread("on_delete", first), thread("on_keep", second)],
          );
          const session = createSigmaDocAgentSession({ document, selectedId: "p_two" });
          const quote = "削除する式 $x$。残す式 $x$ は正です。";
          const from = blockToReferenceText(findBlock(document, "p_two") as Parameters<typeof blockToReferenceText>[0]).indexOf(quote);

          const result = executeSigmaDocAgentDraftTool(session, "draft_replace_inline_text", { targetId: "p_two", from, to: from + quote.length, quote, replacement });

          expect(result.ok, result.message).toBe(true);
          expect(formulasOf(session.draftDocument, "p_two").map(({ id }) => id)).toEqual([keeps]);
          expect(session.draftDocument.comments).toEqual(document.comments);
          expect(repeatedIds(session.draftDocument)).toEqual([]);
        }
      });

      it("reviewer: a copy written right after the paragraph that starts the right column leaves the start, and the column, to the original", () => {
        const left = paragraphOf("cols_left", [text("左の文")]);
        const start = paragraphOf("cols_right", [text("右の文")]);
        const tail = paragraphOf("cols_tail", [text("右の続き")]);
        const session = createSigmaDocAgentSession({ document: documentOf([columns("cols", [left, start, tail], ["cols_left", "cols_right"])], []), selectedId: "cols" });

        const result = executeSigmaDocAgentDraftTool(session, "draft_replace_block", {
          targetId: "cols",
          block: columns("cols", [left, start, structuredClone(start), tail], ["cols_left", "cols_right"]),
        });

        expect(result.ok, result.message).toBe(true);
        const section = findBlock(session.draftDocument, "cols") as LayoutSectionNode;
        expect(section.layout.columnStartIds).toEqual(["cols_left", "cols_right"]);
        const [leftColumn, rightColumn] = getLayoutSectionColumns(section);
        expect(leftColumn!.map(({ id }) => id)).toEqual(["cols_left"]);
        expect(rightColumn![0]!.id).toBe("cols_right");
        expect(rightColumn![1]!.id).toMatch(/^ai_paragraph_/);
        expect(repeatedIds(session.draftDocument)).toEqual([]);
      });

      interface Pair {
        container: (items: unknown[]) => Record<string, unknown>;
        neighbours: [unknown, unknown, unknown];
        /** The item, written with the id of the first, of the second, or a new one. */
        named: (name: "first" | "second" | "new") => Item;
        itemsOf: (document: SigmaDocument) => Item[];
        anchor: (id: string) => SigmaCommentAnchor;
      }
      const pairs: Record<string, Pair> = {
        formula: {
          container: (children) => paragraphOf("pair_p", children),
          neighbours: [text("前の文 "), text(" 間の文 "), text(" 後の文")],
          named: (name) => math(`pair_m_${name}`, "x") as Item,
          itemsOf: (document) => formulasOf(document, "pair_p") as Item[],
          anchor: (id) => ({ type: "inlineMath", blockId: "pair_p", mathInlineId: id, tex: "x" }),
        },
        paragraph: {
          container: (blocks) => box("pair_box", "枠", blocks),
          neighbours: [headingOf("pair_lead", "前の見出し"), headingOf("pair_mid", "間の見出し"), headingOf("pair_tail", "後の見出し")],
          named: (name) => paragraphOf(`pair_p_${name}`, [text("同じ文 "), math(`pair_p_${name}_m`, "y")]) as Item,
          itemsOf: (document) => (findBlock(document, "pair_box") as BoxBlockNode).blocks.filter(({ type }) => type === "paragraph") as unknown as Item[],
          anchor: (id) => ({ type: "block", blockId: id }),
        },
        listItem: {
          container: (items) => ({ type: "list", id: "pair_list", listType: "bullet", items }),
          neighbours: [listItem("pair_li_lead", "前の項目"), listItem("pair_li_mid", "間の項目"), listItem("pair_li_tail", "後の項目")],
          named: (name) => listItem(`pair_li_${name}`, "同じ項目") as Item,
          itemsOf: (document) => (findBlock(document, "pair_list") as unknown as { items: Item[] }).items.filter(({ id }) => !/_(lead|mid|tail)$/.test(id)),
          anchor: (id) => ({ type: "block", blockId: id }),
        },
        box: {
          container: (blocks) => box("pair_outer", "外", blocks),
          neighbours: [paragraphOf("pair_outer_lead", [text("前の段落")]), paragraphOf("pair_outer_mid", [text("間の段落")]), paragraphOf("pair_outer_tail", [text("後の段落")])],
          named: (name) => box(`pair_inner_${name}`, "内", [paragraphOf(`pair_inner_${name}_p`, [text("内の文")])]) as Item,
          itemsOf: (document) => (findBlock(document, "pair_outer") as BoxBlockNode).blocks.filter(({ type }) => type === "boxBlock") as unknown as Item[],
          anchor: (id) => ({ type: "block", blockId: id }),
        },
      };
      const pairCases = Object.keys(pairs).flatMap((kind) => (
        (["first", "second"] as const).flatMap((keep) => (["new", "first", "second"] as const).map((name) => ({ kind, keep, name })))
      ));
      // An id the AI wrote, on one item only, is trusted first (round 5); with none, the place decides.
      it.each(pairCases)("$kind: two with the same content, the write keeps the $keep, written with the id of $name — the one it names, else the $keep, keeps its ids and comment", ({ kind, keep, name }) => {
        const pair = pairs[kind]!;
        const [lead, mid, tail] = pair.neighbours;
        const first = pair.named("first");
        const second = pair.named("second");
        const document = documentOf(
          [pair.container([lead, first, mid, second, tail])],
          [thread("on_first", pair.anchor(first.id)), thread("on_second", pair.anchor(second.id))],
        );
        const containerId = String(pair.container([]).id);
        const session = createSigmaDocAgentSession({ document, selectedId: containerId });
        const written = pair.named(name);

        const result = executeSigmaDocAgentDraftTool(session, "draft_replace_block", {
          targetId: containerId,
          block: pair.container(keep === "first" ? [lead, written, mid, tail] : [lead, mid, written, tail]),
        });

        expect(result.ok, result.message).toBe(true);
        const kept = (name === "new" ? keep : name) === "first" ? first : second;
        const dropped = kept === first ? second : first;
        const items = pair.itemsOf(session.draftDocument);
        expect(items.map(idsIn)).toEqual([idsIn(kept)]);
        const ids = new Set(idsIn(session.draftDocument));
        for (const id of idsIn(dropped)) expect(ids.has(id), id).toBe(false);
        for (const id of idsIn(pair.neighbours)) expect(ids.has(id), id).toBe(true);
        expect(session.draftDocument.comments).toEqual(document.comments);
        expect(repeatedIds(session.draftDocument)).toEqual([]);
      });

      interface Pointed {
        container: (items: unknown[]) => Record<string, unknown>;
        neighbours: [unknown, unknown];
        original: Item;
        itemsOf: (document: SigmaDocument) => Item[];
        comments: unknown[];
        shapes?: unknown[];
      }
      const pointed: Record<string, Pointed> = {
        "a column start": {
          container: (children) => columns("ref_cols", children, ["ref_cols_left", "ref_cols_right"]),
          neighbours: [paragraphOf("ref_cols_left", [text("左の文")]), paragraphOf("ref_cols_tail", [text("右の続き")])],
          original: paragraphOf("ref_cols_right", [text("右の文")]) as Item,
          itemsOf: (document) => (findBlock(document, "ref_cols") as LayoutSectionNode).children as unknown as Item[],
          comments: [],
        },
        "a comment on a block": {
          container: (blocks) => box("ref_box", "枠", blocks),
          neighbours: [headingOf("ref_box_lead", "前の見出し"), headingOf("ref_box_tail", "後の見出し")],
          original: paragraphOf("ref_box_p", [text("指す文")]) as Item,
          itemsOf: (document) => (findBlock(document, "ref_box") as BoxBlockNode).blocks as unknown as Item[],
          comments: [thread("on_ref_box_p", { type: "block", blockId: "ref_box_p" })],
        },
        "a comment on a formula": {
          container: (children) => paragraphOf("ref_math", children),
          neighbours: [text("前の文 "), text(" 後の文")],
          original: math("ref_math_m", "q") as Item,
          itemsOf: (document) => (findBlock(document, "ref_math") as unknown as { children: Item[] }).children,
          comments: [thread("on_ref_math_m", { type: "inlineMath", blockId: "ref_math", mathInlineId: "ref_math_m", tex: "q" })],
        },
        "a comment on a text range": {
          container: (blocks) => box("ref_range", "枠", blocks),
          neighbours: [headingOf("ref_range_lead", "前の見出し"), headingOf("ref_range_tail", "後の見出し")],
          original: paragraphOf("ref_range_p", [text("範囲の文 "), math("ref_range_m", "r")]) as Item,
          itemsOf: (document) => (findBlock(document, "ref_range") as BoxBlockNode).blocks as unknown as Item[],
          comments: [thread("on_ref_range", {
            type: "textRange",
            start: { blockId: "ref_range_p", offset: 0 },
            end: { blockId: "ref_range_p", offset: 4 },
            quote: "範囲の文",
            mathInlineIds: ["ref_range_m"],
          })],
        },
        "a figure anchored to a block": {
          container: (blocks) => box("ref_anchor", "枠", blocks),
          neighbours: [headingOf("ref_anchor_lead", "前の見出し"), headingOf("ref_anchor_tail", "後の見出し")],
          original: paragraphOf("ref_anchor_p", [text("図の付く文")]) as Item,
          itemsOf: (document) => (findBlock(document, "ref_anchor") as BoxBlockNode).blocks as unknown as Item[],
          comments: [],
          shapes: [anchoredShape("ref_anchor_shape", "ref_anchor_p")],
        },
      };
      const pointedCases = Object.keys(pointed).flatMap((kind) => (
        (["before", "after"] as const).flatMap((position) => [1, 2].map((copies) => ({ kind, position, copies })))
      ));
      it.each(pointedCases)("$kind: $copies copy/copies $position the item it points at — it still points at the original, never at a copy", ({ kind, position, copies }) => {
        const shape = pointed[kind]!;
        const [lead, tail] = shape.neighbours;
        const document = documentOf([shape.container([lead, shape.original, tail])], shape.comments, shape.shapes);
        const containerId = String(shape.container([]).id);
        const session = createSigmaDocAgentSession({ document, selectedId: containerId });
        const references = referencesIn(session.draftDocument);
        const idsBefore = new Set(idsIn(session.draftDocument));
        const written = Array.from({ length: copies }, () => structuredClone(shape.original));
        const before = position === "before" ? written : [];

        const result = executeSigmaDocAgentDraftTool(session, "draft_replace_block", {
          targetId: containerId,
          block: shape.container([...before, lead, shape.original, tail, ...(position === "after" ? written : [])]),
        });

        expect(result.ok, result.message).toBe(true);
        expect(referencesIn(session.draftDocument)).toEqual(references);
        const items = shape.itemsOf(session.draftDocument);
        expect(items).toHaveLength(copies + 3);
        expect(idsIn(items[before.length + 1])).toEqual(idsIn(shape.original));
        const copyIds = items.filter((_, index) => index < before.length || index > before.length + 2).flatMap(idsIn);
        expect(copyIds).toHaveLength(copies * idsIn(shape.original).length);
        for (const id of copyIds) {
          expect(idsBefore.has(id), id).toBe(false);
          expect(references).not.toContain(id);
        }
        expect(session.draftDocument.comments).toEqual(document.comments);
        expect(repeatedIds(session.draftDocument)).toEqual([]);
      });

      // Round 5 of the review: matching stays inside one area or container, an id the AI wrote on one
      // item only decides, and what the written value points at follows what was written under that id.
      type Lines = (readonly [id: string, text: string])[];
      const paragraphsOf = (lines: Lines) => lines.map(([id, value]) => paragraphOf(id, [text(value)]));
      const argsOf = (lines: Lines, change?: number, rename?: (index: number) => string) =>
        lines.map(([id, value], index) => ({ type: "paragraph", id: rename?.(index) ?? id, text: index === change ? `${value}そして直した。` : value }));
      const sameStartAreas: Record<"prompt" | "solution" | "hints", Lines> = {
        prompt: [["q_same_p", "同じ文で始まる。"], ["q_same_px", "問い"]],
        solution: [["q_same_s", "同じ文で始まる。"], ["q_same_sx", "答え"]],
        hints: [["q_same_h", "同じ文で始まる。"]],
      };
      const onBlock = (id: string) => thread(`on_${id}`, { type: "block", blockId: id });

      it.each([
        { shape: "one paragraph each", rest: false, edited: 0 },
        { shape: "a paragraph after it", rest: true, edited: 0 },
        { shape: "a paragraph after it", rest: true, edited: 1 },
      ])("reviewer: the prompt and the solution start with the same sentence ($shape), only the prompt's paragraph $edited changes — each area keeps its ids and comments", ({ rest, edited }) => {
        const prompt = sameStartAreas.prompt.slice(0, rest ? 2 : 1);
        const solution = sameStartAreas.solution.slice(0, rest ? 2 : 1);
        const document = documentOf(
          [{ type: "problem", id: "q_same", tags: [], lead: [], prompt: paragraphsOf(prompt), solution: paragraphsOf(solution), hints: [] }],
          [onBlock("q_same_p"), onBlock("q_same_s")],
        );
        const session = createSigmaDocAgentSession({ document, selectedId: "q_same_p" });

        const result = executeSigmaDocAgentDraftTool(session, "draft_update_problem_content", {
          targetId: "q_same", prompt: argsOf(prompt, edited), solution: argsOf(solution),
        });

        expect(result.ok, result.message).toBe(true);
        const problem = findBlock(session.draftDocument, "q_same") as ProblemNode;
        expect(problem.prompt.map(({ id }) => id)).toEqual(prompt.map(([id]) => id));
        expect(problem.solution.map(({ id }) => id)).toEqual(solution.map(([id]) => id));
        expect(textOf(session.draftDocument, prompt[edited]![0])).toBe(`${prompt[edited]![1]}そして直した。`);
        expect(session.draftDocument.comments).toEqual(document.comments);
        expect(repeatedIds(session.draftDocument)).toEqual([]);
      });

      it.each((["prompt", "solution", "hints"] as const).flatMap((edited) => [true, false].map((named) => ({ edited, named }))))(
        "areas: the same text in the prompt, the solution and a hint, the $edited changed, ids written: $named — no area takes another's id",
        ({ edited, named }) => {
          const original = sameStartAreas;
          const document = documentOf(
            [{ type: "problem", id: "q_same", tags: [], lead: [], prompt: paragraphsOf(original.prompt), solution: paragraphsOf(original.solution), hints: paragraphsOf(original.hints) }],
            [onBlock("q_same_p"), onBlock("q_same_s"), onBlock("q_same_h")],
          );
          const session = createSigmaDocAgentSession({ document, selectedId: "q_same" });
          const idsBefore = new Set(idsIn(document));
          const areaArgs = (area: "prompt" | "solution" | "hints") =>
            argsOf(original[area], area === edited ? 0 : undefined, named ? undefined : (index) => `new_${area}_${index}`);

          const result = executeSigmaDocAgentDraftTool(session, "draft_update_problem_content", {
            targetId: "q_same", prompt: areaArgs("prompt"), solution: areaArgs("solution"), hints: areaArgs("hints"),
          });

          expect(result.ok, result.message).toBe(true);
          const problem = findBlock(session.draftDocument, "q_same") as ProblemNode;
          for (const area of ["prompt", "solution", "hints"] as const) {
            original[area].forEach(([originalId], index) => {
              const id = problem[area][index]!.id;
              if (area === edited && index === 0 && !named) expect(idsBefore.has(id), `${area}[${index}] ${id}`).toBe(false);
              else expect(id, `${area}[${index}]`).toBe(originalId);
            });
          }
          expect(session.draftDocument.comments).toEqual(document.comments);
          expect(repeatedIds(session.draftDocument)).toEqual([]);
        },
      );

      it("reviewer: the paragraph that starts the right column turned into a heading starts it still, under its new id", () => {
        const left = paragraphOf("cols_left", [text("左の文")]);
        const tail = paragraphOf("cols_tail", [text("右の続き")]);
        const document = documentOf(
          [columns("cols", [left, paragraphOf("cols_right", [text("右の文")]), tail], ["cols_left", "cols_right"])],
          [onBlock("cols_right")],
        );
        const session = createSigmaDocAgentSession({ document, selectedId: "cols" });

        const result = executeSigmaDocAgentDraftTool(session, "draft_replace_block", {
          targetId: "cols",
          block: columns("cols", [left, headingOf("cols_right", "右の文"), tail], ["cols_left", "cols_right"]),
        });

        expect(result.ok, result.message).toBe(true);
        const section = findBlock(session.draftDocument, "cols") as LayoutSectionNode;
        const heading = section.children[1]!;
        expect(heading).toMatchObject({ type: "heading", id: expect.stringMatching(/^ai_heading_/) });
        expect(section.layout.columnStartIds).toEqual(["cols_left", heading.id]);
        expect(getLayoutSectionColumns(section).map((column) => column.map(({ id }) => id))).toEqual([["cols_left"], [heading.id, "cols_tail"]]);
        // A comment points at the paragraph, which is gone; it does not move to the heading.
        expect(session.draftDocument.comments).toEqual(document.comments);
        expect(idsIn(session.draftDocument)).not.toContain("cols_right");
      });

      const startCases = (["kept", "edited", "turned into a heading"] as const).flatMap((change) => [true, false].map((named) => ({ change, named })));
      it.each(startCases)("a reference in the same write: the column start $change, written with its own id: $named — the start follows what was written", ({ change, named }) => {
        const left = paragraphOf("cols_left", [text("左の文")]);
        const tail = paragraphOf("cols_tail", [text("右の続き")]);
        const document = documentOf(
          [columns("cols", [left, paragraphOf("cols_right", [text("右の文")]), tail], ["cols_left", "cols_right"])],
          [onBlock("cols_right")],
        );
        const session = createSigmaDocAgentSession({ document, selectedId: "cols" });
        const id = named ? "cols_right" : "cols_new_start";
        const start = change === "turned into a heading"
          ? headingOf(id, "右の文")
          : paragraphOf(id, [text(change === "edited" ? "右の文を直した" : "右の文")]);

        const result = executeSigmaDocAgentDraftTool(session, "draft_replace_block", {
          targetId: "cols",
          block: columns("cols", [left, start, tail], ["cols_left", id]),
        });

        expect(result.ok, result.message).toBe(true);
        const section = findBlock(session.draftDocument, "cols") as LayoutSectionNode;
        const written = section.children[1]!;
        // It keeps the paragraph's id when it is that paragraph: named, or the same text without a name.
        const keeps = change !== "turned into a heading" && (named || change === "kept");
        expect(written.id === "cols_right", written.id).toBe(keeps);
        expect(section.layout.columnStartIds).toEqual(["cols_left", written.id]);
        expect(getLayoutSectionColumns(section).map((column) => column.map(({ id: childId }) => childId))).toEqual([["cols_left"], [written.id, "cols_tail"]]);
        expect(session.draftDocument.comments).toEqual(document.comments);
        expect(repeatedIds(session.draftDocument)).toEqual([]);
      });
    });

    it("figures: a shape, table or graph written with a shape's id takes a new one", () => {
      const session = sessionOn("p_target");

      const results = [
        executeSigmaDocAgentDraftTool(session, "draft_insert_shape", { targetId: "p_target", id: "text_shape", kind: "arrow", start: { x: 30, y: 140 }, end: { x: 180, y: 140 } }),
        executeSigmaDocAgentDraftTool(session, "draft_insert_table", { targetId: "p_target", id: "text_shape", cells: [["1"]] }),
        executeSigmaDocAgentDraftTool(session, "draft_insert_graph", { targetId: "p_target", id: "text_shape", curves: [{ expr: "x" }] }),
      ];

      expect(results.map((result) => result.ok)).toEqual([true, true, true]);
      for (const result of results) {
        expect(createdShape(session, result)?.id).not.toBe("text_shape");
      }
      expect(findOverlayShape(session.draftDocument, "text_shape")).toMatchObject({ type: "text" });
      expect(repeatedIds(session.draftDocument)).toEqual([]);
    });
  });
});

/** The overlay shape a tool call created: the app gives it its id, which the result reports. */
function createdShape<T extends OverlayShape = OverlayShape>(
  session: { draftDocument: SigmaDocument },
  result: { changedIds: string[] },
  type?: OverlayShape["type"],
): T | undefined {
  const shapes = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  return result.changedIds
    .map((id) => shapes.find((shape) => shape.id === id))
    .find((shape) => shape !== undefined && (type === undefined || shape.type === type)) as T | undefined;
}

function findOverlayShape(document: SigmaDocument, id: string) {
  return document.pageLayout?.overlay?.overlaySnapshot?.shapes.find((shape) => shape.id === id);
}

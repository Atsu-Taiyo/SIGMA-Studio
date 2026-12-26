import { randomUUID } from "node:crypto";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  DEFAULT_BODY_FONT_FAMILY,
  MAX_BLOCK_SPACE_AFTER_PX,
  formatInlineNodeRange,
  inlineNodesReferenceLength,
  normalizeOverlaySnapshot,
  type InlineFormatPatch,
  type InlineNode,
  type OverlayShape,
  type OverlayTextBlock,
  type SigmaDocument,
} from "@/features/document";
import { resolveShapeAnchorPositions } from "@/features/drawing/anchor-position";
import { getShapeBounds } from "@/features/drawing/shape-bounds";
import { blockToReferenceText } from "@/lib/ai/ai-edit-reference";
import {
  createSigmaDocAgentSession,
  executeSigmaDocAgentDraftTool,
  getSigmaDocAgentSessionDraft,
  summarizeSessionDraftForToolResult,
  summarizeSigmaDocMutationOps,
  commitSigmaDocMutation,
  DocumentReferenceInputSchema,
  type SigmaDocAgentDraftToolName,
  type SigmaDocAgentSession,
  type SigmaDocAgentToolResult,
  type SigmaDocOperationSummary,
} from "@/lib/ai/sigma-doc-agent-tools";
import {
  AiEditSessionDraftSchema,
  createAiEditSessionDocumentDraft,
  type AiEditSessionDraft,
} from "@/lib/ai/sigma-doc-edit-schema";
import {
  AI_OVERLAY_DEFAULT_ANCHOR_DX,
  AI_OVERLAY_DEFAULT_ANCHOR_DY,
  AI_OVERLAY_DEFAULT_EDGE_GAP_PX,
} from "@/lib/ai/ai-overlay-placement";
import { findBlock } from "@/lib/document-tree";
import { areSigmaDocumentsEquivalent, sigmaDocumentContentFingerprint } from "@/lib/document-equivalence";
import { parseMarkdownToTextFlowBlocks } from "@/lib/markdown-to-text-flow";
import { getWriteIssues } from "@/lib/sigma-doc-schema";
import { AgentCliError } from "./agent-client";
import { CliDraftFileSchema, SIGMA_CLI_DRAFT_FORMAT, type CliDraftFile } from "./draft";
import type { SharedLibrary } from "./shared-library";

const BATCH_PLAN_FORMAT = "sigma-cli-batch-plan/v1";
const BATCH_DRAFT_TOOL = "batch_plan";
const END_OF_DOCUMENT = "END_OF_DOCUMENT";
const MAX_ISSUES = 10;

const BatchOperationSchema = z.object({
  tool: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
});

const BatchDocumentSchema = z.object({
  fileId: z.string().min(1),
  expectedRevision: z.number().int().positive().optional(),
  operations: z.array(BatchOperationSchema),
});

const BatchPlanInputSchema = z.object({
  documents: z.array(BatchDocumentSchema),
});

type BatchOperationInput = z.infer<typeof BatchOperationSchema>;

class PlanExclusion extends Error {
  constructor(
    readonly reason: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

interface ExcludedDocument {
  fileId: string;
  reason: string;
  message: string;
  currentRevision?: number;
  issues?: string[];
}

interface PlannedComputation {
  fileId: string;
  baseRevision: number;
  epoch: number;
  beforeHash: string;
  afterHash: string;
  changedIds: string[];
  draft: AiEditSessionDraft;
  expectedRevision?: number;
  operations: BatchOperationInput[];
  beforeBlockCount: number;
  afterBlockCount: number;
  operationSummaries: SigmaDocOperationSummary[];
}

interface BatchPlanManifestEntry {
  operationId: string;
  fileId: string;
  baseRevision: number;
  epoch: number;
  beforeHash: string;
  afterHash: string;
  changedIds: string[];
  draftFile: string;
  draft: CliDraftFile;
}

interface BatchDiffSummary {
  fileId: string;
  beforeHash: string;
  afterHash: string;
  changedIds: string[];
  beforeBlockCount: number;
  afterBlockCount: number;
  operations: SigmaDocOperationSummary[];
}

type OperationOrderEntry = { kind: "operation" | "mutation"; index: number };

const DRAFT_TOOL_NAMES: ReadonlySet<SigmaDocAgentDraftToolName> = new Set<SigmaDocAgentDraftToolName>([
  "draft_insert_body_content",
  "draft_format_inline",
  "draft_replace_inline_text",
  "draft_update_rich_content",
  "draft_replace_block",
  "draft_create_problem_content",
  "draft_update_problem_content",
  "draft_insert_table",
  "draft_insert_shape",
  "draft_insert_graph",
  "draft_insert_graph3d",
  "draft_update_graph3d",
  "draft_insert_text_block",
  "draft_create_problem",
  "draft_update_problem_answer",
  "draft_insert_overlay_shape",
  "draft_insert_material",
  "draft_insert_table_shape",
  "draft_insert_graph_shape",
  "draft_insert_svg_image",
  "draft_update_svg_image",
  "draft_convert_svg_image",
  "draft_insert_generated_image",
  "draft_update_generated_image",
  "draft_attach_image_asset",
  "draft_validate",
]);

const INSERT_FAMILY_DRAFT_TOOL_NAMES: ReadonlySet<SigmaDocAgentDraftToolName> = new Set<SigmaDocAgentDraftToolName>([
  "draft_insert_body_content",
  "draft_create_problem_content",
  "draft_insert_table",
  "draft_insert_shape",
  "draft_insert_generated_image",
  "draft_insert_svg_image",
  "draft_insert_graph",
  "draft_insert_graph3d",
  "draft_insert_overlay_shape",
  "draft_insert_material",
]);

const CONTROL_KEYS = [
  "fileId",
  "expectedRevision",
  "writeMode",
  "runId",
  "sourceReferences",
  "selectedId",
  "targetId",
  "action",
] as const;

const TABLE_ARG_KEYS = [
  "area",
  "id",
  "x",
  "y",
  "w",
  "h",
  "kind",
  "columns",
  "rows",
  "cells",
  "table",
  "grid",
  "defaultCellStyle",
  "variableLabel",
  "derivativeLabel",
  "functionLabel",
  "leftEndpoint",
  "rightEndpoint",
  "endpointValues",
  "criticalPoints",
  "intervalSigns",
  "trends",
  "criticalValues",
  "placement",
] as const;

const GRAPH_ARG_KEYS = [
  "area",
  "id",
  "x",
  "y",
  "w",
  "h",
  "kind",
  "title",
  "viewBox",
  "graphViewBox",
  "axes",
  "curves",
  "points",
  "annotations",
  "fills",
  "showFormulaLabels",
] as const;

const PROBLEM_UPDATE_KEYS = [
  "lead",
  "prompt",
  "answer",
  "answerText",
  "answerTex",
  "solution",
  "hints",
  "pagination",
  "discardFormatting",
] as const;

const MINCHO_FONT_FAMILY = 'ui-serif, "Yu Mincho", YuMincho, "Hiragino Mincho ProN", "BIZ UDPMincho", "MS PMincho", serif';
const M_PLUS_FONT_FAMILY = '"M PLUS 1p", "Hiragino Sans", "Yu Gothic", Meiryo, sans-serif';

const InlineFormatBoxInputSchema = z.object({
  enabled: z.boolean(),
  paddingY: z.number().min(0).max(100).optional(),
  variant: z.enum(["frame", "thick", "double", "oval", "shade"]).optional(),
  tone: z.enum(["gray", "blue", "green", "red", "yellow"]).optional(),
}).strict();

const InlineFormatStyleInputSchema = z.object({
  fontFamilyToken: z.enum(["body", "sans", "mincho", "m-plus-1p"]).optional(),
  fontFamily: z.string().nullable().optional(),
  fontSizePt: z.number().positive().max(512).nullable().optional(),
  boxed: InlineFormatBoxInputSchema.optional(),
  reference: DocumentReferenceInputSchema.nullable().optional(),
}).strict().superRefine((style, context) => {
  if (style.fontFamilyToken !== undefined && style.fontFamily !== undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "fontFamilyTokenとfontFamilyは同時に指定できません。" });
  }
  if (
    style.fontFamilyToken === undefined
    && style.fontFamily === undefined
    && style.fontSizePt === undefined
    && style.boxed === undefined
    && style.reference === undefined
  ) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "変更する書式を1つ以上指定してください。" });
  }
});

const InlineFormatTargetInputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("activeSelection") }).strict(),
  z.object({ type: z.literal("overlaySelection") }).strict(),
  z.object({ type: z.literal("shape"), shapeId: z.string().min(1) }).strict(),
  z.object({ type: z.literal("block"), blockId: z.string().min(1) }).strict(),
  z.object({
    type: z.literal("text"),
    blockId: z.string().min(1),
    text: z.string().min(1),
    occurrence: z.number().int().positive().optional(),
  }).strict(),
]);

const InlineReplaceTargetInputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("activeSelection") }).strict(),
  z.object({ type: z.literal("block"), blockId: z.string().min(1) }).strict(),
  z.object({
    type: z.literal("text"),
    blockId: z.string().min(1),
    text: z.string().min(1),
    occurrence: z.number().int().positive().optional(),
  }).strict(),
  z.object({
    type: z.literal("range"),
    blockId: z.string().min(1),
    from: z.number().int().nonnegative(),
    to: z.number().int().nonnegative(),
    quote: z.string(),
  }).strict().refine((target) => target.to >= target.from, { message: "toはfrom以上で指定してください。" }),
]);

const InlineReplacementInputSchema = z.union([
  z.string(),
  z.array(z.union([z.string(), z.record(z.string(), z.unknown())])).min(1),
]);

const ApplyEditOperationSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("format_inline"),
    target: InlineFormatTargetInputSchema,
    style: InlineFormatStyleInputSchema,
  }).strict(),
  z.object({
    op: z.literal("replace_text"),
    target: InlineReplaceTargetInputSchema,
    replacement: InlineReplacementInputSchema,
    discardFormatting: z.boolean().optional(),
  }).strict(),
]);

type ApplyEditOperationInput = z.infer<typeof ApplyEditOperationSchema>;

interface ResolvedBodyInlineFormatOperation {
  op: "format_inline";
  targetType: "body";
  targetId: string;
  from: number;
  to: number;
  quote: string;
  style: InlineFormatPatch;
}

interface ResolvedOverlayInlineFormatOperation {
  op: "format_inline";
  targetType: "overlay";
  shapeId: string;
  style: InlineFormatPatch;
}

interface ResolvedInlineTextReplacementOperation {
  op: "replace_text";
  targetType: "body";
  targetId: string;
  from: number;
  to: number;
  quote: string;
  replacement: z.infer<typeof InlineReplacementInputSchema>;
  discardFormatting: boolean | undefined;
}

type ResolvedApplyEditOperation =
  | ResolvedBodyInlineFormatOperation
  | ResolvedOverlayInlineFormatOperation
  | ResolvedInlineTextReplacementOperation;

const PlaceFigureAfterInputSchema = z.object({
  shapeId: z.string().min(1),
  targetId: z.string().min(1),
  spaceAfterPx: z.number().min(0).max(MAX_BLOCK_SPACE_AFTER_PX).optional(),
  overlay: z.boolean().optional(),
}).strict();

const PLACE_FIGURE_AFTER_CONTROL_KEYS = [
  "fileId",
  "expectedRevision",
  "writeMode",
  "runId",
  "sourceReferences",
] as const;

function collectFigureGroupIds(shapes: readonly OverlayShape[], rootId: string): Set<string> {
  const ids = new Set([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const shape of shapes) {
      if (ids.has(shape.id)) continue;
      const parentId = shape.parentId;
      const anchorParentId = shape.anchor?.type === "shape" ? shape.anchor.shapeId : undefined;
      if ((parentId !== undefined && ids.has(parentId)) || (anchorParentId !== undefined && ids.has(anchorParentId))) {
        ids.add(shape.id);
        changed = true;
      }
    }
  }
  return ids;
}

function placeFigureAfterTarget(document: SigmaDocument, targetId: string) {
  const target = findBlock(document, targetId);
  if (!target) {
    throw new PlanExclusion("INVALID_OPERATION", `配置先の段落が見つかりません: ${targetId}`);
  }
  if (target.type !== "paragraph") {
    throw new PlanExclusion("INVALID_OPERATION", `place_figure_after の targetId は段落を指定してください: ${targetId}`);
  }
  return target;
}

function figureReservationHeight(document: SigmaDocument, shapeId: string): { shape: OverlayShape; requiredSpaceAfterPx: number } {
  const snapshot = normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot);
  const shape = snapshot.shapes.find((item) => item.id === shapeId);
  if (!shape) {
    throw new PlanExclusion("INVALID_OPERATION", `配置する図表が見つかりません: ${shapeId}`);
  }
  const isVariationTable = shape.type === "tableShape" && shape.props.table.kind === "variation";
  const isGraph = shape.type === "graph2dShape";
  if (!isVariationTable && !isGraph) {
    throw new PlanExclusion("UNSUPPORTED_OPERATION", `place_figure_after は増減表（variation）と2Dグラフだけを配置できます: ${shapeId}`);
  }
  const groupIds = collectFigureGroupIds(snapshot.shapes, shapeId);
  // Labels anchored to the figure move with it, so measure the figure and its
  // owned labels together from a shape origin at (0, 0) instead of the old anchor.
  const relativeShapes = snapshot.shapes.map((item) => (
    item.id === shapeId ? { ...item, x: 0, y: 0, anchor: undefined } : item
  ));
  const resolved = resolveShapeAnchorPositions(relativeShapes);
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const item of resolved) {
    if (!groupIds.has(item.id)) continue;
    const bounds = getShapeBounds(item);
    if (![bounds.x, bounds.y, bounds.w, bounds.h].every(Number.isFinite)) {
      throw new PlanExclusion("INVALID_OPERATION", `図表 ${shapeId} の寸法を決められません。`);
    }
    top = Math.min(top, bounds.y);
    bottom = Math.max(bottom, bounds.y + bounds.h);
  }
  if (!Number.isFinite(top) || !Number.isFinite(bottom) || bottom <= top) {
    throw new PlanExclusion("INVALID_OPERATION", `図表 ${shapeId} の占有高さを計算できません。`);
  }
  return {
    shape,
    requiredSpaceAfterPx: Math.ceil(bottom - top + AI_OVERLAY_DEFAULT_EDGE_GAP_PX),
  };
}

const UpdateColumnLayoutInputSchema = z.discriminatedUnion("scope", [
  z.object({
    scope: z.literal("document"),
    columnCount: z.number().int().min(1).max(4),
    columnGapMm: z.number().nonnegative().optional(),
  }).strict(),
  z.object({
    scope: z.literal("blocks"),
    blockIds: z.array(z.string().min(1)).min(1),
    columnCount: z.number().int().min(1).max(4),
    columnGapMm: z.number().nonnegative().optional(),
  }).strict(),
  z.object({
    scope: z.literal("section"),
    sectionId: z.string().min(1),
    columnCount: z.number().int().min(1).max(4).optional(),
    columnGapMm: z.number().nonnegative().optional(),
    unwrap: z.boolean().optional(),
  }).strict(),
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pickDefined(record: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of keys) {
    if (record[key] !== undefined) picked[key] = record[key];
  }
  return picked;
}

function withoutKeys(record: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const skip = new Set(keys);
  return Object.fromEntries(Object.entries(record).filter(([key]) => !skip.has(key)));
}

function readTargets(...sources: Record<string, unknown>[]): { targetId?: string; selectedId?: string } {
  let targetId: string | undefined;
  let selectedId: string | undefined;
  for (const source of sources) {
    targetId ??= optionalString(source.targetId);
    selectedId ??= optionalString(source.selectedId);
  }
  return { targetId, selectedId };
}

function normalizeToolName(raw: string): string {
  let name = raw.trim();
  name = name.replace(/^mcp__[^_]+(?:-[^_]+)*__/, "");
  name = name.replace(/^mcp_sigma-studio-local_/, "");
  name = name.replace(/^sigma-studio-local__/, "");
  return name;
}

function resolveTargetId(document: SigmaDocument, targetId: string | undefined): string | undefined {
  if (!targetId) return undefined;
  if (targetId !== END_OF_DOCUMENT) return targetId;
  const lastBlockId = document.content[document.content.length - 1]?.id;
  if (!lastBlockId) {
    throw new PlanExclusion("INVALID_OPERATION", "教材の本文が空のため targetId:\"END_OF_DOCUMENT\" では追加先を決定できません。");
  }
  return lastBlockId;
}

function runDraft(
  session: SigmaDocAgentSession,
  tool: SigmaDocAgentDraftToolName,
  rawArgs: Record<string, unknown>,
  target: { targetId?: string; selectedId?: string; requireTarget?: boolean },
): SigmaDocAgentToolResult {
  const targetId = resolveTargetId(session.draftDocument, target.targetId);
  if (target.requireTarget && !targetId && !target.selectedId) {
    throw new PlanExclusion("INVALID_OPERATION", "編集対象が指定されていません。targetId または selectedId を指定してください。");
  }
  session.selectedId = target.selectedId ?? null;
  const result = executeSigmaDocAgentDraftTool(session, tool, {
    ...rawArgs,
    ...(targetId ? { targetId } : {}),
  });
  if (!result.ok) throw new PlanExclusion("INVALID_OPERATION", result.message || `${tool} を実行できませんでした。`);
  return result;
}

function runMutation(session: SigmaDocAgentSession, operation: Record<string, unknown>): SigmaDocAgentToolResult {
  const result = commitSigmaDocMutation(session, operation);
  if (!result.ok) throw new PlanExclusion("INVALID_OPERATION", result.message || "更新操作を適用できませんでした。");
  return result;
}

function validateTableToolArgs(args: Record<string, unknown>): void {
  if (args.kind !== "variation") return;
  const pointCount = Array.isArray(args.criticalPoints) ? args.criticalPoints.length : 0;
  const intervalCount = pointCount + 1;
  for (const key of ["intervalSigns", "trends"] as const) {
    const values = args[key];
    if (Array.isArray(values) && values.length !== intervalCount) {
      throw new PlanExclusion("INVALID_INPUT", `${key} はcriticalPoints ${pointCount}個に対して ${intervalCount}個必要です。`);
    }
  }
  if (Array.isArray(args.criticalValues) && args.criticalValues.length !== pointCount) {
    throw new PlanExclusion("INVALID_INPUT", `criticalValues はcriticalPointsと同じ ${pointCount}個必要です。`);
  }
  if (Array.isArray(args.endpointValues) && args.endpointValues.length !== 2) {
    throw new PlanExclusion("INVALID_INPUT", "endpointValues は[左端,右端]の2個で指定してください。");
  }
}

function validateGraphToolArgs(args: Record<string, unknown>): void {
  if (!Array.isArray(args.curves)) return;
  args.curves.forEach((curve, index) => {
    if (!isRecord(curve)) return;
    if (curve.mode === "parametric" && (typeof curve.yExpr !== "string" || !curve.yExpr.trim())) {
      throw new PlanExclusion("INVALID_INPUT", `curves.${index}.yExpr: parametric曲線では yExpr が必須です。`);
    }
  });
}

function resolveInlineFormatStyle(style: z.infer<typeof InlineFormatStyleInputSchema>): InlineFormatPatch {
  const tokenFontFamily = style.fontFamilyToken === "body"
    ? null
    : style.fontFamilyToken === "sans"
      ? DEFAULT_BODY_FONT_FAMILY
      : style.fontFamilyToken === "mincho"
        ? MINCHO_FONT_FAMILY
        : style.fontFamilyToken === "m-plus-1p"
          ? M_PLUS_FONT_FAMILY
          : undefined;
  return {
    ...(style.fontFamily !== undefined
      ? { fontFamily: style.fontFamily }
      : tokenFontFamily !== undefined
        ? { fontFamily: tokenFontFamily }
        : {}),
    ...(style.fontSizePt !== undefined ? { fontSize: style.fontSizePt } : {}),
    ...(style.boxed !== undefined ? { boxed: style.boxed } : {}),
    ...(style.reference !== undefined ? { reference: style.reference } : {}),
  };
}

function findTextOccurrences(text: string, query: string): number[] {
  const matches: number[] = [];
  let searchFrom = 0;
  while (searchFrom <= text.length - query.length) {
    const match = text.indexOf(query, searchFrom);
    if (match < 0) break;
    matches.push(match);
    searchFrom = match + Math.max(1, query.length);
  }
  return matches;
}

function formatOverlayTextBlocks(
  blocks: readonly OverlayTextBlock[],
  style: InlineFormatPatch,
): OverlayTextBlock[] {
  const formatRuns = (children: InlineNode[]): InlineNode[] => {
    const length = inlineNodesReferenceLength(children);
    return length === 0 ? children : formatInlineNodeRange(children, 0, length, style);
  };
  const formatBlock = (block: OverlayTextBlock): OverlayTextBlock => {
    if (block.type === "divider") return block;
    if (block.type === "quote") {
      return { ...block, blocks: block.blocks.map((child) => formatBlock(child as OverlayTextBlock) as typeof child) };
    }
    if (block.type === "list") {
      return {
        ...block,
        items: block.items.map((item) => ({ ...item, children: formatRuns(item.children) })),
      };
    }
    return { ...block, children: formatRuns(block.children) };
  };
  return blocks.map(formatBlock);
}

function resolveApplyEditOperations(
  document: SigmaDocument,
  operations: readonly ApplyEditOperationInput[],
): ResolvedApplyEditOperation[] {
  return operations.flatMap<ResolvedApplyEditOperation>((operation) => {
    if (operation.op === "replace_text") {
      if (operation.target.type === "activeSelection") {
        throw new PlanExclusion("UNSUPPORTED_OPERATION", "activeSelection はバッチ計画では使えません。");
      }
      const block = findBlock(document, operation.target.blockId);
      if (!block || (block.type !== "paragraph" && block.type !== "heading")) {
        throw new PlanExclusion("INVALID_OPERATION", `本文差分置換の対象paragraph/headingが見つかりません: ${operation.target.blockId}`);
      }
      const text = blockToReferenceText(block);
      let from: number;
      let to: number;
      let quote: string;
      if (operation.target.type === "block") {
        from = 0;
        to = text.length;
        quote = text;
      } else if (operation.target.type === "range") {
        from = operation.target.from;
        to = operation.target.to;
        quote = operation.target.quote;
        if (to > text.length || text.slice(from, to) !== quote) {
          throw new PlanExclusion("INVALID_OPERATION", "指定された本文範囲がquoteと一致しません。現在の本文を読み直してください。");
        }
      } else {
        const matches = findTextOccurrences(text, operation.target.text);
        if (matches.length === 0) {
          throw new PlanExclusion("INVALID_OPERATION", `対象文字列がブロック内に見つかりません: ${operation.target.text}`);
        }
        if (operation.target.occurrence === undefined && matches.length > 1) {
          throw new PlanExclusion("INVALID_OPERATION", `対象文字列が${matches.length}件あります。occurrenceを指定してください。`);
        }
        const match = matches[(operation.target.occurrence ?? 1) - 1];
        if (match === undefined) {
          throw new PlanExclusion("INVALID_OPERATION", `occurrence ${operation.target.occurrence} に対応する対象文字列がありません。`);
        }
        from = match;
        to = match + operation.target.text.length;
        quote = operation.target.text;
      }
      return [{
        op: "replace_text",
        targetType: "body",
        targetId: block.id,
        from,
        to,
        quote,
        replacement: operation.replacement,
        discardFormatting: operation.discardFormatting,
      }];
    }

    const style = resolveInlineFormatStyle(operation.style);
    if (operation.target.type === "activeSelection" || operation.target.type === "overlaySelection") {
      throw new PlanExclusion("UNSUPPORTED_OPERATION", "activeSelection / overlaySelection はバッチ計画では使えません。");
    }
    if (operation.target.type === "shape") {
      const targetShapeId = operation.target.shapeId;
      const shape = normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot).shapes
        .find((item) => item.id === targetShapeId);
      if (!shape || (shape.type !== "text" && shape.type !== "callout")) {
        throw new PlanExclusion("INVALID_OPERATION", `書式変更対象のtext/callout図形が見つかりません: ${targetShapeId}`);
      }
      if (style.reference !== undefined) {
        throw new PlanExclusion("INVALID_OPERATION", "図形内の文字には参照を付けられません。");
      }
      return [{ op: "format_inline", targetType: "overlay", shapeId: shape.id, style }];
    }
    const block = findBlock(document, operation.target.blockId);
    if (!block || (block.type !== "paragraph" && block.type !== "heading")) {
      throw new PlanExclusion("INVALID_OPERATION", `範囲書式の対象paragraph/headingが見つかりません: ${operation.target.blockId}`);
    }
    const text = blockToReferenceText(block);
    if (operation.target.type === "block") {
      if (text.length === 0) {
        throw new PlanExclusion("INVALID_OPERATION", `空のブロックには書式を適用できません: ${block.id}`);
      }
      return [{
        op: "format_inline",
        targetType: "body",
        targetId: block.id,
        from: 0,
        to: text.length,
        quote: text,
        style,
      }];
    }
    const matches = findTextOccurrences(text, operation.target.text);
    if (matches.length === 0) {
      throw new PlanExclusion("INVALID_OPERATION", `対象文字列がブロック内に見つかりません: ${operation.target.text}`);
    }
    if (operation.target.occurrence === undefined && matches.length > 1) {
      throw new PlanExclusion("INVALID_OPERATION", `対象文字列が${matches.length}件あります。occurrenceを指定してください。`);
    }
    const match = matches[(operation.target.occurrence ?? 1) - 1];
    if (match === undefined) {
      throw new PlanExclusion("INVALID_OPERATION", `occurrence ${operation.target.occurrence} に対応する対象文字列がありません。`);
    }
    return [{
      op: "format_inline",
      targetType: "body",
      targetId: block.id,
      from: match,
      to: match + operation.target.text.length,
      quote: operation.target.text,
      style,
    }];
  });
}

function applyResolvedApplyEdits(session: SigmaDocAgentSession, resolved: ResolvedApplyEditOperation[]): void {
  for (const operation of resolved) {
    session.selectedId = null;
    if (operation.op === "replace_text") {
      const result = executeSigmaDocAgentDraftTool(session, "draft_replace_inline_text", {
        targetId: operation.targetId,
        from: operation.from,
        to: operation.to,
        quote: operation.quote,
        replacement: operation.replacement,
        ...(operation.discardFormatting === undefined ? {} : { discardFormatting: operation.discardFormatting }),
      });
      if (!result.ok) throw new PlanExclusion("INVALID_OPERATION", result.message);
      continue;
    }
    if (operation.targetType === "body") {
      const result = executeSigmaDocAgentDraftTool(session, "draft_format_inline", {
        targetId: operation.targetId,
        from: operation.from,
        to: operation.to,
        quote: operation.quote,
        style: operation.style,
      });
      if (!result.ok) throw new PlanExclusion("INVALID_OPERATION", result.message);
      continue;
    }
    const shape = normalizeOverlaySnapshot(session.draftDocument.pageLayout?.overlay?.overlaySnapshot).shapes
      .find((item) => item.id === operation.shapeId);
    if (!shape || (shape.type !== "text" && shape.type !== "callout")) {
      throw new PlanExclusion("INVALID_OPERATION", `書式変更対象のtext/callout図形が見つかりません: ${operation.shapeId}`);
    }
    const result = commitSigmaDocMutation(session, {
      operation: "updateOverlayShape",
      summary: "図形内テキストの書式を変更しました。",
      shapeId: shape.id,
      patch: { props: { blocks: formatOverlayTextBlocks(shape.props.blocks, operation.style) } },
    }, undefined, true);
    if (!result.ok) throw new PlanExclusion("INVALID_OPERATION", result.message);
  }
}

function applyInsertContent(session: SigmaDocAgentSession, input: Record<string, unknown>): void {
  const { targetId, selectedId } = readTargets(input);
  let blocks: unknown;
  if (isRecord(input.content)) {
    const content = input.content;
    if (content.format === "markdown") {
      if (typeof content.markdown !== "string" || !content.markdown.trim()) {
        throw new PlanExclusion("INVALID_INPUT", "insert_content の markdown が空です。");
      }
      blocks = parseMarkdownToTextFlowBlocks(content.markdown, { requireMarkdownSyntax: false });
    } else if (content.format === "blocks") {
      if (!Array.isArray(content.blocks) || content.blocks.length === 0) {
        throw new PlanExclusion("INVALID_INPUT", "insert_content の blocks が空です。");
      }
      blocks = content.blocks;
    } else {
      throw new PlanExclusion("INVALID_INPUT", "insert_content の content.format は markdown または blocks を指定してください。");
    }
  } else if (Array.isArray(input.blocks) && input.blocks.length > 0) {
    blocks = input.blocks;
  } else {
    throw new PlanExclusion("INVALID_INPUT", "insert_content の content または blocks を指定してください。");
  }
  const args: Record<string, unknown> = { blocks };
  if (input.area !== undefined) args.area = input.area;
  runDraft(session, "draft_insert_body_content", args, { targetId, selectedId, requireTarget: true });
}

function applyEditText(session: SigmaDocAgentSession, tool: string, input: Record<string, unknown>): void {
  let action: string | undefined;
  let payload: Record<string, unknown>;
  if (tool === "edit_text") {
    if (isRecord(input.edit)) {
      action = typeof input.edit.action === "string" ? input.edit.action : undefined;
      payload = input.edit;
    } else if (typeof input.action === "string") {
      action = input.action;
      payload = input;
    } else {
      throw new PlanExclusion("INVALID_INPUT", "edit_text の edit を指定してください。");
    }
  } else if (tool === "apply_edits") {
    action = "patch";
    payload = input;
  } else if (tool === "update_rich_content" || tool === "draft_update_rich_content") {
    action = "update";
    payload = input;
  } else {
    action = "replace_structure";
    payload = input;
  }

  if (action === "patch") {
    const parsedOps = z.array(ApplyEditOperationSchema).safeParse(payload.operations);
    if (!parsedOps.success) throw new PlanExclusion("INVALID_INPUT", "edit_text の operations が不正です。");
    const resolved = resolveApplyEditOperations(session.draftDocument, parsedOps.data);
    applyResolvedApplyEdits(session, resolved);
    return;
  }
  if (action === "update") {
    const targetId = optionalString(payload.targetId) ?? optionalString(payload.blockId) ?? optionalString(input.targetId);
    const args = pickDefined(payload, ["spaceAfterPx", "text", "runs", "pagination", "discardFormatting"]);
    if (args.discardFormatting !== true) delete args.discardFormatting;
    runDraft(session, "draft_update_rich_content", args, { targetId });
    return;
  }
  if (action === "replace_structure") {
    const targetId = optionalString(payload.targetId) ?? optionalString(payload.blockId) ?? optionalString(input.targetId);
    if (!isRecord(payload.block)) throw new PlanExclusion("INVALID_INPUT", "edit_text の block を指定してください。");
    const args = pickDefined(payload, ["block", "discardFormatting"]);
    if (args.discardFormatting !== true) delete args.discardFormatting;
    runDraft(session, "draft_replace_block", args, { targetId });
    return;
  }
  throw new PlanExclusion("INVALID_INPUT", `edit_text の action が不正です: ${String(action)}`);
}

function applyEditProblem(session: SigmaDocAgentSession, tool: string, input: Record<string, unknown>): void {
  let action: string | undefined;
  let payload: Record<string, unknown>;
  if (tool === "edit_problem") {
    if (isRecord(input.edit)) {
      action = typeof input.edit.action === "string" ? input.edit.action : undefined;
      payload = input.edit;
    } else {
      action = typeof input.action === "string" ? input.action : undefined;
      payload = input;
    }
  } else if (tool === "create_problem_content" || tool === "draft_create_problem_content") {
    action = "create";
    payload = input;
  } else {
    action = "update";
    payload = input;
  }
  const payloadTargets = readTargets(payload);
  const inputTargets = readTargets(input);
  const targetId = payloadTargets.targetId ?? inputTargets.targetId;
  const selectedId = payloadTargets.selectedId ?? inputTargets.selectedId;

  if (action === "create") {
    const args: Record<string, unknown> = { prompt: payload.prompt };
    for (const key of ["id", "tags", "lead", "frame", "answerText", "answerTex", "solution", "hints", "pagination"] as const) {
      if (payload[key]) args[key] = payload[key];
    }
    if (payload.answer !== undefined) args.answer = payload.answer;
    runDraft(session, "draft_create_problem_content", args, { targetId, selectedId, requireTarget: true });
    return;
  }
  if (action === "update") {
    const args = pickDefined(payload, PROBLEM_UPDATE_KEYS);
    if (args.discardFormatting !== true) delete args.discardFormatting;
    runDraft(session, "draft_update_problem_content", args, { targetId, selectedId });
    return;
  }
  throw new PlanExclusion("INVALID_INPUT", `edit_problem の action が不正です: ${String(action)}`);
}

function applyOrganizeBlocks(session: SigmaDocAgentSession, tool: string, input: Record<string, unknown>): void {
  let action: string | undefined;
  let payload: Record<string, unknown>;
  if (tool === "organize_blocks") {
    if (isRecord(input.edit)) {
      action = typeof input.edit.action === "string" ? input.edit.action : undefined;
      payload = input.edit;
    } else if (typeof input.action === "string") {
      action = input.action;
      payload = input;
    } else {
      throw new PlanExclusion("INVALID_INPUT", "organize_blocks の edit を指定してください。");
    }
  } else if (tool === "delete_blocks") {
    action = "delete";
    payload = input;
  } else {
    action = "move";
    payload = input;
  }
  if (action === "unwrap_box") {
    throw new PlanExclusion("SHARED_BOX_UNWRAP_UNSUPPORTED", "共有教材では枠だけを外す操作はまだできません。");
  }
  const blockIds = payload.blockIds;
  if (!Array.isArray(blockIds) || blockIds.length === 0 || !blockIds.every((id) => typeof id === "string" && id.length > 0)) {
    throw new PlanExclusion("INVALID_INPUT", "blockIds を1件以上指定してください。");
  }
  if (action === "delete") {
    runMutation(session, {
      operation: "deleteBlocks",
      summary: `${blockIds.length}件のブロックを削除しました。`,
      blockIds,
    });
    return;
  }
  if (action === "move") {
    const targetId = resolveTargetId(session.draftDocument, optionalString(payload.targetId) ?? optionalString(input.targetId));
    if (!targetId) throw new PlanExclusion("INVALID_INPUT", "移動先の targetId を指定してください。");
    const position = payload.position;
    if (position !== "before" && position !== "after") {
      throw new PlanExclusion("INVALID_INPUT", "position は before または after を指定してください。");
    }
    runMutation(session, {
      operation: "moveBlocks",
      summary: `${blockIds.length}件のブロックを移動しました。`,
      blockIds,
      targetId,
      position,
    });
    return;
  }
  throw new PlanExclusion("INVALID_INPUT", `organize_blocks の action が不正です: ${String(action)}`);
}

function applyColumnLayout(session: SigmaDocAgentSession, input: Record<string, unknown>): void {
  const parsed = UpdateColumnLayoutInputSchema.safeParse(
    withoutKeys(input, ["fileId", "expectedRevision", "writeMode", "runId", "sourceReferences"]),
  );
  if (!parsed.success) throw new PlanExclusion("INVALID_INPUT", "update_column_layout の入力が不正です。");
  const args = parsed.data;
  if (args.scope === "document") {
    runMutation(session, {
      operation: "setDocumentColumns",
      summary: `文書全体を${args.columnCount}段組みに変更しました。`,
      columnCount: args.columnCount,
      ...(args.columnGapMm === undefined ? {} : { columnGapMm: args.columnGapMm }),
    });
    return;
  }
  if (args.scope === "blocks") {
    runMutation(session, {
      operation: "wrapBlocksInColumns",
      summary: `${args.blockIds.length}件のブロックを${args.columnCount}段組みにしました。`,
      blockIds: args.blockIds,
      columnCount: args.columnCount,
      ...(args.columnGapMm === undefined ? {} : { columnGapMm: args.columnGapMm }),
    });
    return;
  }
  runMutation(session, {
    operation: "updateLayoutSection",
    summary: args.unwrap === true ? "ローカル段組みを解除しました。" : "ローカル段組みを更新しました。",
    sectionId: args.sectionId,
    ...(args.columnCount === undefined ? {} : { columnCount: args.columnCount }),
    ...(args.columnGapMm === undefined ? {} : { columnGapMm: args.columnGapMm }),
    ...(args.unwrap === undefined ? {} : { unwrap: args.unwrap }),
  });
}

function applyInsertTable(session: SigmaDocAgentSession, input: Record<string, unknown>): void {
  const { targetId, selectedId } = readTargets(input);
  const args = pickDefined(input, TABLE_ARG_KEYS);
  validateTableToolArgs(args);
  runDraft(session, "draft_insert_table", args, { targetId, selectedId, requireTarget: true });
}

function applyInsertGraph(session: SigmaDocAgentSession, input: Record<string, unknown>): void {
  const { targetId, selectedId } = readTargets(input);
  const args = pickDefined(input, GRAPH_ARG_KEYS);
  validateGraphToolArgs(args);
  runDraft(session, "draft_insert_graph", args, { targetId, selectedId, requireTarget: true });
}

function applyPlaceFigureAfter(session: SigmaDocAgentSession, input: Record<string, unknown>): void {
  const parsed = PlaceFigureAfterInputSchema.safeParse(withoutKeys(input, PLACE_FIGURE_AFTER_CONTROL_KEYS));
  if (!parsed.success) {
    throw new PlanExclusion("INVALID_INPUT", "place_figure_after の入力が不正です。", {
      issues: parsed.error.issues.slice(0, MAX_ISSUES).map((issue) => `${issue.path.join(".")}: ${issue.message}`),
    });
  }
  const args = parsed.data;
  const target = placeFigureAfterTarget(session.draftDocument, args.targetId);
  const { shape, requiredSpaceAfterPx } = figureReservationHeight(session.draftDocument, args.shapeId);
  const existingSpaceAfterPx = typeof target.spaceAfterPx === "number" && Number.isFinite(target.spaceAfterPx)
    ? Math.max(0, Math.ceil(target.spaceAfterPx))
    : 0;
  const automaticReservation = args.overlay !== true;
  let reservation: number | undefined;
  if (args.spaceAfterPx !== undefined) {
    reservation = Math.ceil(args.spaceAfterPx);
    if (automaticReservation && reservation < requiredSpaceAfterPx) {
      throw new PlanExclusion(
        "INSUFFICIENT_SPACE",
        `図表 ${shape.id} には spaceAfterPx ${requiredSpaceAfterPx}px 以上が必要です（指定: ${reservation}px）。`,
        { shapeId: shape.id, targetId: target.id, requiredSpaceAfterPx, requestedSpaceAfterPx: reservation, maxSpaceAfterPx: MAX_BLOCK_SPACE_AFTER_PX },
      );
    }
  } else if (automaticReservation) {
    if (requiredSpaceAfterPx > MAX_BLOCK_SPACE_AFTER_PX) {
      throw new PlanExclusion(
        "INSUFFICIENT_SPACE",
        `図表 ${shape.id} とラベルの高さ ${requiredSpaceAfterPx}px は spaceAfterPx の上限 ${MAX_BLOCK_SPACE_AFTER_PX}px を超えるため、余白を確保できません。`,
        { shapeId: shape.id, targetId: target.id, requiredSpaceAfterPx, maxSpaceAfterPx: MAX_BLOCK_SPACE_AFTER_PX },
      );
    }
    reservation = Math.max(existingSpaceAfterPx, requiredSpaceAfterPx);
  }
  if (reservation !== undefined && reservation !== existingSpaceAfterPx) {
    runDraft(session, "draft_update_rich_content", { spaceAfterPx: reservation }, { targetId: target.id });
  }
  const result = commitSigmaDocMutation(session, {
    operation: "updateOverlayShape",
    summary: "図表の固定先を段落に変更しました。",
    shapeId: shape.id,
    patch: {
      anchor: {
        type: "block",
        blockId: target.id,
        dx: AI_OVERLAY_DEFAULT_ANCHOR_DX,
        dy: AI_OVERLAY_DEFAULT_ANCHOR_DY,
      },
    },
  });
  if (!result.ok) {
    throw new PlanExclusion("INVALID_OPERATION", result.message || `図表 ${shape.id} を移動できませんでした。`);
  }
}

const EditOverlayMathInputSchema = z.object({
  shapeId: z.string().min(1),
  blockId: z.string().min(1),
  mathInlineId: z.string().min(1),
  expectedTex: z.string().min(1).max(4096),
  tex: z.string().min(1).max(4096),
}).strict();

function applyEditOverlayMath(session: SigmaDocAgentSession, input: Record<string, unknown>): void {
  const parsed = EditOverlayMathInputSchema.safeParse(withoutKeys(input, CONTROL_KEYS));
  if (!parsed.success) {
    throw new PlanExclusion("INVALID_INPUT", "edit_overlay_math の入力が不正です。", {
      issues: parsed.error.issues.slice(0, MAX_ISSUES).map((issue) => `${issue.path.join(".")}: ${issue.message}`),
    });
  }
  const { shapeId, blockId, mathInlineId, expectedTex, tex } = parsed.data;
  const shapes = session.draftDocument.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  const targets = shapes.filter((shape) => shape.id === shapeId);
  const shape = targets[0];
  const invalidTarget = () => new PlanExclusion(
    "INVALID_OPERATION", "対象の図形・段落・数式を一意に特定できません。現在の形状IDと数式IDを確認してください。",
  );
  if (targets.length !== 1 || !shape || shape.type !== "text" && shape.type !== "callout") throw invalidTarget();
  // The label can be an independently editable child of a drawing. Do not modify it through a
  // hidden or locked parent, and fail closed on broken/ambiguous parent references.
  const ancestors = new Set<string>();
  const visiting = new Set<string>();
  function assertEditable(candidate: OverlayShape): void {
    if (visiting.has(candidate.id)) throw invalidTarget();
    if (ancestors.has(candidate.id)) return;
    if (candidate.locked || candidate.hidden) {
      throw new PlanExclusion("INVALID_OPERATION", "保護された図形・ラベルは変更できません。");
    }
    visiting.add(candidate.id);
    const parents = new Set([candidate.parentId, candidate.anchor?.type === "shape" ? candidate.anchor.shapeId : undefined]);
    for (const id of parents) {
      if (id === undefined) continue;
      const matches = shapes.filter((shape) => shape.id === id);
      if (matches.length !== 1 || !matches[0]) throw invalidTarget();
      assertEditable(matches[0]);
    }
    visiting.delete(candidate.id);
    ancestors.add(candidate.id);
  }
  assertEditable(shape);

  const original = shape.props.blocks;
  const candidates = original.filter((block) => block.id === blockId);
  const block = candidates[0];
  if (candidates.length !== 1 || !block || block.type !== "paragraph" && block.type !== "heading") throw invalidTarget();
  const runs = block.children.filter((child) => child.type === "mathInline" && child.id === mathInlineId);
  const run = runs[0];
  if (runs.length !== 1 || !run || run.type !== "mathInline") throw invalidTarget();
  if (run.tex === tex) return;
  if (run.tex !== expectedTex) {
    throw new PlanExclusion("STALE_OVERLAY_TEX", "対象の数式が変更されています。最新の版・数式を確認してください。");
  }
  const result = commitSigmaDocMutation(session, {
    operation: "updateOverlayShape",
    summary: "図中の既存の数式だけを変更しました。",
    shapeId,
    patch: {},
    exactMath: { blockId, mathInlineId, expectedTex, tex },
  });
  if (!result.ok) throw new PlanExclusion("INVALID_OPERATION", result.message);
}

function applyDirectDraftTool(
  session: SigmaDocAgentSession,
  tool: SigmaDocAgentDraftToolName,
  input: Record<string, unknown>,
): void {
  const { targetId, selectedId } = readTargets(input);
  const args = withoutKeys(input, CONTROL_KEYS);
  runDraft(session, tool, args, { targetId, selectedId, requireTarget: INSERT_FAMILY_DRAFT_TOOL_NAMES.has(tool) });
}

function applyBatchOperation(session: SigmaDocAgentSession, rawTool: string, input: Record<string, unknown>): void {
  const tool = normalizeToolName(rawTool);
  if (tool === "insert_content" || tool === "insert_body_content" || tool === "draft_insert_body_content") {
    applyInsertContent(session, input);
    return;
  }
  if (
    tool === "edit_text"
    || tool === "apply_edits"
    || tool === "update_rich_content"
    || tool === "replace_block"
    || tool === "draft_update_rich_content"
    || tool === "draft_replace_block"
  ) {
    applyEditText(session, tool, input);
    return;
  }
  if (
    tool === "edit_problem"
    || tool === "create_problem_content"
    || tool === "update_problem_content"
    || tool === "draft_create_problem_content"
    || tool === "draft_update_problem_content"
  ) {
    applyEditProblem(session, tool, input);
    return;
  }
  if (tool === "organize_blocks" || tool === "delete_blocks" || tool === "move_blocks") {
    applyOrganizeBlocks(session, tool, input);
    return;
  }
  if (tool === "update_column_layout" || tool === "draft_update_column_layout") {
    applyColumnLayout(session, input);
    return;
  }
  if (tool === "insert_table" || tool === "draft_insert_table") {
    applyInsertTable(session, input);
    return;
  }
  if (tool === "insert_graph" || tool === "draft_insert_graph") {
    applyInsertGraph(session, input);
    return;
  }
  if (tool === "edit_overlay_math") {
    applyEditOverlayMath(session, input);
    return;
  }
  if (tool === "place_figure_after") {
    applyPlaceFigureAfter(session, input);
    return;
  }
  if (DRAFT_TOOL_NAMES.has(tool as SigmaDocAgentDraftToolName)) {
    applyDirectDraftTool(session, tool as SigmaDocAgentDraftToolName, input);
    return;
  }
  throw new PlanExclusion("UNSUPPORTED_TOOL", `バッチ計画で未対応のツールです: ${rawTool}`);
}

async function writeJsonExclusive(filePath: string, value: unknown): Promise<string> {
  const resolved = path.resolve(filePath);
  try {
    await writeFile(resolved, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "UNKNOWN";
    if (code === "EEXIST") {
      throw new AgentCliError("INVALID_OUTPUT", `出力先のファイルが既にあります: ${resolved}`);
    }
    throw new AgentCliError("INVALID_OUTPUT", `プランを保存できませんでした: ${resolved}（${code}）`);
  }
  return resolved;
}

function excludedRecord(fileId: string, reason: string, message: string, details?: Readonly<Record<string, unknown>>): ExcludedDocument {
  const record: ExcludedDocument = { fileId, reason, message };
  if (typeof details?.currentRevision === "number") record.currentRevision = details.currentRevision;
  if (Array.isArray(details?.issues)) {
    record.issues = details.issues.filter((issue): issue is string => typeof issue === "string").slice(0, MAX_ISSUES);
  }
  return record;
}

export async function planBatch(library: SharedLibrary, input: unknown, outputDir: string) {
  if (typeof outputDir !== "string" || !outputDir.trim()) {
    throw new AgentCliError("INVALID_INPUT", "出力先ディレクトリを指定してください。");
  }
  const parsed = BatchPlanInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new AgentCliError("INVALID_INPUT", "バッチ計画の入力が不正です。", undefined, {
      issues: parsed.error.issues.slice(0, MAX_ISSUES).map((issue) => `${issue.path.join(".")}: ${issue.message}`),
    });
  }
  const seenFileIds = new Set<string>();
  for (const document of parsed.data.documents) {
    if (seenFileIds.has(document.fileId)) {
      throw new AgentCliError("INVALID_INPUT", `同じ fileId が複数指定されています: ${document.fileId}`);
    }
    seenFileIds.add(document.fileId);
  }

  const raw = await library.run(async () => {
    const planned: PlannedComputation[] = [];
    const excluded: ExcludedDocument[] = [];

    for (const document of parsed.data.documents) {
      const fileId = document.fileId;
      try {
        const node = await library.node(fileId);
        const snapshot = await library.snapshot(fileId);
        if (node.capabilities.editDocument !== true || snapshot.role === "viewer") {
          excluded.push(excludedRecord(fileId, "EDIT_ACCESS_DENIED", "この共有教材には編集する権限がありません。"));
          continue;
        }
        const toolNames = document.operations.map((operation) => normalizeToolName(operation.tool));
        const hasExactOverlayMath = toolNames.includes("edit_overlay_math");
        if (hasExactOverlayMath && document.expectedRevision === undefined) {
          excluded.push(excludedRecord(fileId, "INVALID_INPUT", "edit_overlay_math には教材ごとの expectedRevision が必要です。"));
          continue;
        }
        if (hasExactOverlayMath && toolNames.some((tool) => tool !== "edit_overlay_math")) {
          excluded.push(excludedRecord(fileId, "INVALID_INPUT", "同じ教材の計画に edit_overlay_math と他の操作を混在させられません。別の計画に分けてください。"));
          continue;
        }
        if (document.expectedRevision !== undefined && document.expectedRevision !== snapshot.revision) {
          excluded.push(excludedRecord(
            fileId,
            "STALE_REVISION",
            `revisionが一致しません。現在: ${snapshot.revision}, expectedRevision: ${document.expectedRevision}`,
            { currentRevision: snapshot.revision },
          ));
          continue;
        }
        if (document.operations.length === 0) {
          excluded.push(excludedRecord(fileId, "NO_OPERATIONS", "操作が指定されていません。"));
          continue;
        }

        const session = createSigmaDocAgentSession({ document: snapshot.document, selectedId: null });
        const operationOrder: OperationOrderEntry[] = [];
        for (const operation of document.operations) {
          const operationInput = operation.input;
          if (operationInput.fileId !== undefined && operationInput.fileId !== fileId) {
            throw new PlanExclusion("INVALID_INPUT", "操作の fileId が対象教材と一致しません。");
          }
          if (operationInput.expectedRevision !== undefined) {
            if (typeof operationInput.expectedRevision !== "number" || operationInput.expectedRevision !== snapshot.revision) {
              throw new PlanExclusion(
                "STALE_REVISION",
                `revisionが一致しません。現在: ${snapshot.revision}, expectedRevision: ${String(operationInput.expectedRevision)}`,
                { currentRevision: snapshot.revision },
              );
            }
          }
          const beforeOperations = session.operations.length;
          const beforeMutations = session.mutationOperations.length;
          applyBatchOperation(session, operation.tool, operationInput);
          for (let index = beforeOperations; index < session.operations.length; index += 1) {
            operationOrder.push({ kind: "operation", index });
          }
          for (let index = beforeMutations; index < session.mutationOperations.length; index += 1) {
            operationOrder.push({ kind: "mutation", index });
          }
        }

        if (hasExactOverlayMath && operationOrder.length === 0) {
          throw new PlanExclusion("NO_CHANGES", "操作を適用しても教材の内容が変わりません。");
        }
        const plan = [
          ...session.toolEvents
            .filter((event) => event.status === "ok" && event.message.trim())
            .map((event) => event.message.trim()),
          ...session.mutationOperations.map((operation) => operation.summary.trim()),
        ].filter(Boolean).slice(0, 8);
        const summaryText = `${toolNames.length}件の操作を計画しました: ${toolNames.join(", ")}`.slice(0, 500)
          || "変更案を作成しました。";
        const draftResult = getSigmaDocAgentSessionDraft(session, {
          summary: summaryText,
          plan: plan.length > 0 ? plan : [summaryText],
          warnings: [],
        });
        const compositeInput: Record<string, unknown> = { ...draftResult.draft };
        if (operationOrder.length > 0 && session.operations.length > 0 && session.mutationOperations.length > 0) {
          compositeInput.operationOrder = operationOrder;
        }
        // Overlay patch props can contain optional keys set to undefined by the in-memory model.
        // Hash/replay the draft in exactly the shape that survives the manifest and HTTP body.
        const wireDraft = hasExactOverlayMath
          ? JSON.parse(JSON.stringify(compositeInput)) as unknown
          : compositeInput;
        const validatedDraft = AiEditSessionDraftSchema.safeParse(wireDraft);
        if (!validatedDraft.success) {
          throw new PlanExclusion("INVALID_DRAFT", "作成した変更案が下書き形式に合いません。");
        }
        const replayed = createAiEditSessionDocumentDraft(snapshot.document, null, validatedDraft.data);
        const nextDocument = replayed.nextDocument;
        const writeIssues = getWriteIssues(nextDocument, [snapshot.document]);
        if (writeIssues.issues.length > 0) {
          throw new PlanExclusion("VALIDATION_FAILED", "変更後の教材に検証エラーがあります。", {
            issues: writeIssues.issues.slice(0, MAX_ISSUES),
          });
        }
        if (areSigmaDocumentsEquivalent(snapshot.document, nextDocument)) {
          throw new PlanExclusion("NO_CHANGES", "操作を適用しても教材の内容が変わりません。");
        }

        const draftSummaries = summarizeSessionDraftForToolResult(draftResult).operationSummaries;
        const mutationSummaries = summarizeSigmaDocMutationOps(session.mutationOperations);
        const operationSummaries = operationOrder.length > 0
          ? operationOrder.flatMap((entry) => {
              const summary = entry.kind === "operation" ? draftSummaries[entry.index] : mutationSummaries[entry.index];
              return summary ? [summary] : [];
            })
          : [...draftSummaries, ...mutationSummaries];

        planned.push({
          fileId,
          baseRevision: snapshot.revision,
          epoch: snapshot.epoch,
          beforeHash: sigmaDocumentContentFingerprint(snapshot.document),
          afterHash: sigmaDocumentContentFingerprint(nextDocument),
          changedIds: draftResult.changedIds,
          draft: validatedDraft.data,
          expectedRevision: document.expectedRevision,
          operations: document.operations,
          beforeBlockCount: snapshot.document.content.length,
          afterBlockCount: nextDocument.content.length,
          operationSummaries,
        });
      } catch (error) {
        if (error instanceof PlanExclusion) {
          excluded.push(excludedRecord(fileId, error.reason, error.message, error.details));
        } else if (error instanceof AgentCliError) {
          excluded.push(excludedRecord(fileId, error.code, error.message, error.details));
        } else {
          excluded.push(excludedRecord(fileId, "INVALID_OPERATION", errorMessage(error)));
        }
      }
    }

    return { planned, excluded };
  });

  const resolvedOutputDir = path.resolve(outputDir);
  try {
    const existing = await stat(resolvedOutputDir).catch(() => null);
    if (existing && !existing.isDirectory()) {
      throw new AgentCliError("INVALID_OUTPUT", `出力先がディレクトリではありません: ${resolvedOutputDir}`);
    }
    await mkdir(resolvedOutputDir, { recursive: true, mode: 0o700 });
  } catch (error) {
    if (error instanceof AgentCliError) throw error;
    const code = (error as NodeJS.ErrnoException).code ?? "UNKNOWN";
    throw new AgentCliError("INVALID_OUTPUT", `出力先ディレクトリを作成できませんでした: ${resolvedOutputDir}（${code}）`);
  }

  const createdAt = new Date().toISOString();
  const planId = randomUUID();
  const manifestEntries: BatchPlanManifestEntry[] = [];
  for (const item of raw.planned) {
    const operationId = randomUUID();
    const draftRecord = CliDraftFileSchema.parse({
      format: SIGMA_CLI_DRAFT_FORMAT,
      fileId: item.fileId,
      baseRevision: item.baseRevision,
      tool: BATCH_DRAFT_TOOL,
      input: {
        fileId: item.fileId,
        ...(item.expectedRevision === undefined ? {} : { expectedRevision: item.expectedRevision }),
        operations: item.operations,
      },
      draft: item.draft,
      createdAt,
    });
    const draftFile = await writeJsonExclusive(path.join(resolvedOutputDir, `draft-${operationId}.json`), draftRecord);
    manifestEntries.push({
      operationId,
      fileId: item.fileId,
      baseRevision: item.baseRevision,
      epoch: item.epoch,
      beforeHash: item.beforeHash,
      afterHash: item.afterHash,
      changedIds: item.changedIds,
      draftFile,
      draft: draftRecord,
    });
  }

  const manifestPath = await writeJsonExclusive(path.join(resolvedOutputDir, `plan-${planId}.json`), {
    format: BATCH_PLAN_FORMAT,
    planId,
    createdAt,
    outputDir: resolvedOutputDir,
    documents: manifestEntries,
    excluded: raw.excluded,
  });

  const diff: BatchDiffSummary[] = raw.planned.map((item) => ({
    fileId: item.fileId,
    beforeHash: item.beforeHash,
    afterHash: item.afterHash,
    changedIds: item.changedIds,
    beforeBlockCount: item.beforeBlockCount,
    afterBlockCount: item.afterBlockCount,
    operations: item.operationSummaries,
  }));
  const status: Record<string, "planned" | "excluded"> = {};
  for (const item of raw.planned) status[item.fileId] = "planned";
  for (const item of raw.excluded) status[item.fileId] = "excluded";

  return {
    planId,
    manifestFile: manifestPath,
    outputDir: resolvedOutputDir,
    targets: manifestEntries.map((entry) => ({
      operationId: entry.operationId,
      fileId: entry.fileId,
      baseRevision: entry.baseRevision,
      epoch: entry.epoch,
      beforeHash: entry.beforeHash,
      afterHash: entry.afterHash,
      changedIds: entry.changedIds,
      draftFile: entry.draftFile,
    })),
    diff,
    excluded: raw.excluded,
    status,
  };
}

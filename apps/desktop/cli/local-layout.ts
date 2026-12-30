import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { SurfaceIssue, TableTextMetrics } from "@/components/print/paged-render/inspect-surface";
import { normalizeOverlayGroups, type OverlayTableShape, type SigmaDocument, type SigmaTableTrackSize } from "@/features/document";
import { getShapeBounds } from "@/features/drawing/shape-bounds";
import { resolveShapeAnchorPositions } from "@/features/drawing/anchor-position";
import { findBlock, isEmptyTopLevelTextFlowBlock, walkDocumentBlocks } from "@/lib/document-tree";
import { createSigmaDocAgentSession, executeSigmaDocAgentDraftTool, resolveBelowAnchorTextDy } from "@/lib/ai/sigma-doc-agent-tools";
import { AI_OVERLAY_DEFAULT_ANCHOR_DX, AI_OVERLAY_DEFAULT_ANCHOR_DY, AI_OVERLAY_DEFAULT_EDGE_GAP_PX } from "@/lib/ai/ai-overlay-placement";
import { isAllowedAiOverlayAssetSource, readRasterImageDimensions } from "@/lib/ai/sigma-doc-edit-schema";
import { collectStructureIssues } from "@/lib/sigma-doc-schema";
import { findUndrawableFormulas } from "@/lib/sigma-doc-formulas";
import { findPlainTextFormulas } from "@/lib/plain-text-formulas";
import { getPrintableDocument } from "@/lib/print-renderer";
import { AgentCliError } from "./agent-client";
import { drawingReport, renderDocumentPreview, reservedBlocks, type DocumentPreviewResult, type PrintOutputProfile } from "./pdf-export";

export const localMaterial = (document: SigmaDocument) => ({ document, readImage: async () => undefined });

async function measure(document: SigmaDocument, profile: PrintOutputProfile) {
  const preview = await renderDocumentPreview({ inspect: true, profile, locale: "ja", load: async () => localMaterial(document) });
  if (!preview.inspection) throw new AgentCliError("PDF_LAYOUT_FAILED", "紙面を測定できませんでした。");
  return { ...preview.inspection, pageCount: preview.pageCount, missingGlyphs: preview.missingGlyphs, fontFallbacks: preview.fontFallbacks };
}

export function formulaWarnings(document: SigmaDocument, pages?: Map<string, number>) {
  return findPlainTextFormulas(document).map(match => ({
    code: "PLAIN_TEXT_MATH", ...match, page: pages?.get(match.id) ?? null,
    message: "式が通常の文字で書かれている可能性があります。",
    nextAction: '数式なら runs の {"type":"math","tex":"…"} に直してください。記号や識別子ならそのままで構いません。',
  }));
}

/** No DOM box is produced for a figure entirely outside the sheet. Check only figures
 * selected by this profile; e.g. a solution table is not missing from a student copy. */
function missingFigureClips(printable: SigmaDocument, pages: Map<string, number>): SurfaceIssue[] {
  const issues: SurfaceIssue[] = [];
  for (const shape of printable.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []) {
    if (shape.hidden || shape.parentId || pages.has(shape.id) ||
        !["tableShape", "graph2dShape", "graph3dShape", "image"].includes(shape.type)) continue;
    const otherId = shape.anchor?.type === "block" ? shape.anchor.blockId : undefined;
    issues.push({ code: "clip", id: shape.id, otherId, page: otherId ? pages.get(otherId) ?? null : null,
      message: "図表が紙面に表示されません。固定先と座標を確認してください。" });
  }
  return issues;
}

/** Use the settled surface that produced these artifacts, not a second render. */
export function previewClips(
  document: SigmaDocument, profile: PrintOutputProfile, inspection: NonNullable<DocumentPreviewResult["inspection"]>,
) {
  const pages = new Map([...inspection.blocks, ...inspection.shapes].map(item => [item.id, item.page]));
  return [
    ...inspection.issues.filter(issue => issue.code === "clip"),
    ...missingFigureClips(getPrintableDocument(document, profile), pages),
  ];
}

export async function inspectDocument(document: SigmaDocument, profile: PrintOutputProfile) {
  const { issues, blocks, shapes, pageCount, missingGlyphs, fontFallbacks } = await measure(document, profile);
  const pages = new Map([...blocks, ...shapes].map(item => [item.id, item.page]));
  const snapshot = document.pageLayout?.overlay?.overlaySnapshot;
  const byId = new Map(snapshot?.shapes.map(shape => [shape.id, shape]));
  for (const shape of snapshot?.shapes ?? []) {
    const { id, anchor } = shape;
    const page = pages.get(id) ?? null;
    if (anchor?.type === "block" && !findBlock(document, anchor.blockId)) {
      issues.push({ code: "reference", page, id, otherId: anchor.blockId });
    }
    if (anchor?.type === "shape" && !byId.has(anchor.shapeId)) {
      issues.push({ code: "reference", page, id, otherId: anchor.shapeId });
    }
    if (shape.type === "image" && !snapshot?.assets[shape.props.assetId]?.props.src.startsWith("data:image/")) {
      issues.push({ code: "image", page, id, otherId: shape.props.assetId });
    }
  }
  const printable = getPrintableDocument(document, profile);
  issues.push(...missingFigureClips(printable, pages));
  // A graph's own labels and intentionally grouped parts occupy its rectangle.
  const owner = (id: string | null) => {
    const s = id ? byId.get(id) : undefined;
    return s?.anchor?.type === "shape" ? s.anchor.shapeId : s?.parentId ?? id;
  };
  const visible = issues.filter(issue => issue.code !== "overlap" || owner(issue.id) !== owner(issue.otherId ?? null));
  const skipped = new Set([...reservedBlocks(printable), ...visible.filter(issue => issue.code === "blank").map(issue => issue.id)]);
  for (const block of walkDocumentBlocks(printable)) {
    const page = pages.get(block.id);
    if (block.type === "paragraph" && !skipped.has(block.id) && isEmptyTopLevelTextFlowBlock(block)) {
      visible.push({ code: "blank", id: block.id, page: page ?? null });
    }
    if (!page || !("children" in block)) continue;
    for (const child of block.children) {
      if (child.type === "mathInline" && !pages.has(child.id)) pages.set(child.id, page);
    }
  }
  const math = findUndrawableFormulas(document).flatMap(({ id, issues }) =>
    issues.map(message => ({ code: "math", id, page: pages.get(id) ?? null, message } satisfies SurfaceIssue)));
  const schema = collectStructureIssues(document).map(message =>
    ({ code: "schema", page: null, id: null, message } satisfies SurfaceIssue));
  return { pageCount, issues: [...visible, ...math, ...schema], warnings: formulaWarnings(document, pages), ...drawingReport({ missingGlyphs, fontFallbacks }) };
}

/** Raise flexible minima only when the measured labels fit without changing any fixed
 * track, explicit cap, font, padding or outer dimensions. Otherwise check --paper
 * reports the offending cells instead of guessing how to change the author's design. */
function fitTableText(shape: OverlayTableShape, text: TableTextMetrics): OverlayTableShape {
  const { table, w, h } = shape.props;
  if (table.kind !== "plain") return shape;
  const fit = (tracks: SigmaTableTrackSize[], sizes: number[], available: number) => {
    let total = 0;
    const next = tracks.map((track, index) => {
      const need = sizes[index] ?? 0;
      const base = track.mode === "fixed" ? track.value : track.min ?? 1;
      total += Math.max(base, need);
      if (need <= base) return track;
      if (track.mode === "fixed" || (track.max !== undefined && need > track.max)) {
        total = Infinity;
        return track;
      }
      return { ...track, min: need };
    });
    return total <= available ? next : tracks;
  };
  const widths = fit(table.columns.map(column => column.width), text.widths, w);
  const heights = fit(table.rows.map(row => row.height), text.heights, h);
  const columns = table.columns.map((column, i) => ({ ...column, width: widths[i]! }));
  const rows = table.rows.map((row, i) => ({ ...row, height: heights[i]! }));
  return { ...shape, props: { ...shape.props, table: { ...table, rows, columns } } };
}

/** The editor has already resolved block, line and shape anchors. Its absolute CSS origin
 * describes the bounds, which may be inset from a shape's stored origin (graphs, strokes). */
export async function fitDocument(document: SigmaDocument): Promise<SigmaDocument> {
  const snapshot = document.pageLayout?.overlay?.overlaySnapshot;
  if (!snapshot) return document;
  const { shapes, blocks } = await measure(document, "teacher");
  const measured = new Map(shapes.map(shape => [shape.id, shape]));
  const captions = new Map(blocks.map(block => [block.id, block]));
  const labels = new Map<string, typeof shapes>();
  // Groups are selection bounds, not painted shapes: only their members have
  // DOM boxes. Require evidence of a real member even for a nested group.
  const parents = new Map<string, string>();
  const drawnGroups = new Set<string>();
  for (const shape of snapshot.shapes) {
    const box = measured.get(shape.id);
    if (shape.parentId) {
      parents.set(shape.id, shape.parentId);
      if (box && Number.isFinite(box.x) && Number.isFinite(box.y)) drawnGroups.add(shape.parentId);
    }
    if (shape.anchor?.type !== "shape" || !box) continue;
    const group = labels.get(shape.anchor.shapeId) ?? [];
    group.push(box);
    labels.set(shape.anchor.shapeId, group);
  }
  for (const id of drawnGroups) {
    const parent = parents.get(id);
    if (parent) drawnGroups.add(parent);
  }
  const updated = snapshot.shapes.map(original => {
    const position = measured.get(original.id);
    const shape = original.type === "tableShape" && position?.tableText ? fitTableText(original, position.tableText) : original;
    if (shape.anchor?.type !== "block") return shape;
    const caption = captions.get(shape.anchor.blockId);
    if (shape.type === "group" && !position && caption && drawnGroups.has(shape.id)) return shape;
    if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y) || !caption) {
      throw new AgentCliError("TARGET_REQUIRED", `図 ${shape.id} と固定先 ${shape.anchor.blockId} の位置を測れませんでした。`,
        "local read <file.sigma> --full で固定先を、local preview で図の位置を確認してください。本文の段落に置く図表は targetId にその段落 ID を指定し、area、x、y を省きます。");
    }
    const bounds = getShapeBounds(shape);
    // CSS serializes e.g. 91.234375px as 91.2344px. Do not rewrite a file for rounding noise.
    const placed = { ...shape,
      x: Math.abs(position.x - bounds.x) < 0.01 ? shape.x : position.x + (shape.x - bounds.x),
      y: Math.abs(position.y - bounds.y) < 0.01 ? shape.y : position.y + (shape.y - bounds.y),
    };
    // Refit a flush-left graph even if a previous fit already moved it down.
    // A non-default horizontal offset remains an explicit placement.
    const anchor = shape.anchor;
    const autoDy = resolveBelowAnchorTextDy(document, anchor.blockId);
    const initial = anchor.dy === AI_OVERLAY_DEFAULT_ANCHOR_DY
      || (autoDy !== undefined && Math.abs(anchor.dy - autoDy) < 0.01);
    const refitGraph = shape.type === "graph2dShape" && position.left < caption.left - 1 &&
      caption.textBottom !== undefined && position.top >= caption.textBottom - 1;
    if (anchor.dx !== AI_OVERLAY_DEFAULT_ANCHOR_DX || (!initial && !refitGraph) ||
        caption.textBottom === undefined || caption.page !== position.page ||
        !["tableShape", "graph2dShape", "graph3dShape", "image"].includes(shape.type)) return placed;
    const block = findBlock(document, anchor.blockId);
    if (!block || !("spaceAfterPx" in block) || !block.spaceAfterPx) return placed;
    const group = [position, ...(labels.get(shape.id) ?? []).filter(label => label.page === position.page)];
    const top = Math.min(...group.map(box => box.top));
    const left = Math.min(...group.map(box => box.left));
    const right = Math.max(...group.map(box => box.right));
    const dx = Math.max(0, Math.min(caption.left - left, caption.left + caption.width - right));
    const dy = initial ? Math.max(0, Math.ceil(caption.textBottom + AI_OVERLAY_DEFAULT_EDGE_GAP_PX - top)) : 0;
    return { ...placed, x: placed.x + dx, y: placed.y + dy,
      anchor: { ...anchor, dx: anchor.dx + dx, dy: anchor.dy + dy } };
  });
  const next = structuredClone(document);
  const placed = resolveShapeAnchorPositions(updated);
  // Recompute selection bounds from fitted members before following any
  // annotations anchored to a group, not to one of its leaves.
  next.pageLayout!.overlay!.overlaySnapshot!.shapes = drawnGroups.size
    ? resolveShapeAnchorPositions(normalizeOverlayGroups(placed)) : placed;
  return next;
}

const placement = z.object({
  targetId: z.string().min(1), w: z.number().positive().optional(), h: z.number().positive().optional(),
  x: z.number().optional(), y: z.number().optional(),
}).strict();

export async function insertImage(document: SigmaDocument, file: string, input?: string) {
  const invalid = () => new AgentCliError("INVALID_INPUT", "画像または配置の指定が正しくありません。",
    'PNG、JPEG、WebP のファイルと --input \'{"targetId":"段落ID","w":160}\' を指定してください。');
  let args;
  try { args = placement.parse(JSON.parse(input ?? "{}")); } catch { throw invalid(); }
  const bytes = await readFile(file).catch(() => { throw invalid(); });
  const subtype = path.extname(file).slice(1).toLowerCase().replace(/^jpg$/, "jpeg");
  const mimeType = `image/${subtype}`;
  const dataUrl = `data:${mimeType};base64,${bytes.toString("base64")}`;
  const size = readRasterImageDimensions(subtype, bytes);
  if (!size || !isAllowedAiOverlayAssetSource(dataUrl)) throw invalid();
  const session = createSigmaDocAgentSession({ document, selectedId: null, attachments: [
    { id: "local_image", name: path.basename(file), mimeType, dataUrl, ...size, fileSize: bytes.length },
  ] });
  const result = executeSigmaDocAgentDraftTool(session, "draft_attach_image_asset", args);
  if (!result.ok) throw new AgentCliError("INVALID_INPUT", result.message, "local read で画像の固定先を確認してください。");
  return session.draftDocument;
}

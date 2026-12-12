import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { SurfaceIssue } from "@/components/print/paged-render/inspect-surface";
import type { SigmaDocument } from "@/features/document";
import { getShapeBounds } from "@/features/drawing/shape-bounds";
import { resolveShapeAnchorPositions } from "@/features/drawing/anchor-position";
import { findBlock, isEmptyTopLevelTextFlowBlock, walkDocumentBlocks } from "@/lib/document-tree";
import { createSigmaDocAgentSession, executeSigmaDocAgentDraftTool } from "@/lib/ai/sigma-doc-agent-tools";
import { isAllowedAiOverlayAssetSource, readRasterImageDimensions } from "@/lib/ai/sigma-doc-edit-schema";
import { collectStructureIssues } from "@/lib/sigma-doc-schema";
import { findUndrawableFormulas } from "@/lib/sigma-doc-formulas";
import { AgentCliError } from "./agent-client";
import { renderDocumentPreview, reservedBlocks, type PrintOutputProfile } from "./pdf-export";

export const localMaterial = (document: SigmaDocument) => ({ document, readImage: async () => undefined });

async function measure(document: SigmaDocument, profile: PrintOutputProfile) {
  const preview = await renderDocumentPreview({ inspect: true, profile, locale: "ja", load: async () => localMaterial(document) });
  if (!preview.inspection) throw new AgentCliError("PDF_LAYOUT_FAILED", "紙面を測定できませんでした。");
  return { ...preview.inspection, pageCount: preview.pageCount };
}

export async function inspectDocument(document: SigmaDocument, profile: PrintOutputProfile) {
  const { issues, blocks, shapes, pageCount } = await measure(document, profile);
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
  // A graph's own labels and intentionally grouped parts occupy its rectangle.
  const owner = (id: string | null) => {
    const s = id ? byId.get(id) : undefined;
    return s?.anchor?.type === "shape" ? s.anchor.shapeId : s?.parentId ?? id;
  };
  const visible = issues.filter(issue => issue.code !== "overlap" || owner(issue.id) !== owner(issue.otherId ?? null));
  const skipped = new Set([...reservedBlocks(document), ...visible.filter(issue => issue.code === "blank").map(issue => issue.id)]);
  for (const block of walkDocumentBlocks(document)) {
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
  return { pageCount, issues: [...visible, ...math, ...schema] };
}

/** The editor has already resolved block, line and shape anchors. Its absolute CSS origin
 * describes the bounds, which may be inset from a shape's stored origin (graphs, strokes). */
export async function fitDocument(document: SigmaDocument): Promise<SigmaDocument> {
  const snapshot = document.pageLayout?.overlay?.overlaySnapshot;
  if (!snapshot) return document;
  const { shapes, blocks } = await measure(document, "teacher");
  const measured = new Map(shapes.map(shape => [shape.id, shape]));
  const blockIds = new Set(blocks.map(block => block.id));
  const updated = snapshot.shapes.map(shape => {
    if (shape.anchor?.type !== "block") return shape;
    const position = measured.get(shape.id);
    if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y) || !blockIds.has(shape.anchor.blockId)) {
      throw new AgentCliError("TARGET_REQUIRED", `図の位置を測れませんでした: ${shape.id}`, "local check --paper で図の固定先と表示範囲を確認してください。");
    }
    const bounds = getShapeBounds(shape);
    return { ...shape, x: position.x + (shape.x - bounds.x), y: position.y + (shape.y - bounds.y) };
  });
  const next = structuredClone(document);
  next.pageLayout!.overlay!.overlaySnapshot!.shapes = resolveShapeAnchorPositions(updated);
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

import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { SurfaceInspection, SurfaceIssue } from "@/components/print/paged-render/inspect-surface";
import type { SigmaDocument } from "@/features/document";
import { getShapeBounds } from "@/features/drawing/shape-bounds";
import { resolveShapeAnchorPositions } from "@/features/drawing/anchor-position";
import { findBlock, isEmptyTopLevelTextFlowBlock, walkDocumentBlocks } from "@/lib/document-tree";
import { createSigmaDocAgentSession, executeSigmaDocAgentDraftTool } from "@/lib/ai/sigma-doc-agent-tools";
import { AI_OVERLAY_DEFAULT_ANCHOR_DX, AI_OVERLAY_DEFAULT_ANCHOR_DY, AI_OVERLAY_DEFAULT_EDGE_GAP_PX } from "@/lib/ai/ai-overlay-placement";
import { isAllowedAiOverlayAssetSource, readRasterImageDimensions } from "@/lib/ai/sigma-doc-edit-schema";
import { collectStructureIssues } from "@/lib/sigma-doc-schema";
import { findUndrawableFormulas } from "@/lib/sigma-doc-formulas";
import { findPlainTextFormulas } from "@/lib/plain-text-formulas";
import { getPrintableDocument } from "@/lib/print-renderer";
import { AgentCliError } from "./agent-client";
import { drawingReport, renderDocumentPreview, reservedBlocks, type DocumentPreviewResult, type PrintOutputProfile } from "./pdf-export";

/** What to do about the issues `reviewPaper` found, the same after `check --paper` and `preview`. */
export function paperAction(document: SigmaDocument, issues: SurfaceIssue[], revision: number) {
  const tableIds = new Set(document.pageLayout?.overlay?.overlaySnapshot?.shapes
    .filter(shape => shape.type === "tableShape").map(shape => shape.id));
  return issues.some(issue => issue.code === "overlap")
    ? `data.issues の id と otherId を確認してください。図表と本文が重なるときは、固定先の段落に edit_text で下余白 spaceAfterPx を設けてください。additionalSpacePx は足す量の目安です。local fit <file.sigma> --revision ${revision} で位置を合わせてください。編集後は新しい revision を使います。`
    : issues.some(issue => issue.code === "clip" && issue.id && tableIds.has(issue.id))
    ? "local preview で表の位置とセル内の数式を確認してください。行見出しや式が切れる場合は update_table で列幅・行の高さ・文字サイズを調整してください。"
    : issues.some(issue => issue.code === "blank")
    ? "local read <file.sigma> --full で該当 ID の本文を確認してください。空の囲みタイトルには文字を入れるか、frame.titleVisible を false にしてください。空段落で図の場所を取るときは図の targetId にその段落の ID を指定してください。"
    : undefined;
}

export const localMaterial = (document: SigmaDocument) => ({ document, readImage: async () => undefined });

type Measurement = SurfaceInspection & Pick<DocumentPreviewResult, "pageCount" | "missingGlyphs" | "fontFallbacks">;

/** What a render measured, in the form `reviewPaper` reads. `local preview` measures the pages it writes. */
export function measurement(preview: DocumentPreviewResult): Measurement {
  if (!preview.inspection) throw new AgentCliError("PDF_LAYOUT_FAILED", "紙面を測定できませんでした。");
  return { ...preview.inspection, pageCount: preview.pageCount, missingGlyphs: preview.missingGlyphs, fontFallbacks: preview.fontFallbacks };
}

async function measure(document: SigmaDocument, profile: PrintOutputProfile) {
  return measurement(await renderDocumentPreview({ inspect: true, profile, locale: "ja", load: async () => localMaterial(document) }));
}

export function formulaWarnings(document: SigmaDocument, pages?: Map<string, number>) {
  return findPlainTextFormulas(document).map(match => ({
    code: "PLAIN_TEXT_MATH", ...match, page: pages?.get(match.id) ?? null,
    message: "式が通常の文字で書かれている可能性があります。",
    nextAction: '数式なら runs の {"type":"math","tex":"…"} に直してください。記号や識別子ならそのままで構いません。',
  }));
}

export async function inspectDocument(document: SigmaDocument, profile: PrintOutputProfile) {
  return reviewPaper(document, profile, await measure(document, profile));
}

/** `check --paper` and `preview` judge the same measured pages the same way. */
export function reviewPaper(document: SigmaDocument, profile: PrintOutputProfile, measured: Measurement) {
  const { blocks, shapes, pageCount, missingGlyphs, fontFallbacks } = measured;
  const issues = [...measured.issues];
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
  // A figure entirely outside the page never produces a visible DOM box.
  // Respect the same solution/hint filtering as the print renderer.
  const printable = getPrintableDocument(document, profile);
  if (snapshot?.shapes.length) {
    for (const shape of printable.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []) {
      if (shape.hidden || shape.parentId || pages.has(shape.id) ||
          !["tableShape", "graph2dShape", "graph3dShape", "image"].includes(shape.type)) continue;
      const otherId = shape.anchor?.type === "block" ? shape.anchor.blockId : undefined;
      issues.push({ code: "clip", id: shape.id, otherId, page: otherId ? pages.get(otherId) ?? null : null,
        message: "図表が紙面に表示されません。固定先と座標を確認してください。" });
    }
  }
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

/** The editor has already resolved block, line and shape anchors. Its absolute CSS origin
 * describes the bounds, which may be inset from a shape's stored origin (graphs, strokes). */
export async function fitDocument(document: SigmaDocument): Promise<SigmaDocument> {
  const snapshot = document.pageLayout?.overlay?.overlaySnapshot;
  if (!snapshot) return document;
  const { shapes, blocks } = await measure(document, "teacher");
  const measured = new Map(shapes.map(shape => [shape.id, shape]));
  const captions = new Map(blocks.map(block => [block.id, block]));
  const labels = new Map<string, typeof shapes>();
  for (const shape of snapshot.shapes) {
    if (shape.anchor?.type !== "shape") continue;
    const box = measured.get(shape.id);
    if (!box) continue;
    const group = labels.get(shape.anchor.shapeId) ?? [];
    group.push(box);
    labels.set(shape.anchor.shapeId, group);
  }
  const updated = snapshot.shapes.map(shape => {
    if (shape.anchor?.type !== "block") return shape;
    const position = measured.get(shape.id);
    const caption = captions.get(shape.anchor.blockId);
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
    // Only an explicitly reserved caption and the tool's default offsets opt in.
    // Preserve handwritten coordinates, blank slots, and annotations over text.
    const anchor = shape.anchor;
    if (anchor.dx !== AI_OVERLAY_DEFAULT_ANCHOR_DX || anchor.dy !== AI_OVERLAY_DEFAULT_ANCHOR_DY ||
        caption.textBottom === undefined || caption.page !== position.page ||
        !["tableShape", "graph2dShape", "graph3dShape", "image"].includes(shape.type)) return placed;
    const block = findBlock(document, anchor.blockId);
    if (!block || !("spaceAfterPx" in block) || !block.spaceAfterPx) return placed;
    const group = [position, ...(labels.get(shape.id) ?? []).filter(label => label.page === position.page)];
    const top = Math.min(...group.map(box => box.top));
    const left = Math.min(...group.map(box => box.left));
    const right = Math.max(...group.map(box => box.right));
    const dx = Math.max(0, Math.min(caption.left - left, caption.left + caption.width - right));
    const dy = Math.max(0, Math.ceil(caption.textBottom + AI_OVERLAY_DEFAULT_EDGE_GAP_PX - top));
    return { ...placed, x: placed.x + dx, y: placed.y + dy,
      anchor: { ...anchor, dx: anchor.dx + dx, dy: anchor.dy + dy } };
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

import type { SigmaDocument } from "./document";
import type { InkChunk } from "./ink";
import type { PageOverlay } from "./page-layout";
import { isPageSection } from "./page-section";

/** まとまり 1 つの上限 (docs/sigma-doc-schema.md「重なりの順とグループ (層)」)。1 本だけで超える線は 1 本のまとまりにする。 */
export const INK_CHUNK_MAX_STROKES = 1_000;
export const INK_CHUNK_MAX_BYTES = 512 * 1024;

export interface NotebookIssue {
  message: string;
  path: Array<string | number>;
}

export function inkChunkBytes(chunk: InkChunk): number {
  return new TextEncoder().encode(JSON.stringify(chunk)).length;
}

function shapesOf(overlay: PageOverlay | undefined) {
  return overlay?.overlaySnapshot?.shapes ?? [];
}

/**
 * 2.1 の形の決まりを 1 回で検査する (区間の開始、手書きのまとまりと層、線の ID、置き場所)。
 * 読み込み・保存・合流の後の整えで同じ検査を通す。直せるもの (層の過不足・先頭の開始) は直す側
 * (`recoverSigmaDocument`・`settleNotebook`) が先に直してから、ここを通す。
 */
export function getNotebookIssues(
  document: Pick<SigmaDocument, "content" | "pageLayout" | "ink">,
  options: { layers?: boolean } = {},
): NotebookIssue[] {
  const issues: NotebookIssue[] = [];
  const whiteboard = document.pageLayout?.preset === "whiteboard";

  const sectionIds = new Set<string>();
  document.content.forEach((block, index) => {
    if (!isPageSection(block)) return;
    if (whiteboard) issues.push({ message: "a whiteboard has no page sections", path: ["content", index] });
    if (sectionIds.has(block.id)) issues.push({ message: `page section id ${block.id} is repeated`, path: ["content", index, "id"] });
    sectionIds.add(block.id);
  });
  if (sectionIds.size > 0 && !isPageSection(document.content[0])) {
    issues.push({ message: "a body with page sections starts with a page section", path: ["content", 0] });
  }

  const body = shapesOf(document.pageLayout?.overlay);
  for (const kind of ["header", "footer"] as const) {
    shapesOf(document.pageLayout?.[kind]?.overlay).forEach((shape, index) => {
      if (shape.type === "inkLayer") {
        issues.push({ message: "ink layers belong to the body overlay only", path: ["pageLayout", kind, "overlay", "overlaySnapshot", "shapes", index] });
      }
    });
  }
  const chunks = document.ink?.chunks ?? [];
  const chunkIds = new Set<string>();
  const strokeIds = new Set<string>();
  const shapeTypes = new Map(body.map((shape) => [shape.id, shape.type]));
  chunks.forEach((chunk, chunkIndex) => {
    const path = ["ink", "chunks", chunkIndex];
    if (chunkIds.has(chunk.id)) issues.push({ message: `ink chunk id ${chunk.id} is repeated`, path: [...path, "id"] });
    chunkIds.add(chunk.id);
    if (chunk.strokes.length > INK_CHUNK_MAX_STROKES || (chunk.strokes.length > 1 && inkChunkBytes(chunk) > INK_CHUNK_MAX_BYTES)) {
      issues.push({ message: `ink chunk ${chunk.id} is over ${INK_CHUNK_MAX_STROKES} strokes or 512 KiB`, path });
    }
    chunk.strokes.forEach((stroke, strokeIndex) => {
      const strokePath = [...path, "strokes", strokeIndex];
      if (strokeIds.has(stroke.id)) issues.push({ message: `ink stroke id ${stroke.id} is repeated`, path: [...strokePath, "id"] });
      strokeIds.add(stroke.id);
      const { pin } = stroke;
      if (whiteboard && pin.type !== "free" && pin.type !== "figure") {
        issues.push({ message: "ink on a whiteboard is free or pinned to a figure", path: [...strokePath, "pin"] });
      }
      if (pin.type === "figure") {
        const type = shapeTypes.get(pin.shapeId);
        if (type === "group" || type === "inkLayer") {
          issues.push({ message: "ink cannot be pinned to a group or an ink layer", path: [...strokePath, "pin", "shapeId"] });
        }
      }
    });
  });

  if (options.layers === false) return issues;
  const layered = new Set<string>();
  body.forEach((shape, index) => {
    if (shape.type !== "inkLayer") return;
    const path = ["pageLayout", "overlay", "overlaySnapshot", "shapes", index];
    if (!chunkIds.has(shape.props.chunkId)) issues.push({ message: `ink layer ${shape.id} has no chunk`, path });
    if (layered.has(shape.props.chunkId)) issues.push({ message: `ink chunk ${shape.props.chunkId} has two layers`, path });
    layered.add(shape.props.chunkId);
  });
  for (const id of chunkIds) {
    if (!layered.has(id)) issues.push({ message: `ink chunk ${id} has no layer`, path: ["ink", "chunks"] });
  }
  return issues;
}

/** まとまり `chunkId` の層の ID (層を足すときの決まった作り方)。 */
export function inkLayerIdFor(chunkId: string): string {
  return `ink_layer_${chunkId}`;
}

/**
 * まとまりと層を 1 対 1 にする。層の無いまとまりには一番上に層を足し、まとまりの無い層・二つ目の層は除く。
 * 何も直さなければ同じ文書を返す。
 */
export function repairInkLayers<T extends Pick<SigmaDocument, "pageLayout" | "ink">>(document: T): T {
  const chunks = document.ink?.chunks ?? [];
  const shapes = shapesOf(document.pageLayout?.overlay);
  if (chunks.length === 0 && !shapes.some((shape) => shape.type === "inkLayer")) return document;
  const chunkIds = new Set(chunks.map((chunk) => chunk.id));
  const layered = new Set<string>();
  const kept = shapes.filter((shape) => {
    if (shape.type !== "inkLayer") return true;
    if (!chunkIds.has(shape.props.chunkId) || layered.has(shape.props.chunkId)) return false;
    layered.add(shape.props.chunkId);
    return true;
  });
  const added = chunks.filter((chunk) => !layered.has(chunk.id)).map((chunk) => ({
    id: inkLayerIdFor(chunk.id), type: "inkLayer" as const, x: 0, y: 0, props: { chunkId: chunk.id },
  }));
  if (added.length === 0 && kept.length === shapes.length) return document;
  const layout = document.pageLayout!;
  const overlay = layout?.overlay;
  return {
    ...document,
    pageLayout: {
      ...layout,
      overlay: {
        ...overlay,
        overlaySnapshot: { version: 1, assets: {}, ...overlay?.overlaySnapshot, shapes: [...kept, ...added] },
      },
    },
  };
}

import type { SurfaceInspection, SurfaceIssue } from "@/components/print/paged-render/inspect-surface";
import type { SigmaDocument } from "@/features/document";

export interface PrintInspectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PrintInspectionColumn {
  index: number | null;
  width: number | null;
  availableHeight: number | null;
  remainingHeight: number | null;
}

export interface PrintInspectionBlock {
  id: string;
  page: number;
  rect: PrintInspectionRect;
  column: PrintInspectionColumn | null;
}

export interface PrintInspectionShape {
  id: string;
  page: number;
  rect: PrintInspectionRect;
  column: PrintInspectionColumn | null;
  anchor: unknown;
}

export interface PrintInspection {
  coordinateSystem: "page-relative-css-px";
  revision: number;
  pageCount: number;
  warning: string;
  blocks: PrintInspectionBlock[];
  shapes: PrintInspectionShape[];
  issues: SurfaceIssue[];
  ignoredOverlaps?: Array<{ id: string; otherId: string }>;
}

const VISUAL_CHECK_WARNING = "実測値です。重なり・見切れ・余白の最終確認は、PDF またはページ PNG を目視で確認してください。";

/** Parses the single user-approved `<id1>,<id2>` overlap pair. */
export function parseOverlapPair(value: string): [string, string] | null {
  const parts = value.split(",").map((part) => part.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1] || parts[0] === parts[1]) return null;
  return [parts[0], parts[1]];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

/**
 * Reads the fileId/revision a read-only tool reports. Missing, conflicting or non-positive values
 * are rejected so the inspection is never attached to another document or revision.
 */
export function readToolDocumentTarget(output: unknown): { fileId: string; revision: number } | null {
  const root = isRecord(output) ? output : null;
  if (!root) return null;
  const data = isRecord(root.data) ? root.data : null;
  const payload = data ?? root;
  const file = isRecord(payload.file) ? payload.file : isRecord(root.file) ? root.file : null;
  const fileIds = [file?.fileId, payload.fileId, root.fileId]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0);
  if (!fileIds.length || new Set(fileIds).size > 1) return null;
  const revisions = [payload.revision, file?.revision, root.revision]
    .map(positiveInteger)
    .filter((value): value is number => value !== null);
  if (!revisions.length || new Set(revisions).size > 1) return null;
  return { fileId: fileIds[0]!, revision: revisions[0]! };
}

function columnGeometry(item: {
  column?: number | null;
  columnWidth?: number | null;
  availableHeight?: number | null;
  remainingHeight?: number | null;
}): PrintInspectionColumn | null {
  if (item.column == null && item.columnWidth == null && item.availableHeight == null && item.remainingHeight == null) {
    return null;
  }
  return {
    index: item.column ?? null,
    width: item.columnWidth ?? null,
    availableHeight: item.availableHeight ?? null,
    remainingHeight: item.remainingHeight ?? null,
  };
}

function documentShapeAnchors(document: SigmaDocument): Map<string, unknown> {
  const anchors = new Map<string, unknown>();
  for (const shape of document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []) {
    anchors.set(shape.id, shape.anchor ?? null);
  }
  return anchors;
}

function matchesPair(issue: SurfaceIssue, pair: readonly [string, string] | undefined): boolean {
  if (!pair || issue.code !== "overlap" || !issue.id || !issue.otherId) return false;
  return (issue.id === pair[0] && issue.otherId === pair[1]) || (issue.id === pair[1] && issue.otherId === pair[0]);
}

export function buildPrintInspection(options: {
  document: SigmaDocument;
  inspection: SurfaceInspection;
  revision: number;
  pageCount: number;
  ignoreOverlap?: readonly [string, string];
}): PrintInspection {
  const { document, inspection, revision, pageCount, ignoreOverlap } = options;
  const anchors = documentShapeAnchors(document);
  const ignored = inspection.issues.filter((issue) => matchesPair(issue, ignoreOverlap));
  const issues = inspection.issues.filter((issue) => !matchesPair(issue, ignoreOverlap));
  const blocks: PrintInspectionBlock[] = inspection.blocks.map((block) => {
    const y = block.top ?? 0;
    return {
      id: block.id,
      page: block.page,
      rect: {
        x: block.left,
        y,
        width: block.width,
        height: block.height ?? (block.bottom !== undefined ? block.bottom - y : 0),
      },
      column: columnGeometry(block),
    };
  });
  const shapes: PrintInspectionShape[] = inspection.shapes.map((shape) => ({
    id: shape.id,
    page: shape.page,
    rect: {
      x: shape.left,
      y: shape.top,
      width: shape.width ?? shape.right - shape.left,
      height: shape.height ?? (shape.bottom !== undefined ? shape.bottom - shape.top : 0),
    },
    column: columnGeometry(shape),
    anchor: anchors.get(shape.id) ?? null,
  }));
  return {
    coordinateSystem: "page-relative-css-px",
    revision,
    pageCount,
    warning: VISUAL_CHECK_WARNING,
    blocks,
    shapes,
    issues,
    ...(ignored.length ? { ignoredOverlaps: [{ id: ignoreOverlap![0], otherId: ignoreOverlap![1] }] } : {}),
  };
}

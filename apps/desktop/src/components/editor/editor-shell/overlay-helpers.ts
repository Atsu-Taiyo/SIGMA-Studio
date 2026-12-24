import { ensureShapeAnchorDx } from "@/components/editor/overlay-canvas/anchor";
import { keepPreservedShapes } from "@/components/editor/overlay-canvas/reanchor-model";
import {
  estimateTopLevelBlockRects,
  normalizeOverlaySnapshot,
  type OverlayTextBlock,
  type InlineNode,
  type ListItemContinuationNode,
  type SigmaCommentAnchor,
  type SigmaDocument,
} from "@/features/document";
import type { OverlayShape, OverlayDash, OverlayTextSize } from "@/components/editor/overlay-canvas/types";
import type { OverlaySelectionSummary, OverlaySolidEdgeSelection } from "@/components/editor/page-overlay-types";
import {
  getSharedSolidDash,
  getSharedSolidSize,
  getSolidEdgeDash,
  getSolidEdgeSize,
  isSolidShape,
  resolveShapePosition,
  type MeasuredBlock,
} from "@/features/drawing";
import { createCurrentLocaleTranslator, type Translate } from "@/lib/i18n";

const DEFAULT_EDITOR_TRANSLATE = createCurrentLocaleTranslator("editor");

/**
 * ブロック固定に dx を足す (ページ設定の変更の前に、横位置を固定から導けるようにする)。`preservedShapeIds`
 * (「適用後だけ」で隠した図形) は保存時の付け替えと同じく書き換えない: 変更口が人の編集として変更ごと断る。
 */
export function ensureOverlayAnchorOffsets(
  document: SigmaDocument,
  preservedShapeIds?: ReadonlySet<string>,
): SigmaDocument {
  const layout = document.pageLayout;
  const snapshot = layout?.overlay?.overlaySnapshot;
  if (!layout || !snapshot) {
    return document;
  }

  const normalizedSnapshot = normalizeOverlaySnapshot(snapshot);
  const blockRects = estimateTopLevelBlockRects(document.content, layout);
  const ensured = ensureShapeAnchorDx(normalizedSnapshot.shapes, blockRects);
  const shapes = ensured.changed
    ? keepPreservedShapes(normalizedSnapshot.shapes, ensured.shapes, preservedShapeIds)
    : normalizedSnapshot.shapes;

  if (shapes === normalizedSnapshot.shapes) {
    return document;
  }

  return {
    ...document,
    pageLayout: {
      ...layout,
      overlay: {
        ...layout.overlay,
        overlaySnapshot: {
          ...normalizedSnapshot,
          shapes,
        },
        updatedAt: new Date().toISOString(),
      },
    },
  };
}

/**
 * Convert paper overlay positions to absolute canvas coordinates before body blocks are removed.
 * DOM measurements are visual truth; headless estimates fill only blocks that were not measurable.
 */
export function convertOverlayToWhiteboard(
  document: SigmaDocument,
  measuredBlockRects?: ReadonlyMap<string, MeasuredBlock>,
): SigmaDocument {
  const layout = document.pageLayout;
  const snapshot = layout?.overlay?.overlaySnapshot;
  if (!layout || !snapshot) {
    return {
      ...document,
      content: [],
      comments: retainWhiteboardComments(document.comments, new Set()),
    };
  }

  const blockRects = new Map<string, MeasuredBlock>(
    estimateTopLevelBlockRects(document.content, layout),
  );
  for (const [blockId, rect] of measuredBlockRects ?? []) {
    blockRects.set(blockId, rect);
  }
  const normalizedSnapshot = normalizeOverlaySnapshot(snapshot);
  const shapeIds = new Set(normalizedSnapshot.shapes.map((shape) => shape.id));
  const shapes = normalizedSnapshot.shapes.map((shape) => {
    if (shape.anchor?.type === "shape") {
      return shape;
    }
    const positioned = resolveShapePosition(shape, blockRects);
    const absoluteShape = { ...positioned };
    delete absoluteShape.anchor;
    return absoluteShape;
  });

  return {
    ...document,
    content: [],
    comments: retainWhiteboardComments(document.comments, shapeIds),
    pageLayout: {
      ...layout,
      overlay: {
        ...layout.overlay,
        overlaySnapshot: { ...normalizedSnapshot, shapes },
        updatedAt: new Date().toISOString(),
      },
    },
  };
}

function retainWhiteboardComments(
  comments: SigmaDocument["comments"],
  shapeIds: ReadonlySet<string>,
): SigmaDocument["comments"] {
  if (!comments) {
    return comments;
  }

  return comments.filter((thread) => {
    if (thread.anchor.type === "canvasRegion" || thread.anchor.type === "document") return true;
    if (thread.anchor.type === "overlayShape") {
      return thread.anchor.shapeIds.some((shapeId) => shapeIds.has(shapeId));
    }
    if (thread.anchor.type === "overlayMath") {
      return typeof thread.anchor.shapeId === "string" && shapeIds.has(thread.anchor.shapeId);
    }
    return false;
  });
}

export function createOverlaySelectionCommentAnchor(
  selection: Pick<OverlaySelectionSummary, "region" | "selectedShapeIds" | "selectedShapes">,
  t: Translate<"editor"> = DEFAULT_EDITOR_TRANSLATE,
): SigmaCommentAnchor | null {
  if (selection.region) {
    return { type: "canvasRegion", bounds: { ...selection.region }, quote: t("comment.anchor.canvasRegion") };
  }
  if (selection.selectedShapeIds.length === 0) {
    return null;
  }

  const mathCandidate = findFirstOverlayMathCommentCandidate(selection.selectedShapes);
  if (mathCandidate) {
    return {
      type: "overlayMath",
      shapeId: mathCandidate.shapeId,
      mathInlineId: mathCandidate.mathInlineId,
      tex: mathCandidate.tex,
      quote: `$${mathCandidate.tex}$`,
    };
  }

  return {
    type: "overlayShape",
    shapeIds: selection.selectedShapeIds,
    quote: selection.selectedShapeIds.length > 1
      ? t("runtimeStatus.selectedShapes", { count: selection.selectedShapeIds.length })
      : t("runtimeStatus.selectedShape"),
  };
}

function findFirstOverlayMathCommentCandidate(
  shapes: readonly OverlayShape[],
): { shapeId: string; mathInlineId?: string; tex: string } | null {
  for (const shape of shapes) {
    const math = extractOverlayShapeMath(shape);
    if (math) {
      return {
        shapeId: shape.id,
        mathInlineId: math.mathInlineId,
        tex: math.tex,
      };
    }
  }
  return null;
}

function extractOverlayShapeMath(shape: OverlayShape): { mathInlineId?: string; tex: string } | null {
  // A callout holds the same blocks a text shape does, so a comment left on one anchors to the
  // formula inside it the same way.
  if (shape.type === "text" || shape.type === "callout") {
    return findFirstOverlayMathInline(shape.props.blocks);
  }

  if (shape.type === "tableShape") {
    for (const cell of shape.props.table.cells) {
      for (const content of cell.content) {
        const math = content.type === "paragraph"
          ? findFirstInlineMath(content.children)
          : findFirstInlineMath(content.label ?? []);
        if (math) {
          return math;
        }
      }
    }
    return null;
  }

  if (shape.type === "graph2dShape") {
    const curve = shape.props.spec.curves.find((item) => item.label?.trim() || item.expr.trim());
    const tex = curve?.label?.trim() || curve?.expr.trim();
    return tex ? { tex } : null;
  }

  return null;
}

/**
 * The first formula in a shape's blocks, in reading order.
 *
 * A list item holds prose in three places — its own line, the blocks continuing it, and the
 * sub-lists under it — and stopping at the first means a comment on a shape whose only formula
 * sits in a nested item anchors to the whole shape instead of to that formula. A quote is the same
 * problem one level down; a divider holds nothing.
 */
function findFirstOverlayMathInline(
  blocks: readonly (OverlayTextBlock | ListItemContinuationNode)[],
): { mathInlineId?: string; tex: string } | null {
  for (const block of blocks) {
    if (block.type === "divider") {
      continue;
    }
    if (block.type === "list") {
      for (const item of block.items ?? []) {
        const math = findFirstInlineMath(item.children ?? [])
          ?? findFirstOverlayMathInline(item.continuations ?? [])
          ?? findFirstOverlayMathInline(item.nested ?? []);
        if (math) {
          return math;
        }
      }
      continue;
    }
    if (block.type === "quote") {
      const math = findFirstOverlayMathInline(block.blocks ?? []);
      if (math) {
        return math;
      }
      continue;
    }
    const math = findFirstInlineMath(block.children ?? []);
    if (math) {
      return math;
    }
  }

  return null;
}

function findFirstInlineMath(children: readonly InlineNode[]): { mathInlineId?: string; tex: string } | null {
  const math = children.find((node) => node.type === "mathInline" && node.tex.trim());
  if (!math || math.type !== "mathInline") {
    return null;
  }
  return {
    mathInlineId: math.id,
    tex: math.tex.trim(),
  };
}

/**
 * 選択の線種。辺を選んでいる立体は、その辺の線種を返す (線種の変更がその辺だけに効くため、
 * ツールバーにも辺の値を出す)。辺ごとに違う立体を丸ごと選んでいれば「ばらばら」。
 */
export function getSharedOverlayLineDash(
  shapes: readonly OverlayShape[],
  solidEdge?: OverlaySolidEdgeSelection,
): OverlayDash | null {
  let result: OverlayDash | null = null;

  for (const shape of shapes) {
    const dash = getOverlayLineStyleDash(shape, solidEdge);
    if (dash === "mixed") {
      return null;
    }
    if (!dash) {
      continue;
    }
    if (!result) {
      result = dash;
      continue;
    }
    if (result !== dash) {
      return null;
    }
  }

  return result;
}

function getOverlayLineStyleDash(
  shape: OverlayShape,
  solidEdge?: OverlaySolidEdgeSelection,
): OverlayDash | "mixed" | null {
  if (shape.type === "text") return shape.props.dash ?? "solid";
  if (isSolidShape(shape)) {
    if (solidEdge?.shapeId === shape.id) {
      return getSolidEdgeDash(shape, solidEdge.index);
    }
    return getSharedSolidDash(shape) ?? "mixed";
  }

  if (shape.type === "geo" || shape.type === "arrow" || shape.type === "line" || shape.type === "arc" || shape.type === "callout") {
    return shape.props.dash;
  }

  return null;
}

/** 選択の線の太さ。辺を選んでいる立体は、その辺の太さを返す ({@link getSharedOverlayLineDash} と同じ)。 */
export function getSharedOverlayLineSize(
  shapes: readonly OverlayShape[],
  solidEdge?: OverlaySolidEdgeSelection,
): OverlayTextSize | null {
  let result: OverlayTextSize | null = null;

  for (const shape of shapes) {
    const size = getOverlayLineStyleSize(shape, solidEdge);
    if (size === "mixed") {
      return null;
    }
    if (!size) {
      continue;
    }
    if (!result) {
      result = size;
      continue;
    }
    if (result !== size) {
      return null;
    }
  }

  return result;
}

function getOverlayLineStyleSize(
  shape: OverlayShape,
  solidEdge?: OverlaySolidEdgeSelection,
): OverlayTextSize | "mixed" | null {
  if (shape.type === "text") return shape.props.strokeWidth ?? "s";
  if (isSolidShape(shape)) {
    if (solidEdge?.shapeId === shape.id) {
      return getSolidEdgeSize(shape, solidEdge.index);
    }
    return getSharedSolidSize(shape) ?? "mixed";
  }

  if (shape.type === "geo" || shape.type === "arrow" || shape.type === "line" || shape.type === "arc") {
    return shape.props.size;
  }
  if (shape.type === "callout") {
    return shape.props.strokeWidth;
  }

  return null;
}

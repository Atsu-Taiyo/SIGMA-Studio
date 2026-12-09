import {
  normalizeOverlaySnapshot,
  PROBLEM_AREA_ORDER,
  type BoxBlockChildBlock,
  type InlineNode,
  type OverlayAsset,
  type OverlayBounds,
  type OverlayShape,
  type ProblemAreaBlock,
  type SigmaBlock,
  type SigmaDocument,
} from "@/features/document";
import {
  getBoundsUnion,
  getGraphRenderLayout,
  getRotatedShapeVisualBounds,
  moveShape,
  resolveShapeAnchorPositions,
  resolveShapePosition,
  type MeasuredBlock,
} from "@/features/drawing";
import {
  getRenderableShapes,
  getShapesInVisualStackOrder,
  hasVisibleInlineText,
} from "@/features/rendering/core";

/**
 * 流す形 (`SigmaDocFlowSurface`) に置く図の割り付け。
 *
 * 紙面の図は本文の上に重ねるオーバーレイで、段落に固定された図 (`anchor.type = "block"`) は
 * 段落の実測位置から座標を解く。流す形にはページも実測も無いので、固定先の段落ごとに図を
 * まとめ、その段落の左上を原点にして同じ解決関数 (`resolveShapePosition` /
 * `resolveShapeAnchorPositions`) で並べ直し、外接矩形で切り出して段落の前後に置く。
 * 図の中で図形に固定したラベルや、グループの子は、根の図形と一緒に動く。
 *
 * 切り出した図形は、図の左上が (0, 0) になるようにずらして返す。SVG の viewBox を 0 以外から
 * 始めて切り出すと、WebKit (Safari) は `<foreignObject>` の中の層 (グラフ・文字・数式) にその
 * ずらしを当てず、図がずれて描かれる (WebKit Bug 23113)。
 *
 * ページに固定した図形と、固定先が本文に無い図形は流れのどこに置くか決まらないので出さない
 * (`omittedShapeIds` で呼び出し側に知らせる)。ヘッダー・フッターの図形は紙面の飾りなので数えない。
 */

export type FlowFigurePlacement = "before" | "after" | "replace";

export interface FlowFigure {
  /** 図をまとめる鍵。固定先の段落 ID と同じ。 */
  id: string;
  /** 図形が固定されている本文ブロック。 */
  anchorBlockId: string;
  /** 図を前後に置く本文ブロック (リスト項目に固定した図は、そのリスト)。 */
  hostBlockId: string;
  placement: FlowFigurePlacement;
  /** 図の左上 (`bounds` の x, y) を原点にした座標の図形。背面の図形が先。 */
  shapes: OverlayShape[];
  assets: Record<string, OverlayAsset>;
  /** 切り出す範囲。x, y は固定先の段落の左上を原点にした座標、w, h は図の大きさ (紙面での px)。 */
  bounds: OverlayBounds;
}

export interface FlowFigurePlan {
  byHostBlockId: ReadonlyMap<string, readonly FlowFigure[]>;
  figures: readonly FlowFigure[];
  /** 流す形に置けなかった本文の図形 (ページに固定・固定先が無い)。 */
  omittedShapeIds: readonly string[];
}

/** foreignObject の文字のはみ出しと線幅のぶん。切り出しの外へ描かれても見えるように CSS でも逃がす。 */
const FIGURE_PADDING_PX = 8;

interface HostEntry {
  hostBlockId: string;
  /** 中身の無い段落 (図の置き場)。固定先そのものが host のときだけ置き換えられる。 */
  isEmptySlot: boolean;
  order: number;
}

export function planFlowFigures(document: SigmaDocument): FlowFigurePlan {
  const snapshot = document.pageLayout?.overlay?.overlaySnapshot;
  if (!snapshot || snapshot.shapes.length === 0) {
    return { byHostBlockId: new Map(), figures: [], omittedShapeIds: [] };
  }

  const normalized = normalizeOverlaySnapshot(snapshot);
  const shapes = normalized.shapes;
  const shapeById = new Map(shapes.map((shape) => [shape.id, shape]));
  const hosts = collectFlowHosts(document.content);
  const renderableIds = new Set(getRenderableShapes(shapes).map((shape) => shape.id));

  const clusters = new Map<string, OverlayShape[]>();
  const omittedShapeIds: string[] = [];
  for (const shape of shapes) {
    const root = findRootShape(shape, shapeById);
    const anchor = root.anchor;
    if (anchor?.type === "block" && hosts.has(anchor.blockId)) {
      const members = clusters.get(anchor.blockId) ?? [];
      members.push(shape);
      clusters.set(anchor.blockId, members);
    } else if (renderableIds.has(shape.id)) {
      omittedShapeIds.push(shape.id);
    }
  }

  const figures: FlowFigure[] = [];
  for (const [anchorBlockId, members] of clusters) {
    const host = hosts.get(anchorBlockId)!;
    const figure = buildFlowFigure(anchorBlockId, host, members, shapeById, normalized.assets, renderableIds);
    if (figure) {
      figures.push(figure);
    }
  }

  figures.sort((left, right) => (
    hosts.get(left.anchorBlockId)!.order - hosts.get(right.anchorBlockId)!.order
  ));
  const byHostBlockId = new Map<string, FlowFigure[]>();
  for (const figure of figures) {
    const list = byHostBlockId.get(figure.hostBlockId) ?? [];
    list.push(figure);
    byHostBlockId.set(figure.hostBlockId, list);
  }

  return { byHostBlockId, figures, omittedShapeIds };
}

function buildFlowFigure(
  anchorBlockId: string,
  host: HostEntry,
  members: OverlayShape[],
  shapeById: ReadonlyMap<string, OverlayShape>,
  assets: Record<string, OverlayAsset>,
  renderableIds: ReadonlySet<string>,
): FlowFigure | null {
  // 段落の左上 = (0, 0)。行への固定は行の実測が無いので段落の上端に倒れる (紙面と同じ解決関数の既定)。
  const blockRects = new Map<string, MeasuredBlock>([[anchorBlockId, { id: anchorBlockId, top: 0, left: 0 }]]);
  const blockResolved = members.map((shape) => (
    shape.anchor?.type === "block" && shape.anchor.blockId === anchorBlockId
      ? resolveShapePosition(shape, blockRects)
      : shape
  ));
  const blockResolvedById = new Map(blockResolved.map((shape) => [shape.id, shape]));

  // 固定を持たない図形 (グループの子) は保存済みの絶対座標を持つので、根が動いたぶんだけずらす。
  const shifted = blockResolved.map((shape) => {
    if (shape.anchor) {
      return shape;
    }
    const root = findRootShape(shape, shapeById);
    const resolvedRoot = blockResolvedById.get(root.id);
    if (!resolvedRoot || resolvedRoot === root) {
      return shape;
    }
    return { ...shape, x: shape.x + resolvedRoot.x - root.x, y: shape.y + resolvedRoot.y - root.y };
  });
  const positioned = resolveShapeAnchorPositions(shifted);

  const drawn = positioned.filter((shape) => renderableIds.has(shape.id));
  const bounds = getBoundsUnion(drawn.map(getFlowShapeBounds));
  if (!bounds || !(bounds.w > 0) || !(bounds.h > 0)) {
    return null;
  }

  const usedAssetIds = new Set<string>();
  for (const shape of positioned) {
    if (shape.type === "image") {
      usedAssetIds.add(shape.props.assetId);
    } else if (shape.type === "graph3dShape" && shape.props.previewAssetId) {
      usedAssetIds.add(shape.props.previewAssetId);
    }
  }
  const usedAssets = Object.fromEntries(
    Object.entries(assets).filter(([assetId]) => usedAssetIds.has(assetId)),
  );

  const rootReservesSpace = members.some((shape) => (
    shape.anchor?.type === "block" && shape.anchor.blockId === anchorBlockId && shape.anchor.reserveSpace === true
  ));
  const placement: FlowFigurePlacement = host.isEmptySlot
    ? "replace"
    : rootReservesSpace || bounds.y + bounds.h <= 0
      ? "before"
      : "after";

  const figureBounds: OverlayBounds = {
    x: bounds.x - FIGURE_PADDING_PX,
    y: bounds.y - FIGURE_PADDING_PX,
    w: bounds.w + FIGURE_PADDING_PX * 2,
    h: bounds.h + FIGURE_PADDING_PX * 2,
  };
  return {
    id: anchorBlockId,
    anchorBlockId,
    hostBlockId: host.hostBlockId,
    placement,
    shapes: getShapesInVisualStackOrder(positioned).map((shape) => moveShape(shape, -figureBounds.x, -figureBounds.y)),
    assets: usedAssets,
    bounds: figureBounds,
  };
}

/** グラフの目盛りや軸の名前は描画域の外の余白に描かれるので、その余白ごと含める。 */
function getFlowShapeBounds(shape: OverlayShape): OverlayBounds {
  const visual = getRotatedShapeVisualBounds(shape);
  if (shape.type !== "graph2dShape") {
    return visual;
  }
  return getBoundsUnion([visual, getGraphRenderLayout(shape).renderBounds]) ?? visual;
}

function findRootShape(shape: OverlayShape, shapeById: ReadonlyMap<string, OverlayShape>): OverlayShape {
  const seen = new Set<string>();
  let current = shape;
  while (!seen.has(current.id)) {
    seen.add(current.id);
    const parent = (current.parentId ? shapeById.get(current.parentId) : undefined)
      ?? (current.anchor?.type === "shape" ? shapeById.get(current.anchor.shapeId) : undefined);
    if (!parent) {
      break;
    }
    current = parent;
  }
  return current;
}

/**
 * 図を置ける本文ブロックの索引。静的描画で `DecoratedStaticBlock` を通るブロック
 * (本文・問題の各領域・箱・段組の中の段落、見出し、リスト、引用、コード、区切り線、箱、段組、節)
 * は自分が host になる。リスト項目 (続きの段落・入れ子を含む) や引用の中身はその入れ物が host になる。
 * 問題そのものに固定した図は、問題の最初のブロックに固定したものとして置く。
 */
function collectFlowHosts(content: readonly SigmaBlock[]): Map<string, HostEntry> {
  const hosts = new Map<string, HostEntry>();
  let order = 0;
  const add = (blockId: string, hostBlockId: string, isEmptySlot: boolean) => {
    if (!hosts.has(blockId)) {
      hosts.set(blockId, { hostBlockId, isEmptySlot: isEmptySlot && blockId === hostBlockId, order: order++ });
    }
  };

  const visitHostBlock = (block: SigmaBlock | ProblemAreaBlock | BoxBlockChildBlock) => {
    if (block.type === "problem") {
      visitProblem(block);
      return;
    }
    add(block.id, block.id, block.type === "paragraph" && isEmptySlotParagraph(block.children));
    if (block.type === "boxBlock") {
      block.blocks.forEach(visitHostBlock);
    } else if (block.type === "layoutSection") {
      block.children.forEach(visitHostBlock);
    } else if (block.type === "list") {
      for (const item of block.items) {
        add(item.id, block.id, false);
        item.continuations?.forEach((continuation) => add(continuation.id, block.id, false));
        item.nested?.forEach((nested) => visitInner(nested, block.id));
      }
    } else if (block.type === "quote") {
      block.blocks.forEach((child) => visitInner(child, block.id));
    }
  };

  const visitInner = (block: { id: string; type: string }, hostBlockId: string) => {
    add(block.id, hostBlockId, false);
    const record = block as {
      items?: Array<{ id: string; continuations?: Array<{ id: string }>; nested?: Array<{ id: string; type: string }> }>;
      blocks?: Array<{ id: string; type: string }>;
    };
    for (const item of record.items ?? []) {
      add(item.id, hostBlockId, false);
      item.continuations?.forEach((continuation) => add(continuation.id, hostBlockId, false));
      item.nested?.forEach((nested) => visitInner(nested, hostBlockId));
    }
    record.blocks?.forEach((child) => visitInner(child, hostBlockId));
  };

  const visitProblem = (problem: Extract<SigmaBlock, { type: "problem" }>) => {
    const areaBlocks = PROBLEM_AREA_ORDER.flatMap((area) => problem[area]);
    const first = areaBlocks[0];
    const problemOrder = order++;
    areaBlocks.forEach(visitHostBlock);
    if (first && !hosts.has(problem.id)) {
      const firstHost = hosts.get(first.id);
      if (firstHost) {
        hosts.set(problem.id, { hostBlockId: firstHost.hostBlockId, isEmptySlot: false, order: problemOrder });
      }
    }
  };

  content.forEach(visitHostBlock);
  return hosts;
}

/** 文字も数式も無い段落 (空白だけ)。図の高さぶん大きな空白で場所を取っておく書き方に使われる。 */
function isEmptySlotParagraph(children: readonly InlineNode[]): boolean {
  return children.every((child) => child.type === "text" && !hasVisibleInlineText(child.text.trim()));
}

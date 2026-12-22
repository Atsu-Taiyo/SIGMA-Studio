import { isFullSpanUnit } from "@/components/editor/page-canvas/render-units";
import type { RenderUnit } from "@/components/editor/page-canvas/types";
import { PAGE_GAP_PX, type PageMetrics } from "@/features/document";
import {
  buildFlowModel,
  placeFlow,
  planFlowRender,
  type FlowDisplacement,
  type ProbeTree,
} from "@/features/rendering/core";

/**
 * 計測した自然な流れを、アプリの編集画面・PDF と同じ計算 (`buildFlowModel` → `placeFlow` → `planFlowRender`) で
 * ページに割り、ページごとに描く片へ写す。どの行がどのページに載るかは、ここでは一切決めない。
 *
 * 編集画面は本文を 1 本の流れに置いたまま要素をずらして描く。静的な紙面はページごとに独立した DOM を持つので、
 * 同じ指示を「このページの、この位置に、このブロックのこの帯を描く」という片にする。座標はページの左上から。
 */
interface PlacedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 最上位のブロック 1 つの、1 つの段に見えている帯。 */
export interface PrintBlockPiece extends PlacedRect {
  kind: "block";
  unitId: string;
  blockId: string;
  /** 0 が最初の帯。続きの帯は、同じブロックを `sourceOffsetY` だけ上へずらして描く。 */
  fragmentIndex: number;
  sourceOffsetY: number;
  /** 段・ページをまたいで分かれているか。分かれていなければ切らない。 */
  split: boolean;
  /** ブロックの下端を含む帯か。続きが無いので、下の線が端数で細らないよう少し下まで見せてよい。 */
  endsBlock: boolean;
  /** 次の段との間の中ほど (片の左端から)。段より長い数式をここで切る。最後の段と全幅の片には無い。 */
  columnLimit: number | null;
}

/** ユニットの入れ物 (問題の枠と番号、段組みの固定先)。中のブロックは別の片が描く。 */
export interface PrintShellPiece extends PlacedRect {
  kind: "shell";
  unitId: string;
  /** 枠が段・ページをまたぐ。枠は `frame` の片が描く。 */
  frameSplit: boolean;
}

/** またいだ枠の、1 つの段に見えている部分。切れ目の辺は開く。 */
export interface PrintFramePiece extends PlacedRect {
  kind: "frame";
  unitId: string;
  openTop: boolean;
  openBottom: boolean;
}

/** 段組みの段の間の線。 */
export interface PrintColumnRulePiece extends PlacedRect {
  kind: "columnRule";
  unitId: string;
}

export type PrintPagePiece = PrintBlockPiece | PrintShellPiece | PrintFramePiece | PrintColumnRulePiece;

const NO_DISPLACEMENT: FlowDisplacement = { dx: 0, dy: 0 };
/** 帯とブロックの高さは別々に丸まる。編集画面・PDF の `endsBlock` (`text-flow-view.tsx`) と同じ幅で見分ける。 */
const BLOCK_END_TOLERANCE_PX = 0.5;

export function planPrintPages(
  tree: ProbeTree,
  units: readonly RenderUnit[],
  metrics: PageMetrics,
): PrintPagePiece[][] {
  const { flow, margins, content, page } = metrics;
  const isColumnPage = flow.columnCount > 1;
  const built = buildFlowModel(tree, { sectionStarts: metrics.sectionStarts, breakTarget: isColumnPage ? "column" : "page" });
  const placement = placeFlow(built.model, {
    pageHeight: page.heightPx,
    pageGap: PAGE_GAP_PX,
    contentTop: margins.topPx,
    contentHeight: content.heightPx,
    contentLeft: margins.leftPx,
    contentWidth: content.widthPx,
    columnCount: flow.columnCount,
    columnWidth: isColumnPage ? flow.columnWidthPx : content.widthPx,
    columnGap: isColumnPage ? flow.columnGapPx : 0,
  });
  const plan = planFlowRender(built, placement, { hideManualBreakMarkers: true });
  const unitById = new Map(units.map((unit) => [unit.id, unit]));
  const pages: PrintPagePiece[][] = Array.from({ length: plan.pageCount }, () => []);

  const stride = page.heightPx + PAGE_GAP_PX;
  const put = (piece: PrintPagePiece) => {
    // 最初の行より上に出る余白や枠は、紙と紙の間にかかることがある。間はその下の紙のもの。
    const index = Math.min(pages.length - 1, Math.max(0, Math.floor((piece.y + PAGE_GAP_PX) / stride)));
    pages[index].push({ ...piece, y: piece.y - index * stride });
  };
  const columnLimitAt = (x: number, unit: RenderUnit): number | null => {
    if (!isColumnPage || isFullSpanUnit(unit)) return null;
    const columnStride = flow.columnWidthPx + flow.columnGapPx;
    const column = Math.max(0, Math.floor((x - margins.leftPx + flow.columnGapPx / 2) / columnStride));
    if (column >= flow.columnCount - 1) return null;
    return margins.leftPx + (column + 1) * columnStride - flow.columnGapPx / 2 - x;
  };

  for (const builtUnit of built.units) {
    const unit = unitById.get(builtUnit.id);
    if (!unit) continue;
    const unitId = builtUnit.id;
    const own = plan.unitDisplacements[unitId] ?? NO_DISPLACEMENT;
    const unitX = builtUnit.left + own.dx;
    const unitY = builtUnit.top + own.dy;
    const frames = plan.framePieces[unitId] ?? [];

    if (unit.type !== "textFlow") {
      put({
        kind: "shell",
        unitId,
        x: unitX,
        y: unitY,
        width: builtUnit.width,
        height: builtUnit.bottom - builtUnit.top,
        frameSplit: frames.length > 1,
      });
    }
    for (const { x, y, width, height, openTop, openBottom } of frames) {
      put({
        kind: "frame",
        unitId,
        // 計画の枠片は、ユニットの枠線の内側からの相対値。
        x: unitX + (builtUnit.frame?.borderLeft ?? 0) + x,
        y: unitY + (builtUnit.frame?.borderTop ?? 0) + y,
        width,
        height,
        openTop,
        openBottom,
      });
    }
    const columnsTop = builtUnit.columnOrigin?.top ?? builtUnit.top;
    for (const { x, y, height } of plan.columnRulePieces[unitId] ?? []) {
      put({ kind: "columnRule", unitId, x: unitX + x, y: columnsTop + own.dy + y, width: builtUnit.width, height });
    }

    for (const node of builtUnit.nodes) {
      const relative = plan.nodeDisplacements[node.id] ?? NO_DISPLACEMENT;
      const x = node.left + own.dx + relative.dx;
      const source = plan.fragmentSources[node.id];
      const blockHeight = node.bottom - node.top;
      const endsBlock = (offsetY: number, height: number) => offsetY + height >= blockHeight - BLOCK_END_TOLERANCE_PX;
      const visibleHeight = source?.visibleHeight ?? blockHeight;
      put({
        kind: "block",
        unitId,
        blockId: node.id,
        fragmentIndex: 0,
        x,
        y: node.top + own.dy + relative.dy,
        width: node.width,
        height: visibleHeight,
        sourceOffsetY: 0,
        split: source !== undefined,
        endsBlock: endsBlock(0, visibleHeight),
        columnLimit: columnLimitAt(x, unit),
      });
      for (const replica of plan.fragmentReplicas[node.id] ?? []) {
        put({
          kind: "block",
          unitId,
          blockId: node.id,
          fragmentIndex: replica.fragmentIndex,
          x: replica.x,
          y: replica.y,
          width: node.width,
          height: replica.height,
          sourceOffsetY: replica.sourceOffsetY,
          split: true,
          endsBlock: endsBlock(replica.sourceOffsetY, replica.height),
          columnLimit: columnLimitAt(replica.x, unit),
        });
      }
    }
  }
  return pages;
}

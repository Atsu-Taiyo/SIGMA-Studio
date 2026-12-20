import { readFlowUnitPieces } from "./layout-snapshot";
import { visibleBlockClientRect } from "./visible-block-rect";

/**
 * 見えている帯ごとの幾何。ページ・段をまたぐブロックは同じ id の帯がいくつもあり、帯の端が
 * ブロックの本当の端とは限らない。操作部品 (挿入線・つまみ・ドロップ先・選択の枠) は、要素の矩形の端を
 * ブロックの端と見なさず、必ずここで「本当の端か、切れ目か」を確かめてから使う。
 *
 * 帯の位置は配置の結果 (`layout-snapshot.ts`) が正本。
 */
export interface VisibleEdges {
  /** この帯の上端がブロックの本当の上端か (false なら前のページ・段からの続き)。 */
  hasVisibleStart: boolean;
  /** この帯の下端がブロックの本当の下端か (false なら次のページ・段へ続く)。 */
  hasVisibleEnd: boolean;
}

export interface VisiblePiece extends VisibleEdges {
  rect: DOMRect;
}

/** 配置の丸めで 1px 未満ずれた端は、切れ目ではない。 */
const EDGE_TOLERANCE_PX = 0.5;

/** 切り取られた枠 (正本か続きの複製) の中で、要素の本当の端が見えているか。 */
export function visibleEdgesOf(elements: readonly HTMLElement[], visible: { top: number; bottom: number }): VisibleEdges {
  const rects = elements.map((element) => element.getBoundingClientRect());
  return {
    hasVisibleStart: Math.min(...rects.map((rect) => rect.top)) >= visible.top - EDGE_TOLERANCE_PX,
    hasVisibleEnd: Math.max(...rects.map((rect) => rect.bottom)) <= visible.bottom + EDGE_TOLERANCE_PX,
  };
}

/**
 * フロー直下の要素 (問題の各領域・段組み) が描くブロックの、領域ごとの帯。同じ領域に続く要素は
 * 1 つの帯にまとめる。配置がまだ公開されていなければ、要素の矩形の合併を 1 つの帯として返す。
 */
export function flowUnitPieces(elements: readonly HTMLElement[]): VisiblePiece[] {
  const merged: Array<{ region: number | null; rect: DOMRect }> = [];
  for (const element of elements) {
    const published = readFlowUnitPieces(element);
    const own = element.getBoundingClientRect();
    // 分かれていない要素は、描かれた矩形そのものが見えている範囲 (余白・枠を含む)。
    const pieces = published && published.length > 1
      ? published
      : [{ region: published?.[0].region ?? null, rect: own }];
    for (const piece of pieces) {
      const last = merged.at(-1);
      if (last && (last.region === null || piece.region === null || last.region === piece.region)) {
        last.rect = unionRect(last.rect, piece.rect);
      } else {
        merged.push({ ...piece });
      }
    }
  }
  return merged.map(({ rect }, index) => ({
    rect,
    hasVisibleStart: index === 0,
    hasVisibleEnd: index === merged.length - 1,
  }));
}

/**
 * 点を含む帯、無ければ一番近い帯。段・見開きでは同じ高さに別の帯が並ぶので、横を先に比べる。
 */
export function nearestPiece<T>(
  pieces: readonly T[],
  point: { x: number; y: number } | undefined,
  rectOf: (piece: T) => { top: number; bottom: number; left: number; right: number },
): T | undefined {
  if (!point || pieces.length <= 1) return pieces[0];
  const measured = pieces.map((piece) => {
    const rect = rectOf(piece);
    return {
      piece,
      dx: Math.max(rect.left - point.x, point.x - rect.right, 0),
      dy: Math.max(rect.top - point.y, point.y - rect.bottom, 0),
    };
  });
  return measured.sort((a, b) => a.dx - b.dx || a.dy - b.dy)[0].piece;
}

/**
 * 分かれたフロー直下の要素の、何も描かれていない所に当たったか。要素は自然配置の高さのまま
 * ページの間や後ろのブロックの上まで伸びているので、当たっただけではそこに居るとは言えない。
 */
export function hitsUnpaintedUnitSpace(target: Element, clientX: number, clientY: number): boolean {
  const unit = target.closest<HTMLElement>("[data-flow-unit-id]");
  if (!unit) return false;
  const block = target.closest<HTMLElement>("[data-sigma-doc-id]");
  if (block && block !== unit && unit.contains(block)) return false;
  const pieces = readFlowUnitPieces(unit);
  return !!pieces && pieces.length > 1 && !pieces.some(({ rect }) => (
    clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom
  ));
}

/** 同じ id の要素 (正本と続きの複製) のうち、実際に見えている最初のもの。 */
export function firstVisibleElement(root: ParentNode, selector: string): HTMLElement | null {
  const elements = Array.from(root.querySelectorAll<HTMLElement>(selector));
  if (elements.length <= 1) return elements[0] ?? null;
  return elements.find((element) => visibleBlockClientRect(element)) ?? elements[0];
}

function unionRect(a: DOMRect, b: DOMRect): DOMRect {
  const left = Math.min(a.left, b.left);
  const top = Math.min(a.top, b.top);
  return new DOMRect(left, top, Math.max(a.right, b.right) - left, Math.max(a.bottom, b.bottom) - top);
}

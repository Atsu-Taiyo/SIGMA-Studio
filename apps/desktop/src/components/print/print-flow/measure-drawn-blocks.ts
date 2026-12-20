import { measureBlockTops } from "@/components/editor/overlay-canvas/anchor";
import type { MeasuredBlock } from "@/features/drawing";

/**
 * 描いたページの本文の位置 (図形の座標系)。段落に固定した図は、ここで読んだ段落と一緒に動く。
 *
 * ページをまたぐブロックは、同じ中身を帯ごとに描いて切る。帯の外の中身は、別のページの帯に見えているので、
 * そこでの位置を読む (見えない側を読むと、図が紙の下や前のページへ行く)。行も、見えている帯から集める。
 */
export function measureDrawnBlocks(
  stackRoot: HTMLElement,
  pageWidthPx: number,
  pageHeightPx: number,
  pageStridePx: number,
): Map<string, MeasuredBlock> {
  const blocks = new Map<string, MeasuredBlock>();
  stackRoot.querySelectorAll<HTMLElement>(".print-a4-page").forEach((page, index) => {
    const content = page.querySelector(".print-page-content-layer");
    if (!content) {
      return;
    }
    const pageTopPx = index * pageStridePx;
    const toDocument = (block: MeasuredBlock, lines: MeasuredBlock["lines"]): MeasuredBlock => ({
      ...block,
      top: block.top + pageTopPx,
      lines: lines?.map((line) => ({ ...line, top: line.top + pageTopPx })),
    });

    const splitIds = new Set(Array.from(
      content.querySelectorAll(":scope > .print-flow-piece.is-split [data-sigma-doc-id]"),
      (element) => element.getAttribute("data-sigma-doc-id"),
    ));
    for (const piece of content.querySelectorAll<HTMLElement>(":scope > .print-flow-piece.is-split")) {
      const isFirst = piece.dataset.printPiece === "0";
      const top = Number.parseFloat(piece.style.top);
      const bottom = top + Number.parseFloat(piece.style.height);
      const isVisible = (y: number) => (isFirst || y >= top - 0.5) && y < bottom - 0.5;
      for (const [id, block] of measureBlockTops(page, piece, pageHeightPx, pageWidthPx).rects) {
        const visibleLines = block.lines?.filter((line) => isVisible(line.top + line.height / 2));
        const known = blocks.get(id);
        if (known) {
          known.lines = [...(known.lines ?? []), ...toDocument(block, visibleLines).lines ?? []];
        } else if (isVisible(block.top) || visibleLines?.length) {
          blocks.set(id, toDocument(block, visibleLines));
        }
      }
    }
    for (const [id, block] of measureBlockTops(page, content, pageHeightPx, pageWidthPx).rects) {
      if (!splitIds.has(id) && !blocks.has(id)) {
        blocks.set(id, toDocument(block, block.lines));
      }
    }
  });
  return blocks;
}

import type { MeasuredBlock } from "@/features/drawing";
import { shownBlockRects, type SplitBlockLayouts } from "./layout-snapshot";

interface ReportedRect { left: number; top: number; width: number; height: number }

/** One measured block, in continuous page-canvas coordinates at zoom 1. */
export interface ReportedBlock extends ReportedRect {
  id: string;
  anchorTop?: number;
  containerId?: string;
  lines?: Array<Pick<NonNullable<MeasuredBlock["lines"]>[number], "index" | "top" | "height" | "left" | "width" | "drawn">>;
  /** The first and the last piece a reader sees, when a column or page end cuts the block. */
  pieces?: { first: ReportedRect; last: ReportedRect };
}

declare global {
  interface Window {
    /** Read by the main process (`measureAiBlockRects`) once the hidden measuring page has settled. */
    __sigmaBlockLayout?: () => ReportedBlock[];
  }
}

/**
 * The measured blocks as the AI's figure tools read them: the place figures hang from (`left`, `top`,
 * `anchorTop`, the same values the renderer resolves an anchor with), and for a block a column or page
 * end cuts, the pieces a reader sees. Blocks the document does not hold, or that are not drawn, are left out.
 */
export function reportBlockLayout(
  blockRects: ReadonlyMap<string, MeasuredBlock>,
  layouts: SplitBlockLayouts,
): ReportedBlock[] {
  const shown = shownBlockRects(blockRects, layouts, null);
  return [...blockRects.values()].flatMap((block): ReportedBlock[] => {
    if (block.derived || block.undrawn) return [];
    const { id, top, left = 0, width = 0, height = 0, anchorTop, containerId, lines } = block;
    const cut = shown.get(id);
    const last = cut?.lines?.at(-1);
    return [{
      id, left, top, width, height,
      ...(anchorTop === undefined ? {} : { anchorTop }),
      ...(containerId === undefined ? {} : { containerId }),
      ...(lines?.length ? {
        lines: lines.map(({ index, top: lineTop, height: lineHeight, left: lineLeft, width: lineWidth, drawn }) => ({
          index, top: lineTop, height: lineHeight, left: lineLeft, width: lineWidth, drawn,
        })),
      } : {}),
      ...(cut && cut !== block ? {
        pieces: {
          first: { left: cut.left ?? left, top: cut.top, width: cut.width ?? width, height: cut.height ?? height },
          last: last
            ? { left: last.left ?? left, top: last.top, width: last.width ?? width, height: last.height }
            : { left: cut.left ?? left, top: cut.top, width: cut.width ?? width, height: cut.height ?? height },
        },
      } : {}),
    }];
  });
}

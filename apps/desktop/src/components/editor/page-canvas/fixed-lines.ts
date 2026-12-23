import { fixedLineMatchesContent, type FixedLine, type InlineNode, type SigmaBlock } from "@/features/document";
import type { MeasuredBlock } from "@/features/drawing";

import type { FlowFixedLine } from "./flow-probe";

export interface FixedLineAnchorGeometry {
  /** 隣り合うページの上端どうしの距離 (紙面の座標)。 */
  stride: number;
  /** ページの上端から本文の上端まで。 */
  contentTop: number;
}

/**
 * 固定行の段落に固定した図形は、段落の上端ではなく **固定した 1 行目の基準線** から吊る
 * (`MeasuredBlock.anchorTop`)。段落の上端は書体・行の高さ・行頭の数式で変わるが、固定した基準線は
 * 文書の指定だけで決まる。図形を基準線からの dy で置けば、計算済みの紙面の座標をそのまま再現できる。
 *
 * 基準線は指定どおりの値 (`baselinePx`) を使い、印刷の整数 px への寄せ (`snapFixedBaseline`) は
 * 掛けない。図形は文字ではないので寄せられない。段落が指定のページに無い (前の行が過ぎて普通に
 * 流れた) ときは上端のまま。
 */
export function withFixedLineAnchorTops<T extends MeasuredBlock, M extends ReadonlyMap<string, T>>(
  rects: M,
  fixedLines: ReadonlyMap<string, FlowFixedLine>,
  geometry: FixedLineAnchorGeometry,
): M {
  if (fixedLines.size === 0 || geometry.stride <= 0) return rects;
  let next: Map<string, T> | null = null;
  for (const [id, { lines: [fixed] }] of fixedLines) {
    const rect = rects.get(id);
    if (!rect || !fixed) continue;
    if (Math.floor(rect.top / geometry.stride) !== fixed.page) continue;
    const anchorTop = fixed.page * geometry.stride + geometry.contentTop + fixed.baselinePx;
    if (rect.anchorTop === anchorTop) continue;
    next ??= new Map(rects);
    next.set(id, { ...rect, anchorTop });
  }
  return (next ?? rects) as M;
}

/**
 * 文書の固定行 (`ParagraphNode.fixedLine`) を段落 id で引けるようにする。問題の中の段落は、その問題の
 * id をまとめて動かす単位 (`group`) に持つ。問題の外の段落は自身の id。中身と合わない固定 (本文が
 * 変わった直後で、まだ外れていない) は読まない。
 */
export function collectFixedLines(content: readonly SigmaBlock[]): Map<string, FlowFixedLine> {
  const lines = new Map<string, FlowFixedLine>();
  const visit = (value: unknown, group: string | undefined) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, group);
      return;
    }
    const block = value as { type?: unknown; id?: unknown; fixedLine?: FixedLine; children?: InlineNode[] };
    const id = typeof block.id === "string" ? block.id : undefined;
    const owner = block.type === "problem" && id ? id : group;
    if (block.type === "paragraph") {
      if (id && block.fixedLine && fixedLineMatchesContent(block.fixedLine, block.children ?? [])) {
        lines.set(id, { lines: block.fixedLine.lines, group: owner ?? id });
      }
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (key !== "fixedLine" && child && typeof child === "object") visit(child, owner);
    }
  };
  visit(content, undefined);
  return lines;
}

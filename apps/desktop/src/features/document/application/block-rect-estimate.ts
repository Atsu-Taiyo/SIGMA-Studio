import {
  defaultListIndentEm,
  listItemBody,
  PROBLEM_AREA_ORDER,
} from "../model/blocks";
import type {
  BoxBlockNode,
  InlineNode,
  LayoutSectionNode,
  ListNode,
  PageLayout,
  ParagraphNode,
  ProblemNode,
  SigmaBlock,
  SigmaDocument,
} from "../model";
import { blockSpaceAfterPx } from "./block-space-after";
import { BODY_FONT_SIZE_PX, estimateInlineLines } from "./inline-extent-estimate";
import { getPageMetrics, mmToPx, PAGE_GAP_PX } from "./page-layout";

/**
 * `.text-flow-shell` の水平方向の実効オフセット。DOM計測 (measureBlockTops) が読む
 * ブロック矩形と推定値を一致させるために本文フロー系ブロックの left へ加算する。
 */
export const TEXT_FLOW_BLOCK_ANCHOR_LEFT_OFFSET_PX = 2;

// ここから下の余白と行送りは、紙面の CSS (`document-surface.css`・`document-surface-values.css`) の写し。
const BODY_LINE_HEIGHT = 1.78;
const PARAGRAPH_MARGIN_PX = 2;
const HEADINGS = {
  1: { scale: 1.85, lineHeight: 1.28, before: 18, after: 14 },
  2: { scale: 1.42, lineHeight: 1.34, before: 16, after: 8 },
  3: { scale: 1.18, lineHeight: 1.42, before: 12, after: 6 },
} as const;
const DIVIDER_MARGIN_PX = 10;
const CODE = { margin: 10, inset: 13, sideInset: 15, scale: 0.92, lineHeight: 1.7 };
const QUOTE = { margin: 6, inset: 2, leftInset: 17 };
const BOX = { margin: 10, padding: 12, sidePadding: 14, border: 1, titleGap: 6 };
/** 問題・局所段組みと、その前後の本文との間。本文の余白とは相殺しない。 */
const UNIT_GAP_PX = 10;
const PROBLEM_LEAD_GAP_PX = 16;
const PROBLEM_AREA_GAP_PX = 14;
const PROBLEM_FRAME_INSET_PX = { x: mmToPx(3.3), y: mmToPx(2.8) };
const SECTION_END_PX = 12;

/**
 * ヘッドレスに推定した本文トップレベルブロックの連続キャンバス座標矩形。
 *
 * `features/drawing` の `MeasuredBlock` と構造的に互換で、`resolveShapePosition`
 * へそのまま渡せる。ただしこれは **推定値** で、図形の最終位置はいつも実測位置に anchor の距離を
 * 足して決まる。ここから距離を引くと、推定の誤差がそのまま紙面のずれになる。
 */
export interface EstimatedBlockRect {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  /** 推定ではなく、アプリが紙面を組んで測った矩形。 */
  measured?: true;
  /**
   * 固定した図形の `dx`・`dy` を測る点。矩形の左上と違うときだけ入る (実測した矩形で、段の境で分かれた
   * ブロックや行を固定した段落)。
   */
  anchorOrigin?: { left: number; top: number };
  /** 段やページの境で分かれたブロックの、最後の片。 */
  lastPiece?: { left: number; top: number; width: number; height: number };
}

/** 段の中に置いた 1 片。`top` は紙面の連続キャンバス座標。 */
interface Piece {
  left: number;
  top: number;
  height: number;
}

/** 段の左端からの位置と幅。入れ物 (枠・引用・リスト) の中では狭くなる。 */
interface Inset {
  left: number;
  width: number;
}

interface FlowMetrics {
  page: { heightPx: number };
  margins: { topPx: number; leftPx: number };
  content: { heightPx: number };
  flow: { columnCount: number; columnGapPx: number; columnWidthPx: number };
}

/**
 * 本文を上から流し込む位置。段の下端で次の段へ、最後の段の下端で次のページへ送る。段の先頭では、
 * 前のブロックとの間の余白を取らない (文書の先頭だけは取る)。
 */
class ColumnFlow {
  private readonly columnHeight: number;
  private readonly pageStride: number;
  private page = 0;
  private column = 0;
  private y = 0;
  private margin = 0;
  /** いまの段にまだ何も置いていない。 */
  private atColumnTop = true;
  private afterUnit = false;
  /** 入れ物を開いた直後。先頭の子は上の余白を取らない。 */
  private justOpened = false;
  private pageIsEmpty = true;
  private started = false;

  constructor(private readonly metrics: FlowMetrics) {
    this.columnHeight = metrics.content.heightPx;
    this.pageStride = metrics.page.heightPx + PAGE_GAP_PX;
  }

  /** 明示の改段・改ページ。ページにまだ何も無ければ、もう先頭にいる。 */
  breakBefore(): void {
    if (!this.pageIsEmpty) this.advance();
  }

  /** 行を順に置き、段の境で分かれた片を返す。 */
  place(heights: readonly number[], marginBefore: number, marginAfter: number): Piece[] {
    this.applyMargin(marginBefore, heights[0] ?? 0);
    const pieces: Piece[] = [this.pieceHere()];
    for (const height of heights) {
      if (this.wouldOverflow(height)) {
        this.advance();
        pieces.push(this.pieceHere());
      }
      pieces[pieces.length - 1].height += height;
      this.take(height);
    }
    this.margin = marginAfter;
    return pieces;
  }

  /** 入れ物を開く。上の内側余白を取り、先頭の子の余白は取らない。 */
  open(marginBefore: number, paddingTop: number, firstLineHeight: number): Piece {
    this.applyMargin(marginBefore, paddingTop + firstLineHeight);
    const piece = this.pieceHere();
    this.take(paddingTop);
    this.justOpened = true;
    return piece;
  }

  /** 入れ物を閉じ、開いた段から今の段までの片を返す。 */
  close(opened: Piece, paddingBottom: number, marginAfter: number, minHeight = 0): Piece[] {
    this.take(paddingBottom);
    this.margin = marginAfter;
    const here = this.pieceHere();
    const columnTop = here.top - this.y;
    if (columnTop <= opened.top && here.left === opened.left) {
      const height = Math.max(here.top - opened.top, Math.min(minHeight, columnTop + this.columnHeight - opened.top));
      this.y = opened.top + height - columnTop;
      return [{ ...opened, height }];
    }
    const openedColumnTop = Math.floor(opened.top / this.pageStride) * this.pageStride + this.metrics.margins.topPx;
    return [
      { ...opened, height: Math.max(0, openedColumnTop + this.columnHeight - opened.top) },
      { left: here.left, top: columnTop, height: this.y },
    ];
  }

  /** 次に置くものとの間を `gap` にする。 */
  gap(gap: number): void {
    this.margin = gap;
  }

  /** 問題・局所段組みの境。前後の本文の余白とは相殺しない。 */
  unitBoundary(): void {
    this.afterUnit = true;
  }

  /** 固定行 (`FixedLine`) のように、紙面上の位置が決まっているものの後へ続ける。 */
  moveTo(page: number, column: number, y: number): Piece {
    this.page = page;
    this.column = Math.min(column, this.metrics.flow.columnCount - 1);
    this.y = Math.max(0, y);
    this.margin = 0;
    this.atColumnTop = false;
    this.pageIsEmpty = false;
    this.started = true;
    return this.pieceHere();
  }

  private applyMargin(marginBefore: number, firstHeight: number): void {
    if (this.atColumnTop) {
      if (!this.started && !this.justOpened) this.y += marginBefore;
    } else if (!this.justOpened || this.wouldOverflow(firstHeight)) {
      const gap = this.afterUnit ? this.margin + UNIT_GAP_PX + marginBefore : Math.max(this.margin, marginBefore);
      if (this.wouldOverflow(gap + firstHeight)) this.advance();
      else this.y += gap;
    }
    this.margin = 0;
    this.afterUnit = false;
    this.justOpened = false;
  }

  private wouldOverflow(height: number): boolean {
    return !this.atColumnTop && this.y + height > this.columnHeight + 0.5;
  }

  private take(height: number): void {
    this.y += height;
    if (height > 0) {
      this.atColumnTop = false;
      this.pageIsEmpty = false;
      this.started = true;
    }
  }

  private advance(): void {
    this.column += 1;
    if (this.column >= this.metrics.flow.columnCount) {
      this.column = 0;
      this.page += 1;
      this.pageIsEmpty = true;
    }
    this.y = 0;
    this.margin = 0;
    this.afterUnit = false;
    this.atColumnTop = true;
  }

  private pieceHere(): Piece {
    const { margins, flow } = this.metrics;
    return {
      left: margins.leftPx + this.column * (flow.columnWidthPx + flow.columnGapPx),
      top: this.page * this.pageStride + margins.topPx + this.y,
      height: 0,
    };
  }
}

/**
 * DOM を使わずに本文ブロックの矩形を推定する。紙面と同じ余白・行送りで行を積み、段とページの下端で
 * 送る。長いブロックは行や子ブロックの間で分かれる (分けずに送ると、多段組では以後のブロックが
 * 1 段ずつずれていく)。字形は測らないので、折り返しの行数は実測と違うことがある。
 *
 * AI の図形ツールは、アプリで測れるときは実測を使い、ここへは戻らない (`getAiBlockRects`)。
 *
 * **ネストしたブロックも必ず載せる。** アンカー解決の DOM 計測
 * (`measureBlockTops`) は `[data-sigma-doc-id]` を無差別に拾うため、問題エリアの
 * 子ブロックのように「DOM には出るが推定には無い」id があると、
 * `dx = x - (rect?.left ?? 0)` が絶対座標をそのままデルタとして残し、描画時に
 * ブロック原点が二重加算される (これが AI 挿入位置ズレの本体)。
 */
export function estimateBlockRects(document: SigmaDocument): Map<string, EstimatedBlockRect> {
  return estimateTopLevelBlockRects(document.content, document.pageLayout);
}

/** ページ設定を明示して推定する版。`estimateBlockRects` の実体。 */
export function estimateTopLevelBlockRects(
  content: SigmaBlock[],
  layout?: PageLayout,
): Map<string, EstimatedBlockRect> {
  const metrics = getPageMetrics(layout);
  const estimator = new BlockRectEstimator(new ColumnFlow(metrics));
  const inset = {
    left: TEXT_FLOW_BLOCK_ANCHOR_LEFT_OFFSET_PX,
    width: Math.max(1, metrics.flow.columnWidthPx - 2 * TEXT_FLOW_BLOCK_ANCHOR_LEFT_OFFSET_PX),
  };
  for (const block of content) estimator.add(block, inset);
  return estimator.rects;
}

class BlockRectEstimator {
  readonly rects = new Map<string, EstimatedBlockRect>();

  constructor(private readonly flow: ColumnFlow) {}

  add(block: SigmaBlock, inset: Inset): void {
    if (block.pagination?.break === true) this.flow.breakBefore();
    switch (block.type) {
      case "paragraph":
        if (block.fixedLine?.lines.length) this.addFixedLines(block, inset);
        else this.addText(block, block.children, inset, PARAGRAPH_MARGIN_PX, PARAGRAPH_MARGIN_PX, bodyLineHeight(block.lineHeight));
        return;
      case "heading": {
        const style = HEADINGS[block.level] ?? HEADINGS[3];
        this.addText(block, block.children, inset, style.before, style.after, Number(block.lineHeight) || style.lineHeight, style.scale);
        return;
      }
      case "section": {
        const style = HEADINGS[1];
        this.addText(block, [{ type: "text", text: block.title }], inset, style.before, style.after, Number(block.lineHeight) || style.lineHeight, style.scale);
        return;
      }
      case "divider":
        this.record(block.id, this.flow.place([1 + blockSpaceAfterPx(block)], DIVIDER_MARGIN_PX, DIVIDER_MARGIN_PX), inset);
        return;
      case "codeBlock": {
        const lines = estimateInlineLines(block.children, inset.width - 2 * CODE.sideInset, {
          lineHeight: CODE.lineHeight, baseFontSizePx: BODY_FONT_SIZE_PX * CODE.scale,
        }).map((line) => line.heightPx);
        lines[0] += CODE.inset;
        lines[lines.length - 1] += CODE.inset;
        this.record(block.id, this.flow.place(lines, CODE.margin, CODE.margin), inset);
        return;
      }
      case "list":
        this.addList(block, inset);
        return;
      case "quote":
        this.addContainer(block.id, inset, QUOTE.margin, QUOTE.inset, () => {
          this.addChildren(block.blocks, { left: inset.left + QUOTE.leftInset, width: Math.max(1, inset.width - QUOTE.leftInset) });
        });
        return;
      case "boxBlock":
        this.addBox(block, inset);
        return;
      case "layoutSection":
        this.addLayoutSection(block, inset);
        return;
      case "problem":
        this.addProblem(block, inset);
        return;
      default:
        this.addText(block, [], inset, PARAGRAPH_MARGIN_PX, PARAGRAPH_MARGIN_PX, BODY_LINE_HEIGHT);
    }
  }

  private addChildren(blocks: readonly SigmaBlock[], inset: Inset): void {
    for (const block of blocks) this.add(block, inset);
  }

  private addText(
    block: { id: string; type: string; spaceAfterPx?: number },
    children: readonly InlineNode[],
    inset: Inset,
    before: number,
    after: number,
    lineHeight: number,
    scale = 1,
  ): void {
    const lines = estimateInlineLines(children, inset.width, { lineHeight, baseFontSizePx: BODY_FONT_SIZE_PX * scale })
      .map((line) => line.heightPx);
    lines[lines.length - 1] += blockSpaceAfterPx(block);
    this.record(block.id, this.flow.place(lines, before, after), inset);
  }

  /** 計算済みの紙面から取り込んだ段落。行の位置はページと段で決まっている。 */
  private addFixedLines(block: ParagraphNode, inset: Inset): void {
    const lines = block.fixedLine!.lines;
    const leading = estimateInlineLines(block.children, Number.POSITIVE_INFINITY, { lineHeight: bodyLineHeight(block.lineHeight) })[0].heightPx;
    // 基準線は行の箱の上から約 7 割の所にある。
    const first = lines[0];
    const last = lines[lines.length - 1];
    const top = this.flow.moveTo(first.page, first.column ?? 0, first.baselinePx - leading * 0.7);
    const end = this.flow.moveTo(last.page, last.column ?? 0, last.baselinePx + leading * 0.3);
    const together = end.left === top.left && end.top > top.top;
    this.record(block.id, [{ ...top, height: together ? end.top - top.top : leading * lines.length }], inset);
    this.flow.gap(PARAGRAPH_MARGIN_PX);
  }

  private addList(list: ListNode, inset: Inset): void {
    // 箇条書きは1ブロックだが、DOM では項目ごとに id が出るので図形はそこへ紐づく。
    const indent = (list.indentEm ?? defaultListIndentEm(list.listType, list.markerStyle)) * BODY_FONT_SIZE_PX;
    const itemInset = { left: inset.left + indent, width: Math.max(1, inset.width - indent) };
    const first = list.items[0];
    const opened = this.flow.open(PARAGRAPH_MARGIN_PX, 0, first ? BODY_FONT_SIZE_PX * BODY_LINE_HEIGHT : 0);
    list.items.forEach((item, index) => {
      this.addText({ ...item, type: "paragraph" }, item.children, itemInset, index === 0 ? 0 : PARAGRAPH_MARGIN_PX, PARAGRAPH_MARGIN_PX, BODY_LINE_HEIGHT);
      for (const { block } of listItemBody(item)) this.add(block, itemInset);
    });
    this.record(list.id, this.flow.close(opened, blockSpaceAfterPx(list), PARAGRAPH_MARGIN_PX), inset);
  }

  private addBox(box: BoxBlockNode, inset: Inset): void {
    const padding = box.frame?.paddingPx;
    const border = box.frame?.borderWidthPx ?? BOX.border;
    const left = (padding?.left ?? BOX.sidePadding) + border;
    const right = (padding?.right ?? BOX.sidePadding) + border;
    const childInset = { left: inset.left + left, width: Math.max(1, inset.width - left - right) };
    this.addContainer(box.id, inset, BOX.margin, (padding?.top ?? BOX.padding) + border, () => {
      if (box.title?.length && box.frame?.titleVisible !== false) {
        const lineHeight = Number(box.frame?.titleLineHeight) || BODY_LINE_HEIGHT;
        const lines = estimateInlineLines(box.title, childInset.width, { lineHeight, baseFontSizePx: box.frame?.titleFontSizePx ?? BODY_FONT_SIZE_PX });
        this.flow.place(lines.map((line) => line.heightPx), 0, 0);
        this.flow.gap(BOX.titleGap);
      }
      this.addChildren(box.blocks, childInset);
    }, (padding?.bottom ?? BOX.padding) + border);
  }

  private addContainer(id: string, inset: Inset, margin: number, paddingTop: number, addContent: () => void, paddingBottom = paddingTop): void {
    const opened = this.flow.open(margin, paddingTop, BODY_FONT_SIZE_PX * BODY_LINE_HEIGHT);
    addContent();
    this.record(id, this.flow.close(opened, paddingBottom, margin), inset);
  }

  /** 問題。導入文 (番号の行) → 問題文 → コメント → 解答の順に流れ、エリアの途中でも段が変わる。 */
  private addProblem(problem: ProblemNode, inset: Inset): void {
    const frame = problem.frame?.enabled ? PROBLEM_FRAME_INSET_PX : { x: 0, y: 0 };
    const childInset = { left: inset.left + frame.x, width: Math.max(1, inset.width - 2 * frame.x) };
    this.flow.unitBoundary();
    const opened = this.flow.open(0, PARAGRAPH_MARGIN_PX + frame.y, BODY_FONT_SIZE_PX * BODY_LINE_HEIGHT);
    for (const area of PROBLEM_AREA_ORDER) {
      const blocks: readonly SigmaBlock[] = problem[area];
      const minHeight = mmToPx(problem.areaLayout?.[area]?.minHeightMm ?? 0);
      const numberRow = area === "lead" && blocks.length === 0 && problem.areaLayout?.lead?.hidden !== true;
      if (blocks.length === 0 && !numberRow && minHeight === 0) continue;
      const areaOpened = this.flow.open(0, 0, BODY_FONT_SIZE_PX * BODY_LINE_HEIGHT);
      if (numberRow) this.flow.place([BODY_FONT_SIZE_PX * BODY_LINE_HEIGHT], 0, 0);
      this.addChildren(blocks, childInset);
      this.flow.close(areaOpened, 0, area === "lead" ? PROBLEM_LEAD_GAP_PX : PROBLEM_AREA_GAP_PX, minHeight);
    }
    const left = inset.left - TEXT_FLOW_BLOCK_ANCHOR_LEFT_OFFSET_PX;
    this.record(
      problem.id,
      this.flow.close(opened, frame.y, PARAGRAPH_MARGIN_PX),
      { left, width: inset.width + 2 * TEXT_FLOW_BLOCK_ANCHOR_LEFT_OFFSET_PX },
    );
    this.flow.unitBoundary();
  }

  /**
   * 局所段組み。1段目を埋めたら次の段へ流す。段の高さは、合計を段数で割った目安。
   * 段の中の折り返しだけを別に積み、全体は 1 つのかたまりとして本文に置く。
   */
  private addLayoutSection(section: LayoutSectionNode, inset: Inset): void {
    const count = Number.isInteger(section.layout.columnCount) ? Math.min(4, Math.max(1, section.layout.columnCount)) : 2;
    const gapPx = mmToPx(section.layout.columnGapMm ?? 8);
    const outerWidth = inset.width + 2 * TEXT_FLOW_BLOCK_ANCHOR_LEFT_OFFSET_PX;
    const columnWidth = Math.max(1, (outerWidth - gapPx * (count - 1)) / count);
    const childWidth = Math.max(1, columnWidth - 2 * TEXT_FLOW_BLOCK_ANCHOR_LEFT_OFFSET_PX);
    const children = section.children.map((child) => measureAlone(child as SigmaBlock, childWidth));
    const target = Math.max(1, children.reduce((sum, child) => sum + child.height, 0) / count);
    let column = 0;
    let y = 0;
    let tallest = 0;
    const placed = children.map((child, index) => {
      const breaks = section.children[index].pagination?.break === true;
      if (y > 0 && column < count - 1 && (breaks || y + child.height > target + 0.5)) {
        column += 1;
        y = 0;
      }
      const at = { left: column * (columnWidth + gapPx), top: y };
      y += child.height;
      tallest = Math.max(tallest, y);
      return at;
    });
    this.flow.unitBoundary();
    const pieces = this.flow.place([PARAGRAPH_MARGIN_PX + tallest + SECTION_END_PX], 0, PARAGRAPH_MARGIN_PX - UNIT_GAP_PX);
    this.flow.unitBoundary();
    const left = inset.left - TEXT_FLOW_BLOCK_ANCHOR_LEFT_OFFSET_PX;
    this.record(section.id, pieces, { left, width: outerWidth });
    children.forEach((child, index) => {
      for (const rect of child.rects.values()) {
        this.rects.set(rect.id, {
          ...rect,
          left: pieces[0].left + inset.left + placed[index].left + rect.left,
          top: pieces[0].top + PARAGRAPH_MARGIN_PX + placed[index].top + rect.top,
        });
      }
    });
  }

  private record(id: string, pieces: readonly Piece[], inset: Inset): void {
    const [first] = pieces;
    const last = pieces[pieces.length - 1];
    this.rects.set(id, {
      id,
      left: first.left + inset.left,
      top: first.top,
      width: inset.width,
      height: first.height,
      ...(pieces.length > 1 ? { lastPiece: { left: last.left + inset.left, top: last.top, width: inset.width, height: last.height } } : {}),
    });
  }
}

/** 段の境のない所へ 1 つだけ置いたときの矩形 (原点は左上) と、次の兄弟までの高さ。 */
function measureAlone(block: SigmaBlock, widthPx: number): { rects: Map<string, EstimatedBlockRect>; height: number } {
  const estimator = new BlockRectEstimator(new ColumnFlow(UNBROKEN_COLUMN));
  estimator.add({ ...block, pagination: undefined }, { left: 0, width: widthPx });
  const rects = estimator.rects;
  const own = rects.get(block.id)!;
  const origin = own.top;
  for (const [id, rect] of rects) rects.set(id, { ...rect, top: rect.top - origin });
  return { rects, height: own.height + PARAGRAPH_MARGIN_PX };
}

const UNBROKEN_COLUMN: FlowMetrics = {
  page: { heightPx: Number.MAX_SAFE_INTEGER },
  margins: { topPx: 0, leftPx: 0 },
  content: { heightPx: Number.MAX_SAFE_INTEGER },
  flow: { columnCount: 1, columnGapPx: 0, columnWidthPx: 1 },
};

function bodyLineHeight(lineHeight: string | undefined): number {
  return Number(lineHeight) || BODY_LINE_HEIGHT;
}

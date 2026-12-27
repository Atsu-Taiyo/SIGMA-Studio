import type { BlockExtent, MeasuredBlock, MeasuredLine } from "../overlay-canvas/anchor";
import type { MeasuredFonts } from "../text-flow/measured-fonts";
import type { TextFlowBoxFragmentSourceLayout, TextFlowColumnBlockLayout } from "../text-flow/types";
import type { SigmaDocument } from "@/features/document";
import { isOnlyShown } from "@/lib/notebook-next-sheets";
import { pageIndexForModelY, pageShift, type FlowDisplacement, type FlowColumnRulePiece, type FlowUnitPiece, type PageArrangement } from "@/features/rendering/core";
import type { EditorBoxBlockFragmentLayout, FlowUnitLayout, ProblemAreaColumnLayout, ProblemAreaFrameFragmentLayout } from "./types";

/** Identity of the committed layout inputs; never persisted in SigmaDoc. */
export interface PageLayoutInput {
  documentId: string;
  content: SigmaDocument["content"];
  geometry: object;
  fontSize: number;
}

/** One publication for content, frame, interaction, caret and output geometry. */
export interface PageLayoutSnapshot {
  columnRulePieces?: Record<string, FlowColumnRulePiece[]>;
  input: PageLayoutInput | null;
  fontRevision: number;
  /** この計測のときの字体。いまと違えば、行の位置は古い (`measuredFontsHold`)。 */
  fonts: MeasuredFonts;
  /** 本文の字体は揃っているか。この計測か、同じ本文の前の計測で確かめた。まだ読み込み中なら、それはほかの字の字体。 */
  textFontsLoaded: boolean;
  /** この計測のときに描かれていたページ割りのずらし (`readFlowDisplacementSignature`)。いまと違えば、行の位置は古い。 */
  drawnOffsets: string;
  blockAnchorable: MeasuredBlock[];
  blockExtents: Map<string, BlockExtent>;
  blockRects: Map<string, MeasuredBlock>;
  boxLayoutSectionSideNoteLayouts: Record<string, FlowUnitLayout>;
  boxBlockFragmentLayouts: Record<string, EditorBoxBlockFragmentLayout[]>;
  boxFragmentSourceLayouts: Record<string, TextFlowBoxFragmentSourceLayout>;
  frameFragmentLayouts: Record<string, ProblemAreaFrameFragmentLayout[]>;
  /** フロー直下のユニットが見えている領域ごとの矩形 (紙面座標、読む順)。 */
  unitPieces: Record<string, FlowUnitPiece[]>;
  gaps: Record<string, number>;
  paginationMarkerLayouts: Record<string, FlowUnitLayout>;
  /** 区間の開始を置いたページ (0 始まり)。本文のない用紙も含む。 */
  sectionPages: Record<string, number>;
  pageCount: number;
  /** 本文だけで要るページ数と、いちばん下の図形までのページ数。`pageCount` は大きいほう。 */
  textPageCount: number;
  figurePageCount: number;
  problemAreaColumnLayouts: Record<string, ProblemAreaColumnLayout>;
  revision: number;
  textFlowBlockLayouts: Record<string, TextFlowColumnBlockLayout>;
  totalHeight: number;
  unitLayouts: Record<string, FlowUnitLayout>;
  /** フロー直下のユニットの変位 (レイアウトに影響しない translate)。 */
  unitDisplacements: Record<string, FlowDisplacement>;
  /**
   * ユニットの変位のモデル座標の値 (ページの並びのずらしを含まない)。どの段に置かれたか
   * (サイド注の位置) の判断に使う。1 列では `unitDisplacements` と同じ。
   */
  modelUnitDisplacements: Record<string, FlowDisplacement>;
  /** 編集面の最上位ブロックの、ユニットからの相対変位。 */
  nodeDisplacements: Record<string, FlowDisplacement>;
  /** 複数の領域に分かれたユニットの、描かれた内容の末尾 (サイド注・リサイズつまみの位置)。 */
  visualEnds: Record<string, number>;
  /** 分かれたユニットのサイド注の見出しの位置 (最初の片の中ほど)。 */
  sideNoteLabelYs: Record<string, number>;
  /** 手動改ページの印の変位 (印を描く要素からの相対)。 */
  markerDisplacements: Record<string, FlowDisplacement>;
}

export type FragmentGeometrySnapshot = Pick<PageLayoutSnapshot,
  "revision" | "boxFragmentSourceLayouts" | "boxBlockFragmentLayouts" | "unitPieces"> & Partial<Pick<PageLayoutSnapshot, "blockRects" | "nodeDisplacements">>;

/**
 * 教材そのもののページ数。最後のページの下に見せているだけの白紙 (`lib/notebook-next-sheets.ts`) は、組んであっても
 * 教材に入っていないので数えない。図形だけが作ったページは数える。
 */
export function ownPageCount({ input, pageCount, textPageCount, figurePageCount, sectionPages }: PageLayoutSnapshot): number {
  const shown = input?.content.find(isOnlyShown);
  return shown ? Math.max(sectionPages[shown.id] ?? textPageCount, figurePageCount) : pageCount;
}

const snapshots = new WeakMap<HTMLElement, FragmentGeometrySnapshot>();

/** Publish only after React committed the matching content/frame DOM. */
export function publishLayoutSnapshot(canvas: HTMLElement, snapshot: FragmentGeometrySnapshot): () => void {
  snapshots.set(canvas, snapshot);
  return () => {
    if (snapshots.get(canvas) === snapshot) snapshots.delete(canvas);
  };
}

export function readFragmentClientRect(element: HTMLElement, blockId: string, fragmentIndex: number): DOMRect | null {
  const canvas = element.closest<HTMLElement>(".page-canvas");
  const snapshot = canvas && snapshots.get(canvas);
  if (!canvas || !snapshot) return null;
  const source = snapshot.boxFragmentSourceLayouts[blockId];
  const fragment = fragmentIndex === 0
    ? source?.origin && { ...source.origin, height: source.visibleHeight }
    : snapshot.boxBlockFragmentLayouts[blockId]?.find((item) => item.fragmentIndex === fragmentIndex);
  return fragment ? toClientRect(canvas, fragment) : null;
}

/**
 * The regions a flow unit is drawn in, in reading order. The unit's own element is never clipped:
 * once split, its rectangle also covers the space its moved lines would have taken.
 */
export function readFlowUnitPieces(element: HTMLElement): Array<{ region: number; rect: DOMRect }> | null {
  const canvas = element.closest<HTMLElement>(".page-canvas");
  const pieces = canvas && snapshots.get(canvas)?.unitPieces[element.dataset.flowUnitId ?? ""];
  if (!canvas || !pieces?.length) return null;
  return pieces.map((piece) => ({ region: piece.region, rect: toClientRect(canvas, piece) }));
}

export type SplitBlockLayouts = Pick<PageLayoutSnapshot, "boxFragmentSourceLayouts" | "boxBlockFragmentLayouts">;

export interface CanvasRect { x: number; y: number; width: number; height: number }

/** A piece of a block on one page or in one column. `sourceOffsetY` px of the block lie before it. */
export interface BlockBand extends CanvasRect { sourceOffsetY: number }

function splitBands(layouts: SplitBlockLayouts, sourceId: string): BlockBand[] | null {
  const source = layouts.boxFragmentSourceLayouts[sourceId];
  const continuations = layouts.boxBlockFragmentLayouts[sourceId];
  if (!source?.origin || !continuations?.length) return null;
  return [{ ...source.origin, sourceOffsetY: 0, height: source.visibleHeight }, ...continuations];
}

/** Where the lines of a split block go on, in reading order. */
export function readContinuations(canvas: HTMLElement, blockId: string): BlockBand[] {
  return snapshots.get(canvas)?.boxBlockFragmentLayouts[blockId] ?? [];
}

/**
 * Where a block of the text is drawn, in reading order, which would lie at `natural` if no page ended before it.
 * For text which is measured and not mounted: the element of a mounted block is moved already.
 */
export function readDrawnBands(canvas: HTMLElement, blockId: string, natural: CanvasRect): BlockBand[] {
  const snapshot = snapshots.get(canvas), moved = snapshot?.nodeDisplacements?.[blockId];
  return snapshot && splitBands(snapshot, blockId)
    || [{ ...natural, x: natural.x + (moved?.dx ?? 0), y: natural.y + (moved?.dy ?? 0), sourceOffsetY: 0 }];
}

/** Glyphs may overhang a cut by a few px; that does not put their line in the neighbouring band. */
const LINE_OVERHANG_PX = 4;

/**
 * Cuts a rectangle of a split block's natural layout into the bands that display it, in reading
 * order. `rect` is relative to the source's top-left corner; the result is in canvas coordinates.
 * The source keeps its natural layout under the clip, so nothing past the first band may be placed
 * by the source's own position. Null when the block is not split.
 */
function cutIntoBands(layouts: SplitBlockLayouts, sourceId: string, rect: CanvasRect): CanvasRect[] | null {
  const bands = splitBands(layouts, sourceId);
  if (!bands) return null;
  const place = (band: typeof bands[number], top: number, height: number): CanvasRect => ({
    x: band.x + rect.x, y: band.y + top - band.sourceOffsetY, width: rect.width, height,
  });
  const cuts = bands.flatMap((band) => {
    const top = Math.max(rect.y, band.sourceOffsetY);
    const height = Math.min(rect.y + rect.height, band.sourceOffsetY + band.height) - top;
    return height > 0 ? [{ band, top, height }] : [];
  });
  const shown = cuts.filter((cut) => cut.height > LINE_OVERHANG_PX);
  if (shown.length > 0) return shown.map((cut) => place(cut.band, cut.top, cut.height));
  const owner = cuts.toSorted((a, b) => b.height - a.height)[0]?.band
    ?? bands.findLast((band) => band.sourceOffsetY <= rect.y + 0.5) ?? bands[0];
  return [place(owner, rect.y, rect.height)];
}

/**
 * Where an element of the main flow is actually shown, one rectangle per band. Pass the main-flow
 * element, not a continuation's copy of it: the copy repeats the whole block under its own clip.
 * `rect` narrows it to a part of the element, such as the caret's line.
 */
export function shownClientRects(element: HTMLElement, rect: DOMRect = element.getBoundingClientRect()): DOMRect[] {
  const source = element.closest<HTMLElement>("[data-box-fragment-source-id]");
  const canvas = source?.closest<HTMLElement>(".page-canvas");
  const snapshot = canvas && snapshots.get(canvas);
  if (!source || !canvas || !snapshot) return [rect];
  const origin = source.getBoundingClientRect();
  const scale = clientScale(canvas);
  return cutIntoBands(snapshot, source.dataset.boxFragmentSourceId ?? "", {
    x: (rect.left - origin.left) / scale,
    y: (rect.top - origin.top) / scale,
    width: rect.width / scale,
    height: rect.height / scale,
  })?.map((band) => toClientRect(canvas, band)) ?? [rect];
}

/**
 * The measured blocks at the place they are drawn: lines of a split block in the bands that display
 * them, everything else on its page of the arrangement. `blockRects` itself stays in model
 * coordinates because pagination and shape anchors read the natural layout.
 */
export function shownBlockRects(
  blockRects: ReadonlyMap<string, MeasuredBlock>,
  layouts: SplitBlockLayouts,
  arrangement: PageArrangement | null,
): ReadonlyMap<string, MeasuredBlock> {
  const shown = new Map<string, MeasuredBlock>();
  for (const [id, block] of blockRects) {
    const source = splitOwner(blockRects, layouts, block);
    const cut = (rect: { left?: number; top: number; width?: number; height?: number }) => source && cutIntoBands(layouts, source.id, {
      x: (rect.left ?? block.left ?? 0) - (source.left ?? 0),
      y: rect.top - source.top,
      width: rect.width ?? block.width ?? 0,
      height: rect.height ?? block.height ?? 0,
    });
    const bands = cut(block);
    if (bands) {
      const lines = (block.lines?.length ? block.lines : [{ ...block, index: 0 }]).flatMap((line) => cut(line) ?? []);
      shown.set(id, {
        ...block,
        left: bands[0].x, top: bands[0].y, width: bands[0].width, height: bands[0].height,
        lines: lines.map((line, index) => ({ index, left: line.x, top: line.y, width: line.width, height: line.height })),
      });
      continue;
    }
    const shift = arrangement ? pageShift(arrangement, pageIndexForModelY(arrangement, block.top)) : null;
    shown.set(id, !shift || (shift.x === 0 && shift.y === 0) ? block : {
      ...block,
      left: (block.left ?? 0) + shift.x,
      top: block.top + shift.y,
      lines: block.lines?.map((line) => ({ ...line, left: (line.left ?? 0) + shift.x, top: line.top + shift.y })),
    });
  }
  return shown;
}

/**
 * The same measurement with the shift of every line of a split block that is drawn on a later page or in a
 * later column (`MeasuredLine.drawn`), for the figures that hang from those lines. `layouts` are in model coordinates.
 */
export function withDrawnLines(
  blockRects: ReadonlyMap<string, MeasuredBlock>,
  layouts: SplitBlockLayouts,
): Map<string, MeasuredBlock> {
  const changed = new Map<string, MeasuredBlock>();
  if (Object.keys(layouts.boxBlockFragmentLayouts).length === 0) return changed;
  for (const [id, block] of blockRects) {
    const source = splitOwner(blockRects, layouts, block);
    const origin = source && layouts.boxFragmentSourceLayouts[source.id]?.origin;
    if (!source || !origin || !block.lines?.length) continue;
    const lines = block.lines.map((line) => {
      const x = (line.left ?? block.left ?? 0) - (source.left ?? 0);
      const y = line.top - source.top;
      const band = cutIntoBands(layouts, source.id, { x, y, width: line.width ?? 0, height: line.height })?.[0];
      if (!band) return line;
      // Relative to the first piece, which stays where the block's own top is.
      const drawn = { dx: band.x - x - origin.x, dy: band.y - y - origin.y };
      return Math.abs(drawn.dx) < 0.5 && Math.abs(drawn.dy) < 0.5 ? line : { ...line, drawn };
    });
    if (lines.some((line, index) => line !== block.lines![index])) changed.set(id, { ...block, lines });
  }
  return changed;
}

/** A DOM measurement of a block's lines with the shifts that the published layout gave them. */
export function withPublishedShifts(element: Element, blockId: string, lines: MeasuredLine[]): MeasuredLine[] {
  const canvas = element.closest<HTMLElement>(".page-canvas");
  const known = canvas && snapshots.get(canvas)?.blockRects?.get(blockId)?.lines;
  if (!known?.some((line) => line.drawn)) return lines;
  return lines.map((line) => {
    const drawn = known.find((item) => item.index === line.index)?.drawn;
    return drawn ? { ...line, drawn } : line;
  });
}

/** The block that was split: itself, or the container it sits in. */
function splitOwner(
  blockRects: ReadonlyMap<string, MeasuredBlock>,
  layouts: SplitBlockLayouts,
  block: MeasuredBlock,
): MeasuredBlock | undefined {
  let owner: MeasuredBlock | undefined = block;
  while (owner && !layouts.boxBlockFragmentLayouts[owner.id]?.length) {
    owner = owner.containerId ? blockRects.get(owner.containerId) : undefined;
  }
  return owner;
}

function clientScale(canvas: HTMLElement): number {
  // offsetWidth is integer-rounded. Its ratio drifts by pixels on later pages.
  const zoom = Number.parseFloat(getComputedStyle(canvas).getPropertyValue("--editor-zoom"));
  return Number.isFinite(zoom) && zoom > 0 ? zoom
    : canvas.offsetWidth > 0 ? canvas.getBoundingClientRect().width / canvas.offsetWidth : 1;
}

function toClientRect(canvas: HTMLElement, rect: CanvasRect): DOMRect {
  const bounds = canvas.getBoundingClientRect();
  const scale = clientScale(canvas);
  return new DOMRect(bounds.left + rect.x * scale, bounds.top + rect.y * scale, rect.width * scale, rect.height * scale);
}

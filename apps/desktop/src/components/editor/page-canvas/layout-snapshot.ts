import type { BlockExtent, MeasuredBlock } from "../overlay-canvas/anchor";
import type { TextFlowBoxFragmentSourceLayout, TextFlowColumnBlockLayout } from "../text-flow/types";
import type { SigmaDocument } from "@/features/document";
import type { FlowDisplacement, FlowColumnRulePiece, FlowUnitPiece } from "@/features/rendering/core";
import type { EditorBoxBlockFragmentLayout, FlowUnitLayout, ProblemAreaColumnLayout, ProblemAreaFrameFragmentLayout } from "./types";

/** Identity of the committed layout inputs; never persisted in SigmaDoc. */
export interface PageLayoutInput {
  documentId: string;
  content: SigmaDocument["content"];
  geometry: object;
  zoom: number;
  fontSize: number;
}

/** One publication for content, frame, interaction, caret and output geometry. */
export interface PageLayoutSnapshot {
  columnRulePieces?: Record<string, FlowColumnRulePiece[]>;
  input: PageLayoutInput | null;
  fontRevision: number;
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
  pageCount: number;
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
  "revision" | "boxFragmentSourceLayouts" | "boxBlockFragmentLayouts" | "unitPieces">;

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

/**
 * Where a point of a split block's source is actually shown. The source keeps its natural layout
 * under the clip, so anything past the first band is read from the band that displays it.
 */
export function shownClientTop(element: HTMLElement, clientTop: number): number {
  const source = element.closest<HTMLElement>("[data-box-fragment-source-id]");
  const canvas = source?.closest<HTMLElement>(".page-canvas");
  const snapshot = canvas && snapshots.get(canvas);
  const id = source?.dataset.boxFragmentSourceId ?? "";
  const first = snapshot?.boxFragmentSourceLayouts[id];
  if (!source || !canvas || !snapshot || !first) return clientTop;
  const offset = (clientTop - source.getBoundingClientRect().top) / clientScale(canvas);
  if (offset < first.visibleHeight) return clientTop;
  const band = snapshot.boxBlockFragmentLayouts[id]?.findLast((item) => item.sourceOffsetY <= offset + 0.5);
  return band ? toClientRect(canvas, { ...band, y: band.y + offset - band.sourceOffsetY }).top : clientTop;
}

function clientScale(canvas: HTMLElement): number {
  // offsetWidth is integer-rounded. Its ratio drifts by pixels on later pages.
  const zoom = Number.parseFloat(getComputedStyle(canvas).getPropertyValue("--editor-zoom"));
  return Number.isFinite(zoom) && zoom > 0 ? zoom
    : canvas.offsetWidth > 0 ? canvas.getBoundingClientRect().width / canvas.offsetWidth : 1;
}

function toClientRect(canvas: HTMLElement, rect: { x: number; y: number; width: number; height: number }): DOMRect {
  const bounds = canvas.getBoundingClientRect();
  const scale = clientScale(canvas);
  return new DOMRect(bounds.left + rect.x * scale, bounds.top + rect.y * scale, rect.width * scale, rect.height * scale);
}

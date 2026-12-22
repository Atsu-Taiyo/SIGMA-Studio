import type { InkBrush, InkPin } from "./model/ink";
import type { TikzImageSource } from "./model/tikz";
import type { InlineNode, LineHeight, TextAlign } from "./model/rich-text";
import type { CodeBlockNode, DividerNode, QuoteBlockNode, RichBlock } from "./model/blocks";
import type { Graph2DSpec } from "./model/graph";
import type { Graph3DSpec } from "./model/graph3d";
import type { SigmaChartData, SigmaChartSpec } from "./model/chart";
import type { ChemicalStructureSpec } from "./model/chemical-structure";

export type OverlayShapeId = string;
export type OverlayAssetId = string;
export type OverlayGroupId = string;
export type OverlayGraphAxisLabelKey = "x" | "y" | "origin";
export type OverlayStackLayer = "foreground" | "background";
export type OverlayExtensionValue =
  | null
  | boolean
  | number
  | string
  | readonly unknown[]
  | { readonly [key: string]: unknown };
export type OverlayExtensions = Record<string, OverlayExtensionValue>;

export type OverlayTextSize = "xs" | "s" | "m" | "l" | "xl";
export type OverlayRegularPolygonSides = 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
/** 角錐・角柱の底面の辺の数。三角錐(3)から十二角柱(12)まで。 */
export type OverlaySolidBaseSides = 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
export type OverlayDash = "solid" | "dashed" | "dotted";
/**
 * Every line/arc endpoint decoration, in the order the toolbar offers them.
 *
 * This array is the single definition of the set: the type, the validator, the MCP schema and the
 * marker specs are all derived from it, so a new head cannot reach one of them and miss another.
 * Existing values keep their name and their meaning — documents store these strings verbatim.
 */
export const OVERLAY_ARROWHEADS = [
  "none",
  "arrow",
  "triangle",
  "triangleNarrow",
  "stealth",
  "openArrow",
  "thinArrow",
  "diamond",
  "dot",
  "bar",
  // The same shapes drawn small. A head is measured in stroke widths, so before these the
  // only way to get a discreet arrow on a normal line was to thin the line.
  "arrowSmall",
  "triangleSmall",
  "triangleNarrowSmall",
  "stealthSmall",
  "openArrowSmall",
  "thinArrowSmall",
  "diamondSmall",
  "dotSmall",
  "barSmall",
] as const;
export type OverlayArrowhead = (typeof OVERLAY_ARROWHEADS)[number];
export type OverlayLineKind = "polyline" | "curve" | "freehand";

/**
 * Content of an overlay text shape: the same blocks the body is made of.
 *
 * Text shapes used to carry their own paragraph/heading pair (`OverlayRichTextDocument`), so the
 * viewer package had to hand-mirror a second block model that could drift from the body's.
 * `RichBlock` — the body's "blocks that hold prose and no pagination of their own" type, already
 * used by headers/footers — has exactly the properties a shape needs, and reusing it is what lets
 * a shape hold a list.
 *
 * Quote, code and divider are added on top of it rather than added *to* it. `RichBlock` leaves
 * `divider` out on purpose because headers and footers are built from it, and a block with no
 * children in a region that is duplicated and measured per page makes every `children`-assuming
 * path there grow a branch (see its note in `model/blocks.ts`). A shape is not that region: it is
 * one box, measured once, so the three blocks cost it nothing — and widening `RichBlock` to reach
 * them would change what a header accepts, which nobody asked for.
 *
 * What is deliberately still out: `boxBlock`, `layoutSection`, `problem` and `section`. Those are
 * page-level furniture — a box that paginates, a column band, a numbered problem — and a shape is
 * a box drawn on top of the page, not a place that owns page structure.
 */
export type OverlayTextBlock = RichBlock | QuoteBlockNode | CodeBlockNode | DividerNode;

export interface OverlaySnapshot {
  version: 1;
  shapes: OverlayShape[];
  assets: Record<OverlayAssetId, OverlayAsset>;
  /**
   * Namespaced, JSON-only extension data. Canonical shape and asset objects do
   * not accept arbitrary metadata fields.
   */
  extensions?: OverlayExtensions;
}

export interface OverlayStorageAssetRef {
  kind: "remote-asset";
  storageKey: string;
  assetId: string;
}

export interface OverlayAsset {
  id: OverlayAssetId;
  type: "image";
  props: {
    w: number;
    h: number;
    name: string;
    isAnimated: boolean;
    mimeType: string | null;
    src: string;
    fileSize: number;
    storage?: OverlayStorageAssetRef;
  };
}

export type OverlayShape =
  | OverlayGroupShape
  | OverlayGeoShape
  | OverlayArcShape
  | OverlayArrowShape
  | OverlayLineShape
  | OverlayTextShape
  | OverlayImageShape
  | OverlayCalloutShape
  | OverlayGraphShape
  | OverlayGraph3DShape
  | OverlayChemicalStructureShape
  | OverlayTableShape
  | OverlayChartShape
  | OverlayInkLayerShape;

export type OverlayAnchor =
  | {
    type: "block"; blockId: string; dy: number; dx?: number; line?: OverlayLineAnchor; reserveSpace?: boolean;
    /** 2.1: 次のページへ続く段落の行を、描いた所に付いていく。無ければ今までどおり組んだ時の行に付く。 */
    follow?: "text";
  }
  | { type: "shape"; shapeId: OverlayShapeId; dx: number; dy: number; rx?: number; ry?: number }
  | { type: "page" };

export interface OverlayLineAnchor {
  index: number;
  dy: number;
}

export type OverlayShapePatch = {
  id: OverlayShapeId;
  type: OverlayShape["type"];
  x?: number;
  y?: number;
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
  parentId?: OverlayShapeId;
  groupId?: OverlayGroupId;
  stackLayer?: OverlayStackLayer;
  locked?: boolean;
  hidden?: boolean;
  opacity?: number;
  anchor?: OverlayAnchor;
  props?: Record<string, unknown>;
};

interface OverlayBaseShape<Type extends string, Props> {
  id: OverlayShapeId;
  type: Type;
  x: number;
  y: number;
  rotation?: number;
  /** Mirrors the rendered shape in its local horizontal axis. Absent means false. */
  flipX?: boolean;
  /** Mirrors the rendered shape in its local vertical axis. Absent means false. */
  flipY?: boolean;
  parentId?: OverlayShapeId;
  /** Input-only grouping marker. Normalized snapshots use explicit group shapes and parentId. */
  groupId?: OverlayGroupId;
  stackLayer?: OverlayStackLayer;
  locked?: boolean;
  hidden?: boolean;
  opacity?: number;
  /** Vertical anchor. Absent ≡ { type: "page" } (y is used as the page-absolute value). */
  anchor?: OverlayAnchor;
  props: Props;
}

export type OverlayGroupShape = OverlayBaseShape<"group", {
  w: number;
  h: number;
  name?: string;
}>;

export type OverlayGeoShape = OverlayBaseShape<"geo", {
  roughness?: 0 | 1;
  /** Multiplier for the selected stroke size; imports retain the original line weight. */
  strokeScale?: number;
  /** Rectangle only: select its outline so enclosed shapes remain clickable. */
  hitTestMode?: "stroke";
  w: number;
  h: number;
  geo: "rectangle" | "ellipse" | "triangle" | "diamond" | "pentagon" | "regularPolygon" | "blockArrow" | "pyramid" | "prism" | "sphere";
  polygonSides?: OverlayRegularPolygonSides;
  /** `pyramid` / `prism` の底面の辺の数。 */
  baseSides?: OverlaySolidBaseSides;
  /**
   * 角錐・角柱の頂点(図形ローカル座標)。未指定は既定の見え方。
   * 頂点は角錐なら底面の頂点 → 頂点、角柱なら下底 → 上底の順で、`baseSides` から決まる本数と一致する。
   * 図形の外接矩形 (`w`/`h`) はこれらの頂点にぴったり接する。
   */
  solidPoints?: OverlayPoint[];
  /**
   * 立体の辺ごとの線種。辺の並びは頂点と同じく `geo` と `baseSides` から決まる。
   * 角錐・角柱は底面の辺 → 側面の辺(角柱は下底 → 上底 → 側面)、球は 輪郭 → 赤道の手前 → 赤道の奥。
   * 未指定の辺・範囲外の辺は `dash` を使う。
   */
  solidEdgeDash?: OverlayDash[];
  /**
   * 立体の辺ごとの線の太さ。添字は `solidEdgeDash` と同じ (辺の並び)。
   * 未指定の辺・範囲外の辺は `size` を使う。
   */
  solidEdgeSize?: OverlayTextSize[];
  apexX?: number;
  headLengthRatio?: number;
  shaftRatio?: number;
  /** 角丸半径(px)。rectangle のみ有効。未指定は角あり。 */
  radius?: number;
  roundedDiamond?: boolean;
  fill: "none" | "solid";
  color: string;
  fillColor?: string;
  strokeOpacity?: number;
  fillOpacity?: number;
  labelColor: string;
  dash: OverlayDash;
  /** Exact SVG dash lengths in document pixels for imported strokes. */
  dashPattern?: number[];
  size: OverlayTextSize;
  label?: string;
}>;

export type OverlayArcShape = OverlayBaseShape<"arc", {
  /** Multiplier for the selected stroke size; imports retain the original line weight. */
  strokeScale?: number;
  kind?: "arc" | "sector";
  r: number;
  rx?: number;
  ry?: number;
  startAngle: number;
  endAngle: number;
  /** Scale of endpoint heads, independent of the line pen width. */
  arrowheadScale?: number;
  arrowheadStart?: OverlayArrowhead;
  arrowheadEnd?: OverlayArrowhead;
  fill?: "none" | "solid";
  fillColor?: string;
  fillOpacity?: number;
  color: string;
  strokeOpacity?: number;
  dash: OverlayDash;
  dashPattern?: number[];
  size: OverlayTextSize;
}>;

/** Position in the target's unrotated, unflipped box. Concrete line points remain authoritative without a target. */
export interface OverlayConnection {
  shapeId: OverlayShapeId;
  rx: number;
  ry: number;
}

export type OverlayArrowShape = OverlayBaseShape<"arrow", {
  roughness?: 0 | 1;
  startConnection?: OverlayConnection;
  endConnection?: OverlayConnection;
  /** Multiplier for the selected stroke size; imports retain the original line weight. */
  strokeScale?: number;
  start: OverlayPoint;
  end: OverlayPoint;
  /** Scale of endpoint heads, independent of the line pen width. */
  arrowheadScale?: number;
  arrowheadStart?: OverlayArrowhead;
  arrowheadEnd: OverlayArrowhead;
  fill: "none";
  color: string;
  strokeOpacity?: number;
  labelColor: string;
  dash: OverlayDash;
  dashPattern?: number[];
  size: OverlayTextSize;
  label?: string;
}>;

/**
 * 編集面だけで使う手書きの線の見え方 (保存しない)。保存される形は文書直下の `ink` (model/ink.ts) と
 * `inkLayer` 図形で、編集面はそれを `freehand` の線に広げて描き、書くときに畳み直す (lib/notebook-ink.ts)。
 */
export interface InkStyle {
  brush: InkBrush;
  width: number;
  /** 点ごとの筆圧・傾き・方位・最初の点からの ms を 4 つずつ。 */
  samples?: number[];
  /** 点ごとの軸まわりの回転 (ラジアン、Apple Pencil Pro)。測れないペンの線には無い。 */
  roll?: number[];
  pin?: InkPin;
  /** 広げる前のまとまりと層。新しい線には無い。 */
  chunkId?: string;
  layerId?: string;
}

/**
 * 手書きの層 (SigmaDoc 2.1)。まとまり `props.chunkId` の線を、図形の並びのこの位置に描く。
 * 前後・グループ・ロック・非表示・不透明度は図形と同じ共通の項目で持つ。本文の図形の並びにだけ置ける。
 */
export type OverlayInkLayerShape = OverlayBaseShape<"inkLayer", {
  chunkId: string;
}>;

export type OverlayLineShape = OverlayBaseShape<"line", {
  ink?: InkStyle;
  roughness?: 0 | 1;
  startConnection?: OverlayConnection;
  endConnection?: OverlayConnection;
  /** Multiplier for the selected stroke size; imports retain the original line weight. */
  strokeScale?: number;
  /** Select only the stroke even if this closed line has a fill. */
  hitTestMode?: "stroke";
  kind?: OverlayLineKind;
  points: OverlayPoint[];
  closed: boolean;
  /** Scale of endpoint heads, independent of the line pen width. */
  arrowheadScale?: number;
  arrowheadStart?: OverlayArrowhead;
  arrowheadEnd?: OverlayArrowhead;
  fill?: "none" | "solid";
  fillColor?: string;
  fillOpacity?: number;
  fillPattern?: "diagonalHatch" | "dots";
  color: string;
  strokeOpacity?: number;
  labelColor?: string;
  dash: OverlayDash;
  dashPattern?: number[];
  size: OverlayTextSize;
  label?: string;
}>;

export type OverlayTextShape = OverlayBaseShape<"text", {
  /** Text-box decoration; independent of glyph colour and font size. Omitted = transparent. */
  fill?: "none" | "solid";
  fillColor?: string;
  fillOpacity?: number;
  strokeColor?: string;
  strokeOpacity?: number;
  dash?: OverlayDash;
  strokeWidth?: OverlayTextSize;
  /** Fixed horizontal glyph scale for imported condensed text. Width remains user controlled. */
  textScaleX?: number;
  /** Keep explicit breaks while suppressing automatic wrapping (used by imported source lines). */
  textWrap?: "none";
  /** User-chosen width. Text wraps at this width; changing it never changes the font size. */
  w: number;
  /** Derived height cache written back from the measured DOM. Never edited directly. */
  h: number;
  blocks: OverlayTextBlock[];
  color: string;
  /** Font size in points. Shape bounds and positions remain CSS pixels. */
  fontSize?: number;
  size: OverlayTextSize;
}>;

export type OverlayImageShape = OverlayBaseShape<"image", {
  tikz?: TikzImageSource;
  assetId: OverlayAssetId;
  w: number;
  h: number;
  crop?: OverlayImageCrop;
}>;

export interface OverlayImageCrop {
  topLeft: OverlayPoint;
  bottomRight: OverlayPoint;
}

export type OverlayCalloutShape = OverlayBaseShape<"callout", {
  /** 吹き出し本文の矩形サイズ。口はこの矩形の外側へはみ出せる。 */
  w: number;
  h: number;
  /** 本文矩形の角丸半径(px)。 */
  radius: number;
  /** 口の麓2点と頂点。麓はそれぞれ独立して本文矩形の外周を移動する。 */
  tail: {
    baseStart: OverlayPoint;
    baseEnd: OverlayPoint;
    tip: OverlayPoint;
  };
  /** 本文・図中数式と同じ永続化用ブロック列。 */
  blocks: OverlayTextBlock[];
  color: string;
  /** Font size in points. Shape bounds and positions remain CSS pixels. */
  fontSize?: number;
  size: OverlayTextSize;
  /** 枠線の種類(実線・破線・点線)。 */
  dash: OverlayDash;
  /** 枠線の太さプリセット。テキストサイズの `size` とは独立。 */
  strokeWidth: OverlayTextSize;
}>;

export type OverlayRichTextShape = OverlayTextShape | OverlayCalloutShape;

export type OverlayGraphShape = OverlayBaseShape<"graph2dShape", {
  /** `x`/`y`/`w`/`h` describe the visible plot rectangle; SVG label margins are render-only. */
  boundsMode?: "plot";
  w: number;
  h: number;
  spec: Graph2DSpec;
  preserveSpecSize?: boolean;
  axisLabelTextShapeIds?: Partial<Record<OverlayGraphAxisLabelKey, OverlayShapeId>>;
  pointLabelTextShapeIdsByPointId?: Record<string, OverlayShapeId>;
  annotationTextShapeIdsByAnnotationId?: Record<string, OverlayShapeId>;
  labelTextShapeIds?: OverlayShapeId[];
  labelTextShapeIdsByCurveId?: Record<string, OverlayShapeId>;
}>;

export type OverlayGraph3DShape = OverlayBaseShape<"graph3dShape", {
  w: number;
  h: number;
  spec: Graph3DSpec;
  /** Derived image used by the page, print, and viewer renderers. */
  previewAssetId?: OverlayAssetId;
  /** Hash of the spec/camera state used to detect a stale derived preview. */
  previewSourceHash?: string;
}>;

export type OverlayChemicalStructureShape = OverlayBaseShape<"chemicalStructureShape", {
  w: number;
  h: number;
  spec: ChemicalStructureSpec;
}>;

export type OverlayTableShape = OverlayBaseShape<"tableShape", {
  w: number;
  h: number;
  table: SigmaTableSpec;
}>;

export type OverlayChartShape = OverlayBaseShape<"chartShape", {
  w: number;
  h: number;
  spec: SigmaChartSpec;
  /**
   * The table shape this chart reads. Renderers resolve it against the whole snapshot every draw,
   * which is what makes editing the table move the chart.
   */
  sourceTableShapeId?: OverlayShapeId;
  /**
   * The last data derived from that table, drawn when the reference no longer resolves (the table
   * was deleted, the chart was pasted alone, or it lives in a running region the body cannot reach).
   */
  dataSnapshot: SigmaChartData;
}>;

export type SigmaTableKind = "plain" | "variation";
export type SigmaTableColumnRole = "label" | "point" | "interval" | "value";
export type SigmaTableRowRole = "header" | "body" | "variable" | "derivative" | "variation" | "note";
export type SigmaTableVerticalAlign = "top" | "middle" | "bottom";
export type SigmaTableTrendDirection = "up" | "down" | "flat";
export type SigmaTableBorderStyle = "solid" | "dashed" | "dotted" | "double";
export type SigmaTableGridLineAxis = "vertical" | "horizontal";

export interface SigmaTableGridLineStyle {
  visible?: boolean;
  borderColor?: string;
  borderWidth?: number;
  borderStyle?: SigmaTableBorderStyle;
}

export type SigmaTableGridLineOverride =
  | {
      axis: "vertical";
      edge: "left" | "right";
      style: SigmaTableGridLineStyle;
    }
  | {
      axis: "vertical";
      beforeColumnId: string;
      style: SigmaTableGridLineStyle;
    }
  | {
      axis: "horizontal";
      edge: "top" | "bottom";
      style: SigmaTableGridLineStyle;
    }
  | {
      axis: "horizontal";
      beforeRowId: string;
      style: SigmaTableGridLineStyle;
    };

export type SigmaTableTrackSize =
  | { mode: "auto"; min?: number; max?: number }
  | { mode: "fixed"; value: number }
  | { mode: "fr"; value: number; min?: number; max?: number };

export interface SigmaTableSpec {
  version: 1;
  kind: SigmaTableKind;
  columns: SigmaTableColumn[];
  rows: SigmaTableRow[];
  cells: SigmaTableCell[];
  grid: SigmaTableGridStyle;
  defaultCellStyle: SigmaTableCellStyle;
}

export interface SigmaTableColumn {
  id: string;
  width: SigmaTableTrackSize;
  role?: SigmaTableColumnRole;
}

export interface SigmaTableRow {
  id: string;
  height: SigmaTableTrackSize;
  role?: SigmaTableRowRole;
}

export interface SigmaTableCell {
  id: string;
  rowId: string;
  columnId: string;
  rowSpan?: number;
  colSpan?: number;
  content: SigmaTableCellContent[];
  style?: Partial<SigmaTableCellStyle>;
}

export type SigmaTableCellContent =
  | SigmaTableCellParagraph
  | SigmaTableTrend;

export interface SigmaTableCellParagraph {
  type: "paragraph";
  id: string;
  children: InlineNode[];
  align?: TextAlign;
  lineHeight?: LineHeight;
}

export interface SigmaTableTrend {
  type: "trend";
  id: string;
  direction: SigmaTableTrendDirection;
  label?: InlineNode[];
}

export interface SigmaTableGridStyle {
  borderColor: string;
  borderWidth: number;
  borderStyle?: SigmaTableBorderStyle;
  showOuterBorder?: boolean;
  showInnerBorders?: boolean;
  lineOverrides?: SigmaTableGridLineOverride[];
}

export interface SigmaTableCellStyle {
  align?: TextAlign;
  verticalAlign?: SigmaTableVerticalAlign;
  paddingX?: number;
  paddingY?: number;
  color?: string;
  backgroundColor?: string;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: "normal" | "bold";
}

export interface OverlayPoint {
  x: number;
  y: number;
}

export interface OverlayBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

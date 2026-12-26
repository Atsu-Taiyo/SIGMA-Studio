/**
 * 手書き (SigmaDoc 2.1、docs/sigma-doc-schema.md「手書き (ink)」)。
 * 線は文書直下の `ink` に置き、重なりの順・グループ・前後・ロック・非表示・不透明度は、本文の図形の並びに置く
 * 層 (`inkLayer` 図形) が持つ。線の位置は置き場所 (`pin`) だけが決める。
 */

export type InkBrush = "pen" | "pencil" | "fountain" | "highlighter" | "tape";

export type InkPin =
  /** 段落 `blockId` の文字の位置 `offset` の左上から最初の点まで。`edge` なら `dx` は紙の左端から。 */
  | { type: "text"; blockId: string; offset: number; dx: number; dy: number; edge?: true }
  /** 数式の表示の枠を (0,0)〜(1,1) とした最初の点の位置。枠の外も可。 */
  | { type: "formula"; mathInlineId: string; rx: number; ry: number }
  /** 図形 (group と inkLayer 以外) の回転前の枠を (0,0)〜(1,1) とした最初の点の位置。枠の外も可。 */
  | { type: "figure"; shapeId: string; rx: number; ry: number }
  /** 区間 `sectionId` の `leaf` 枚目の紙の左上から最初の点まで。 */
  | { type: "sheet"; sectionId: string; leaf: number; dx: number; dy: number }
  /** 筆跡のデータの点をそのまま文書の座標で描く。 */
  | { type: "free" };

export interface InkStroke {
  id: string;
  brush: InkBrush;
  /** #rrggbb。透明度は筆の種類で決まる。 */
  color: string;
  /** 線幅 (px)。0 より大きく 256 以下。 */
  width: number;
  pin: InkPin;
  /** 点と筆圧などをまとめた分けられない値 (features/drawing/ink-data.ts)。 */
  data: string;
}

/** 線のまとまり。1 つの層で、同期の単位。 */
export interface InkChunk {
  id: string;
  strokes: InkStroke[];
}

export interface SigmaInk {
  chunks: InkChunk[];
}

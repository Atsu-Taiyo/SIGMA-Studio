import type { Graph2DSpec } from "@/features/document";

import type {
  OverlayPoint,
  OverlayShapeId,
  SigmaTableSpec,
} from "./types";

export interface OriginPickPreview {
  shapeId: OverlayShapeId;
  spec: Graph2DSpec;
  point: OverlayPoint;
}

export type TableShapeResizePatch = {
  x?: number;
  y?: number;
  w: number;
  h: number;
  table: SigmaTableSpec;
};

/**
 * 指で表の線を引いているとき。`held` は途中の大きさで、指を離すと、これを付けずにもう一度知らせる。`back` は 2 本目の指が触れて
 * 紙の拡大になったときで、つかむ前の大きさが来る。途中は見せるだけにして離してから書けば、`back` の後に中身の無い取り消しが残らない。
 */
export type TablePull = "held" | "back";

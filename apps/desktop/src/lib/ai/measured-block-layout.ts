import { z } from "zod";

import {
  estimateBlockRects,
  normalizeOverlaySnapshot,
  type EstimatedBlockRect,
  type OverlayShape,
  type SigmaDocument,
} from "@/features/document";
import { resolveShapesPosition, type MeasuredBlock } from "@/features/drawing";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";

/**
 * AI の図形ツールが本文の位置として読む、ブロック矩形の唯一の入口。
 *
 * 図形は「固定先のブロックからの距離」で保存され、描くときにそのブロックの**実測位置**へ足される。
 * 距離を推定位置から引くと、推定の誤差がそのまま紙面のずれになる (多段組では高さの誤差が段とページの
 * 送りに化け、数千 px になる)。だからアプリが動いているときは紙面と同じ組版で測った位置を使い、
 * 測れないとき (アプリなしの CLI など) だけ `estimateBlockRects` へ戻る。
 */

const RectSchema = z.object({
  left: z.number(),
  top: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});

export const BlockMeasurementSchema = RectSchema.extend({
  id: z.string().min(1),
  anchorTop: z.number().optional(),
  containerId: z.string().optional(),
  lines: z.array(z.object({
    index: z.number().int().nonnegative(),
    top: z.number(),
    height: z.number(),
    left: z.number().optional(),
    width: z.number().optional(),
    drawn: z.object({ dx: z.number(), dy: z.number() }).optional(),
  })).optional(),
  /** 段やページの境で分かれたブロックの、最初の片と最後の片。固定の基準 (`left`・`top`) は分かれる前の位置。 */
  pieces: z.object({ first: RectSchema, last: RectSchema }).optional(),
});

/** 組版が確定した紙面で測ったブロック 1 つ。座標は紙面の連続キャンバス座標 (拡大率 1)。 */
export type BlockMeasurement = z.infer<typeof BlockMeasurementSchema>;

interface MeasuredLayout {
  rects: Map<string, EstimatedBlockRect>;
  blocks: Map<string, MeasuredBlock>;
}

/** 1 回の作業で行き来する文書 (保存済み・作業案・図形編集セッション) の、下の 2 つの形ぶん。 */
const MAX_REMEMBERED_LAYOUTS = 16;
const layoutsByBody = new Map<string, MeasuredLayout>();
const bodyKeys = new WeakMap<SigmaDocument, string>();
const estimates = new WeakMap<SigmaDocument, Map<string, EstimatedBlockRect>>();
const merged = new WeakMap<SigmaDocument, { layout: MeasuredLayout; rects: Map<string, EstimatedBlockRect> }>();

/**
 * 本文の配置を決めるものだけの鍵。重ねる図形は本文を動かさないので含めない: 図形を続けて入れても、
 * 測り直さずに同じ実測を使える。本文かページ設定が変われば鍵が変わり、古い実測は使われない。
 */
function bodyKey(document: SigmaDocument): string {
  const known = bodyKeys.get(document);
  if (known !== undefined) return known;
  const pageLayout = document.pageLayout && { ...document.pageLayout, overlay: undefined };
  const key = JSON.stringify([document.docId, document.version, document.metadata, document.content, pageLayout]);
  bodyKeys.set(document, key);
  return key;
}

function measuredLayoutOf(document: SigmaDocument): MeasuredLayout | undefined {
  // 測ったことのない所 (CLI・試験・閲覧) では鍵を作らない。
  return layoutsByBody.size === 0 ? undefined : layoutsByBody.get(bodyKey(document));
}

export function hasMeasuredBlockLayout(document: SigmaDocument): boolean {
  return measuredLayoutOf(document) !== undefined;
}

export function rememberMeasuredBlockLayout(document: SigmaDocument, measurements: readonly BlockMeasurement[]): void {
  if (measurements.length === 0) return;
  const layout: MeasuredLayout = {
    blocks: new Map(measurements.map((block) => [block.id, block])),
    rects: new Map(measurements.map((block) => [block.id, toRect(block)])),
  };
  // 図形ツールの作業案は、文書を読み込み直した (欄の並びと既定値が揃った) 形をしている。
  // どちらの形で引いても、同じ実測が見つかるようにする。
  for (const key of new Set([bodyKey(document), bodyKey(parseSigmaDocument(document))])) {
    layoutsByBody.delete(key);
    layoutsByBody.set(key, layout);
  }
  while (layoutsByBody.size > MAX_REMEMBERED_LAYOUTS) {
    layoutsByBody.delete(layoutsByBody.keys().next().value!);
  }
}

export function forgetMeasuredBlockLayouts(): void {
  layoutsByBody.clear();
}

function toRect({ id, left, top, width, height, anchorTop, pieces }: BlockMeasurement): EstimatedBlockRect {
  const shown = pieces?.first ?? { left, top, width, height };
  const origin = { left, top: anchorTop ?? top };
  return {
    id, measured: true, left: shown.left, top: shown.top, width: shown.width, height: shown.height,
    ...(origin.left === shown.left && origin.top === shown.top ? {} : { anchorOrigin: origin }),
    ...(pieces ? { lastPiece: pieces.last } : {}),
  };
}

/**
 * 本文ブロックの矩形。測れていれば実測、測れていないブロックだけ推定で補う
 * (矩形が引けない固定先は、絶対座標がそのまま距離として残る)。
 */
export function getAiBlockRects(document: SigmaDocument): Map<string, EstimatedBlockRect> {
  const layout = measuredLayoutOf(document);
  if (layout) {
    const known = merged.get(document);
    if (known?.layout === layout) return known.rects;
    const rects = new Map([...estimatedRects(document), ...layout.rects]);
    merged.set(document, { layout, rects });
    return rects;
  }
  return estimatedRects(document);
}

function estimatedRects(document: SigmaDocument): Map<string, EstimatedBlockRect> {
  const known = estimates.get(document);
  if (known) return known;
  const rects = estimateBlockRects(document);
  estimates.set(document, rects);
  return rects;
}

/**
 * 重ねた図形を、いま紙面に描かれている位置で返す。保存されている `x`・`y` は最後に画面が同期した控えで、
 * 本文に固定した図形は実測位置から決まる。測れていないときは控えのまま返す。
 */
export function getAiPlacedOverlayShapes(document: SigmaDocument): OverlayShape[] {
  const { shapes } = normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot);
  const layout = measuredLayoutOf(document);
  return layout && shapes.length > 0 ? resolveShapesPosition(shapes, layout.blocks) : shapes;
}

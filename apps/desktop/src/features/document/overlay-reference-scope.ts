import type { SigmaDocument } from "./model";
import type { OverlayShape, OverlayShapeId, SigmaTableSpec } from "./overlay-model";
import { normalizeOverlaySnapshot } from "./overlay-snapshot";

/**
 * 図形が描くときに中身を引く参照の範囲。描く図形とは分けて持つ。
 *
 * 描く図形は、出力の設定 (生徒用・解答集)・公開ビューアの `visibleParts`・段落ごとやページごとの切り出しで
 * 絞られる。参照は絞る前の教材から引かないと、別の段落・ページ固定・見せない部分にある表を参照するグラフが、
 * 作ったときの控え (`dataSnapshot`) に戻って古い集計を描く。範囲を作るのはこのファイルだけで、流す形・紙面・
 * PDF・埋め込みのどの入口も、絞る前の文書を `getDocumentOverlayReferenceScope` に渡して作る。
 *
 * 範囲は参照を引くためだけのもので、ここにある表を描くことはない (見せない部分の表は出力に出ない)。
 * 位置の参照 (グループの親、図形への固定) とグラフのラベルの参照は、描く図形の側で解く:
 * 参照元は根の図形と同じ所に描かれ、グラフはラベルの有無を自分の欄から読むため。
 */
export interface OverlayReferenceScope {
  /** グラフの参照元の表 (`chartShape.props.sourceTableShapeId` → 表)。 */
  readonly tablesById: ReadonlyMap<OverlayShapeId, SigmaTableSpec>;
}

/** 正規化済みの図形から参照の範囲を作る。描く図形の外に参照先が無い呼び出し (図形をまるごと描く) の既定。 */
export function createOverlayReferenceScope(normalizedShapes: readonly OverlayShape[]): OverlayReferenceScope {
  const tablesById = new Map<OverlayShapeId, SigmaTableSpec>();
  for (const shape of normalizedShapes) {
    if (shape.type === "tableShape") {
      tablesById.set(shape.id, shape.props.table);
    }
  }
  return { tablesById };
}

/**
 * 文書の図形すべてから参照の範囲を作る。出力の設定や `visibleParts` で絞る前の文書を渡す。
 * 表は描くときと同じ正規化を通す (描く範囲に表が入っていたときと同じ表から集計するため)。
 */
export function getDocumentOverlayReferenceScope(document: SigmaDocument): OverlayReferenceScope {
  const tables = document.pageLayout?.overlay?.overlaySnapshot?.shapes.filter((shape) => shape.type === "tableShape") ?? [];
  return createOverlayReferenceScope(
    tables.length > 0 ? normalizeOverlaySnapshot({ version: 1, shapes: tables, assets: {} }).shapes : [],
  );
}

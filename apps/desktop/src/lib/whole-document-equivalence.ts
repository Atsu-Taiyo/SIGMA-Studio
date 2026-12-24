import { pruneUnusedDocumentOverlayAssets, type InkStroke, type SigmaDocument } from "@/features/document";
import { cyrb53 } from "@/lib/string-hash";
import { areStructurallyEqual, canonicalizeStructuralValue } from "@/lib/structural-equality";

/**
 * 教材が丸ごと同じか。保存・外部の変更の取り込み・AI の承認・版の履歴など、アプリの中の判定はすべてここを通す (MISS.md R41)。
 *
 * `document-equivalence.ts` の判定は、手書き (`ink`) を見ない。共有サーバーは手書きを本文と別に持って別のハッシュで確かめ、
 * 本文だけの値を、アプリと CLI が送る値と比べる。あちらはサーバーと同じ答えでなければならず、変えられない。アプリの判定に
 * あちらを使うと、線だけの変更が「変わっていない」になり、書いた線が黙って消える。
 */

/**
 * 中身として見る値。記録用の `updatedAt` のほかは、項目を選ばずに全部見る。後から足した項目も、書き足さずに比べる側へ入る。
 */
function wholeDocumentValue(document: SigmaDocument): Partial<SigmaDocument> {
  const value: Partial<SigmaDocument> = { ...pruneUnusedDocumentOverlayAssets(document) };
  delete value.updatedAt;
  return value;
}

/**
 * 手書きも含めて同じ教材か (キー順・`updatedAt`・使われていない overlay の素材は無視する)。変わっていない線とまとまりは
 * 前と同じ値のまま受け渡されるので、線が何千本あっても、中まで比べるのは変わったまとまりだけになる。
 */
export function areWholeDocumentsEquivalent(left: SigmaDocument, right: SigmaDocument): boolean {
  return left === right || areStructurallyEqual(wholeDocumentValue(left), wholeDocumentValue(right));
}

const hash = (text: string) => `${cyrb53(text, 0)}.${cyrb53(text, 1)}`;
/** 線の指紋。線は書き換えずに作り直すので、同じ値なら前に取ったものでよい。 */
const strokeHashes = new WeakMap<InkStroke, string>();
function strokeHash(stroke: InkStroke): string {
  const known = strokeHashes.get(stroke);
  if (known !== undefined) return known;
  const made = hash(JSON.stringify(canonicalizeStructuralValue(stroke)));
  strokeHashes.set(stroke, made);
  return made;
}

/**
 * 手書きも含めた中身の指紋。`areWholeDocumentsEquivalent` が同じとみなす 2 つの教材は同じ指紋になる。プロセスをまたいで
 * 「読んだ版が、あのとき書いた版そのものか」を確かめるために使う。共有サーバーへは送らない (送る値は
 * `sigmaDocumentContentFingerprint`)。
 */
export function wholeDocumentFingerprint(document: SigmaDocument): string {
  const { ink, ...body } = wholeDocumentValue(document);
  return hash(JSON.stringify(canonicalizeStructuralValue([
    body, ink && { ...ink, chunks: ink.chunks.map((chunk) => ({ ...chunk, strokes: chunk.strokes.map(strokeHash) })) },
  ])));
}

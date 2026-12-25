import type { SigmaDocument } from "@/features/document";
import { findBlock } from "@/lib/document-tree";

/**
 * 本文の面が知らせてきたブロックを、選んでいるブロックにするか。
 *
 * 面は、教材が外から変わって中身を入れ直すと、自分のカーソルのあるブロックを知らせる。焦点の無い面なら (`takenIn`)、人が選び
 * 直したのではないので従わない。従うと、検索の「置換」・AI・共同編集の相手が本文を変えるたびに、選んでいた所を失う。
 * 選んでいるブロックが教材から無くなったときだけ、代わりにそこを選ぶ。
 */
export function movesSelectedBlock(takenIn: boolean, selectedId: string | null, document: SigmaDocument): boolean {
  return !takenIn || !selectedId || !findBlock(document, selectedId);
}

import { createContext, useContext } from "react";

import type { OverlayReferenceScope } from "@/features/document";

/**
 * 紙面の図形が参照を引く範囲 (`getDocumentOverlayReferenceScope`)。PDF の書き出しは出力の設定で絞った文書を
 * この画面に渡すので、絞る前の文書から作った範囲をここで渡す (`PagedRenderSurface`)。無いとき (編集画面) は
 * 描いている文書がそのまま教材全体なので、描く図形から作る。
 */
export const OverlayReferenceScopeContext = createContext<OverlayReferenceScope | null>(null);

export function useOverlayReferenceScope(): OverlayReferenceScope | null {
  return useContext(OverlayReferenceScopeContext);
}

"use client";

import { createContext, useContext, type ReactNode } from "react";

/**
 * 静的な本文ブロックの前後に差し込むもの。流す形 (`SigmaDocFlowSurface`) が、段落に固定された
 * 図をその段落の前後へ置くために使う。紙面 (印刷・PDF・埋め込みビューアの紙面) は Provider を
 * 置かないので、何も差し込まれず従来どおりに描かれる。
 */
export interface StaticBlockDecoration {
  before?: ReactNode;
  after?: ReactNode;
  /** 本体を描かずに `before` / `after` だけを出す (図の置き場として空けておいた段落)。 */
  replace?: boolean;
}

export type StaticBlockDecorator = (blockId: string) => StaticBlockDecoration | undefined;

const StaticBlockDecorationContext = createContext<StaticBlockDecorator | null>(null);

export function StaticBlockDecorationProvider({
  children,
  decorate,
}: {
  children: ReactNode;
  decorate: StaticBlockDecorator;
}) {
  return <StaticBlockDecorationContext.Provider value={decorate}>{children}</StaticBlockDecorationContext.Provider>;
}

/** 本文ブロック 1 つを描く入口で包む。Provider が無ければ `children` をそのまま返す。 */
export function DecoratedStaticBlock({ blockId, children }: { blockId: string; children: ReactNode }) {
  const decorate = useContext(StaticBlockDecorationContext);
  const decoration = decorate?.(blockId);
  if (!decoration) {
    return <>{children}</>;
  }
  return (
    <>
      {decoration.before}
      {decoration.replace ? null : children}
      {decoration.after}
    </>
  );
}

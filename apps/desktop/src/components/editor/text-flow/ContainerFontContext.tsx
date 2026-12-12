"use client";

import { createContext, useContext, type ReactNode } from "react";

import { mayBeFixedPitchFont } from "@/features/document";

const FixedPitchContainerContext = createContext(false);

/**
 * 問題・囲み枠の本文に付けた書体を、中のリストへ知らせる。書体を持たない文字の番号はこの書体で描かれるので、
 * 番号の幅の見積もり (`listMarkerOverhangs`) が要る。
 *
 * 書体は CSS の変数で届き、内側の枠や問題を越えて継がれる。どれが効くかを数え直さず、外側の 1 つでも等幅かも
 * しれなければ、中は全部そう扱う。
 */
export function ContainerFontProvider({ fontFamily, children }: { fontFamily: string | undefined; children: ReactNode }) {
  const outer = useFixedPitchContainer();
  return (
    <FixedPitchContainerContext.Provider value={outer || mayBeFixedPitchFont(fontFamily)}>
      {children}
    </FixedPitchContainerContext.Provider>
  );
}

export function useFixedPitchContainer(): boolean {
  return useContext(FixedPitchContainerContext);
}

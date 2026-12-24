"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";

/**
 * 紙面が画面の中で動きうるときに呼ぶものを、登録する関数を返す。
 *
 * 見るのは窓の大きさ、スクロール、紙面の見える範囲の大きさ。ポケットやサイドバーの開閉は、窓の大きさも
 * スクロールも変えずに紙面を動かす。画面の座標で置く部品がこれを見ないと、元の場所に残って、
 * 付いていくはずのものを隠す。
 */
export function useCanvasMotion(canvasRef: RefObject<HTMLElement | null>): (listener: () => void) => () => void {
  const listenersRef = useRef(new Set<() => void>());

  useEffect(() => {
    const notify = () => listenersRef.current.forEach((listener) => listener());
    const viewport = canvasRef.current?.closest(".editor-canvas");
    const observer = viewport && typeof ResizeObserver !== "undefined" ? new ResizeObserver(notify) : null;
    if (viewport) observer?.observe(viewport);
    window.addEventListener("resize", notify);
    window.addEventListener("scroll", notify, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", notify);
      window.removeEventListener("scroll", notify, true);
    };
  }, [canvasRef]);

  return useCallback((listener) => {
    const listeners = listenersRef.current;
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
}

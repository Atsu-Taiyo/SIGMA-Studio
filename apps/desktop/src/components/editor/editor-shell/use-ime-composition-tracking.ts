import { useCallback, useEffect, useRef } from "react";

import { isCompositionStillActive, shouldEndCompositionForEvent } from "./command-shortcut-targets";

/**
 * IME 変換中か。**メニュー経路には `event.isComposing` が無い**ので自前で追う。
 *
 * 変換中に文書を差し替えると未確定の文字列ごと壊れるため、キーボード経路と同じく
 * メニュー経路でも抑止する。
 *
 * **真偽値ではなく合成中の要素を持ち、しかも「立ちっぱなしになり得ない」形にする。**
 * `compositionend` は取りこぼす経路がいくつもある —— 合成中の要素が DOM から引き剥がされる
 * (AI 適用時の PM `setContent`・ページ割りのリフロー・インライン数式ノードビューの破棄)、
 * Escape で変換をキャンセルする、アプリを切り替える、プログラムから blur する。真偽値で
 * 持つと**そのままセッション中ずっと立ちっぱなしになり、メニュー ⌘Z が永久に死ぬ** ——
 * いま直している不具合と同じクラスの穴を自分で作ることになる。
 *
 * そこで失効の道を 4 本用意する。どれか 1 本でも通れば解ける:
 * 1. 要素が DOM から外れた (`isConnected`)
 * 2. その要素がもうフォーカスを持っていない (読むたびに `activeElement` と突き合わせる)
 * 3. 合成を伴わないキー入力・ポインタ操作が来た (`isComposing === false`)
 * 4. ウィンドウがフォーカスを失った (`blur`)
 */
export function useImeCompositionTracking(): () => boolean {
  const imeCompositionElementRef = useRef<Element | null>(null);
  const isImeCompositionActive = useCallback(() => {
    const element = imeCompositionElementRef.current;
    if (isCompositionStillActive(element)) {
      return true;
    }
    imeCompositionElementRef.current = null;
    return false;
  }, []);
  useEffect(() => {
    const begin = (event: Event) => {
      imeCompositionElementRef.current = event.target instanceof Element ? event.target : null;
    };
    const end = () => {
      imeCompositionElementRef.current = null;
    };
    // 合成を伴わない入力が来たら、そこで合成は終わっている。`compositionend` が来ない
    // 経路 (Escape でのキャンセルなど) の唯一の出口なので、キーもポインタも見る。
    const endIfNotComposing = (event: Event) => {
      if (shouldEndCompositionForEvent(event)) {
        end();
      }
    };
    window.addEventListener("compositionstart", begin, true);
    window.addEventListener("compositionend", end, true);
    // フォーカスが外れた時点で合成は終わっている。`compositionend` を取りこぼす経路の保険。
    window.addEventListener("focusout", end, true);
    window.addEventListener("keydown", endIfNotComposing, true);
    window.addEventListener("keyup", endIfNotComposing, true);
    window.addEventListener("pointerdown", end, true);
    // アプリ・ブラウザの切り替え。戻ってきたときに立ちっぱなしにしない。
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("compositionstart", begin, true);
      window.removeEventListener("compositionend", end, true);
      window.removeEventListener("focusout", end, true);
      window.removeEventListener("keydown", endIfNotComposing, true);
      window.removeEventListener("keyup", endIfNotComposing, true);
      window.removeEventListener("pointerdown", end, true);
      window.removeEventListener("blur", end);
    };
  }, []);
  return isImeCompositionActive;
}

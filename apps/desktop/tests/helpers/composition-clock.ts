/**
 * 文書の差し替えの入口 (`document-replacement-gate.ts`) の時刻を制御する偽の時計。時刻は入口の `delay` だけが
 * 進め、IME の変換は渡した区間 [from, to) の間だけ続く。時刻が変換の終わり (to) を過ぎたら、その変換の
 * `onConfirmed` を 1 回だけ呼ぶ (確定した文字が文書に入る)。終わらない変換は to に Infinity を渡す。
 */
export interface ScheduledComposition {
  from: number;
  to: number;
  onConfirmed?(): void;
}

export function createCompositionClock(compositions: readonly ScheduledComposition[]) {
  let now = 0;
  const confirmed = new Set<ScheduledComposition>();
  const isComposing = () => compositions.some(({ from, to }) => now >= from && now < to);
  return {
    now: () => now,
    isComposing,
    /** 記録用: 「何を@時刻」に、変換中なら「(変換中)」を添える。 */
    stamp: (event: string) => `${event}@${now}${isComposing() ? "(変換中)" : ""}`,
    delay: async (milliseconds: number) => {
      now += milliseconds;
      for (const composition of compositions) {
        if (now < composition.to || confirmed.has(composition)) continue;
        confirmed.add(composition);
        composition.onConfirmed?.();
      }
    },
  };
}

/**
 * 変換が終わってから入口が確定した文字を待つ間 (60ms) に、次の変換が始まる区間の列。`count` 個の変換を、
 * それぞれ `length` ms 続け、`gap` ms 空けて並べる。
 */
export function backToBackCompositions(count: number, length = 100, gap = 30): ScheduledComposition[] {
  return Array.from({ length: count }, (_, index) => {
    const from = index * (length + gap);
    return { from, to: from + length };
  });
}

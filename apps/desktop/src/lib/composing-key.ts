interface KeyEventLike {
  isComposing?: boolean;
  key?: string;
  keyCode?: number;
}

/**
 * 日本語入力などの変換中のキーか。変換を確定する Enter、候補を選ぶ ↑↓、変換を取り消す Esc は入力欄のもので、
 * 送信・確定・閉じるなどの操作に使わない。
 *
 * Safari は確定の Enter を変換が終わった後に送り、`isComposing` は false になる。IME が受け取ったキーの
 * `keyCode` は 229 なので、両方を見る (https://bugs.webkit.org/show_bug.cgi?id=165004)。
 */
export function isComposingKeyboardEvent(event: KeyEventLike): boolean {
  return event.isComposing === true || event.key === "Process" || event.keyCode === 229;
}

/**
 * 共通の入力欄の `onKeyDown`。変換中のキーは、欄を使う画面の処理にも、欄の外 (Esc で閉じる、ショートカット) にも渡さない。
 */
export function withoutComposingKeys<E extends { nativeEvent: KeyEventLike; stopPropagation(): void }>(
  onKeyDown: ((event: E) => void) | undefined,
): (event: E) => void {
  return (event) => {
    if (isComposingKeyboardEvent(event.nativeEvent)) event.stopPropagation();
    else onKeyDown?.(event);
  };
}

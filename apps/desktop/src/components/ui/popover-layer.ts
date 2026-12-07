/**
 * Radix の浮いた面 (`Menu` の面とサブメニュー、`Select` の一覧) に共通で付ける決まり。
 * どちらも `ToolbarPopover` と同じ扱いを受けるようにする。
 *
 * - `data-toolbar-popover`: エディタ側はこの印で「選択に対して開いた浮いたUI」を見分ける。
 *   中で押したキーをキャンバスへ渡さない、紙面のクリックとみなして選択を解除しない、
 *   焦点が移っても本文のテキスト選択を保つ、ダイアログが自分の Esc を譲る、など。
 *   Radix の面は body (またはダイアログの背面) へ portal されるので、印が無いと外側の操作とみなされる。
 * - Esc: Radix は `preventDefault` するだけで伝播を止めない。下にある書式のポップオーバーや
 *   検索バーは window で Esc を受けて閉じるので、同じ Esc でそれらまで閉じてしまう。
 *   `ToolbarPopover` と以前の `Select` と同じく、ここで伝播を止める。
 */
export const POPOVER_LAYER_PROPS = { "data-toolbar-popover": "" } as const;

export function stopEscapePropagation<E extends Event>(handler?: (event: E) => void): (event: E) => void {
  return (event) => {
    handler?.(event);
    event.stopPropagation();
  };
}

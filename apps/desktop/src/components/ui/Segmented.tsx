import type { HTMLAttributes } from "react";

import styles from "./Segmented.module.css";

export interface SegmentedProps extends HTMLAttributes<HTMLDivElement> {
  /** 選択肢を同じ幅にして、置いた場所の幅いっぱいに広げる。 */
  fill?: boolean;
}

/**
 * 2〜4択の切り替えの見た目。中には `<button>` を直接並べ、`aria-pressed` (群は `role="group"`) か
 * `role="radio"` と `aria-checked` (群は `role="radiogroup"`) で選んでいる1つを示す。面はその印から付くので、
 * 読み上げと見た目が食い違わない。矢印キーの移動は、`radiogroup` にする側が持つ。
 */
export function Segmented({ fill = false, className, ...props }: SegmentedProps) {
  return <div {...props} data-fill={fill || undefined} className={[styles.track, className].filter(Boolean).join(" ")} />;
}

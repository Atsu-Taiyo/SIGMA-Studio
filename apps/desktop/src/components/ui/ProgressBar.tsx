import styles from "./ProgressBar.module.css";

export interface ProgressBarProps {
  /** 何の進み具合か。読み上げる名前。 */
  label: string;
  /** 0〜100。どこまで進んだか分からない間は省く。短い帯が流れる。 */
  percent?: number | null;
  /** 割合の代わりに読み上げる文 (「上限に達しています」など)。 */
  valueText?: string;
  /** 使用量の棒で、残りが少ないとき (`warning`) と使い切ったとき (`danger`)。色だけにせず、言葉も横に出す。 */
  tone?: "neutral" | "warning" | "danger";
}

/**
 * 進み具合と使用量の棒。高さ・地・色・動きを1つに決める。
 * 何が進んでいるかの言葉と数字は持たず、置く画面が棒の近くに出す。
 */
export function ProgressBar({ label, percent, valueText, tone = "neutral" }: ProgressBarProps) {
  const known = typeof percent === "number" && Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : null;
  return (
    <div
      className={styles.bar}
      role="progressbar"
      data-tone={tone}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      // 少しでも進んでいれば、0 とは読まない。
      aria-valuenow={known === null ? undefined : known > 0 ? Math.max(1, Math.round(known)) : 0}
      aria-valuetext={valueText}
    >
      <span className={known === null ? styles.moving : styles.fill} style={known === null ? undefined : { width: `${known}%` }} />
    </div>
  );
}

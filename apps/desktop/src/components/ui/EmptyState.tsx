"use client";

import type { HTMLAttributes, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import styles from "./EmptyState.module.css";

/** 空の画面と、読み込めなかった画面の印。ほかのアイコンの3段階 (14・16・18) より大きくしてよいのはここだけ。 */
const ICON_SIZE = 24;

export interface EmptyStateProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  icon: LucideIcon;
  /** 1行の説明。 */
  message: ReactNode;
  /** 1行では足りないときの補足。 */
  detail?: ReactNode;
  /** 次にすること。`Button` を1つ。 */
  action?: ReactNode;
}

/**
 * 何も無いときと、読み込みに失敗したときの形 (DESIGN.md > Empty And Error States)。
 * 枠も面も持たず、アイコン、1行の説明、次にすることのボタンを縦に並べる。失敗のときは `role="alert"` を渡す。
 */
export function EmptyState({ icon: Icon, message, detail, action, className, ...props }: EmptyStateProps) {
  return (
    <div {...props} className={className ? `${styles.root} ${className}` : styles.root}>
      <Icon size={ICON_SIZE} aria-hidden="true" />
      <p className={styles.message}>{message}</p>
      {detail && <p className={styles.detail}>{detail}</p>}
      {action}
    </div>
  );
}

"use client";

import { AlertTriangle, Check, Loader2, X } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";

import { useT } from "@/lib/i18n/react";

import { IconButton } from "./Button";
import styles from "./Toast.module.css";

/** `warning` は「できたが、気をつけること」、`error` は「できなかった」。どちらも同じ印で、違いは言葉で書く。 */
export type ToastKind = "progress" | "success" | "info" | "warning" | "error";

export interface ToastProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  /** 出すものが無いのに読み上げの領域だけ残しておくときは `null`。 */
  kind: ToastKind | null;
  /** 何が起きたか。失敗のときは、失敗したことが言葉だけで分かるように書く。 */
  children?: ReactNode;
  /** 「再試行」など、次にすることの `Button` (`size="sm"`)。 */
  action?: ReactNode;
  /** 渡すと右端に×を出す。 */
  onClose?: () => void;
  /** ×の名前。省くと「閉じる」。 */
  closeLabel?: string;
}

/**
 * 画面の左下に出すお知らせ (DESIGN.md > Status And Toasts)。面はいつも黒く、失敗も赤い面にしない。
 * 消すまでの時間や、いつ出すかは呼び出し側が決める。
 */
export function Toast({ kind, children, action, onClose, closeLabel, className, ...props }: ToastProps) {
  const t = useT("common");
  const closeName = closeLabel ?? t("actions.close");
  const failed = kind === "error" || kind === "warning";
  return (
    <div
      role={failed ? "alert" : "status"}
      {...props}
      className={className ? `${styles.toast} ${className}` : styles.toast}
      data-toast={kind ?? "empty"}
    >
      {kind === "progress" && <Loader2 className={styles.spinner} size={16} aria-hidden="true" />}
      {kind === "success" && <Check size={16} aria-hidden="true" />}
      {failed && <AlertTriangle size={16} aria-hidden="true" />}
      <div className={styles.message} data-toast-message="">{children}</div>
      {action}
      {onClose && (
        <IconButton
          className={styles.close}
          label={closeName}
          tooltip={{ label: closeName }}
          size="sm"
          tone="ghost"
          onClick={onClose}
        >
          <X size={14} aria-hidden="true" />
        </IconButton>
      )}
    </div>
  );
}

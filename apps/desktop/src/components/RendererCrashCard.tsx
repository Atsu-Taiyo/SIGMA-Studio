"use client";

import { AlertTriangle } from "lucide-react";
import type { ReactNode } from "react";

import { Inline } from "@/components/ui/layout";
import { useT } from "@/lib/i18n/react";

import styles from "@/components/editor/DocumentOpenFailurePanel.module.css";

/** 「画面が止まりました」の札。PC の案内 (RendererCrashNotice) と iPad の画面 (ScreenGuard) が同じものを出す。ボタンは出す側が渡す。 */
export function RendererCrashCard({ as: Root = "div", repeated = false, detail, children }: {
  as?: "div" | "main"; repeated?: boolean; detail?: string; children: ReactNode;
}) {
  const t = useT("error");
  return (
    <Root className={`${styles.root} renderer-crash-card`} role="alert" data-testid="renderer-crash-notice">
      <div className={styles.card}>
        <header className={styles.header}>
          <span className={styles.headerIcon} aria-hidden="true">
            <AlertTriangle size={18} />
          </span>
          <div className={styles.headerText}>
            <h2 className={styles.title}>{t(repeated ? "rendererCrash.repeatedTitle" : "rendererCrash.title")}</h2>
            <p className={styles.subtitle}>{t("rendererCrash.kept")}</p>
            <p className={styles.subtitle}>{t("rendererCrash.lost")}</p>
            {detail && <p className={styles.subtitle}>{detail}</p>}
          </div>
        </header>
        <Inline justify="end" gap="sm">{children}</Inline>
      </div>
    </Root>
  );
}

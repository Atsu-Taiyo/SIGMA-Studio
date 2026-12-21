"use client";

import { AlertTriangle } from "lucide-react";
import { useSyncExternalStore } from "react";

import { Button } from "@/components/ui/Button";
import { Inline } from "@/components/ui/layout";
import { navigateToAppRoute } from "@/lib/app-navigation";
import { useT } from "@/lib/i18n/react";

import styles from "@/components/editor/DocumentOpenFailurePanel.module.css";

const subscribe = () => () => {};
const readSearch = () => window.location.search;

/**
 * 画面のプロセスが落ちた後、同じ窓に出す案内。落ちた画面とは別のプロセスで描く。教材は読み込まず、
 * main の受け口も使えない (trusted-ipc.ts の一覧に無い) ので、開き直しは画面の移動だけで行う。
 */
export function RendererCrashNotice() {
  const search = useSyncExternalStore(subscribe, readSearch, () => "");
  const params = new URLSearchParams(search);
  return <RendererCrashNoticeView repeated={params.get("repeated") === "1"} fromWorkspace={params.get("from") === "workspace"} />;
}

export function RendererCrashNoticeView({ repeated, fromWorkspace }: { repeated: boolean; fromWorkspace: boolean }) {
  const t = useT("error");
  const offersLibrary = repeated && !fromWorkspace;
  return (
    <main className={styles.root} role="alert" data-testid="renderer-crash-notice">
      <div className={styles.card}>
        <header className={styles.header}>
          <span className={styles.headerIcon} aria-hidden="true">
            <AlertTriangle size={18} />
          </span>
          <div className={styles.headerText}>
            <h2 className={styles.title}>{t(repeated ? "rendererCrash.repeatedTitle" : "rendererCrash.title")}</h2>
            <p className={styles.subtitle}>{t("rendererCrash.kept")}</p>
            <p className={styles.subtitle}>{t("rendererCrash.lost")}</p>
            {repeated && <p className={styles.subtitle}>{t(fromWorkspace ? "rendererCrash.repeatedInLibrary" : "rendererCrash.repeatedInMaterial")}</p>}
          </div>
        </header>
        <Inline justify="end" gap="sm">
          <Button tone={offersLibrary ? "secondary" : "primary"} onClick={() => navigateToAppRoute(fromWorkspace ? "/workspace" : "/")}>
            {t("rendererCrash.reopen")}
          </Button>
          {offersLibrary && (
            <Button tone="primary" onClick={() => navigateToAppRoute("/workspace")}>{t("rendererCrash.openLibrary")}</Button>
          )}
        </Inline>
      </div>
    </main>
  );
}

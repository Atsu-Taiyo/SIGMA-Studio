"use client";

import { useSyncExternalStore } from "react";

import { RendererCrashCard } from "@/components/RendererCrashCard";
import { Button } from "@/components/ui/Button";
import { navigateToAppRoute } from "@/lib/app-navigation";
import { useT } from "@/lib/i18n/react";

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
    <RendererCrashCard as="main" repeated={repeated} detail={repeated ? t(fromWorkspace ? "rendererCrash.repeatedInLibrary" : "rendererCrash.repeatedInMaterial") : undefined}>
      <Button tone={offersLibrary ? "secondary" : "primary"} onClick={() => navigateToAppRoute(fromWorkspace ? "/workspace" : "/")}>
        {t("rendererCrash.reopen")}
      </Button>
      {offersLibrary && (
        <Button tone="primary" onClick={() => navigateToAppRoute("/workspace")}>{t("rendererCrash.openLibrary")}</Button>
      )}
    </RendererCrashCard>
  );
}

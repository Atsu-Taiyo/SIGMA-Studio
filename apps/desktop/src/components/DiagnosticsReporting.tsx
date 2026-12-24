"use client";

import { useEffect, useState } from "react";

import { getDesktopBridge } from "@/lib/desktop-bridge";
import { startRendererCrashReporting } from "@/lib/diagnostics/renderer-crash-reporting";
import { useT } from "@/lib/i18n/react";

import { Button } from "./ui/Button";
import { ModalBody, ModalFrame, ModalHeader } from "./ui/Modal";
import { Inline, Stack } from "./ui/layout";

/**
 * デスクトップ版の、落ちたときとエラーの記録の画面側。
 * - main で Sentry が動いていれば、画面のエラーも拾う
 * - 最初の起動で一度だけ、送ることを知らせる
 * - 「ヘルプ > Export Logs…」が失敗したら知らせる (成功したら main が保存先を開いて見せる)
 */
export function DiagnosticsReporting() {
  const t = useT("chrome");
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    const api = getDesktopBridge()?.diagnostics;
    if (!api) return;
    let cancelled = false;
    void api.getState().then((state) => {
      if (cancelled) return;
      if (state.active && state.enabled) void startRendererCrashReporting().catch(() => {});
      if (state.noticePending) setNoticeOpen(true);
    }).catch(() => {});
    const unsubscribe = api.onExportFailed(message => setExportError(message));
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const acknowledge = () => {
    setNoticeOpen(false);
    void getDesktopBridge()?.diagnostics?.acknowledgeNotice().catch(() => {});
  };

  return <>
    {noticeOpen && <ModalFrame open layer="nested" size="sm" onDismiss={acknowledge} ariaLabel={t("diagnostics.noticeTitle")}>
      <ModalHeader title={t("diagnostics.noticeTitle")} onClose={acknowledge} />
      <ModalBody><Stack gap="lg">
        <p>{t("diagnostics.noticeBody")}</p>
        <p>{t("diagnostics.noticeMemory")}</p>
        <p>{t("diagnostics.noticeLaunch")}</p>
        <p>{t("diagnostics.noticeSettings")}</p>
        <Inline justify="end">
          <Button data-modal-initial-focus tone="primary" onClick={acknowledge}>{t("diagnostics.noticeOk")}</Button>
        </Inline>
      </Stack></ModalBody>
    </ModalFrame>}
    {exportError && <ModalFrame open layer="nested" size="sm" onDismiss={() => setExportError(null)} ariaLabel={t("diagnostics.exportFailedTitle")}>
      <ModalHeader title={t("diagnostics.exportFailedTitle")} onClose={() => setExportError(null)} />
      <ModalBody><Stack gap="lg">
        <p role="alert">{exportError}</p>
        <Inline justify="end">
          <Button data-modal-initial-focus tone="secondary" onClick={() => setExportError(null)}>{t("diagnostics.close")}</Button>
        </Inline>
      </Stack></ModalBody>
    </ModalFrame>}
  </>;
}

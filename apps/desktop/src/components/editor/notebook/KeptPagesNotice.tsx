"use client";

import { useEffect, useState } from "react";

import { useDocumentSession } from "@/components/editor/document-session-context";
import { Toast } from "@/components/ui/Toast";
import { useT } from "@/lib/i18n/react";

/** 元に戻しても、ほかの書き込みがあるページは残る (MISS.md R34)。押したのに消えない訳を伝える。失敗ではないので、自分で消える。 */
export function KeptPagesNotice() {
  const t = useT("editor");
  const session = useDocumentSession();
  const [kept, setKept] = useState(0);
  useEffect(() => session?.subscribeKeptPages?.(() => setKept(count => count + 1)), [session]);
  useEffect(() => {
    if (!kept) return;
    const timeoutId = window.setTimeout(() => setKept(0), 6_000);
    return () => window.clearTimeout(timeoutId);
  }, [kept]);
  return kept > 0 && <Toast kind="info">{t("status.pageKept")}</Toast>;
}

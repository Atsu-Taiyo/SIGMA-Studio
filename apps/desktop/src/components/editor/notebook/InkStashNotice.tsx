"use client";

import { Button } from "@/components/ui/Button";
import { Toast } from "@/components/ui/Toast";
import { useT } from "@/lib/i18n/react";

/**
 * 共有で、ページごと消えていて教材に入れられなかった自分の線 (控え) があることを知らせる。作業は止めず、画面の左下に出す
 * (DESIGN.md > Status And Toasts)。「新しいページに入れる」か「捨てる」を選ぶか、そのページが戻るまで残る。
 */
export function InkStashNotice({ count, onPlace, onDiscard }: { count: number; onPlace: () => void; onDiscard: () => void }) {
  const t = useT("editor");
  if (count <= 0) return null;
  return (
    <Toast
      kind="warning"
      data-ink-stash=""
      action={<>
        <Button size="sm" onClick={onPlace}>{t("notebook.stashPlace")}</Button>
        <Button size="sm" tone="ghost" onClick={onDiscard}>{t("notebook.stashDiscard")}</Button>
      </>}
    >
      {t("notebook.stashNotice", { value: count })}
    </Toast>
  );
}

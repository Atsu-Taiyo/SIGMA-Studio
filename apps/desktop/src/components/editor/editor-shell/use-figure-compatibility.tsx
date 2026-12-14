"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Inline, Stack } from "@/components/ui/layout";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { useT } from "@/lib/i18n/react";

/** The warning belongs to the open file, never to the editable copy or the next tab. */
export function useFigureCompatibility(activeFileId: string) {
  const t = useT("editor");
  const error = useT("error");
  const [files, setFiles] = useState<ReadonlySet<string>>(() => new Set());
  const current = useRef(files);
  const recordUnsupportedFile = useCallback((fileId: string, unsupported: boolean) => {
    if (current.current.has(fileId) === unsupported) return;
    const next = new Set(current.current);
    if (unsupported) next.add(fileId);
    else next.delete(fileId);
    current.current = next;
    setFiles(next);
  }, []);
  const isUnsupportedFile = useCallback((fileId: string) => current.current.has(fileId), []);
  const warning = files.has(activeFileId) ? error("unsupportedFigures") : null;
  const [pending, setPending] = useState<{ resolve: (confirmed: boolean) => void } | null>(null);
  const confirmIncompleteCopy = useCallback(() => new Promise<boolean>(resolve => setPending({ resolve })), []);
  useEffect(() => () => pending?.resolve(false), [pending]);
  const cancel = () => setPending(null);
  const notice = <>
    {warning && <div className="overlay-drawing-hint" role="status">{warning}</div>}
    {pending && <ModalFrame open size="sm" onDismiss={cancel} ariaLabel={t("figureCopy.title")}>
      <ModalHeader title={t("figureCopy.title")} onClose={cancel} />
      <ModalBody padding="lg">
        <Stack gap="lg">
          <p>{t("figureCopy.warning")}</p>
          <Inline justify="end" gap="sm">
            <Button data-modal-initial-focus tone="secondary" onClick={cancel}>{t("common.cancel")}</Button>
            <Button tone="primary" onClick={() => { pending.resolve(true); setPending(null); }}>{t("figureCopy.confirm")}</Button>
          </Inline>
        </Stack>
      </ModalBody>
    </ModalFrame>}
  </>;
  return { warning, isUnsupportedFile, recordUnsupportedFile, confirmIncompleteCopy, notice, confirming: Boolean(pending) };
}

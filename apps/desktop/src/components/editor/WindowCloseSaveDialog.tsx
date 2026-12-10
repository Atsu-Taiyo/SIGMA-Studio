"use client";

import { useId } from "react";

import { Button } from "@/components/ui/Button";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Inline, Stack } from "@/components/ui/layout";
import { useT } from "@/lib/i18n/react";

import styles from "./WindowCloseSaveDialog.module.css";

interface WindowCloseSaveDialogProps {
  error: string;
  saving: boolean;
  onRetry: () => void;
  onCloseWithoutSaving: () => void;
  onCancel: () => void;
}

/**
 * ウィンドウを閉じる前の保存に失敗したときの確認。ほかのダイアログより手前 (`nested`) に開き、
 * 焦点は「もう一度保存」へ移す。`Esc` と背面の押下は「キャンセル」と同じで、保存中でも閉じる。
 * 右上の閉じるボタンは置かない (選択肢は下の3つだけ)。
 */
export function WindowCloseSaveDialog({
  error,
  saving,
  onRetry,
  onCloseWithoutSaving,
  onCancel,
}: WindowCloseSaveDialogProps) {
  const t = useT("editor");
  const descriptionId = useId();

  return (
    <ModalFrame open layer="nested" size="sm" onDismiss={onCancel} ariaDescribedBy={descriptionId}>
      <ModalHeader title={t("windowCloseSave.title")} onClose={onCancel} hideCloseButton />
      <ModalBody>
        <Stack gap="md">
          <p id={descriptionId} className={styles.message}>{t("windowCloseSave.description")}</p>
          <p className={styles.message} role="alert">{error}</p>
          <Inline justify="end" gap="sm">
            <Button tone="secondary" disabled={saving} onClick={onCancel}>
              {t("windowCloseSave.cancel")}
            </Button>
            <Button tone="secondary" disabled={saving} onClick={onCloseWithoutSaving}>
              {t("windowCloseSave.closeWithoutSaving")}
            </Button>
            <Button data-modal-initial-focus tone="primary" disabled={saving} onClick={onRetry}>
              {t("windowCloseSave.retry")}
            </Button>
          </Inline>
        </Stack>
      </ModalBody>
    </ModalFrame>
  );
}
